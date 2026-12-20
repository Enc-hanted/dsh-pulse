/**
 * `GET /pulse/update-check` — the settings page's manual version check: the
 * plugin's ONLY outbound network call, run only when the user presses the
 * button (nothing schedules it), with the best-effort remote card probe.
 * Split out of src/index.js (R1-1) — pure move, no behavior change.
 *
 * Injected dependencies (`deps`): `cardSource` — the effective stored-card
 * source URL resolved by the caller at request time.
 *
 * @module
 */

import { methodNotAllowed, assertCardSourceUrl, json } from "../../shared/http.js";
import { DEFAULT_CARD_SOURCE } from "../../pricing/card.js";
import { RATECARD, RATECARD_VERSION } from "../../pricing/facts.js";

/**
 * This is the ONLY outbound network call dsh-pulse makes, and it runs only
 * when the user presses the button: nothing schedules it, there is no timer
 * and no probe at load. The registry lookup happens host-side so the browser
 * never issues a cross-origin request, and a failure is reported as data
 * (`ok:false`) rather than an HTTP error, so the panel can render it as one
 * of its outcome states. The published version is compared client-side
 * against the bundle's own `DP_BUILD`.
 *
 * @param {{cardSource: string}} deps - injected handler dependencies.
 * @param {any} req - node request.
 * @param {any} res - node response.
 */
export async function serveUpdateCheck(deps, req, res) {
  const { cardSource } = deps;
  if (req.method !== "GET" && req.method !== "HEAD") {
    methodNotAllowed(res, "GET, HEAD");
    return;
  }
  try {
    const response = await fetch("https://registry.npmjs.org/dsh-pulse", {
      headers: { accept: "application/vnd.npm.install-v1+json, application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`npm registry HTTP ${response.status}`);
    const meta = await response.json();
    const latest = typeof meta?.["dist-tags"]?.latest === "string" ? meta["dist-tags"].latest : null;
    if (latest === null) throw new Error("npm registry reports no dist-tags.latest for dsh-pulse");
    // Best-effort remote card probe so the settings page can say a newer
    // CARD exists without a plugin release; unreachable is data, not error.
    // 卡源先过同一个 assertCardSourceUrl 门禁（它是可选探测，配置坏了不能
    // 把整个检查打成 500）：门禁失败回退 DEFAULT_CARD_SOURCE 照常走。
    let remoteCard = null;
    try {
      let probeSource = cardSource;
      try { assertCardSourceUrl(probeSource); } catch { probeSource = DEFAULT_CARD_SOURCE; }
      const cr = await fetch(probeSource, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(4000),
      });
      if (cr.ok) {
        const card = await cr.json();
        if (card !== null && typeof card === "object" && Number.isFinite(card.version)) {
          remoteCard = { version: card.version, checkedAt: typeof card.checkedAt === "string" ? card.checkedAt : null };
        }
      }
    } catch { /* remote card unreachable: the panel omits the hint */ }
    json(res, 200, {
      ok: true,
      latest,
      publishedAt: typeof meta?.time?.[latest] === "string" ? meta.time[latest] : null,
      checkedAt: Date.now(),
      // The rate card rides the package, so "newer card" is implied by
      // "newer plugin"; reporting its revision lets the settings page say
      // WHICH numbers changed without another outbound call.
      ratecard: { version: RATECARD_VERSION, checkedAt: RATECARD.checkedAt },
      remoteCard,
    });
  } catch (error) {
    json(res, 200, { ok: false, error: String(error?.message ?? error), checkedAt: Date.now() });
  }
}
