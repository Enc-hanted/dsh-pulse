/**
 * `GET/POST /pulse/settings` — the settings editor's surface. GET is the
 * editor's source of truth (effective rates, official baseline, model
 * catalog, seam writability, revision); POST replaces the user section
 * through the dual-generation settings seam, with the refold prediction,
 * the optimistic-concurrency 409 mapping and the invalid-body gates.
 * Split out of src/index.js (R1-1) — pure move, no behavior change.
 *
 * Injected dependencies (`deps`): `ctx` (plugin context), `resolveConfig`
 * (authoritative-config thunk), `seamOf` (the settings write seam accessor),
 * `llmServiceOf` (the tracked `llm` service accessor for the catalog),
 * `invalidate` (the payload-cache invalidation epilogue), `predictRefold`
 * (the tier-scope change prediction) and `clientMessageOf` (the client-facing
 * error-text posture).
 *
 * @module
 */

import z from "@deepseek-ai/schemastery";
import {
  pricingRuleSchema, sanitizeModelColors, sanitizeMonthlyFee, sanitizeSearchShape, sanitizeQuotaSpecs,
  unwrapVolatile,
} from "../config-schema.js";
import { effectivePricing, effectiveUsdToCny, effectiveCardSource } from "../pricing-config.js";
import { OFFICIAL_PRICE_SCHEDULES, PROVIDER_SPECS, activeCard } from "../../pricing/facts.js";
import { catalogOf, invalidateCatalog } from "../catalog.js";
import { json, methodNotAllowed, refuseCrossSitePost, readBody } from "../../shared/http.js";

/**
 * @param {{ctx: any, resolveConfig: () => any, seamOf: () => any, llmServiceOf: () => any, invalidate: () => void, predictRefold: (parsed: any) => boolean, clientMessageOf: (error: any) => string}} deps - injected handler dependencies.
 * @param {any} req - node request.
 * @param {any} res - node response.
 */
export function serveSettings(deps, req, res) {
  const { ctx, resolveConfig, seamOf: getSettings, llmServiceOf: getLlm, invalidate, predictRefold, clientMessageOf } = deps;
  if (req.method === "GET" || req.method === "HEAD") {
    return catalogOf(getLlm()).then((catalog) => {
      const config = resolveConfig();
      const seam = getSettings();
      const body = {
        currency: config.currency === "USD" ? "USD" : "CNY",
        displayCurrency: config.displayCurrency === "USD" ? "USD" : "CNY",
        costEnabled: config.costEnabled !== false,
        pricing: effectivePricing(config),
        monthly: Array.isArray(config.monthlyProviders) ? config.monthlyProviders : [],
        monthlyFee: sanitizeMonthlyFee(unwrapVolatile(config.monthlyFee) ?? {}),
        quotaOff: Array.isArray(config.quotaOff) ? config.quotaOff : [],
        footSource: typeof config.footSource === "string" ? config.footSource : "",
        quotaSpecs: sanitizeQuotaSpecs(unwrapVolatile(config.quotaSpecs) ?? {}),
        providerSpecs: PROVIDER_SPECS,
        modelColors: sanitizeModelColors(unwrapVolatile(config.modelColors) ?? {}),
        searchShape: sanitizeSearchShape(unwrapVolatile(config.searchShape) ?? {}),
        fx: { usdToCny: effectiveUsdToCny(config) },
        official: OFFICIAL_PRICE_SCHEDULES[0].rules,
        card: activeCard().card,
        cardOrigin: activeCard().origin,
        cardSource: effectiveCardSource(config),
        catalog,
        writable: seam !== null && typeof seam.writable === "function" && seam.writable() === true,
      };
      const revision = seam !== null && typeof seam.revision === "function" ? seam.revision() : undefined;
      if (typeof revision === "number") body.revision = revision;
      json.raw(res, req, 200, body);
    }).catch(() => {
      json.err(res, 500, "settings read failed");
    });
  }
  if (req.method !== "POST") {
    methodNotAllowed(res, "GET, HEAD, POST");
    return Promise.resolve();
  }
  // Same mutation posture as the card/probe writes: a settings write is
  // profile state, so a cross-site simple request must never reach the seam.
  if (refuseCrossSitePost(req, res)) return Promise.resolve();
  return readBody(req).then((text) => {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      json(res, 400, { ok: false, error: "invalid JSON body" });
      return;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      json(res, 400, { ok: false, error: "body must be an object" });
      return;
    }
    const body = z.object({
      costEnabled: z.boolean(),
      usdToCny: z.number(),
      pricing: z.array(pricingRuleSchema),
      currency: z.union(["CNY", "USD"]),
      displayCurrency: z.union(["CNY", "USD"]),
      monthly: z.array(z.string()),
      monthlyFee: z.dict(z.number()),
      quotaOff: z.array(z.string()),
      footSource: z.string(),
      quotaSpecs: z.dict(z.any()),
      searchShape: z.dict(z.number()),
      reset: z.boolean(),
      revision: z.number(),
    });
    try {
      body(parsed);
    } catch (error) {
      json(res, 400, { ok: false, error: `invalid settings: ${String(error?.message ?? error)}` });
      return;
    }
    const seam = getSettings();
    if (seam === null || typeof seam.write !== "function") {
      json(res, 503, { ok: false, error: "settings storage is not available in this environment" });
      return;
    }
    // Predicted before persisting: the change feed (and the re-register it
    // may trigger) can fire before the write resolves, which would otherwise
    // compare the new map against itself.
    const refold = predictRefold(parsed) === true;
    // Deferred so even a seam that throws synchronously (a hostile or stubbed
    // implementation) settles through the same conflict/error mapping as the
    // real async service.
    Promise.resolve().then(() => seam.write(parsed))
      .then(() => {
        invalidate();
        invalidateCatalog();
        json(res, 200, { ok: true, refold });
      })
      .catch((error) => {
        if (error !== null && typeof error === "object" && error.code === "SETTINGS_CONFLICT") {
          // The stable machine code of both settings generations' conflict
          // error — the editor refreshes its copy and retries.
          json(res, 409, {
            ok: false,
            error: `settings were changed elsewhere (expected revision ${String(error.expected)}, current ${String(error.actual)})`,
            conflict: { expected: error.expected, actual: error.actual },
          });
          return;
        }
        ctx.logger.warn(error);
        json(res, 400, { ok: false, error: `could not persist settings: ${clientMessageOf(error)}` });
      });
  }).catch((error) => {
    ctx.logger.warn(error);
    json(res, 400, { ok: false, error: clientMessageOf(error) });
  });
}
