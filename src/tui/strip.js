/**
 * TUI face — prompt-top strip: the thin wiring layer between the store
 * (strip-store.js: snapshot / toggle state machine / 30s poll) and the
 * view (strip-view.js: the display component). The store never imports
 * the view, so the mounted component is injected here. Also keeps the
 * historical export surface: everything re-exported unchanged for
 * scene-app.js / src/tui.js, and `setQuickReader` stays importable from
 * this module (test/tui-test.mjs's import path).
 */

import { setQuickReader } from "../shared/quick-reader.js";
import {
	stripStore, noteCurrentSession, setPulseOpenRef,
	pulseStripToggle, _resetStripForTests,
} from "./strip-store.js";
import { makeStripComponent } from "./strip-view.js";

// 快显 reader 的中立注册表住在 ../shared/quick-reader.js（TUI 半区与 web 半区在
// cordis.patch.yml 里互斥，模块级状态不能归属任何一半）；这里只 re-export
// 既有 seam，test/tui-test.mjs 的从 strip.js 导入保持不变。
export { setQuickReader };

export { stripStore, noteCurrentSession, setPulseOpenRef, pulseStripToggle, _resetStripForTests };

// Wiring: the store is view-free; the component instance it registers is
// produced here, once, at module load (same shape as the old module-level
// `const stripComponent`).
stripStore.component = makeStripComponent();
