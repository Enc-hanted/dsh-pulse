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
import { stripStore, noteCurrentSession, setPulseOpenRef, pulseStripToggle, _resetStripForTests } from "./strip-store.js";
export { setQuickReader };
export { stripStore, noteCurrentSession, setPulseOpenRef, pulseStripToggle, _resetStripForTests };
