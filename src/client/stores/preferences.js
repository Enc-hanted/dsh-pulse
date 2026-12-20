/**
 * stores/preferences.js — every localStorage-backed local preference, all
 * seeded through the ONE bus skeleton (stores/bus.js): panel visibility
 * (panels), theme palette (theme), the floating observatory's dragged card
 * width (width), the overlay seat state (overlay, deliberately not
 * persisted), the footHint one-time memory, the view-memory snapshot
 * (viewSnapshot + session detail + explicit-clear flag), the seen
 * fingerprint (橘点), and the trend/cost stack dimensions.
 *
 * Singleton note: `panelsBus`, `themeBus`, `widthBus` and `overlayBus`
 * are module-level singletons created HERE (seeded from localStorage at
 * module eval) — every consumer imports them from this module so all
 * mounted surfaces share one instance per page.
 */
import { makeBus } from "./bus.js";

		//#region panels store
		/** Per-panel visibility for the observatory surfaces (dashboard panels
		 *  plus the sidebar balance). Local preferences only — nothing here
		 *  touches the host or the persisted pricing rules. */
		export const PANELS_STORAGE = "dsh-pulse:panels";
		export const PANEL_DEFAULTS = {
			chips: true, balance: true, trend: true, cache: true,
			models: true, projects: true, cost: true, budget: true, footBalance: true,
			sessions: true, costTrend: true, quota: true,
			/** 行为偏好（不是面板显隐，但走同一条存取管线）：聚焦当前窗口
			 *  工作区 / 退出后记住上次视图。默认都开。 */
			focusWorkspace: true, rememberView: true,
		};
		export function loadPanels() {
			try {
				const raw = localStorage.getItem(PANELS_STORAGE);
				if (raw !== null) {
					const parsed = JSON.parse(raw);
					if (parsed !== null && typeof parsed === "object") return { ...PANEL_DEFAULTS, ...parsed };
				}
			} catch (error) { /* private mode or quota — fall through to defaults */ }
			return { ...PANEL_DEFAULTS };
		}
		/** The bus seeds from the loaded preferences. Persistence deliberately
		 *  stays hand-written instead of the engine's `persist` opt: attach
		 *  restores the raw stored value wholesale, without the defaults merge
		 *  (and theme's whitelist) that `load*` applies at seed time. */
		export const panelsBus = makeBus(loadPanels());
		export function savePanels(panels) {
			try { localStorage.setItem(PANELS_STORAGE, JSON.stringify(panels)); } catch (error) { /* non-fatal */ }
			panelsBus.set(panels);
		}
		/** Change bus for the panel preferences: the General-settings row (and
		 *  any other surface) flips a toggle once, every mounted consumer sees
		 *  it without a remount. */
		export function subscribePanels(listener) {
			return panelsBus.subscribe(listener);
		}
		/** The quick-display share suggestion's one-time memory: dismissed
		 *  stays dismissed until the share recovers (hysteresis rearms it in
		 *  the view layer). Pure preference, no usage data. */
		export const FOOT_HINT_STORAGE = "dsh-pulse:footHint";
		export function loadFootHint() {
			try {
				const parsed = JSON.parse(localStorage.getItem(FOOT_HINT_STORAGE) ?? "null");
				return parsed !== null && typeof parsed === "object" ? parsed : null;
			} catch { return null; }
		}
		export function saveFootHint(value) {
			try { localStorage.setItem(FOOT_HINT_STORAGE, JSON.stringify(value)); } catch { /* non-fatal */ }
		}
		/** 90% 额度提醒的「知道了」记忆：key = provider|window|resetsAt，窗口
		 *  重置后该 key 自然失效，提醒重新生效。 */
		export const FOOT_ALERT_STORAGE = "dsh-pulse:footAlert";
		export function loadFootAlert() {
			try {
				const parsed = JSON.parse(localStorage.getItem(FOOT_ALERT_STORAGE) ?? "null");
				return parsed !== null && typeof parsed === "object" ? parsed : null;
			} catch { return null; }
		}
		export function saveFootAlert(value) {
			try { localStorage.setItem(FOOT_ALERT_STORAGE, JSON.stringify(value)); } catch { /* non-fatal */ }
		}
		//#endregion

		//#region view memory
		/** 退出保留：观测台窗口状态的连续快照（区间/工作区/模型/页签/展开/
		 *  钻取/滚动位置）。保存走防抖的连续落盘而非卸载时机——页面刷新没
		 *  有卸载机会。语义按产品定义：点右上角 × 是显式关闭，整份清除；
		 *  Esc、点背景、页面刷新都算收起，快照照常保留，重开还原。 */
		export const VIEW_SNAPSHOT_STORAGE = "dsh-pulse:view";
		export function loadViewSnapshot() {
			try {
				const raw = localStorage.getItem(VIEW_SNAPSHOT_STORAGE);
				if (raw === null) return null;
				const parsed = JSON.parse(raw);
				if (parsed !== null && typeof parsed === "object" && parsed.v === 1) return parsed;
			} catch (error) { /* private mode or quota — no memory */ }
			return null;
		}
		export function saveViewSnapshot(snapshot) {
			try {
				/** 合并写：观测台主体与各子组件（会话明细/断点）各自持有自己
				 *  的字段，谁变化谁落盘，互不清对方的节。 */
				const prev = loadViewSnapshot();
				localStorage.setItem(VIEW_SNAPSHOT_STORAGE, JSON.stringify({ ...prev, ...snapshot, v: 1 }));
			} catch (error) { /* non-fatal */ }
		}
		export function clearViewSnapshot() {
			try { localStorage.removeItem(VIEW_SNAPSHOT_STORAGE); } catch (error) { /* non-fatal */ }
		}
		/** 显式清除旗标：点 × / 关「记住上次视图」开关这类「整份清除」置位，
		 *  观测台卸载时的补写看到它就直接放弃——刚清空的快照不许被补写复
		 *  活。读即消费（一次性）。 */
		let explicitClearAt = 0;
		export function markExplicitClose() { explicitClearAt = Date.now(); }
		export function consumeExplicitClose() {
			const seen = explicitClearAt !== 0;
			explicitClearAt = 0;
			return seen;
		}
		/** 会话明细节：打开的会话 + 它的断点（epoch ms，按会话隔离）。读侧
		 *  校验 id 匹配——换会话时旧断点绝不串场。受「记住上次视图」开关
		 *  管辖；点 × 的整份清除天然覆盖本节（同一份存储）。 */
		export function loadSessionDetailSnapshot(id) {
			if (loadPanels().rememberView === false) return null;
			const snapshot = loadViewSnapshot();
			const section = snapshot !== null && typeof snapshot.sessionDetail === "object" && snapshot.sessionDetail !== null ? snapshot.sessionDetail : null;
			if (section === null) return null;
			if (typeof id === "string" && section.id !== id) return null;
			return section;
		}
		export function saveSessionDetailSnapshot(id, breaks) {
			if (loadPanels().rememberView === false) return;
			saveViewSnapshot({ sessionDetail: { id, breaks: Array.isArray(breaks) ? breaks : [] } });
		}
		/** 数据指纹快照：关面板前看到的数据长什么样。独立于「记住上次视
		 *  图」开关——它是变更通知不是视图状态。橘点 = 重开后的自然拉取指
		 *  纹与之不同；点刷新即灭。 */
		export const SEEN_STORAGE = "dsh-pulse:seen";
		export function loadSeen() {
			try { return localStorage.getItem(SEEN_STORAGE); } catch (error) { return null; }
		}
		export function saveSeen(fingerprint) {
			try { localStorage.setItem(SEEN_STORAGE, String(fingerprint ?? "")); } catch (error) { /* non-fatal */ }
		}
		export function clearSeen() {
			try { localStorage.removeItem(SEEN_STORAGE); } catch (error) { /* non-fatal */ }
		}
		//#endregion

		//#region trend stack pref
		/** Usage-trend stack dimension: token types (default) or per-model
		 *  accent colors. A localStorage preference like theme/panels. */
		export const TREND_STACK_STORAGE = "dsh-pulse:trend-stack";
		export function loadTrendStack() {
			try {
				return localStorage.getItem(TREND_STACK_STORAGE) === "model" ? "model" : "type";
			} catch { return "type"; }
		}
		/** Cost-trend stack dimension: peak/off-peak billing contributions
		 *  (default) or per-model costs. Same preference mechanism. */
		export const COST_STACK_STORAGE = "dsh-pulse:cost-stack";
		export function loadCostStack() {
			try {
				return localStorage.getItem(COST_STACK_STORAGE) === "model" ? "model" : "tiers";
			} catch { return "tiers"; }
		}
		//#endregion

		//#region theme store
		/** Dashboard accent palette — a local preference like the panel
		 *  toggles. `blue` is the original look (no CSS block: it inherits
		 *  the shell theme exactly); `pink` / `orange` / `bw` override the
		 *  alias tokens on `body .dp_root[data-dp-theme]` and
		 *  `body .dp_themeScope[data-dp-theme]`, each with its own light and
		 *  dark variant selected by the shell's `data-ds-dark-theme`. */
		export const THEME_STORAGE = "dsh-pulse:theme";
		export const THEMES = ["blue", "pink", "orange", "bw"];
		export function loadTheme() {
			try {
				const raw = localStorage.getItem(THEME_STORAGE);
				if (raw !== null) {
					if (THEMES.includes(raw)) return raw;
					// Legacy stored values (auto/light/dark from the removed
					// forced-theme picker) fall back to the blue default.
				}
			} catch (error) { /* private mode or quota — fall through to blue */ }
			return "blue";
		}
		export function saveTheme(theme) {
			try { localStorage.setItem(THEME_STORAGE, theme); } catch (error) { /* non-fatal */ }
		}
		/** Same bus skeleton as panels; the whitelist lives in setTheme and the
		 *  legacy-value fallback in loadTheme (the engine's bare persist would
		 *  restore stale names verbatim). */
		export const themeBus = makeBus(loadTheme());
		export function setTheme(theme) {
			if (!THEMES.includes(theme)) return;
			saveTheme(theme);
			themeBus.set(theme);
		}
		export function subscribeTheme(listener) {
			return themeBus.subscribe(listener);
		}
		//#endregion

		//#region width store
		/** 浮层观测台卡的拖拽宽度（px），theme/panels 同款的 localStorage 纯
		 *  偏好。null = 880 表格默认（未拖过、或双击把手复位）——新装用户
		 *  与老部署零变化。钳制区间两端都有依据：下限守仪表盘最密表格
		 *  （对账/额度行）的列最小值之和（≈460px，卡内容列 562 起留有冗余），
		 *  上限之外卡就不再是浮层卡；比窗口还宽的情形由浮层卡表上的
		 *  `max-width:calc(100vw - 48px)` 兜底，存档值原样保留。 */
		export const WIDTH_STORAGE = "dsh-pulse:width";
		export const WIDTH_MIN = 600;
		export const WIDTH_MAX = 1280;
		export function loadWidth() {
			try {
				const raw = localStorage.getItem(WIDTH_STORAGE);
				if (raw !== null) {
					const n = Math.round(Number(raw));
					if (Number.isFinite(n) && n >= WIDTH_MIN && n <= WIDTH_MAX) return n;
				}
			} catch (error) { /* private mode or quota — fall through to default */ }
			return null;
		}
		export function saveWidth(width) {
			try {
				if (width === null) localStorage.removeItem(WIDTH_STORAGE);
				else localStorage.setItem(WIDTH_STORAGE, String(width));
			} catch (error) { /* non-fatal */ }
		}
		/** Same bus skeleton as theme; the clamp lives in setWidth and the
		 *  stale-value fallback in loadWidth. */
		export const widthBus = makeBus(loadWidth());
		export function setWidth(width) {
			if (width === null) {
				saveWidth(null);
				widthBus.set(null);
				return;
			}
			const n = Math.round(Number(width));
			if (!Number.isFinite(n)) return;
			const next = Math.max(WIDTH_MIN, Math.min(WIDTH_MAX, n));
			saveWidth(next);
			widthBus.set(next);
		}
		export function subscribeWidth(listener) {
			return widthBus.subscribe(listener);
		}
		//#endregion

		//#region overlay store
		/** The floating seat's whole state: whether it is open, which face it
		 *  shows — `summary` is the compact session card the `/pulse` menu row
		 *  opens, `full` the observatory the sidebar button opens — and which
		 *  session it speaks for. The snapshot object is replaced, never
		 *  mutated, so `useSyncExternalStore` sees a new reference exactly when
		 *  something changed. No persistence by design: a reload always starts
		 *  closed (the engine's persist opt would change that). */
		export const overlayBus = makeBus({ open: false, mode: "full", focus: null });
		/** Live snapshot for useSyncExternalStore's getSnapshot. */
		export const overlaySnapshot = () => overlayBus.get();
		/** Open the seat on one face, optionally for one invoking session. */
		export function openOverlay(mode, focus = null) {
			const state = overlayBus.get();
			if (state.open && state.mode === mode && state.focus === focus) return;
			overlayBus.set({ open: true, mode, focus });
		}
		/** Close the seat; the last face and focus stay for the next open. */
		export function setOverlayOpen(value) {
			const state = overlayBus.get();
			if (state.open === value) return;
			overlayBus.set({ ...state, open: value });
		}
		export function subscribeOverlay(listener) {
			return overlayBus.subscribe(listener);
		}
		//#endregion
