// Still frames of a page's video element, for the model questions of the 1.2.x checks (decision
// #272). Or approved on Ally-AI#22 that frames may go to Claude for #76's checks only, as quoted data.
//
// The same element on the same page must give the same frames in every run, bytes and times, or a
// recorded answer never replays. So the sampler doesn't wait for a playing clock, and doesn't take
// a screenshot: it pauses the element, seeks it to each sample time (the media's own time, from its
// start), waits for the seek, and draws the element's own picture at that time onto a canvas that
// isn't in the page, scaled so its long edge is at most MEDIA_FRAME_LIMITS.maxEdgePx, as a JPEG.
// A screenshot showed the picture from before the seek for up to a second, for as long as the
// browser took to composite the new one, and it lays the page out again with the metrics of the
// session that takes it. A drawn frame is the video's picture only, at its own size: no controls
// or page content over it, and the same at every viewport, device scale and zoom. Afterwards the
// element is put back at its time, and played again if it was playing. Frames are kept in memory
// and handed back, and written only to an evidence store that keeps screenshots.

import type { Locator } from "playwright";
import type { EvidenceRef } from "@vedilo/shared";
import type { EvidenceStore } from "./evidence.ts";

/**
 * Caps on the frames of one model call, so a task's request log and answers fit agentd's 16 MiB per
 * task at its 40 calls per task (the arithmetic is in decision #272): the largest call is 295,651
 * bytes of request log and 37,122 of cassette, and 40 of them are 13,310,920 bytes (12.7 MiB).
 */
export const MEDIA_FRAME_LIMITS = {
  /** Frames in one call: one call per media element. */
  maxFramesPerCall: 8,
  /** Encoded bytes of one frame. A frame above it is encoded again at a lower quality, then dropped. */
  maxFrameBytes: 24 * 1024,
  /** The long edge of a frame, in image pixels. */
  maxEdgePx: 512,
} as const;

/** The gap between sample times when no times are given, in seconds of media time. */
export const MEDIA_FRAME_INTERVAL_SEC = 2;
/** How long the sampler waits in all, in wall-clock time, for the media's data and its seeks. */
export const MEDIA_FRAME_TIMEOUT_MS = 30_000;
/** How long putting the element back may wait for its seek: its own wait, so a sampler at its deadline still puts it back. */
const RESTORE_WAIT_MS = 5_000;
/**
 * How long a seek waits for the video to report its picture at the new time, when it reports none:
 * as when the seek lands on the picture it already shows.
 */
const FRAME_WAIT_MS = 1_000;
/** A reported picture is of the asked time when its own media time is at most this much before it: a frame rate down to 4 per second. */
const PRESENTED_GAP_SEC = 0.25;
/** JPEG qualities tried in turn until a frame fits maxFrameBytes. */
const QUALITIES = [70, 50, 30] as const;

export interface MediaFrame {
  /** From code: f1, f2, … in time order. */
  id: string;
  /** The media time the frame was sought to, in seconds, to the millisecond: the asked time, so it is the same in every run. */
  timeSec: number;
  mediaType: "image/jpeg";
  /** The JPEG, base64. In memory only. */
  data: string;
  width: number;
  height: number;
}

/**
 * Why sampling stopped: every time was sampled (`done`); the element has no data and isn't loading
 * any (`no_data`, as with `preload="none"`: the sampler doesn't load it); it has no end to seek in, as
 * a live stream (`live`); it has no picture (`no_picture`: an <audio>, or a video with no video
 * track); its picture can't be read, because it comes from another origin without CORS
 * (`cross_origin`); it can't be sought to the time, as when its server doesn't answer range requests
 * (`not_seekable`: its picture would stay at another time than the frame says); the wait ran out; or
 * it is gone. Every stop but `done` can come with fewer frames than asked, or none.
 */
export type MediaFramesStop = "done" | "no_data" | "live" | "no_picture" | "cross_origin" | "not_seekable" | "timeout" | "gone";

export interface MediaFramesSample {
  frames: MediaFrame[];
  stop: MediaFramesStop;
  /** Frames that stayed above maxFrameBytes at the lowest quality and were not kept. */
  dropped: number;
  /** The kept frames' files, only when the evidence store keeps screenshots. */
  evidence: EvidenceRef[];
}

export interface MediaFramesOptions {
  /** Media times to sample, in seconds from the start, such as the speech step's timestamps. Default: 0, then every intervalSec. Times at or past the end are dropped. */
  times?: number[];
  intervalSec?: number;
  /** At most MEDIA_FRAME_LIMITS.maxFramesPerCall, which is also the default. */
  maxFrames?: number;
  timeoutMs?: number;
  /** Frames are written here only when it keeps screenshots; without it none is written. */
  evidence?: EvidenceStore;
  /** The start of each file name, for the evidence store. */
  name?: string;
}

interface InPageStart {
  state: "ready" | "no_data" | "live" | "no_picture" | "timeout" | "gone";
  duration: number;
  /** Where the element was, and whether it was playing, to put it back afterwards. */
  time: number;
  playing: boolean;
}

interface InPageFrame {
  state: "ready" | "cross_origin" | "not_seekable" | "timeout" | "gone";
  /** The JPEG as base64; null when none fits maxBytes. */
  data: string | null;
  width: number;
  height: number;
}

/**
 * Runs in the page: waits up to `waitMs` for the element's metadata if it is loading it, then reads
 * its duration, time and play state, and pauses it. An element with no data that isn't loading any,
 * a live one and one with no picture are left alone.
 */
function inPageStart(element: Element, options: { waitMs: number }): Promise<InPageStart> {
  const media = element as HTMLMediaElement;
  return new Promise((resolve) => {
    const started = performance.now();
    const tick = () => {
      if (!media.isConnected) return resolve({ state: "gone", duration: 0, time: 0, playing: false });
      const facts = { duration: media.duration, time: media.currentTime, playing: !media.paused };
      if (!(media instanceof HTMLVideoElement)) return resolve({ state: "no_picture", ...facts });
      if (media.readyState === HTMLMediaElement.HAVE_NOTHING) {
        if (media.networkState !== HTMLMediaElement.NETWORK_LOADING) return resolve({ state: "no_data", ...facts });
        if (performance.now() - started >= options.waitMs) return resolve({ state: "timeout", ...facts });
        return void setTimeout(tick, 20);
      }
      if (!Number.isFinite(media.duration)) return resolve({ state: "live", ...facts });
      if (!media.videoWidth || !media.videoHeight) return resolve({ state: "no_picture", ...facts });
      media.pause();
      resolve({ state: "ready", ...facts });
    };
    tick();
  });
}

/**
 * Runs in the page: seeks the paused video to `time`, waits up to `waitMs` for the seek and for the video
 * to report its picture at that time (`requestVideoFrameCallback`, with a media time at most `gapSec`
 * before `time`; `drawImage` right after `seeked` could still draw a neighbouring picture on a busy
 * machine), or `frameWaitMs` more when it reports none, and draws the picture onto a canvas outside the page, scaled so its long edge is at most `maxEdge`.
 * It encodes a JPEG at each quality in turn until one is at most `maxBytes`. A time outside the
 * seekable ranges, or a seek that ends elsewhere, is not_seekable; a picture the page's origin may not
 * read is cross_origin.
 */
function inPageFrame(element: Element, options: { time: number; waitMs: number; frameWaitMs: number; gapSec: number; maxEdge: number; maxBytes: number; qualities: readonly number[] }): Promise<InPageFrame> {
  const video = element as HTMLVideoElement;
  const none = (state: InPageFrame["state"]): InPageFrame => ({ state, data: null, width: 0, height: 0 });
  const draw = async (): Promise<InPageFrame> => {
    const scale = Math.min(1, options.maxEdge / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d")!;
    context.imageSmoothingQuality = "high";
    context.drawImage(video, 0, 0, width, height);
    for (const quality of options.qualities) {
      let blob: Blob;
      try {
        blob = await canvas.convertToBlob({ type: "image/jpeg", quality: quality / 100 });
      } catch {
        return none("cross_origin"); // a tainted canvas: the picture comes from another origin without CORS
      }
      if (blob.size > options.maxBytes) continue;
      const jpeg = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let index = 0; index < jpeg.length; index += 0x8000) binary += String.fromCharCode(...jpeg.subarray(index, index + 0x8000));
      return { state: "ready", data: btoa(binary), width, height };
    }
    return { state: "ready", data: null, width, height };
  };
  return new Promise((resolve) => {
    if (!video.isConnected) return resolve(none("gone"));
    const seekable = Array.from({ length: video.seekable.length }, (_, index) => [video.seekable.start(index), video.seekable.end(index)]);
    if (!seekable.some(([start, end]) => start! <= options.time && options.time <= end!)) return resolve(none("not_seekable"));
    let presented = false;
    let onPresented: (() => void) | undefined;
    let callback: number | undefined;
    const watch = () => {
      callback = video.requestVideoFrameCallback((_, frame) => {
        if (frame.mediaTime > options.time + 0.001 || frame.mediaTime < options.time - options.gapSec) return watch();
        presented = true;
        onPresented?.();
      });
    };
    watch();
    const finish = (result: Promise<InPageFrame> | InPageFrame) => {
      if (callback !== undefined) video.cancelVideoFrameCallback(callback);
      Promise.resolve(result).then(resolve, () => resolve(none("gone")));
    };
    const timer = setTimeout(() => {
      video.removeEventListener("seeked", onSeeked);
      finish(none("timeout"));
    }, options.waitMs);
    const onSeeked = () => {
      clearTimeout(timer);
      if (!video.isConnected) return finish(none("gone"));
      if (Math.abs(video.currentTime - options.time) > 0.001) return finish(none("not_seekable"));
      const drawn = () => finish(video.isConnected ? draw() : none("gone"));
      if (presented) return drawn();
      const fallback = setTimeout(drawn, options.frameWaitMs);
      onPresented = () => {
        clearTimeout(fallback);
        drawn();
      };
    };
    video.addEventListener("seeked", onSeeked, { once: true });
    video.currentTime = options.time;
  });
}

/** Runs in the page: puts the element back at `time`, waiting up to `waitMs` for the seek, and plays it again if it was playing. */
function inPageRestore(element: Element, options: { time: number; playing: boolean; waitMs: number }): Promise<void> {
  const media = element as HTMLMediaElement;
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      media.removeEventListener("seeked", done);
      if (options.playing) media.play().catch(() => undefined);
      resolve();
    };
    const timer = setTimeout(done, options.waitMs);
    media.addEventListener("seeked", done, { once: true });
    media.currentTime = options.time;
  });
}

/** An in-page function as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
function inPage<T extends (element: Element, options: never) => unknown>(fn: T): T {
  return new Function("element", "options", `const __name = (target) => target; return (${fn.toString()})(element, options);`) as T;
}
const IN_PAGE_START = inPage(inPageStart);
const IN_PAGE_FRAME = inPage(inPageFrame);
const IN_PAGE_RESTORE = inPage(inPageRestore);

/** The sample times: the given ones, sorted and capped, or 0 and every `intervalSec` after it. */
export function sampleTimes(options: Pick<MediaFramesOptions, "times" | "intervalSec" | "maxFrames">): number[] {
  const max = Math.min(Math.max(0, Math.floor(options.maxFrames ?? MEDIA_FRAME_LIMITS.maxFramesPerCall)), MEDIA_FRAME_LIMITS.maxFramesPerCall);
  if (options.times) return [...new Set(options.times.filter((time) => Number.isFinite(time) && time >= 0))].sort((a, b) => a - b).slice(0, max);
  const interval = options.intervalSec ?? MEDIA_FRAME_INTERVAL_SEC;
  if (!(interval > 0)) throw new Error("intervalSec must be above 0");
  return Array.from({ length: max }, (_, index) => index * interval);
}

/**
 * Samples still frames of the video element `media` at the sample times, in the media's own time,
 * seeking to each. Stops early and says why when the element has no data, is live, has no picture or
 * one it may not read, can't be sought, is gone or the wait runs out. The element is put back at
 * its time and play state.
 */
export async function sampleMediaFrames(media: Locator, options: MediaFramesOptions = {}): Promise<MediaFramesSample> {
  const deadline = Date.now() + (options.timeoutMs ?? MEDIA_FRAME_TIMEOUT_MS);
  const left = () => Math.max(0, deadline - Date.now());
  const store = options.evidence && options.evidence.accepts?.("screenshot") !== false ? options.evidence : undefined;
  const handle = await media.elementHandle({ timeout: 1000 }).catch(() => null);
  if (!handle) return { frames: [], stop: "gone", dropped: 0, evidence: [] };
  const frames: MediaFrame[] = [];
  let dropped = 0;
  let stop: MediaFramesStop = "done";
  let start: InPageStart | undefined;
  try {
    start = (await handle.evaluate(IN_PAGE_START, { waitMs: left() }).catch(() => null)) ?? { state: "gone", duration: 0, time: 0, playing: false };
    if (start.state !== "ready") return { frames: [], stop: start.state, dropped: 0, evidence: [] };
    const duration = start.duration;
    for (const time of sampleTimes(options).filter((time) => time < duration)) {
      const ask = { time, waitMs: left(), frameWaitMs: FRAME_WAIT_MS, gapSec: PRESENTED_GAP_SEC, maxEdge: MEDIA_FRAME_LIMITS.maxEdgePx, maxBytes: MEDIA_FRAME_LIMITS.maxFrameBytes, qualities: QUALITIES };
      const frame = (await handle.evaluate(IN_PAGE_FRAME, ask).catch(() => null)) ?? { state: "gone" as const, data: null, width: 0, height: 0 };
      if (frame.state !== "ready") {
        stop = frame.state;
        break;
      }
      if (!frame.data) {
        dropped += 1;
        continue;
      }
      frames.push({ id: `f${frames.length + 1}`, timeSec: Math.round(time * 1000) / 1000, mediaType: "image/jpeg", data: frame.data, width: frame.width, height: frame.height });
    }
  } finally {
    if (start?.state === "ready") await handle.evaluate(IN_PAGE_RESTORE, { time: start.time, playing: start.playing, waitMs: RESTORE_WAIT_MS }).catch(() => undefined);
    await handle.dispose().catch(() => undefined);
  }
  const evidence: EvidenceRef[] = [];
  if (store) for (const frame of frames) evidence.push(await store.put("screenshot", `${options.name ?? "media"}-frame-${frame.id}.jpg`, Buffer.from(frame.data, "base64")));
  return { frames, stop, dropped, evidence };
}
