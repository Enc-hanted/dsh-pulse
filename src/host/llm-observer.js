/**
 * llm-observer — the ONE bystander on DSH's LLM service (`llm/stream`
 * waterfall). It reads the `usage` chunk of every streaming call that passes
 * `ctx.llm` and records precisely observed auxiliary usage into the aux
 * ledger (src/host/aux-ledger.js). Read-only: options are never modified,
 * chunks are forwarded unchanged and without added latency beyond the
 * passthrough iteration, downstream errors propagate untouched, and every
 * bookkeeping failure is swallowed — a recording problem must never affect a
 * model call.
 *
 * Exclusion criteria (which calls are ALREADY precisely accounted in the
 * session log, and must not be double-counted):
 * - purpose `'compaction'`  → the log's `compaction/summary` event carries
 *   the exact usage (dsh-compaction-basic/src/summarizer.ts sets it).
 * - purpose `'session-title'` → this round keeps the log's text-derived
 *   estimate (dsh-session-title-llm/src/index.ts sets the purpose).
 * - main conversation requests: purpose-less + session-bound + the request's
 *   `signal` is the live turn signal captured from the `agent/request`
 *   waterfall — the same process-local-WeakSet-free, cross-module-copy-safe
 *   criterion dsh-timeline/src/reports.ts uses ("Public Agent admission
 *   identifies the main turn across independent LLM module copies"). As a
 *   belt-and-braces against a turn that started before this observer
 *   attached, a deep-frozen purpose-less session-bound request is also
 *   excluded (the agent loop freezes every request it builds;
 *   dsh-agent-loop/src/agent.ts `markAgentLoopRequest(Object.freeze(...))`) —
 *   mis-excluding a frozen third-party call costs an undercount, never a
 *   double count.
 * - purpose `'timeline-report'` and any other purpose (or none, non-main) →
 *   captured. Third-party plugins are covered automatically as long as they
 *   call through `ctx.llm`.
 *
 * Residual (documented for the integrator): a main request whose turn signal
 * was never observed (observer attached mid-turn, waterfall absent) falls
 * into the frozen secondary rule when the loop-built request is frozen — the
 * 0.4.0-alpha.1 agent loop always freezes; a hypothetical unfrozen main
 * request from another module copy would be recorded as auxiliary usage and
 * inflate totals rather than being lost.
 *
 * @module
 */

/** lctx → true; guards double registration when the inject callback re-fires. */
const attached = new WeakSet();

/** Turn-signal table cap: enough live sessions, FIFO eviction. */
const TURN_SIGNAL_MAX = 512;

/**
 * Attach the bystander to one LLM service context.
 *
 * @param {any} lctx - the plugin context the `ctx.inject(["llm"], …)`
 *   callback receives (must expose cordis `on`).
 * @param {{record: (input: object) => boolean}} ledger - the aux ledger
 *   (src/host/aux-ledger.js).
 * @returns {(() => void)|null} a disposer, or null when registration is not
 *   possible (feature probe failed / already attached).
 */
export function attachAuxObserver(lctx, ledger) {
  if (lctx === null || lctx === undefined || typeof lctx.on !== "function" || typeof ledger?.record !== "function") return null;
  if (attached.has(lctx)) return null;
  attached.add(lctx);

  /** sessionId → the live turn's AbortSignal, refreshed by every
   * `agent/request` (global waterfall, like dsh-timeline's admission map). */
  const turnSignals = new Map();

  const onAgentRequest = ({ agent, signal }, next) => {
    try {
      const sid = agent?.session?.id;
      if (typeof sid === "string" && sid !== "" && signal !== undefined && signal !== null) {
        if (turnSignals.size >= TURN_SIGNAL_MAX) {
          turnSignals.delete(turnSignals.keys().next().value);
        }
        turnSignals.set(sid, signal);
      }
    } catch {
      // Tracking is best-effort; a failure must not break the agent's request.
    }
    return next();
  };

  const onLlmStream = (options, next) => {
    // The inner stream is produced first: a dispatch failure must behave
    // exactly as it would without this listener.
    const inner = next();
    try {
      if (options === null || typeof options !== "object") return inner;
      const purpose = typeof options.purpose === "string" && options.purpose !== "" ? options.purpose : undefined;
      if (purpose === "compaction" || purpose === "session-title") return inner;
      const sid = typeof options.sessionId === "string" && options.sessionId !== "" ? options.sessionId : undefined;
      const signal = options.signal;
      if (purpose === undefined && sid !== undefined) {
        if (signal !== undefined && signal !== null
          && (turnSignals.get(sid) === signal || Object.isFrozen(options))) {
          return inner;
        }
      }
      let captured = null;
      async function* passthrough() {
        try {
          for await (const chunk of inner) {
            // Keep only the LAST usage chunk (one per stream, before finish).
            if (chunk !== null && typeof chunk === "object" && chunk.type === "usage"
              && chunk.usage !== null && typeof chunk.usage === "object") {
              captured = chunk.usage;
            }
            yield chunk;
          }
        } finally {
          // A usage chunk received before a downstream error/cancel was still
          // consumed — record it when present, never invent one.
          if (captured !== null) {
            try {
              ledger.record({
                at: Date.now(),
                provider: options.provider,
                model: options.model,
                usage: captured,
                purpose,
                sessionId: sid,
              });
            } catch {
              // Bookkeeping must never affect the model call.
            }
          }
        }
      }
      return passthrough();
    } catch {
      // Any observer-side failure falls back to the untouched inner stream.
      return inner;
    }
  };

  const offRequest = lctx.on("agent/request", onAgentRequest, { global: true });
  const offStream = lctx.on("llm/stream", onLlmStream, { global: true });
  return () => {
    attached.delete(lctx);
    turnSignals.clear();
    try { offRequest?.(); } catch { /* detach is best-effort */ }
    try { offStream?.(); } catch { /* detach is best-effort */ }
  };
}
