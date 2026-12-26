import {
	Config, liveConfig, sanitizeQuotaSpecs, unwrapVolatile,
} from "./host/config-schema.js";
import { peakMapOf, peakMapKey, effectiveUsdToCny, effectiveCardSource } from "./host/pricing-config.js";
import { json, methodNotAllowed, refuseCrossSitePost, readBody } from "./shared/http.js";
import { setQuickReader } from "./shared/quick-reader.js";
import { buildStats, setCardReady, projectionValuesOf, invalidatePayload, resetProjections } from "./host/stats-cache.js";
export { buildStats } from "./host/stats-cache.js";
import { seamVersionOf, assertSeamShape, clearSeamShapeFailure, seamShapeFailureOf } from "./host/seam-guard.js";
import { attachSettingsSeam } from "./host/settings-seam.js";
import { serveSession, sessionCache } from "./host/routes/session.js";
import { serveStats } from "./host/routes/stats.js";
import { serveSettings } from "./host/routes/settings.js";
import { serveUpdateCheck } from "./host/routes/update-check.js";
export { Config };

/**
 * The shared aggregation entry (`/pulse/stats` and any embedded consumer —
 * the optional usage_query tool package — fold the corpus through this one
 * function, so embedded answers can never drift from the dashboard).
 * Signature: `(ctx, resolveConfig, input, snapshotsOf?, now?) → Promise<payload>`.
 * Defined in `./host/stats-cache.js`; re-exported here as part of the
 * plugin's public surface.
 *
 * @function buildStats
 */
import {
  pulseProjectionDefinition, PEAK_HOURS, PULSE_STATE_VERSION,
} from "./aggregate.js";
import { splitModelKey, applyDisplay } from "./view.js";
import { AUX_PRICE_AS, PROVIDER_SPECS } from "./pricing/facts.js";
import { validateProviderSpec } from "./pricing/card-schema.js";
import { createCardStore } from "./pricing/store.js";
import { handlePricingCardRoute } from "./pricing/routes.js";
import { createBalanceService } from "./balance-service.js";
import { createQuotaService } from "./quota-service.js";
import { createAuxLedger, setAuxLedger } from "./host/aux-ledger.js";
import { attachAuxObserver } from "./host/llm-observer.js";


/**
 * dsh-pulse — the usage & cost observatory.
 *
 * Host half: registers the `pulseUsage` session-projection unit (the
 * harness drives it incrementally over every committed event, and persisted
 * sessions are served by the harness cache's read ladder — the zero-I/O
 * stored-row read for unseeded sessions, otherwise a full-log cold fold the
 * 0.1.2-rc cache expects its callers to drive; pre-0.1.2 caches keep their
 * self-reading `coldSnapshot(id)`), then serves `/pulse/stats?from=&to=` as
 * same-origin JSON (plus the settings, session-detail, balance and update-check
 * routes). There is no host command: the `/` menu entry is a client
 * contribution that opens the plugin's own floating seat, so the menu shows one
 * row with a glyph and no second, glyph-less catalog row. Per-request work is
 * O(corpus) lightweight reads — no session log is re-folded on demand beyond
 * what the ladder needs. The day/week/month/project views and cost estimate
 * are folded client-side from the windowed records. Nothing here is
 * model-visible: no prompt surface, no tools, no tokens spent.
 *
 * This module is now the ASSEMBLY entry only (R1-1): the fold/cache
 * orchestration lives in `host/stats-cache.js`, the model catalog in
 * `host/catalog.js`, the seam-version log + Guardrail B in
 * `host/seam-guard.js`, the dual-generation settings bridge in
 * `host/settings-seam.js`, and the per-route handlers in
 * `host/routes/{stats,session,settings,update-check}.js`. What remains here:
 * the module-level Config / inject declarations and apply()'s wiring —
 * projection registration & re-register (with the warm-up sweep), the
 * service assembly (card store, balance/quota, settings seam, TUI reader)
 * and the `/pulse` router skeleton.
 *
 * @module dsh-pulse
 */

/** Cordis plugin name used by loader diagnostics. */
export const name = "pulse";

/**
 * The plugin context the host hands `apply` and the services: the injected
 * members (the `inject` list below) plus the fiber runtime. Members are
 * optional and loosely typed — assemblies differ (a profile without the
 * web bundle leaves the fiber pending) and every access is guarded at
 * runtime.
 *
 * @typedef {object} HostCtx
 * @property {any} [sessions] - live session store.
 * @property {any} [sessionProjections] - projection registry (the fold driver).
 * @property {any} [sessionProjectionCache] - persisted projection cache.
 * @property {any} [sessionData] - 0.3 read-mode Session data seam (cold reads).
 * @property {any} [sessionQuery] - query corpus (listing + log reads).
 * @property {any} [webServer] - prefix-route registrar.
 * @property {any} [logger] - fiber logger.
 * @property {any} [effect] - fiber-scoped effect ledger.
 * @property {any} [inject] - late service injector.
 * @property {(name: string, optional?: boolean) => any} [get] - service getter.
 * @property {(name: string, service: any) => () => void} [provide] - service
 *   provider (fiber-scoped; Cordis owns the disposer lifecycle).
 */

/**
 * Host services: the projection registry + persisted cache (the fold), the
 * session store (live snapshots), the query corpus (listing), and the web
 * server. In assemblies without the projection registry (a profile without the
 * web bundle) the fiber stays pending.
 */
export const inject = [
  "sessionQuery", "webServer",
  "sessionProjections", "sessionProjectionCache", "sessions",
];

/** Client-facing error text: cause codes and error names only — they carry
 *  no URL and no key. The full message stays in `ctx.logger.warn`
 *  (same posture as balance-service.js). */
const clientMessageOf = (error) => String(error?.cause?.code ?? error?.name ?? "request failed");

/**
 * Register the `pulseUsage` projection unit, the `pulse` settings namespace
 * (user-editable pricing and cost display) and the `/pulse` HTTP routes.
 * Every registration is an effect on this fiber, so
 * unloading the plugin removes all of them.
 *
 * The projection unit is registered with the peak-hour map derived from the
 * authoritative config. When a settings edit changes any model's peak hours,
 * the unit is re-registered at a bumped `stateVersion` — persisted cache
 * rows stop matching, so every session re-folds from its log on the next
 * read and history reprices correctly. Price-only edits (rates, currency,
 * fx, costEnabled) never touch the fold and never trigger a replay.
 * @param {HostCtx} ctx - plugin context carrying the injected services.
 * @param {object} config - deployment configuration (the settings namespace's composition `base` layer).
 */
export function apply(ctx, config) {
  ctx.logger?.info?.(
    `dsh-pulse ${seamVersionOf("dsh-pulse/package.json")} on seams dsh-credentials ${seamVersionOf("@deepseek-ai/dsh-credentials")} / dsh-storage-domain ${seamVersionOf("@deepseek-ai/dsh-storage-domain")}`);
  clearSeamShapeFailure();
  assertSeamShape(ctx);
  /** Fold-semantics epoch: 0 at load, +1 per peak-hour change. The persisted
   *  rows of every older epoch are invalid by construction. */
  let epoch = 0;
  let peakMap = peakMapOf(config);
  /** Tier scope for a composite fold key (`provider\u0000model`), falling back
   *  to a provider-less (wildcard) rule's spec and then the official default
   *  (the official hours, weekdays only). */
  const peakHoursFor = (model) => peakMap.get(model) ?? peakMap.get(splitModelKey(model).model) ?? { hours: PEAK_HOURS, weekdaysOnly: true };
  let disposeProjection = ctx.sessionProjections.register(
    pulseProjectionDefinition({ peakHoursFor, stateVersion: PULSE_STATE_VERSION + epoch }),
  );
  ctx.effect(() => () => disposeProjection(), "dsh-pulse: projection fallback");
  /** After a re-register every session must re-fold (persisted rows no
   *  longer match). Do it in the background so the user's next dashboard
   *  refresh reads warm caches instead of paying the whole replay itself;
   *  one failing session never stops the sweep, and the lazy path remains
   *  the correctness backstop either way. */
  let warming = false;
  /** Set on fiber dispose: the background warm-up sweep checks it before
   *  each session so unloading stops the scan instead of driving the whole
   *  corpus on a stale ctx. */
  let warmDisposed = false;
  ctx.effect(() => () => { warmDisposed = true; }, "dsh-pulse: stop warm-up refolds");
  const warmUpRefolds = async () => {
    if (warming) return;
    warming = true;
    try {
      const entries = await ctx.sessionQuery.listSessions();
      for (const entry of entries) {
        if (warmDisposed) return;
        try {
          await projectionValuesOf(ctx, entry);
        } catch {
          // one unreadable session: skip, the lazy path still covers it
        }
      }
    } catch {
      // listing failed: nothing to warm, lazy re-folds still happen on read
    } finally {
      warming = false;
    }
  };
  const reRegisterProjection = () => {
    epoch += 1;
    // Persisted rows folded under the old definition no longer match — the
    // shared projections must not survive the re-register either.
    resetProjections();
    disposeProjection();
    disposeProjection = ctx.sessionProjections.register(
      pulseProjectionDefinition({ peakHoursFor, stateVersion: PULSE_STATE_VERSION + epoch }),
    );
    if (!warmDisposed) void warmUpRefolds();
  };

  /** Re-derive the fold's tier map after a config edit OR a card apply;
   *  re-register (and warm refolds) only when the tier scope moved. The
   *  signature includes the LIVE official peak hours: official rows are
   *  always `inherited`, so a card peak-hours change leaves peakMap empty
   *  yet still invalidates every persisted tier split. It also includes the
   *  aux price-as model: the fold bakes aux-call tiers under `auxTierKey()`
   *  (aggregate.js), so a card that retargets AUX_PRICE_AS changes what the
   *  SAME events fold into tiersByDay — tier semantics, not a display knob. */
  let peakSignature = `${peakMapKey(peakMap)}|${PEAK_HOURS.join()}|${AUX_PRICE_AS}`;
  const syncPeak = () => {
    const next = peakMapOf(resolveConfig());
    const sig = `${peakMapKey(next)}|${PEAK_HOURS.join()}|${AUX_PRICE_AS}`;
    if (sig !== peakSignature) {
      peakSignature = sig;
      peakMap = next;
      reRegisterProjection();
      return true;
    }
    return false;
  };

  /** Track the `llm` service when present, for the settings editor's model
   *  catalog; absent services (profiles without an llm bundle) leave the
   *  editor on its usage-and-manual fallback rows. */
  /** The precisely observed auxiliary-usage ledger (unique llm/stream
   *  bystander): in-memory first, debounced storage-domain writes, prune on
   *  record, restored from storage on the next apply. Absent storage
   *  facility → pure in-memory degradation, no error. A freshly recorded
   *  session-attributed entry must not sit behind a served TTL cache: the
   *  hook drops that session's timeline cache and the served payload caches. */
  const ledger = createAuxLedger({
    ctx,
    onRecord: (entry) => {
      if (entry.sessionId !== undefined) sessionCache.delete(entry.sessionId);
      invalidatePayload();
    },
  });
  setAuxLedger(ledger);
  ctx.effect(() => () => {
    setAuxLedger(null);
    void ledger.dispose();
  }, "dsh-pulse: aux ledger lifecycle");
  let llmService = null;
  if (typeof ctx.inject === "function") {
    ctx.inject(["llm"], (lctx) => {
      llmService = lctx.llm ?? null;
      // The LLM runtime bystander: precise usage of auxiliary calls through
      // ctx.llm, into the aux ledger. attachAuxObserver is idempotent per
      // context (WeakSet) — a re-fired inject callback cannot double-register.
      try { attachAuxObserver(lctx, ledger); } catch { /* the observer is optional */ }
      lctx.effect(() => () => { llmService = null; }, "dsh-pulse: llm fallback");
    });
  }

  // Authoritative config. Serve-time fields stay live: `liveConfig` resolves
  // the volatile references the harness hands `apply`, so display edits take
  // effect without touching this fiber. Persistent writes ride the settings
  // seam — classic hosts register a per-plugin namespace with the
  // SettingsProvider; 0.1.7+ hosts write this entry's config through the
  // schema-driven SettingsForms under revision checks. The seam bridge owns
  // the generation switching and re-points this thunk through
  // `hooks.setResolveConfig` (kept as an apply-local `let` because the
  // inject callback fires synchronously during attach and the epilogue
  // below reads it).
  let resolveConfig = () => liveConfig(config);
  // The module-level TTL caches outlive a loader restart (only the fiber is
  // recycled), so every (re)application starts from a clean payload slate.
  invalidatePayload();
  function afterCardChange() {
    invalidatePayload();
    sessionCache.clear();
    applyDisplay(resolveConfig().displayCurrency, effectiveUsdToCny(resolveConfig()));
    return syncPeak();
  }
  function onSettingsChanged() { return afterCardChange(); }
  // Dual-generation settings seam (classic SettingsProvider vs 0.1.7+
  // SettingsForms); the bridge fires the epilogue on every mount, dismount
  // and document event.
  const seam = attachSettingsSeam(ctx, config, {
    invalidatePayload,
    onSettingsChanged: () => onSettingsChanged(),
    setResolveConfig: (fn) => { resolveConfig = fn; },
    getResolveConfig: () => resolveConfig,
  });
  const { seamOf, providerOf, llmDescribeOf } = seam;
  // apply() 时的一次性显示初始化经由 onSettingsChanged（内部走 afterCardChange
  // 的 helper 版 applyDisplay）：此前 569 行的裸 applyDisplay 与 572 行的重复
  // 调用是同一配置的连打，现在只保留 helper 里那一次。
  onSettingsChanged();
  // 可选同 profile 的用量查询伴随包通过该只读服务读取与 /pulse
  // 相同的实时配置：服务只暴露 resolveConfig 这一个方法，配置里没有原始凭据。
  // 注册放在 seam 重新指向 resolveConfig 之后，thunk 每次调用都取最新值；
  // ctx.provide 自带 fiber effect 生命周期，无需手动 save disposer。
  if (typeof ctx.provide === "function") {
    ctx.provide("pulseRuntime", { resolveConfig: () => resolveConfig() });
  }
  /** The stored data-card override (import/pull) lives in the card store:
   *  it applies a stored card at boot (buildStats awaits `cardReady` so a
   *  cold first request never prices against the seed by race), and every
   *  card change funnels back through afterCardChange. */
  const cardStore = createCardStore({ ctx, afterChange: afterCardChange });
  setCardReady(cardStore.cardReady);

  // --- DeepSeek official balance + subscription quota ------------------------

  // Both remote services hold the same posture (src/balance-service.js,

  // src/quota-service.js): the key is resolved per operation through the

  // credentials seam and lives only in one outbound Authorization header —

  // never in a response, a log line, an error message, or the store. Only

  // parsed money totals and utilization percentages persist, as rolling

  // snapshots in storage-domain globals (src/shared/storage.js).

  const balance = createBalanceService({

    ctx,

    deepseekSection: () => {
      const settingsProvider = providerOf();
      return settingsProvider !== null ? settingsProvider.get("llm-deepseek") : undefined;
    },

  });

  const quota = createQuotaService({

    ctx,

    resolveConfig: () => resolveConfig(),

    llmServiceOf: () => llmService,

    llmDescribeOf,

  });

  // The TUI strip's quick-display source reads the same cached cores the
  // web faces poll — one selection (config footSource), two faces.
  // 注册走 ctx.effect 并带 disposer：fiber 重建时不留下指向旧闭包的 reader。
  // 注：TUI 半区与 web 半区在 cordis.patch.yml 里互斥（同一入口只挂其一），
  // 目前 TUI 进程里没有这段接线，reader 为 null、快显段不渲染——接线留待
  // 后续版本；seam 本体已迁往中立的 src/shared/quick-reader.js。
  ctx.effect(() => {
    setQuickReader(async () => ({
      balance: await balance.getBalance(false),
      quota: await quota.getQuota(false),
      footSource: resolveConfig().footSource ?? "",
    }));
    return () => setQuickReader(null);
  });


  /** Predict, at POST time and independent of watch timing, whether the
   *  submitted section changes any model's tier scope — the editor shows a
   *  "history is re-folding" note only when it actually does. Partial merges
   *  (a POST that omits `pricing`, e.g. currency or monthly-only saves) keep
   *  the current pricing in the prediction.
   *
   *  The comparison is over the EFFECTIVE rules, not over the submitted rows:
   *  the fold keys off every model id an event can carry, so a submit that
   *  only drops a now-redundant alias row (or an untouched model whose official
   *  default already says what the row said) changes the stored section without
   *  changing a single tier assignment — and must not claim a replay. */
  const predictRefold = (parsed) => {
    const current = resolveConfig();
    const next = parsed.reset === true ? config : {
      ...current,
      costEnabled: parsed.costEnabled ?? current.costEnabled !== false,
      usdToCny: parsed.usdToCny ?? effectiveUsdToCny(current),
      pricing: Array.isArray(parsed.pricing) ? parsed.pricing : current.pricing,
    };
    return peakMapKey(peakMapOf(next)) !== peakMapKey(peakMapOf(current));
  };

  // No host command: the '/' menu entry is a CLIENT contribution named
  // `pulse` (lib/client.js). dsh's menu facade draws glyphs only for its own
  // six built-ins, while a contribution may carry an icon and locale-aware
  // copy — and a contribution that collides with a host command name fails
  // loud, so a host command would necessarily add a second, glyph-less row to
  // every menu. The `/pulse` row therefore opens the plugin's own floating
  // seat (the compact session summary, handing over to the full observatory)
  // instead of executing a host command; the token/cost data all surfaces
  // share stays on `GET /pulse/stats`.

  ctx.effect(() => ctx.webServer.register({
    kind: "prefix",
    path: "/pulse",
    handler: async (req, res) => {
      try {
        const url = new URL(req.url ?? "/", "http://x");
        let pathname;
        try {
          pathname = decodeURIComponent(url.pathname);
        } catch {
          // a malformed percent-encoding is a bad request, not a server error;
          // every route branch is a literal, so the decoded-variant 404 fits
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
          res.end("bad request");
          return;
        }
        if (pathname === "/pulse/settings") {
          await serveSettings({ ctx, resolveConfig, seamOf, llmServiceOf: () => llmService, invalidate: invalidatePayload, predictRefold, clientMessageOf }, req, res);
          return;
        }
        if (pathname === "/pulse/session") {
          await serveSession({ ctx, clientMessageOf }, req, res, url);
          return;
        }
        if (pathname === "/pulse/balance") {
          await balance.serveBalance(req, res, url);
          return;
        }
        if (pathname === "/pulse/quota") {
          await quota.serveQuota(req, res, url);
          return;
        }
        if (pathname === "/pulse/quota/probe") {
          if (req.method !== "POST") {
            methodNotAllowed(res, "POST");
            return;
          }
          if (refuseCrossSitePost(req, res)) return;
          let body = {};
          try { body = JSON.parse((await readBody(req)) || "{}"); } catch { json(res, 400, { ok: false, error: "invalid JSON body" }); return; }
          const route = typeof body?.route === "string" ? body.route : "";
          if (route === "" || route.length > 120) { json(res, 400, { ok: false, error: "route required" }); return; }
          const spec = body?.spec ?? PROVIDER_SPECS.find((s) => s.routes.includes(route))
            ?? sanitizeQuotaSpecs(unwrapVolatile(resolveConfig().quotaSpecs) ?? {})[route];
          if (spec === undefined || spec === null) { json(res, 400, { ok: false, error: "no query spec for this route" }); return; }
          // Draft posture only for the explicit body.spec probe; a
          // card/custom roster spec keeps the strict hostFor that refuses an
          // undeclared route variant instead of falling back to hosts[0].
          const draft = body?.spec !== undefined && body?.spec !== null;
          if (draft) {
            // An invalid draft is a bad request body, like invalid JSON or a
            // missing route. probeSpec keeps its own validation as the
            // service boundary, but letting that throw ride to the route
            // catch would answer a malformed body with 500 where every
            // sibling invalid-body case answers 400.
            try { validateProviderSpec(spec); } catch (error) {
              json(res, 400, { ok: false, error: `invalid query spec: ${String(error?.message ?? error)}` });
              return;
            }
          }
          json(res, 200, await quota.probeSpec(route, spec, { draft }));
          return;
        }
        if (pathname === "/pulse/update-check") {
          await serveUpdateCheck({ cardSource: effectiveCardSource(resolveConfig()) }, req, res);
          return;
        }
        if (await handlePricingCardRoute(pathname, req, res, { store: cardStore, cardSource: () => effectiveCardSource(resolveConfig()), afterChange: afterCardChange })) return;
        await serveStats({ ctx, resolveConfig, snapshotsOf: balance.snapshotsOf, clientMessageOf }, req, res, pathname, url);
      } catch (error) {
        ctx.logger.warn(error);
        json.err(res, 500, clientMessageOf(error));
      }
    },
  }), "dsh-pulse: /pulse route");
}
