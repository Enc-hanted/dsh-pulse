<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="dsh-pulse" width="220">
  </picture>
</p>

# dsh-pulse

A usage and cost observatory for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sessions. It folds every session (live or persisted, from any frontend) into token trends, prices them at the official DeepSeek rates, and puts the platform balance and subscription quotas next to the estimate. Pure UI by default: no model-visible tools and no tokens spent by the plugin; apart from the outbound requests listed under "Privacy and data" (official balance, subscription quotas, the manual update check, the manual data-card pull), the plugin makes no network requests.

[简体中文](./README.md) · **English** · [Documentation](./docs/en/) · [Changelog](./CHANGELOG.md)

> Screenshots follow GitHub's light/dark theme automatically. You can also expand the complete light-theme set below.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/shots/canvas-wide.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/shots/canvas-wide-light.png">
  <img alt="Usage observatory: cost estimate, official balance, subscription quotas, usage trend and cache-hit rate" src="assets/shots/canvas-wide-light.png">
</picture>

## What you get

- **Usage trends**: hourly / daily / 90-day and 1-year heatmaps for any window up to 30 days; click through a day into per-model and input/cache/output splits, with model share and project ranking beside the trend.
- **Cost estimate with a reality check**: official peak/off-peak rates, per-model and per-provider pricing, unpriced usage called out instead of folded into the total; expand the card for the monthly budget and a daily reconciliation table between local estimate and official spend.
- **Balance and subscriptions**: the DeepSeek platform balance beside the estimate, plus monthly coding plans (GLM Coding Plan, Kimi For Coding, MiniMax Coding Plan, OpenCode Go) with 5-hour / weekly windows, reset times, burn-rate forecast and per-project burn.
- **Session detail**: sessions grouped by project with subagent subtotals; a subagent is named by its own task label, sits right after the parent that spawned it, and a parent row carries its subagent total. Place up to three breaks on a session's cumulative-consumption curve to read each segment's tokens and cost.
- **Per-session Usage tab**: each conversation's Usage view keeps time bars, the cumulative curve and turn details in one persistent workbench. Click a turn or zoom with a continuous wheel gesture into the in-place Step distribution, then keep scrolling into a step's request ledger. Breaks can be placed by click or dragged from the grab-hand control; the default scope covers this session and all of its subagents, with drill-down through sessions, turns and steps without scrolling or shifting the page. **Current session only** is a default-off filter switch, shown only when the session actually has subagents. When several turns overlap at the same instant, a click no longer picks one blindly: it zooms with the same pointer-anchored steps as the wheel until the lanes separate naturally, and a click on a specific lane enters that turn; when lanes cannot be formed reliably, a clickable candidate list opens. Once lanes are present, the wheel only zooms and never jumps into a Step by itself. The break control is a solid grab-hand icon with the short label “Break”: pressing it shrinks and sinks the button slightly with a soft primary tint and inner stroke, dragging keeps it pressed with a `grabbing` cursor, and the plot shows a faint primary drop highlight while a drop is possible (only the colour changes under reduced motion). A drop lightly snaps to a visible turn boundary within about 8 screen pixels (preferring the pointer's lane); drag, click and hover share the same guide, which turns solid and is tagged “Snap” when snapped; near-duplicates are refused with a short notice instead of being added silently. **View usage** from an observatory session row opens the Usage tab for that visit only and does not change the session's long-term remembered tab; refreshing the same browser tab keeps the Usage page.
- **Continuous, flicker-free switching**: overview and Step share one absolute frame; titles, KPIs and details crossfade by group, clicks show a source-to-stage cue, and wheel zoom/handoffs keep a continuous viewport. Session, family and child snapshots are reused in page memory: reopening an unchanged conversation makes no extra read, while new activity keeps the previous view on screen and refreshes in the background. With the default family scope, the stage keeps one skeleton from the first frame — muted placeholder columns, date/tick placeholders, plus grid, baseline and turn-band placeholders, with a bottom-left-to-top-right placeholder line inside — and no longer draws a root preview curve first; root data may fill KPIs and summaries early. Only when the family summary and every subagent detail are ready do the bars and bands become real, and that same line on the same canvas bends continuously (about half a second) into the real family polyline, with no unmount, no repainting, and no root-only or partial family curve presented as complete. Returning to a session previously viewed under the same conversation activity shows the last complete family snapshot unchanged while it revalidates in the background; a refresh or newly appearing descendants that are still pending keep the old snapshot on screen instead of replacing it with a skeleton. Only new activity or a missing snapshot triggers a load.
- **A shared loading language**: first loads use static skeletons shaped like the real layout, small value slots use fixed-width inline placeholders, and background refreshes keep existing content with a quiet cue; errors and empty states appear immediately and never use skeletons. The loading presentation appears after about 150ms and stays for at least about 250ms, so fast reads never flash. The Usage tab's first-load KPIs, detail cards and analysis area use the real components' loading modes — ring, type bar, peak bar, treemap and segment-table structure are the same as after load, not a second approximate mock-up. Today's usage in the quick display and the observatory's initial/refresh states share the same primitives, copy rules and motion policy.
- **Auxiliary usage is metered from real calls too**: the host observes auxiliary calls made through DSH's `ctx.llm` LLM service, reads the provider-reported usage returned by the model, and records it in dsh-pulse's own local ledger by session/model/time. Timeline reports and similar calls that previously had counts only now carry exact tokens and cost, and third-party plugins do not need to emit events for dsh-pulse or read its documentation. The bystander stores numbers only — no prompts or replies — never changes calls or returned streams, and never blocks model calls. The main loop and compaction still use the exact session-log bills; title generation and official web search remain estimates, and history is not backfilled. Calls without an owning session appear only in the observatory's global totals as one restrained **Unattributed aux calls** line at real model rates; they are never guessed into a session. See [Compatibility](docs/en/COMPATIBILITY.md).
- **Usage leads**: strictly observational, numbers and identifiers only, with no advice. A burn-rate lead means a day's total burn is at least 3× the preceding 7 days' P95 and at least 20,000 tokens; a repeated-call lead means one session's day burn is at least 4× its median active day while one tool is called at least 25 times.
- **Fits the workflow**: a compact overlay from the `/` menu scoped to the current session, shared project/model filters, four themes, CSV export, and a draggable panel width.
- **Persistent quick display and quick-display float**: the sidebar footer stays visible with the chosen source's utilization, window name and today's tokens (or switch to the classic icon + label + balance style). Hover or keyboard focus opens the quick-display float with per-window usage, reset countdowns and today's input/output; clicking the quick display opens the full observatory. Source and style are configurable in Settings.

Per-session Usage page: the overview workbench and the in-place Step distribution after clicking a turn.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/shots/usage-overview.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/shots/usage-overview-light.png">
  <img alt="Per-session Usage page: KPIs, time bars, cumulative curve and turn treemap" src="assets/shots/usage-overview-light.png">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/shots/usage-step.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/shots/usage-step-light.png">
  <img alt="Per-session Usage page: Step distribution and turn details" src="assets/shots/usage-step-light.png">
</picture>

Expanded subscription quotas, and the cost-estimate expansion with monthly budget and daily reconciliation:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/shots/quota-expanded.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/shots/quota-expanded-light.png">
  <img alt="Usage observatory: subscription quota expansion with reset countdowns" src="assets/shots/quota-expanded-light.png">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/shots/canvas-recon.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/shots/canvas-recon-light.png">
  <img alt="Usage observatory: cost-estimate expansion and daily reconciliation table" src="assets/shots/canvas-recon-light.png">
</picture>

Persistent quick display (data style) and the quick-display float on hover/focus:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/shots/foot-persistent.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/shots/foot-persistent-light.png">
  <img alt="Sidebar footer quick display: source, current-week utilization and today's tokens" src="assets/shots/foot-persistent-light.png">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/shots/foot-float.png">
  <source media="(prefers-color-scheme: light)" srcset="assets/shots/foot-float-light.png">
  <img alt="Quick-display float: per-window usage, reset countdowns and today's input/output" src="assets/shots/foot-float-light.png">
</picture>

<details>
<summary><strong>Light-theme screenshots</strong> (click to expand the full set)</summary>

![Light usage observatory: cost estimate, official balance, subscription quotas, usage trend and cache-hit rate](assets/shots/canvas-wide-light.png)

Per-session Usage page: overview and Step distribution.

![Light per-session Usage page: KPIs, time bars, cumulative curve and turn treemap](assets/shots/usage-overview-light.png)
![Light per-session Usage page: Step distribution and turn details](assets/shots/usage-step-light.png)

Subscription quota expansion and cost estimate / reconciliation.

![Light usage observatory: subscription quota expansion with reset countdowns](assets/shots/quota-expanded-light.png)
![Light usage observatory: cost-estimate expansion and daily reconciliation table](assets/shots/canvas-recon-light.png)

Persistent quick display and quick-display float.

![Light sidebar footer quick display: source, current-week utilization and today's tokens](assets/shots/foot-persistent-light.png)
![Light quick-display float: per-window usage, reset countdowns and today's input/output](assets/shots/foot-float-light.png)

</details>

## Install

```bash
dsh plugin --profile web add -w dsh-pulse
```

Restart `dsh web` — the host side registers at plugin load — then open **Settings → Usage Pulse**. Ways in include the Usage tab at the top of a conversation, the persistent quick-display button at the sidebar's foot, the settings page, and the **pulse** row in any conversation's `/` menu, which opens an overlay scoped to that session's workspace. The dashboard and overlay share `GET /pulse/stats`; the per-session Usage tab reads that session's `/pulse/session` and by default reads the family statistics for the current session and all of its real descendants (`/pulse/stats?root=…`) without folding the whole corpus. When the session has subagents, a **Current session only** filter switch stops reading and prefetching subagent details. With the default family scope, the main stage keeps one complete chart skeleton with a diagonal placeholder curve until the family summary and every subagent detail are ready (KPIs and summaries may preview the current session first); it no longer draws a root preview curve first. Once complete, the same chart turns those placeholders into real bars and turn bands and bends that same line into the real family polyline, instead of presenting a root-only or partial curve as the complete family. Returning to a session viewed under the same conversation activity shows the last complete family snapshot immediately while it revalidates in the background. Hover or focus the sidebar quick display to open its float; click it to open the full observatory. The panel's left edge drags to resize.

```bash
# update / remove
dsh plugin --profile web add -w dsh-pulse@latest
dsh plugin --profile web remove -w dsh-pulse
```

Other sources install the same way — re-run `add` with the tarball, git URL or `link:` checkout you want:

```bash
dsh plugin --profile web add -w /abs/path/to/dsh-pulse-<version>.tgz
dsh plugin --profile web add -w link:/abs/path/to/dsh-pulse
```

If a `DEEPSEEK_API_KEY` is already configured, the balance and reconciliation lines appear automatically.

## Privacy and data

- **The source of truth is dsh's own session logs.** There is no plugin-private usage history: every number is folded at request time. Uninstall, reinstall, even delete the projection cache — the full history comes back.
- **Page-memory caches are not persisted.** Session, family and child response snapshots live only in the current page process so an unchanged conversation can reopen instantly; new activity refreshes them in the background. They write no extra storage.
- **Three plugin-owned snapshot files**, all optional and all deletable: balance snapshots (amounts only, rolling 30 days), quota snapshots (one percentage per window, rolling 30 days), and the data-card snapshot (the imported/pulled data card; deleting it falls back to the bundled card). The first two only feed the reconciliation line and the burn forecast.
- **Credentials never persist.** The API key stays in the host process and appears in exactly one outbound `Authorization` header per request.
- **Exactly four kinds of outbound requests**: official balance, subscription quota, the manual update check on the About panel (bottom of the plugin's Settings tab), and the manual **pull** on the data-card panel (the default source is the repo's data card over jsDelivr, configurable via `pricingCardSource`). Balance and quota poll every 60 seconds only while their surface is visible; the update check and the pull are button-triggered only. There is no telemetry.
- **Zero model-visible surface by default.** The main package registers no tools. The optional companion package `dsh-pulse-usage-query` adds one read-only tool and is [not mounted unless you mount it yourself](https://github.com/Enc-hanted/dsh-pulse/blob/main/packages/dsh-pulse-usage-query/README.md). Once mounted, the tool is visible to every agent in the profile; after a model calls it, the compact JSON it returns (aggregate numbers plus short identifiers — day/model/project labels, not conversation text, tool arguments or full cwd paths) becomes that session's tool result and enters the model context, is sent to the current model provider with the session's subsequent normal model requests, and is usually persisted with the session log (host-dependent). The plugin code itself makes no network requests.

Full storage table: [Configuration → Data & storage](./docs/en/CONFIGURATION.md#data--storage).

## Configuration

Day-to-day settings live in **Settings → Usage Pulse**: pricing and cost, display and theme, plan comparison, and the manual update check. The monthly budget is a card on the dashboard itself. Per-profile overrides go in `cordis.patch.yml`:

```yaml
- insert:
    - id: pulse
      name: 'dsh-pulse'
      config:
        defaultDays: 30
        topProjects: 8
        costEnabled: true
        usdToCny: 6.8
        monthlyProviders: []
```

Rates are CNY per million tokens and default to the official price page; peak windows are Beijing-time weekdays 09:00–12:00 and 14:00–18:00, every other slot is half price. The [configuration reference](./docs/en/CONFIGURATION.md) covers the full option table, custom peak hours, per-provider pricing, monthly-paid providers and the aux-call estimate.

## Compatibility

- **No dsh version gate**: no `engines.dsh` declaration and no version range on the DSH seam peers. Latest test: **DSH 0.4.0-alpha.1** (Web, Windows, Node.js 24.14.1, 2026-12-24); 0.2.x / 0.3.x are earlier verified generations. Scope and open gaps: [Version gate and test notes](./docs/en/COMPATIBILITY.md#version-gate-and-test-notes). Node ≥ 22.19. Seam packages are peers, so the plugin always runs against the host's own copies.
- **Web frontend**: the full observatory, the per-session Usage tab and the session overlay.
- **Terminal face (optional)**: mounts inside [dsh-tui](https://github.com/ccch1mneyyy/dsh-TUI) ≥ 0.13.0 (verified on 0.16.1) and serves `/pulse`, `/pulse-day`, `/pulse-month`, `/pulse-year`, `/pulse-cost`, `/pulse-sessions`. The mini card sits above the input box; `Esc` unwinds the scene level by level.
- **Usage is frontend-agnostic**: sessions run from Web, dsh-tui, headless or ACP are all counted.

Degradations, diagnostics and the 0.1.x generation history: [Compatibility notes](./docs/en/COMPATIBILITY.md).

## FAQ

- **No data in the panel?** A fresh install has no history to fold yet — run a session; also make sure the plugin is installed in the active profile and `dsh web` was restarted.
- **No balance block?** The host needs a DeepSeek API key (`DEEPSEEK_API_KEY` or a client sign-in); without one the block hides itself.
- **Estimate and official spend differ?** The official number is that key's total spend — other tools sharing the key count too; helper calls are estimates that self-calibrate, and a persistent drift raises an alert.
- **Subscription percentages look low?** Plans report percentages only; the total is back-solved from this machine's traffic, so a shared key reads low. Read it as a trend.
- **A save returned 409?** It raced another window's save; the editor has already refreshed — just retry.
- **`/pulse` missing in dsh-tui?** Check the plugin is installed in the `dsh-tui` profile too and restart it; one `C-070 … unattributed` line in the boot log is expected.

## Development

```bash
npm ci
npm test          # 14 suites: host, aggregate, reconcile, view, card, quota adapters, package shape, client smoke, TUI, golden, style, manifest, layering, client stores
npm run typecheck
npm run build     # rebuild lib/client.js from src/
```

Build setup, test map, extension slots for plugin authors and the release checklist: [Development](./docs/en/DEVELOPMENT.md).

Special thanks to the [Linux Do](https://linux.do/) community.

MIT — see [LICENSE](./LICENSE).

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
