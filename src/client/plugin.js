import { useState, useEffect, jsx, jsxs } from "./react.js";
import { NS, en, zh } from "./locale.js";
import { loadPanels, loadTheme, openOverlay, savePanels, setOverlayOpen, setTheme, subscribePanels, subscribeTheme } from "./stores/preferences.js";
import { markSessionsInjectFired, markSessionsReady, setArchivedSessionIds, setSessionsSource } from "./stores/sessions-bridge.js";
import { PulseDashboard } from "./dashboard.js";
import { PricingPage } from "./settings.js";
import { PulseCommandCard, PulseFooterAction, PulseOverlay, PulseSection } from "./slots.js";
import { PulseUsageJump, setUsageNavigator } from "./session-open.js";
import { PulseUsageView } from "./usage-view.js";
import { defineStore, Switch, Tag, primitives } from "./adapter.js";
import { installCss } from "./css.js";
		//#region plugin
		/** General-settings row: the sidebar-balance indicator as a first-class
		 *  preference. Reads through the store seat's `useStore`; the switch
		 *  writes via the injected `setFootBalance`, which lands in
		 *  `savePanels` and rides the panels bus back into the store. */
		export function FootBalanceRow({ t, setFootBalance, useStore }) {
			const enabled = useStore ? useStore((s) => s.enabled) : true;
			const change = (next) => setFootBalance(next === true);
			return jsxs("div", { className: "dp_cfgRow", children: [
				jsxs("div", { className: "dp_setRowText", children: [
					jsx("div", { className: "dp_setRowTitle", children: t("generalFootBalance") }),
					jsx("div", { className: "dp_setRowDesc", children: t("generalFootBalanceDesc") }),
				] }),
				jsx(Switch, { checked: enabled, label: t("generalFootBalance"), onChange: change }),
			] });
		}

		/** Plugins-page row configuration (`dsh-pulse#pulse`). The manager
		 *  renders the entry twice: `view: "summary"` — a one-line description
		 *  in the rows list — and `view: "page"` — the full pricing editor on
		 *  the row's detail page, wrapped in the observatory theme scope. */
		export function PulseRowConfig({ t, view }) {
			const [theme, setTheme] = useState(loadTheme);
			useEffect(() => subscribeTheme(setTheme), []);
			if (view === "summary") return jsx("span", { children: t("rowConfigSummary") });
			return jsxs("div", { className: "dp_page dp_themeScope", "data-dp-theme": theme, children: [
				jsx(PricingPage, { t }),
			] });
		}

		/** Tag beside the bundle detail page's title. */
		const isPulseDetail = (subject) => subject?.kind === "bundle"
			&& (subject.pkg?.name === "dsh-pulse" || String(subject.pkg?.name ?? "").endsWith("/dsh-pulse"));

		export function PulseDetailBadge({ t, subject }) {
			// The host renders these slots on EVERY plugin's detail page and
			// hands over the page's subject — render only on our own page.
			if (!isPulseDetail(subject)) return null;
			return jsx(Tag, { tone: "outline", fallbackClass: "dp_sessBadge", children: t("detailBadge") });
		}

		/** Section under the bundle detail page's own content. */
		export function PulseDetailSection({ t, subject }) {
			if (!isPulseDetail(subject)) return null;
			return jsxs("div", { className: "dp_card", children: [
				jsx("div", { className: "dp_setTitle", children: t("detailSectionTitle") }),
				jsx("div", { className: "dp_setSub", children: t("detailSectionBody") }),
			] });
		}

		/** Required services (cordis fiber inject). */
		export const inject = ["slots", "locale"];

		/**
		 * Register the pulse surfaces: a settings page, the `/pulse` chat card,
		 * a sidebar foot action, and the floating overlay it opens.
		 * @param {object} ctx - client root context.
		 */
		export function apply(ctx) {
			/** The stylesheet is the FIRST effect: every surface below registers
			 *  its slots from this same apply, so by the time any host renders a
			 *  pulse slot the sheet is already in document.head (ESM import
			 *  order guarantees installCss's module strings are evaluated).
			 *  Owned by the plugin context — the cleanup removes the tag, so a
			 *  disabled plugin leaves no style residue; a re-enable (or an HMR
			 *  re-apply) reuses the same `data-plugin-css` id and refreshes rev
			 *  + content in place. */
			ctx.effect(() => {
				const tag = installCss(document);
				return () => tag.remove();
			}, "dsh-pulse: stylesheet");
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-pulse: copy dictionaries");
			const t = ctx.locale.bind(NS);
			/** 会话域注入：「聚焦当前窗口工作区」靠它问宿主「主视图当前保留
			 *  的会话」（retainBy mainView）。ctx.sessions 由 session-controller
			 *  的 client 半区以 Cordis 服务提供，可能晚于本插件加载——apply
			 *  时直读是空，必须走服务等待（同 commandUi 的挂起等待模式）；
			 *  等待期间保留直读兜底，宿主已在上下文上提供时立即可用。老宿主
			 *  没有这个服务就一直是 waiting，聚焦按「没有当前会话」处理。服
			 *  务兑现时顺带 markSessionsReady()，把「还在等服务」的聚焦探测
			 *  推送一次补试——事件替代定时器。 */
			setSessionsSource(() => {
				try { return ctx.sessions ?? null; } catch { return null; }
			});
			try {
				if (typeof ctx.inject === "function") {
					ctx.inject(["sessions"], (scope) => {
						markSessionsInjectFired();
						setSessionsSource(() => {
							try {
								const source = typeof scope.get === "function" ? scope.get("sessions") : scope.sessions;
								return source ?? null;
							} catch { return null; }
						});
						markSessionsReady();
					});
				}
			} catch (error) {
				ctx.logger?.warn?.("dsh-pulse: sessions service wait unavailable", error);
			}
			/** '/' 菜单行：dsh 只为它自己的六个内置命令画图标（那张表写死在宿主
			 *  里，没有面插件接口），而官方客户端命令契约 `ctx.commandUi.register`
			 *  允许插件自带 icon 和随语言求值的 label/description——所以这一行是
			 *  客户端贡献项，也是本插件唯一的菜单入口（同名宿主命令会撞名 fail
			 *  loud，因此不再注册宿主命令）。点选后不再绕远程执行，直接打开插件
			 *  自有的浮层座位：`summary` 面显示本次会话的精简卡片，卡片上的按钮
			 *  原地切到完整观测台。注册走 `ctx.inject(["commandUi"])`：服务未就绪
			 *  时挂起等待（对方可能晚于本插件加载），老宿主上一直没有就静默跳过，
			 *  其余界面不受影响。 */
			let menuFaceRegistered = false;
			const registerMenuFace = (scope) => {
				if (menuFaceRegistered) return;
				const commandUi = typeof scope.get === "function" ? scope.get("commandUi") : scope.commandUi;
				if (commandUi === undefined || typeof commandUi.register !== "function") return;
				menuFaceRegistered = true;
				scope.effect(() => commandUi.register({
					name: "pulse",
					label: () => t("nav"),
					description: () => t("cmdMenuDesc"),
					icon: primitives.IconDataOutline16,
					available: () => true,
					ui: {
						kind: "action",
						run: (session) => {
							const id = typeof session?.sessionId === "string" && session.sessionId !== ""
								? session.sessionId : null;
							openOverlay("summary", id === null ? null : { id });
						},
					},
				}), "dsh-pulse: /pulse menu contribution");
			};
			try {
				if (typeof ctx.inject === "function") ctx.inject(["commandUi"], registerMenuFace);
				else registerMenuFace(ctx);
			} catch (error) {
				ctx.logger?.warn?.("dsh-pulse: /pulse menu contribution unavailable", error);
				registerMenuFace(ctx);
			}
			/** Seat diagnostics: `ctx.slots.inject` on a seat this host never
			 *  declared HANGS (the callback simply never runs), and a refused
			 *  registration used to vanish into a bare catch — a host upgrade
			 *  that dropped a seat name would only ever surface as a missing
			 *  UI block. Each seat now reports once: a delayed probe NOTES at
			 *  debug level when the callback has not run (hanging absence —
			 *  seats whose surfaces open lazily may legitimately trip it, so
			 *  it must not shout on the warn channel), while the catch path
			 *  still warns on a synchronous refusal (the host answered, and
			 *  the answer was no). */
			const SEAT_PROBE_MS = 15000;
			const injectSeat = (name, declare) => {
				let seen = false;
				setTimeout(() => {
					if (!seen) ctx.logger?.debug?.(`dsh-pulse: seat "${name}" not exercised by this host within ${SEAT_PROBE_MS / 1000}s (absent, or its surface was never opened)`);
				}, SEAT_PROBE_MS);
				ctx.slots.inject(name, (...args) => {
					seen = true;
					declare(...args);
				});
			};
			injectSeat("settings.section", () => ctx.slots.register({
				name: "settings.section", id: "pulse", order: 25, label: () => t("nav"), inject: () => ({ t }),
			}, PulseSection));
			injectSeat("conversation.chat.commandview", () => ctx.slots.register({
				name: "conversation.chat.commandview", key: "pulse-usage", inject: () => ({ t }),
			}, PulseCommandCard));
			injectSeat("sidebar.footer.action", () => ctx.slots.register({
				name: "sidebar.footer.action", id: "pulse", order: 5, label: () => t("nav"), inject: () => ({ t }),
			}, PulseFooterAction));
			injectSeat("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay", id: "pulse", order: 10, inject: () => ({ t }),
			}, PulseOverlay));
			/** The dashboard as a reusable Component Factory (0.1.7+ slots):
			 *  unrelated packages mount it with
			 *  `renderFactorySlot("pulse.dashboard", { ... })` and inject extra
			 *  panels into the declared `pulse.dashboard.panel` child slot.
			 *  Occurrences get `t` from the factory locale, so render sites pass
			 *  only their own props (an overlapping `t` would throw); our own
			 *  surfaces route through the factory and fall back to the direct
			 *  render whenever the factory is missing — older hosts, or a host
			 *  whose loader rejected the declaration. */
			/** Reactive stats mirror behind the factory's store seat: injected
			 *  chips/filters/panels read LIVE data through `useStore` (and drive
			 *  the dashboard through `actions`) instead of freezing on a
			 *  render-site snapshot. `PulseDashboard` is the only writer — its
			 *  sync effect lands the freshest cut on every change. */
			const statsStore = defineStore !== null ? defineStore({
				init: () => ({ data: null, view: null, busy: false }),
				actions: { sync: (draft, data, view, busy) => { draft.data = data; draft.view = view; draft.busy = busy; } },
			}) : null;
			/** Reactive mirror of the sidebar-balance preference for the
			 *  General-settings row; `savePanels` (through the panels bus)
			 *  and the row's switch both land here. */
			const footBalanceStore = defineStore !== null ? defineStore({
				init: () => ({ enabled: loadPanels().footBalance !== false }),
				actions: { setEnabled: (draft, enabled) => { draft.enabled = enabled; } },
			}) : null;
			let footBalanceBound = null;
			if (typeof ctx.slots.registerFactory === "function") {
				try {
					ctx.effect(() => ctx.slots.registerFactory({
						name: "pulse.dashboard",
						scope: "root",
						locale: NS,
						store: statsStore ?? undefined,
						children: {
							"pulse.dashboard.chip": { kind: "list", scope: "root" },
							"pulse.dashboard.filter": { kind: "list", scope: "root" },
							"pulse.dashboard.panel": { kind: "list", scope: "root" },
						},
					}, PulseDashboard), "dsh-pulse: dashboard factory");
				} catch {
					// Registration refused (conflicting definition, old core):
					// every surface already falls back to the direct render.
				}
			}
			if (footBalanceStore !== null) {
				/** Apply-world writer, exactly the ui-theme pattern: the
				 *  framework hands the bound actions to `inject` when the row
				 *  mounts; the panels bus keeps them in sync afterwards. */
				ctx.effect(() => subscribePanels((panels) => {
					footBalanceBound?.setEnabled?.(panels.footBalance !== false);
				}), "dsh-pulse: foot-balance store sync");
				ctx.effect(() => injectSeat("settings.general.item", () => ctx.slots.register({
					name: "settings.general.item",
					id: "pulse-foot-balance",
					order: 20,
					store: footBalanceStore,
					locale: NS,
					inject: (actions) => {
						footBalanceBound = actions;
						actions?.setEnabled?.(loadPanels().footBalance !== false);
						return { setFootBalance: (enabled) => {
							savePanels({ ...loadPanels(), footBalance: enabled === true });
						} };
					},
				}, FootBalanceRow)), "dsh-pulse: general foot-balance row");
			}
			/** The pricing editor embedded on the bundle's own Plugins-page row
			 *  (`dsh-pulse#pulse`): the manager renders it with `view: "page"`
			 *  on the row's detail page and `view: "summary"` in the list.
			 *  Plugin-manager and General-settings seats are 0.1.7 slot names;
			 *  an older host that refuses an unknown slot must not take down
			 *  the rest of the registration batch, so each seat refuses alone
			 *  (same contract as the dashboard factory above) — loudly now, so
			 *  a dropped seat name is a log line instead of a missing UI block. */
			const seatAttempt = (name, attempt) => {
				try {
					attempt();
				} catch (error) {
					ctx.logger?.warn?.(`dsh-pulse: seat "${name}" refused by this host`, error);
				}
			};
			seatAttempt("plugins.row.config", () => ctx.effect(() => injectSeat("plugins.row.config", () => ctx.slots.register({
				name: "plugins.row.config", key: "dsh-pulse#pulse", inject: () => ({ t }),
			}, PulseRowConfig)), "dsh-pulse: row config"));
			seatAttempt("plugins.detail.badge", () => ctx.effect(() => injectSeat("plugins.detail.badge", () => ctx.slots.register({
				name: "plugins.detail.badge", id: "pulse", inject: () => ({ t }),
			}, PulseDetailBadge)), "dsh-pulse: detail badge"));
			seatAttempt("plugins.detail.section", () => ctx.effect(() => injectSeat("plugins.detail.section", () => ctx.slots.register({
				name: "plugins.detail.section", id: "pulse", inject: () => ({ t }),
			}, PulseDetailSection)), "dsh-pulse: detail section"));
			/** 已归档会话集合：宿主的 workspaces.list 快照是唯一事实来源。订阅它，
			 *  让观测台的「会话」入口列表能把归档行标出来并停掉用量跳转。 */
			let archivedBound = false;
			const bindArchivedIds = (scope) => {
				if (archivedBound) return;
				const ws = typeof scope.get === "function" ? scope.get("workspaces") : scope.workspaces;
				const list = ws !== null && ws !== undefined ? ws.list : null;
				if (list === null || list === undefined || typeof list.getSnapshot !== "function" || typeof list.subscribe !== "function") return;
				archivedBound = true;
				scope.effect(() => {
					const sync = () => setArchivedSessionIds(list.getSnapshot()?.archivedSessionIds ?? []);
					sync();
					const stop = list.subscribe(sync);
					return () => { if (typeof stop === "function") stop(); setArchivedSessionIds([]); };
				}, "dsh-pulse: archived session ids");
			};
			try { bindArchivedIds(ctx); } catch (error) { ctx.logger?.warn?.("dsh-pulse: archived session ids unavailable", error); }
			try { if (!archivedBound && typeof ctx.inject === "function") ctx.inject(["workspaces"], bindArchivedIds); } catch (error) { ctx.logger?.warn?.("dsh-pulse: archived session ids unavailable", error); }
			/** 「用量」会话视图页签（conversation.view）：与对话 / 轨迹 / 统计
			 *  并列、会话级、全生命周期。它的导航器（观测台会话行 → 该会话
			 *  的用量页签）走可选服务 uiWorkspace.openSession。该服务与
			 *  sessions 一样是 Cordis 服务、可能晚于本插件加载——apply 时
			 *  直读经常是空（P0：会话行点了没反应），必须走 inject 等待，
			 *  服务兑现时绑定导航器并补跑挂起的点击。 */
			const bindUiWorkspace = (scope) => {
				const ws = typeof scope.get === "function" ? scope.get("uiWorkspace") : scope.uiWorkspace;
				if (ws !== undefined && ws !== null && typeof ws.openSession === "function") {
					setUsageNavigator((id) => { setOverlayOpen(false); ws.openSession(id); });
				}
			};
			try { bindUiWorkspace(ctx); } catch { /* direct read unavailable yet */ }
			try {
				if (typeof ctx.inject === "function") {
					ctx.inject(["uiWorkspace"], (scope) => { bindUiWorkspace(scope); });
				}
			} catch (error) {
				ctx.logger?.warn?.("dsh-pulse: uiWorkspace service wait unavailable", error);
			}
			seatAttempt("conversation.view", () => ctx.effect(() => injectSeat("conversation.view", () => ctx.slots.register({
				name: "conversation.view", id: "pulse-usage", order: 50, label: () => t("usageTitle"),
				inject: () => ({ t }),
			}, PulseUsageView)), "dsh-pulse: usage view"));
			/** 观测台会话行点击 → 该会话的「用量」页签：监听器挂在始终
			 *  存在的会话头部 actions 槽里。store 与 conversation.session
			 *  共用同一个 handle（从槽注册表取），所以它的 actions.setView
			 *  改的是真实在用的 zustand 状态；只写 localStorage 对已挂载
			 *  的会话 store 不管用。 */
			seatAttempt("conversation.session.header.actions", () => ctx.effect(() => injectSeat("conversation.session.header.actions", () => {
				const sessionEntry = ctx.slots.entries("conversation.session").find((entry) => entry.store !== undefined);
				if (sessionEntry === undefined) {
					ctx.logger?.warn?.("dsh-pulse: conversation store handle missing for the usage jump listener");
					return;
				}
				return ctx.slots.register({
					name: "conversation.session.header.actions",
					id: "dsh-pulse-usage-jump",
					order: 50,
					store: sessionEntry.store,
				}, PulseUsageJump);
			}), "dsh-pulse: usage jump listener"));
		}
		//#endregion
