import { createSnapshotStore } from "../adapter.js";

/**
 * stores/bus.js — the ONE snapshot-bus skeleton behind every local bus in
 * the plugin (panels, theme, width, overlay, archived-session ids, the
 * dataChanged orange-dot bus). It binds the host's snapshot engine when the
 * module table serves it (0.1.7+) and falls back to a handwritten
 * snapshot+Set bus otherwise. Snapshots are replaced, never mutated — the
 * engine deep-freezes in dev and `useSyncExternalStore` keys on reference
 * identity.
 *
 * Singleton note: `makeBus` itself is stateless, so it is exported once
 * here and imported by every bus owner; the bus instances live in the
 * module that owns the preference (stores/preferences.js,
 * stores/sessions-bridge.js, stores/data-changed.js), so every consumer
 * shares one instance.
 */

/** ONE bus skeleton behind the three local preference stores (panels,
 *  theme, overlay): the host's snapshot engine when the module table
 *  serves it (0.1.7+), the handwritten snapshot+Set bus otherwise.
 *  Snapshots are replaced, never mutated — the engine deep-freezes in
 *  dev and `useSyncExternalStore` keys on reference identity. */
export function makeBus(init) {
	if (createSnapshotStore !== null) {
		const engine = createSnapshotStore(init);
		return {
			get: () => engine.getSnapshot(),
			set: (next) => engine.set(next),
			/** 统一回调契约：宿主引擎的 subscribe 是 React 式失效回调
			 *  （不携带值，见宿主 `subscribe(listener: () => void)` 类
			 *  契约），手写路径则把新值传给监听者——同一份源码在两种
			 *  路径下行为必须一致。这里包一层，总是把当前快照交给监
			 *  听者；useSyncExternalStore 式的订阅者忽略入参，不受影
			 *  响。（宽度偏好曾在引擎宿主上拖拽后变 undefined，卡宽
			 *  弹回默认，即两条路径契约不一致所致。） */
			subscribe: (listener) => engine.subscribe(() => listener(engine.getSnapshot())),
		};
	}
	let state = init;
	const listeners = new Set();
	return {
		get: () => state,
		set: (next) => { state = next; for (const listener of [...listeners]) listener(next); },
		subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
	};
}
