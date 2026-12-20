import { useEffect } from "./react.js";

/**
 * session-open.js — 「打开某会话的用量页」的会话导航能力（R5-6 抽出）。
 *
 * 从 usage-view.js 平移的模块级单例：usageNavigator / usageJumpPending /
 * usageJumpWaiters，加上 openUsageView / setUsageNavigator / PulseUsageJump
 * 与 localStorage 偏好写（保留 try/catch 降级）。意图挂 usageJumpPending，
 * 最后一次点击赢，**没有短超时丢弃**——navigator 晚到时绑定即补跑，宁可
 * 晚到不静默丢。usage-view.js 与 dashboard.js 都只从本模块导入。
 */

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
		/** 常驻在 conversation.session.header.actions 的零渲染监听器：它
		 *  经同一个 conversation store handle 注册，因此拿到真正的
		 *  actions.setView——直接改 zustand 里的 view，而不是只写
		 *  localStorage（已实例化的 store 不会重读它）。 */
		export function PulseUsageJump({ sessionId, actions }) {
			useEffect(() => {
				const tryJump = () => {
					if (usageJumpPending !== sessionId) return;
					usageJumpPending = null;
					actions?.setView?.("pulse-usage");
				};
				tryJump();
				usageJumpWaiters.add(tryJump);
				return () => { usageJumpWaiters.delete(tryJump); };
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
		/** 写「该会话打开时落在用量页签」的持久偏好，再经宿主导航器打开会话。 */
		const navigateToUsage = (sessionId) => {
			if (usageNavigator === null) return false;
			try {
				const key = `dsh.conversation.${sessionId}`;
				const raw = localStorage.getItem(key);
				let stored = raw === null ? {} : JSON.parse(raw);
				if (stored === null || typeof stored !== "object") stored = {};
				stored.view = "pulse-usage";
				localStorage.setItem(key, JSON.stringify(stored));
			} catch { /* storage denied: still navigate, view falls back to chat */ }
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
