		//#region charts barrel — the public chart surface. The chart
		// implementations live in ./charts/ (chart internals stay
		// private to that directory); the pickers, session detail and
		// non-chart helpers re-export from their own homes so the
		// public export face (test/layering-test.mjs) never moves.

		export { BucketChart, BucketXLabels } from "./charts/bucket.js";
		export { CostTrendPanel } from "./charts/cost-trend.js";
		export { HourlyChart, HourlyCostChart } from "./charts/hourly.js";
		export { HeatmapChart } from "./charts/heatmap.js";
		export { ModelBars } from "./charts/model-bars.js";
		export { ProjectTable } from "./charts/project-table.js";
		export { ReconTable } from "./charts/recon-table.js";
		export { SearchPicker, ModelMultiPicker } from "./pickers.js";
		export { SessionDetail, SessionsPanel } from "./charts.session-detail.js";
		export { accentOf, balanceRunwayDays, costPeriodRows, focusProjectLabel } from "./stats-utils.js";
		export { statSideRow } from "./rows.js";
