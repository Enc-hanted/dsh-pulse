import { useEffect, useLayoutEffect, useRef } from "./react.js";

/**
 * session-open.js — 「打开某会话的用量页」的会话导航能力（R5-6 抽出）。
 *
 * 从 usage-view.js 平移的模块级单例：usageNavigator / usageJumpPending /
 * usageJumpWaiters，加上 openUsageView / setUsageNavigator / PulseUsageJump
 * （保留 try/catch 降级）。意图挂 usageJumpPending，最后一次点击赢，
 * **没有短超时丢弃**——navigator 晚到时绑定即补跑，宁可晚到不静默丢。
 * usage-view.js 与 dashboard.js 都只从本模块导入。
 *
 * ## 一次性用量跳转的存储模型（两个键，语义严格区分）
 *
 * - **长期偏好**：宿主 conversation store 的持久字段 `view`
 *   （localStorage `dsh.conversation.<sessionId>`，整份 state 每次同步
 *   重写）。这是宿主「记住页签」的机制——我们绝不能把它留在
 *   `"pulse-usage"`。读写都只增删/改 `view` 一个字段，绝不整体覆盖
 *   JSON（保护 draft 等宿主字段）。
 * - **本次临时访问（one-shot）**：sessionStorage `dsh-pulse.oneShotUsage.<sessionId>`
 *   = `{ previousView }`（跳转前长期偏好值；原本没有 view 字段则为
 *   null）。sessionStorage 只在当前浏览器标签页有效：刷新仍留用量、
 *   新标签/关标签再进不粘用量。
 *
 * 一次性记录的生命周期：navigateToUsage（或回退路径的挂载消费）创建 →
 * PulseUsageJump 挂载即「消费」（立即把长期偏好恢复回 previousView，内存
 * view 仍停用量）→ 用户手动切走 / 离开会话 / 关标签时清除。刷新时记录仍
 * 在，layout effect 在绘制前把 store 切回用量并再次恢复长期值。
 */

/** The usage tab id, as registered on the `conversation.view` slot. */
const USAGE_VIEW = "pulse-usage";
/** Per-session persist key of the host conversation store. */
const CONVERSATION_STORE_PREFIX = "dsh.conversation.";
/** Per-browser-tab one-shot usage-access marker. */
const ONE_SHOT_PREFIX = "dsh-pulse.oneShotUsage.";

// ---------------------------------------------------------------------------
// Long-term preference helpers — touch ONLY the `view` field.
// ---------------------------------------------------------------------------

/** Read the session's long-term persisted view. `undefined` = absent/invalid. */
function readLongTermView(sessionId) {
	try {
		const rawStored = localStorage.getItem(`${CONVERSATION_STORE_PREFIX}${sessionId}`);
		if (rawStored === null) return undefined;
		const stored = JSON.parse(rawStored);
		if (stored === null || typeof stored !== "object") return undefined;
		return typeof stored.view === "string" ? stored.view : undefined;
	} catch {
		return undefined;
	}
}

/** Write (or remove, `null`) the long-term `view` field, keeping every other
 *  persisted field (draft, viewRequest, …) byte-for-byte intact. Refuses to
 *  rewrite an unrecognized storage shape rather than destroying it. */
function writeLongTermView(sessionId, view) {
	try {
		const storageKey = `${CONVERSATION_STORE_PREFIX}${sessionId}`;
		const rawStored = localStorage.getItem(storageKey);
		const stored = rawStored === null ? {} : JSON.parse(rawStored);
		if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return;
		if (view === null) delete stored.view;
		else stored.view = view;
		localStorage.setItem(storageKey, JSON.stringify(stored));
	} catch { /* storage denied/malformed: leave the host preference untouched */ }
}

// ---------------------------------------------------------------------------
// One-shot (per-tab) usage-access registry.
// ---------------------------------------------------------------------------

/** `{ previousView: string | null }` or `null` when this tab has no one-shot
 *  access for the session. `previousView === null` means the long-term
 *  preference had NO view field before our write. */
function readOneShot(sessionId) {
	try {
		const rawStored = sessionStorage.getItem(`${ONE_SHOT_PREFIX}${sessionId}`);
		if (rawStored === null) return null;
		const record = JSON.parse(rawStored);
		if (record === null || typeof record !== "object") return null;
		const previousView = record.previousView;
		if (typeof previousView !== "string" && previousView !== null) return null;
		return { previousView, consumed: record.consumed === true };
	} catch {
		return null;
	}
}

function writeOneShot(sessionId, record) {
	try {
		sessionStorage.setItem(`${ONE_SHOT_PREFIX}${sessionId}`, JSON.stringify(record));
	} catch { /* storage denied: one-shot degrades to "restore best-effort" */ }
}

function clearOneShot(sessionId) {
	try { sessionStorage.removeItem(`${ONE_SHOT_PREFIX}${sessionId}`); } catch { /* ignore */ }
}

/** Restore the long-term `view` we overwrote — but ONLY while it still holds
 *  OUR write. If anything else (another tab, the user, the host) changed it
 *  meanwhile, that value wins and we must not touch it. */
function restoreLongTermView(sessionId, previousView) {
	if (readLongTermView(sessionId) !== USAGE_VIEW) return;
	writeLongTermView(sessionId, previousView);
}

/** Begin a one-shot access: capture the current long-term view as
 *  `previousView` BEFORE our write (a same-session re-click keeps the
 *  original record so our own `"pulse-usage"` is never mistaken for the
 *  user's preference), then write the temporary long-term value that makes
 *  the first frame land on the usage tab.
 *  Returns `null` — WITHOUT touching any storage — when the session's
 *  NATIVE long-term preference is already `"pulse-usage"` (the user
 *  manually stayed on the usage tab before): the host's own memory already
 *  lands the session on usage, so no one-shot must be created and nothing
 *  of it may ever be cleared or rolled back. */
function beginOneShotUsage(sessionId) {
	const existing = readOneShot(sessionId);
	if (existing !== null) {
		writeLongTermView(sessionId, USAGE_VIEW);
		return existing;
	}
	const current = readLongTermView(sessionId);
	if (current === USAGE_VIEW) return null;
	const previousView = typeof current === "string" && current !== USAGE_VIEW ? current : null;
	writeOneShot(sessionId, { previousView, consumed: false });
	writeLongTermView(sessionId, USAGE_VIEW);
	return { previousView, consumed: false };
}

// ---------------------------------------------------------------------------
// Pending-intent machinery (unchanged semantics: last click wins, no timeout).
// ---------------------------------------------------------------------------

		let usageNavigator = null;
		/** 会话列表点会话 → 用量页签。两条路：宿主 uiWorkspace.openSession
		 *  （服务可能晚于插件加载，plugin.js 用 inject 等待后绑定）为主；
		 *  没有该服务的宿主回退到 PulseUsageJump（当前会话 header 的
		 *  actions.setView）。意图挂 usageJumpPending，最后一次点击赢，
		 *  **没有短超时丢弃**——navigator 晚到时绑定即补跑，宁可晚到不静默丢。 */
		let usageJumpPending = null;
		const usageJumpWaiters = new Set();
		function requestUsageJump(sessionId) {
			usageJumpPending = sessionId;
			for (const waiter of [...usageJumpWaiters]) {
				try { waiter(); } catch { /* one stale listener must not block others */ }
			}
		}
		/** The most recent long-term write that no PulseUsageJump has consumed
		 *  yet (`{ sessionId }` or null). A click whose session never actually
		 *  mounts (fast re-click elsewhere, openSession racing/failing) must
		 *  not leave our temporary `"pulse-usage"` behind as the session's
		 *  long-term preference — the next navigation or any mount withdraws
		 *  it. */
		let unconsumedWrite = null;
		/** The target session consumed our write (its PulseUsageJump mounted). */
		function markOneShotConsumed(sessionId) {
			const record = readOneShot(sessionId);
			if (record !== null && !record.consumed) writeOneShot(sessionId, { ...record, consumed: true });
			if (unconsumedWrite !== null && unconsumedWrite.sessionId === sessionId) unconsumedWrite = null;
		}
		/** Withdraw a still-unconsumed temporary write for ANOTHER session:
		 *  remove the per-tab marker and put the long-term view back — only if
		 *  it still holds our write (see restoreLongTermView). */
		function withdrawUnconsumedWrite(nextSessionId) {
			const pending = unconsumedWrite;
			unconsumedWrite = null;
			if (pending === null || pending.sessionId === nextSessionId) return;
			const record = readOneShot(pending.sessionId);
			if (record === null || record.consumed) return;
			clearOneShot(pending.sessionId);
			restoreLongTermView(pending.sessionId, record.previousView);
		}
		/** 常驻在 conversation.session.header.actions 的零渲染监听器：它
		 *  经同一个 conversation store handle 注册，因此拿到真正的
		 *  useStore/actions——见下方状态机注释。 */
		export function PulseUsageJump({ sessionId, actions, useStore }) {
			/** Whole-snapshot selector: the identity changes on EVERY store
			 *  update, so the guard effect below re-runs after each host write
			 *  (the host persists synchronously on every action and would
			 *  otherwise re-stick `"pulse-usage"` into the long-term
			 *  preference while we sit on the one-shot usage view). */
			const storeState = typeof useStore === "function" ? useStore((s) => s) : undefined;
			const view = storeState !== undefined && storeState !== null ? storeState.view : undefined;
			/** Last view value the manual-switch detector itself observed. It
			 *  fires only on a transition across ITS OWN observations, never
			 *  on the first render (a refresh rehydrates the chat view before
			 *  the guard flips it — that must not count as "the user switched
			 *  away"). Kept separate from the guard so the guard's pre-paint
			 *  flip can never masquerade as a user switch. */
			const detectorViewRef = useRef(undefined);
			/** The session whose one-shot access this instance has entered. */
			const enteredSessionRef = useRef(null);

			/** One-shot guard, `useLayoutEffect` so it lands BEFORE the browser
			 *  paints:
			 *  - fresh open — the store rehydrated `"pulse-usage"` from our
			 *    temporary long-term write; consume the write immediately so
			 *    any later host persist cannot re-stick it.
			 *  - refresh — the long-term value was already restored to
			 *    previousView, so the store rehydrates the chat tab; we flip
			 *    the store back to usage pre-paint (no visible flash: layout
			 *    effects run inside the commit, before paint) and re-restore
			 *    the long-term value right after the forced persist.
			 *  Re-runs on every store change while the record lives: each host
			 *  persist that rewrites `view: "pulse-usage"` is undone. */
			useLayoutEffect(() => {
				withdrawUnconsumedWrite(sessionId);
				// Fallback consumption (host without uiWorkspace): the intent sat
				// on usageJumpPending for THIS mounted session — capture the
				// pre-value before the forced switch below.
				if (usageJumpPending === sessionId) {
					usageJumpPending = null;
					const established = beginOneShotUsage(sessionId);
					if (established === null && view !== USAGE_VIEW && typeof actions?.setView === "function") {
						// Native usage memory: merely align the live store with
						// the host's own persisted preference — no one-shot
						// record was created, so nothing may be rolled back.
						try { actions.setView(USAGE_VIEW); } catch { /* store disposed */ }
					}
				}
				const record = readOneShot(sessionId);
				if (record === null) return;
				if (enteredSessionRef.current !== sessionId) {
					// ENTRY (fresh mount with a live record — first open or a
					// refresh): flip pre-paint, consume, restore the long-term
					// value. Only an un-entered instance may flip, so a later
					// manual switch is never reverted by this effect.
					const setView = actions?.setView;
					if (view !== USAGE_VIEW && typeof setView !== "function") return;
					if (view !== USAGE_VIEW) setView(USAGE_VIEW);
					enteredSessionRef.current = sessionId;
					markOneShotConsumed(sessionId);
					restoreLongTermView(sessionId, record.previousView);
				} else if (view === USAGE_VIEW) {
					// STEADY STATE: we sit on the one-shot usage view; undo the
					// host's synchronous re-persists of `"pulse-usage"`. A view
					// change AWAY from usage reaches this branch too and must
					// do nothing — the passive detector below (running after
					// this layout phase) reads it as the user's manual switch
					// and clears the record.
					restoreLongTermView(sessionId, record.previousView);
				}
			}, [sessionId, actions, view, storeState]);

			/** Manual switch detection: a strictly observed usage → other
			 *  transition is the USER choosing a tab. End the one-shot (the
			 *  host then persists their choice as the new long-term
			 *  preference, untouched by us). Manually stopping ON usage after
			 *  the fact is the host's native persistence — out of our scope. */
			useEffect(() => {
				const previous = detectorViewRef.current;
				detectorViewRef.current = view;
				if (enteredSessionRef.current !== sessionId) return;
				if (previous === undefined || previous === view) return;
				if (previous === USAGE_VIEW && view !== USAGE_VIEW) {
					clearOneShot(sessionId);
					if (unconsumedWrite !== null && unconsumedWrite.sessionId === sessionId) unconsumedWrite = null;
				}
			}, [sessionId, view]);

			/** Late-binding fallback waiter (kept from the original design):
			 *  a click that arrived before this header mounted, or before the
			 *  store actions bound. The guard effect above handles the
			 *  persistence hygiene; here we only perform the jump itself. */
			useEffect(() => {
				const tryJump = () => {
					if (usageJumpPending !== sessionId) return;
					usageJumpPending = null;
					// Pre-value is captured inside beginOneShotUsage BEFORE the
					// forced persist of the switch below. A null return (native
					// usage memory) creates no record — the bare setView then
					// merely aligns the live store with the host's own
					// persisted preference, and no cleanup will roll it back.
					beginOneShotUsage(sessionId);
					try { actions?.setView?.(USAGE_VIEW); } catch { /* actions not bound yet */ }
				};
				usageJumpWaiters.add(tryJump);
				return () => { usageJumpWaiters.delete(tryJump); };
			}, [sessionId, actions]);

			/** Leaving the session while the one-shot is still live: drop the
			 *  per-tab marker and put the live store's view back to the
			 *  pre-jump value ("chat" when there was none), because the host
			 *  may keep the store instance alive and reuse it when the session
			 *  is re-entered from the sidebar. If the user already switched
			 *  tabs by hand, the record is gone (detector above) and we do
			 *  nothing — never override their choice on unmount. */
			useEffect(() => {
				return () => {
					const record = readOneShot(sessionId);
					if (record === null) return;
					clearOneShot(sessionId);
					if (unconsumedWrite !== null && unconsumedWrite.sessionId === sessionId) unconsumedWrite = null;
					const currentView = detectorViewRef.current;
					if (currentView === USAGE_VIEW) {
						if (typeof actions?.setView === "function") {
							try { actions.setView(record.previousView ?? "chat"); } catch { /* store already disposed */ }
						}
						restoreLongTermView(sessionId, record.previousView);
					}
				};
			}, [sessionId, actions]);
			return null;
		}
		/** plugin.apply resolves the host's navigation service (bind may be
		 *  deferred until the late uiWorkspace service arrives); the dashboard's
		 *  session rows call the bound opener from here. A late bind replays a
		 *  pending click instead of dropping it. */
		export function setUsageNavigator(nav) {
			usageNavigator = typeof nav === "function" ? nav : null;
			if (usageNavigator !== null && usageJumpPending !== null && navigateToUsage(usageJumpPending)) usageJumpPending = null;
		}
		/** 临时写入「首帧落用量」所需的长期 view（随后由 PulseUsageJump 尽快
		 *  恢复），再经宿主导航器打开会话。 */
		const navigateToUsage = (sessionId) => {
			if (usageNavigator === null) return false;
			// A click for another session that never mounted must not keep its
			// temporary write: withdraw it before starting ours.
			withdrawUnconsumedWrite(sessionId);
			// Native usage memory needs no one-shot state at all: when
			// beginOneShotUsage returns null it left storage untouched, so
			// there is nothing of ours to track, withdraw, or clean up.
			const record = beginOneShotUsage(sessionId);
			if (record !== null) unconsumedWrite = { sessionId };
			usageNavigator(sessionId);
			return true;
		};
		export function openUsageView(sessionId) {
			if (typeof sessionId !== "string" || sessionId === "") return;
			// 无 uiWorkspace 的宿主：pending 挂给当前会话的 header 监听器。
			requestUsageJump(sessionId);
			if (navigateToUsage(sessionId)) usageJumpPending = null;
			// navigator 未就绪（服务晚到/缺位）时 pending 保留——绑定即补跑，
			// 不靠定时器丢弃；PulseUsageJump 消费后也会清。
		}
