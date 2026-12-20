import { jsx, jsxs } from "./react.js";
		//#region rows — small shared UI row factories

		/** 环右侧信息列的行语法（dp_ringSideRow）：label + 空格 + <b> 值，与
		 *  token 行和「区间内活动」行共用，列内不允许出现第二种行样式。 */
		export const statSideRow = (label, value, key) => jsxs("div", { className: "dp_ringSideRow", children: [
			jsx("span", { children: `${label} ` }),
			jsx("b", { children: value }),
		] }, key);
