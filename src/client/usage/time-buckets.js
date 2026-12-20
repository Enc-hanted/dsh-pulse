/**
 * usage/time-buckets.js — 跨日用量时间柱的数据层（纯函数）。
 *
 * 一个事件只属于它发生时的本地日历日与本地小时；每个有用量的日期都返回
 * 完整的 24 个小时桶，小时边界用本地日历构造（不假设每天恒为 24 小时）。
 * 日分组按日期升序，每个小时柱都带真实的 [from, to) 供选择后放大曲线。
 */

import { dayStart, localDay, shiftDay } from "../../view.js";

function addEventTokens(bucket, e) {
    bucket.input += Number.isFinite(e.i) ? e.i : 0;
    bucket.output += Number.isFinite(e.o) ? e.o : 0;
    bucket.cacheRead += Number.isFinite(e.cr) ? e.cr : 0;
    bucket.cacheWrite += Number.isFinite(e.cw) ? e.cw : 0;
}

function bucketValue(b) {
    return b.input + b.output + b.cacheRead + b.cacheWrite;
}

/**
 * @param {Array<{t:number,i?:number,o?:number,cr?:number,cw?:number}>} events
 * @returns {Array<{day:string,label:string,title:string,total:number,from:number,to:number,
 *   hours:Array<{key:string,label:string,title:string,value:number,from:number,to:number}>}>}
 */
export function usageHourlyGroups(events) {
    const byDay = new Map();
    for (const e of Array.isArray(events) ? events : []) {
        if (e === null || typeof e !== "object" || !Number.isFinite(e.t)) continue;
        const day = localDay(e.t);
        let buckets = byDay.get(day);
        if (buckets === undefined) {
            buckets = Array.from({ length: 24 }, () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }));
            byDay.set(day, buckets);
        }
        const hour = new Date(e.t).getHours();
        addEventTokens(buckets[hour], e);
    }
    const days = [...byDay.keys()].sort();
    return days.map((day) => {
        const [y, m, d] = day.split("-").map(Number);
        const buckets = byDay.get(day);
        let total = 0;
        const hours = buckets.map((bucket, hour) => {
            const value = bucketValue(bucket);
            total += value;
            const hh = String(hour).padStart(2, "0");
            const from = new Date(y, m - 1, d, hour, 0, 0, 0).getTime();
            const to = hour === 23
                ? dayStart(shiftDay(day, 1))
                : new Date(y, m - 1, d, hour + 1, 0, 0, 0).getTime();
            return {
                key: `${day}T${hh}`, label: hh, title: `${day.slice(5)} ${hh}:00`,
                value, from, to,
            };
        });
        return {
            day, label: day.slice(5), title: day, total,
            from: hours[0].from, to: hours[23].to, hours,
        };
    });
}
