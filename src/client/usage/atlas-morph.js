/**
 * usage/atlas-morph.js — 用量页的共享元素推近/拉远（一个临时 ghost 层）。
 *
 * 整页 View Transition 会对旧/新两棵 DOM 各截一张快照，重页面下代价
 * 很高。这里只用一个 fixed 的轻量 div，从被点的块矩形平移到目标卡片的
 * 矩形（transform + opacity，合成层可完成），落定就移除；新视图本身
 * 是普通 React 提交，不需要等截图。
 *
 * 没有 WAAPI / 用户偏好减少动效 / 没有可测矩形时直接 no-op：调用方
 * 照常完成状态切换，行为与现在一致。
 */

function validRect(r) {
	return r !== null && r !== undefined
		&& Number.isFinite(r.left) && Number.isFinite(r.top)
		&& Number.isFinite(r.width) && Number.isFinite(r.height)
		&& r.width > 0 && r.height > 0;
}

/**
 * @param {Element|null} container - 用量页的根（保持主题 CSS 变量作用域）。
 * @param {{left:number,top:number,width:number,height:number}} fromRect
 * @param {{left:number,top:number,width:number,height:number}} toRect
 * @param {{duration?:number, fade?:boolean, label?:string}} [opts]
 * @returns {boolean} 是否真的播了动画
 */
export function playAtlasMorph(container, fromRect, toRect, opts = {}) {
	if (container === null || container === undefined || typeof document === "undefined") return false;
	if (!validRect(fromRect) || !validRect(toRect)) return false;
	if (typeof document.createElement !== "function" || typeof Element === "undefined" || !(container instanceof Element)) return false;
	try {
		if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
	} catch { /* no matchMedia */ }
	let el = null;
	try {
		el = document.createElement("div");
		el.className = "dp_uvMorphGhost";
		const w0 = Math.max(1, fromRect.width);
		const h0 = Math.max(1, fromRect.height);
		el.style.cssText = `position:fixed;left:${fromRect.left}px;top:${fromRect.top}px;width:${w0}px;height:${h0}px;transform-origin:0 0;pointer-events:none;z-index:9998;`;
		if (typeof opts.label === "string" && opts.label !== "") el.textContent = opts.label;
		container.appendChild(el);
		const sx = Math.max(1, toRect.width) / w0;
		const sy = Math.max(1, toRect.height) / h0;
		const dx = toRect.left - fromRect.left;
		const dy = toRect.top - fromRect.top;
		if (typeof el.animate === "function") {
			const duration = Number.isFinite(opts.duration) ? opts.duration : 180;
			const endOpacity = opts.fade === false ? 1 : 0;
			const anim = el.animate([
				{ transform: "translate(0px,0px) scale(1,1)", opacity: 1 },
				{ transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})`, opacity: endOpacity },
			], { duration, easing: "cubic-bezier(.22,1,.36,1)", fill: "forwards" });
			const remove = () => { try { el?.remove(); } catch { /* already gone */ } };
			if (anim !== null && typeof anim.finished?.then === "function") anim.finished.then(remove, remove);
			else anim?.addEventListener?.("finish", remove);
			setTimeout(remove, duration + 250);
			return true;
		}
		el.remove();
		return false;
	} catch {
		try { el?.remove(); } catch { /* ignore */ }
		return false;
	}
}
