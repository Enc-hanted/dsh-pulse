# Compatibility notes

[简体中文](../COMPATIBILITY.md) · **English**

dsh-pulse does not ship separate builds per dsh version: host capabilities are probed at runtime, and a missing seat degrades only itself.

- [Support matrix](#support-matrix)
- [Version gate and test notes](#version-gate-and-test-notes)
- [Runtime degradation](#runtime-degradation)
- [Guardrails](#guardrails)
- [Terminal face (dsh-tui)](#terminal-face-dsh-tui)
- [Historical generation notes](#historical-generation-notes)

## Support matrix

| Component | Supported | Notes |
| --- | --- | --- |
| dsh host | no version gate | no `engines.dsh` declaration and no version range on the DSH seam peers; see the test notes below; versions not listed are not guaranteed |
| Node.js | `>=22.19` | |
| Web frontend | full panel + session overlay | the client side declares `platform: "web"` |
| dsh-tui (optional) | `>=0.13.0 <0.17`, verified on 0.16.1 | a separate third-party terminal frontend, installed on its own |
| Session data from | Web / dsh-tui / headless / ACP | usage counting is frontend-agnostic |

The stats payload is mutually readable across projection schemas 2–4, so a host and a browser bundle from mismatched versions keep working through the short window after an upgrade.

Seam packages (`@deepseek-ai/dsh-credentials`, `@deepseek-ai/dsh-storage-domain`) are **peer dependencies**, never direct dependencies: the host resolves linked-root modules by intercepting the peer list, so a private copy inside the plugin would silently shadow the host's own seam (the 0.1.7-inside-a-0.2.1-host skew). The startup log prints `dsh-pulse <version> on seams dsh-credentials <version> / dsh-storage-domain <version>` so a version skew is visible without dissecting `node_modules`.

## Version gate and test notes

dsh-pulse no longer sets a dsh host version gate: `package.json` declares no `engines.dsh`, and the two DSH seam peers (`@deepseek-ai/dsh-credentials`, `@deepseek-ai/dsh-storage-domain`) carry the range `"*"`. Both places matter: DSH decides by `engines.dsh` alone when it is present and only evaluates every `@deepseek-ai/dsh*` peer range when it is absent. Both used to say `>=0.2.0-rc.2 <0.4`, so deleting only `engines.dsh` would still leave the peer ranges rejecting 0.4.0-alpha.1 with `incompatible-version`. Compatibility is now documented by the measurements below rather than enforced by a semver declaration.

### Test record

Latest test: **2026-12-24**, Windows, Node.js **v24.14.1**, DSH **0.4.0-alpha.1** (`@deepseek-ai/dsh` and the shipped Web packages at the same version), `web` profile, source directory mounted through `link:`.

- **Loading**: after removing the gate and recomposing, `dsh-pulse@0.7.0` no longer reports `incompatible-version`; the bundle lists its `pulse` and `pulse-tui` rows, `include:pulse` is `enabled: true` with `fiberPhase: active`, and `include:pulse-tui` stays disabled in the web profile by design. After activation of the main instance, the modification times of `pulse_balance.json` and `pulse_quota.json` refreshed as well.
- **Client registration**: the live slot tree of the connected 0.4.0-alpha.1 Web page shows `sidebar.footer.action` (`pulse`), `shell.overlay` (`pulse`), `settings.section` (`pulse`) and `conversation.view` (`pulse-usage`) all with `active: true`.
- **Host endpoints**: a separate, fresh, isolated DSH 0.4.0-alpha.1 home (minimal Web composition: `dsh-base` + `dsh-web-app` + `dsh-pulse`, empty session store) was started, signed in through its launch token, and answered: `GET /pulse/stats` → 200 (`schema: 4`, 30-day zero baseline); `GET /pulse/settings` → 200; `GET /pulse/pricing-card` → 200 (`ok: true`); `GET /pulse/balance` → 200 (`configured: false` with no key configured); `GET /pulse/quota` → 200 (empty `providers`); `GET /pulse/session?id=does-not-exist` → 404 JSON error.
- **Optional tool package**: with `packages/dsh-pulse-usage-query` additionally installed in the same isolated instance, `usage_query` was registered in the 0.4.0-alpha.1 tool registry (`getRegistration("usage_query")` resolved, with its parameter schema, output schema, `render` and `execute`); a direct `{ window: "today" }` call returned the zero baseline (all four token counts 0, `costCny: null`, `hint: "full dashboard: /pulse"`). This is the separately versioned opt-in package, not part of the default bundle.
- **Automated tests**: `npm test` passes after the change (14 suites). The host contract tests run against the `0.3.0-rc.2` seams pinned in the dev tree; the runtime checks above cover the real 0.4 host.
- **Upgrade guides**: the entries relevant to the surfaces this plugin uses were checked from `v0.3.0-rc.2` through `v0.4.0-alpha.1` (settings, projection cache and session reads, workspace archive fields, `auxiliary-model` / Timeline events, Cordis associated service keys). The seams the plugin uses still exist on 0.4.0-alpha.1: `archivedSessionIds` is still on the workspace snapshot, and the Cordis `.` associated keys are still accepted by the runtime.

### Not tested

- **dsh-tui terminal face**: this run covered only the Web face; the `pulse-tui` row is disabled in the `web` profile by design, and 0.4.0-alpha.1 was not exercised inside a dsh-tui kernel. Its optional peer range remains `>=0.13.0 <0.17`.
- **Other DSH versions**: earlier validation of 0.2.x / 0.3.x is still recorded in the history below and in the dev tree. Removing the gate is not a claim that every version was tested; other versions may work or may hit an undiscovered seam change.
- **Full regression on real session data**: the isolated instance used an empty session store, so it verified loading, seam shape and the endpoint zero baseline. The main instance activated with existing history and completed its slot registrations, but this run did not click through every page or reconcile real bills or usage figures.
- **Platforms other than Windows** were not tested this time.

## Runtime auxiliary metering (the `llm/stream` bystander)

When the host's `llm` service is present, dsh-pulse observes the global `llm/stream` waterfall: it reads only the last `usage` chunk of each stream and stores only numbers and identifiers (finish time, provider/model, the four token buckets, a truncated purpose, optional sessionId), aggregated by session / day / hour / model in its own `pulse_aux` storage domain. It stores no prompts, replies or tool content, never edits requests, never rewrites or delays returned chunks, and a failure in observation or persistence never affects a model call. The ledger is memory-first with debounced writes and flushes on fiber disposal; retention covers the widest stats window and caps the number of buckets.

- **Only calls without an exact log bill are added**: main-loop requests (recognised by the live turn signal from `agent/request`, or the frozen loop-built request — not the copy-local WeakSet marker) and calls with purpose `compaction` or `session-title` are excluded. Calls with purpose `timeline-report`, an unknown purpose, or no purpose that are not the main loop are captured. Official title generation and the official `web_search` estimate path stay unchanged; server-side search uses raw `fetch`, not `ctx.llm`.
- **Attribution**: a call is assigned to a session only when its caller put `sessionId` in `options`; otherwise it enters the global “Unattributed aux calls” bucket and is never guessed into a session. Unattributed entries contribute to day/window totals, models and cost at their real model rates; they do not appear in the hourly trend (kept only at full-day granularity), and a `root`-scoped family `/pulse/stats` payload never carries them.
- **Limits**: only calls through `ctx.llm` while the bystander is active are observed; history is not backfilled, and raw HTTP/fetch calls that bypass DSH's LLM service are invisible. Without an `llm` service, or on older hosts without the `llm/stream` waterfall, the bystander is disabled and the log-only numbers remain. A frozen unknown request with a `sessionId`, no purpose, and a signal is conservatively excluded (undercounted rather than double-counted). A third-party auxiliary call without `sessionId` reaches the global real-model totals but cannot be attributed to a session or task. Statistics and cost still come from the session-log projection plus this single bystander ledger — there is no second metering system.

## Runtime degradation

On hosts that lack a service, the corresponding surface steps down instead of failing:

- **Store engine** (`dsh-client-store`): loaded by feature detection and try/catch; without it the live sidebar sync, the settings-page seat and the store-backed dashboard are retired, while the ordinary dashboard keeps working.
- **Settings generations**: the plugin probes by structure: a classic `SettingsProvider` (any `register` with arity ≥ 2, including the first-generation `register/describe/update` shape) or the 0.1.7+ `SettingsForms` edition. Classic hosts write an independent namespace; 0.1.7+ hosts address the plugin entry and carry a version guard (stale writes return HTTP 409).
- **Projection cache generations**: since 0.1.7 the plugin registers one projection shape and reads the consumer ladder itself. On 0.2.x hosts it uses `sessionProjectionCache.cachedSnapshot(meta, keys)` for the zero-I/O row and `coldSnapshot(meta, inheritedEventCount, events)` while rebuilding; on 0.3+ hosts the cache exposes identity-checked checkpoint rows only, so the plugin uses `sessionProjections.getProjectionsFromCache(header, keys)` and falls back to `ctx.sessionData.open(id, { mode: "read" })` + `getProjections(data)` when no row is usable. A shape that matches neither generation fails a startup assertion and turns `/pulse/stats` into a 503 instead of silently serving an empty dashboard. Events below `inheritedEventCount` are the prefix a forked session copied from its parent; the fold skips them and the usage stays with the parent (`session/title` is the one exception, as a display name), on the session timeline and in the TUI as well. A subagent's own `subagent/descriptor` sits one event above the cut in every stored log, so a forked subagent names itself by that label and never by the parent title it inherited.
- **Data-card storage**: an imported or pulled override card lives in the host's `storageDomain`: an unreadable or invalid stored card falls back to the bundled card with one boot-log line, and `/pulse/stats` keeps answering; without a storage facility the override applies for the session only. Pull sources must be http(s), with http accepted on loopback only.
- **Plugin-manager and settings seats**: each factory registration and each shell seat is rejected independently; a host refusing one unknown slot never breaks the others.
- **Client seats**: extensions are registered per seat with a warn-once fallback; a crashing third-party dashboard panel removes only itself.

## Guardrails

Two assertions turn a seam change into an explicit failure instead of an empty dashboard:

- **Guardrail B**: the startup shape assertion. On 0.2.x hosts `coldSnapshot` arity must be ≥ 3 and `cachedSnapshot` arity 2; on 0.3+ hosts `sessionProjections.getProjectionsFromCache` and `sessionData.open` must both exist. Otherwise the plugin logs the mismatch and `/pulse/stats` returns 503 (the UI shows a failure state rather than a silently empty panel).
- **Guardrail C**: a test against the *real* seam prototypes, branched by the generation the dev tree installs: the 0.2 shapes (`coldSnapshot`/`cachedSnapshot` arities) or the 0.3 shapes (`checkpointRowsFor`/`checkpointRowsForHeader`, plus the projection registry's `getProjections`/`getProjectionsFromCache`). The dev tree pins the whole `0.3.0-rc.2` seam family exactly — from 0.3 the registry no longer ships as a peer of the cache package and is pinned as its own devDependency — so the stub used by the host test cannot silently drift from the installed seam package.

## Terminal face (dsh-tui)

The same package mounts as terminal face `dsh-pulse/tui` inside [dsh-tui](https://github.com/ccch1mneyyy/dsh-TUI), sharing the fold, pricing and configuration data with the web face. dsh-tui is installed separately; skip this section if you don't use it.

**Six commands** (the input box's `/` menu):

| command | what it opens |
| --- | --- |
| `/pulse` | toggles the mini card (same as alt+p) |
| `/pulse-day` | today's day view: breadcrumb + summary + hourly gantt + session ledger (`s` switches the sort) |
| `/pulse-month` | this month's calendar heat + weekly trend + model breakdown |
| `/pulse-year` | the last year as a 53-week heatmap |
| `/pulse-cost` | today's cost view (`t` toggles cost/token inside the scene) |
| `/pulse-sessions` | the session switcher (type-to-filter + two-step confirm) |

**Mini card**: a 3-row-capped card above the input box (pointer-only, never takes the keyboard). The today row splits ● current session / ○ the rest (today's slice, never lifetime totals), the month row carries a log-scaled sparkline, and the unpriced share becomes a ⚠ row; click the card body to enter the full view, `×` collapses it. **Esc** unwinds the full scene level by level (day → month → year), and the top-level Esc returns to chat; `?` help, `e` CSV export, `r` force refresh.

**Degradations**: when host seams are absent it steps down level by level: a refused admission makes `/pulse` open the full day view directly via the C-070 `commands.register` fallback; an absent scene service renders a red failure line in the panel and exits quietly. One `falling back to direct commands.register (C-070, unattributed)` line in the boot log is expected behavior, not a fault. Since host 0.2.0 no longer exposes session activity timestamps, a persisted session appended by another process is not refolded automatically; press `r` in the scene to refresh manually.

**Diagnostics**: the host command `/plugins check <dsh-pulse path>` statically validates the package (it should report `compatible`); the environment variable `PULSE_TUI_DEBUG=1` makes the plugin emit one stderr diagnostic line (seam visibility) at plugin load.

## Historical generation notes

**Historical versions**: v0.6.0 through the published v0.7.0 declared the dsh host range `>=0.2.0-rc.2 <0.4` (Node ≥ 22.19); the current working tree has removed that gate — see [Version gate and test notes](#version-gate-and-test-notes). The 0.1.x line is retired. v0.4.4 and earlier were verified on 0.1.5-rc.3 with plain classic registration; the v0.4.5 generation heuristic mis-routed the 0.1.5–0.1.6 classic line, and v0.6.0 replaced it with structural probing. The essentials:

- **Projection and cache**: since 0.1.2-rc the plugin walks the consumer ladder itself. On 0.2.x hosts, unseeded sessions use the zero-I/O `cachedSnapshot` row (explicit cut before 0.1.7, header identity after), otherwise `readSession` + synchronous `coldSnapshot`; on 0.3+ hosts it uses `sessionProjections.getProjectionsFromCache` and falls back to `sessionData.open(id, { mode: "read" })` + `getProjections(data)`, since the cache's value facades were removed.
- **Settings**: both generations are probed by structure — a classic `SettingsProvider` (`register` arity ≥ 2) writes an independent namespace; 0.1.7+ hosts address the entry id with a version guard (stale writes 409). The host settings page consumes the plugin's schemastery `Config` directly, so field-level validation belongs to the host; the plugin's own floating settings page validates drafts by hand, deliberately.
- **Client**: the 0.1.7 icon rename is bridged; the dashboard factory registers only where `slots.registerFactory` exists; without the store engine the live sync retires while the ordinary dashboard keeps working.
- The legacy package-root `dsh-plugin.json` was removed in v0.6.1; it was never consumed by a supported mounting path; the C-070 fallback is the expected path.
