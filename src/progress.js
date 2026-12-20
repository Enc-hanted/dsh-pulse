/**
 * progress.js — 中立层的进度帧协议与 NDJSON 解析（宿主与浏览器共用）。
 *
 * 约定：只有同时带上有限且为正的 total、有限且非负的 done 才是确定
 * 进度；其余阶段（读取日志、最终聚合）诚实标记为不确定。帧只做传输，
 * 文案和像素由客户端展示层决定。
 */

export const PULSE_PROGRESS_MEDIA = "application/x-ndjson";
export const PULSE_PROGRESS_ACCEPT = `${PULSE_PROGRESS_MEDIA}, application/json;q=0.9`;

/** True when a request explicitly opts into incremental NDJSON frames. */
export function wantsProgressStream(req) {
  const accept = String(req?.headers?.accept ?? "").toLowerCase();
  return accept.split(",").some((part) => part.trim().split(";")[0].trim() === PULSE_PROGRESS_MEDIA);
}

/** Keep only truthful progress data from a possibly hostile frame. */
export function normalizeProgress(value) {
  if (value === null || typeof value !== "object") return null;
  const phase = typeof value.phase === "string" && value.phase !== "" ? value.phase.slice(0, 32) : "working";
  const done = Number(value.done);
  const total = Number(value.total);
  if (Number.isFinite(done) && Number.isFinite(total) && total > 0 && done >= 0) {
    return { phase, done: Math.max(0, Math.min(Math.floor(done), Math.floor(total))), total: Math.floor(total) };
  }
  return { phase };
}

/** Strictly increasing / comparable progress for DOM `aria-valuenow`. */
export function progressRatio(progress) {
  if (progress === null || progress === undefined) return null;
  const done = Number(progress.done);
  const total = Number(progress.total);
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0 || done < 0) return null;
  return Math.max(0, Math.min(1, done / total));
}

export function progressFrame(value) {
  const normalized = normalizeProgress(value);
  return { type: "progress", ...(normalized ?? { phase: "working" }) };
}

export function resultFrame(payload) {
  return { type: "result", payload };
}

export function errorFrame(message) {
  return { type: "error", error: String(message ?? "progress stream failed") };
}

/** One NDJSON wire line (including the newline). */
export function encodeNdjsonFrame(frame) {
  return `${JSON.stringify(frame)}\n`;
}

/**
 * Incremental NDJSON line decoder. It tolerates chunk boundaries inside a
 * UTF-8 sequence or JSON line, and reports malformed lines as an error instead
 * of silently accepting a truncated payload.
 */
export function createNdjsonFrameReader(onFrame) {
  let buffer = "";
  const decoder = new TextDecoder();
  const consumeLine = (line) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    let frame;
    try {
      frame = JSON.parse(trimmed);
    } catch {
      throw new Error("invalid progress frame");
    }
    if (typeof onFrame === "function") onFrame(frame);
  };
  const drain = () => {
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      consumeLine(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  };
  return {
    push(chunk) {
      if (typeof chunk === "string") buffer += chunk;
      else if (chunk !== null && chunk !== undefined) buffer += decoder.decode(chunk, { stream: true });
      drain();
    },
    finish() {
      buffer += decoder.decode();
      drain();
      if (buffer.trim() !== "") consumeLine(buffer);
      buffer = "";
    },
  };
}

/**
 * Read a Pulse data response: NDJSON progress/result frames when the server
 * negotiated that content type, otherwise the legacy `.json()` body (old
 * servers and test stubs). A stream that ends without a result is an error,
 * never a silently blank success.
 */
export async function readPulseResponse(res, onProgress = null) {
  const headers = res?.headers;
  const contentType = typeof headers?.get === "function" ? headers.get("content-type") : headers?.["content-type"];
  if (!String(contentType ?? "").toLowerCase().includes(PULSE_PROGRESS_MEDIA)) return res.json();

  let hasResult = false;
  let result;
  let failure = null;
  const reader = createNdjsonFrameReader((frame) => {
    if (frame === null || typeof frame !== "object") return;
    if (frame.type === "progress") {
      const progress = normalizeProgress(frame);
      if (progress !== null && typeof onProgress === "function") onProgress(progress);
    } else if (frame.type === "result") {
      result = frame.payload;
      hasResult = true;
    } else if (frame.type === "error") {
      failure = String(frame.error ?? "progress stream failed");
    }
  });

  if (res.body !== null && res.body !== undefined && typeof res.body.getReader === "function") {
    const streamReader = res.body.getReader();
    while (true) {
      const next = await streamReader.read();
      if (next.done === true) break;
      reader.push(next.value);
    }
  } else if (typeof res.text === "function") {
    reader.push(await res.text());
  } else {
    // Legacy/fake Response object that only exposes json().
    return res.json();
  }
  reader.finish();
  if (failure !== null) throw new Error(failure);
  if (!hasResult) throw new Error("progress stream ended before result");
  return result;
}
