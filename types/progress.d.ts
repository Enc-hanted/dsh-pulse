/**
 * progress.js — 中立层的进度帧协议与 NDJSON 解析（宿主与浏览器共用）。
 *
 * 约定：只有同时带上有限且为正的 total、有限且非负的 done 才是确定
 * 进度；其余阶段（读取日志、最终聚合）诚实标记为不确定。帧只做传输，
 * 文案和像素由客户端展示层决定。
 */
export declare const PULSE_PROGRESS_MEDIA = "application/x-ndjson";
export declare const PULSE_PROGRESS_ACCEPT = "application/x-ndjson, application/json;q=0.9";
/** True when a request explicitly opts into incremental NDJSON frames. */
export declare function wantsProgressStream(req: any): boolean;
/** Keep only truthful progress data from a possibly hostile frame. */
export declare function normalizeProgress(value: any): {
    phase: any;
    done: number;
    total: number;
} | {
    done?: undefined;
    total?: undefined;
    phase: any;
};
/** Strictly increasing / comparable progress for DOM `aria-valuenow`. */
export declare function progressRatio(progress: any): number;
export declare function progressFrame(value: any): {
    phase: any;
    done: number;
    total: number;
    type: string;
} | {
    done?: undefined;
    total?: undefined;
    phase: any;
    type: string;
};
export declare function resultFrame(payload: any): {
    type: string;
    payload: any;
};
export declare function errorFrame(message: any): {
    type: string;
    error: string;
};
/** One NDJSON wire line (including the newline). */
export declare function encodeNdjsonFrame(frame: any): string;
/**
 * Incremental NDJSON line decoder. It tolerates chunk boundaries inside a
 * UTF-8 sequence or JSON line, and reports malformed lines as an error instead
 * of silently accepting a truncated payload.
 */
export declare function createNdjsonFrameReader(onFrame: any): {
    push(chunk: any): void;
    finish(): void;
};
/**
 * Read a Pulse data response: NDJSON progress/result frames when the server
 * negotiated that content type, otherwise the legacy `.json()` body (old
 * servers and test stubs). A stream that ends without a result is an error,
 * never a silently blank success.
 */
export declare function readPulseResponse(res: any, onProgress?: any): Promise<any>;
