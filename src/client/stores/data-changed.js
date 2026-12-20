/**
 * stores/data-changed.js — the "there is new data" orange-dot bus behind
 * the header refresh button. The comparison lives inside the observatory;
 * the button renders in two places (the panel's own header + the overlay's
 * floating action layer), so they share this bus instead of state.
 *
 * Singleton note: `dataChangedBus` is a module-level singleton created
 * HERE (seeded through stores/bus.js's makeBus) and imported by every
 * consumer — one instance per page.
 */
import { makeBus } from "./bus.js";

		/** 头部刷新钮的「有新数据」橘点总线：比对逻辑在观测台内，按钮在
		 *  两处渲染（面板自己的头部 + 浮层的悬浮动作层），走总线共享。 */
		export const dataChangedBus = makeBus(false);
		export const dataChangedSnapshot = () => dataChangedBus.get();
		export function subscribeDataChanged(listener) {
			return dataChangedBus.subscribe(listener);
		}
