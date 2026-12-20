/**
 * stores/escape.js — the ONE Escape-close skeleton shared by every overlay
 * surface (the floating observatory, expansions, pickers). No state: it is
 * a single pure hook, exported once and imported by every surface.
 */
import { useEffect, useRef } from "../react.js";

		/** ONE Escape-close skeleton for every overlay surface. `capture`
		 *  stages the listener ahead of the host's bubble handlers; `consume`
		 *  stops the event so an open expansion doesn't ALSO dismiss the host
		 *  overlay (its dialog listens for Escape too). `target` keeps each
		 *  surface's original listener home — a host that stopPropagation()s
		 *  on document would otherwise lose window bubble listeners. onEscape
		 *  rides a ref, so a fresh closure per render never rebinds. */
		export function useEscape(open, onEscape, { capture = false, consume = false, target = "document" } = {}) {
			const escapeRef = useRef(onEscape);
			escapeRef.current = onEscape;
			useEffect(() => {
				if (!open) return undefined;
				const onKey = (e) => {
					if (e.key !== "Escape") return;
					if (consume) e.stopPropagation();
					escapeRef.current();
				};
				const t = target === "window" ? window : document;
				t.addEventListener("keydown", onKey, capture);
				return () => t.removeEventListener("keydown", onKey, capture);
			}, [open, capture, consume, target]);
		}
