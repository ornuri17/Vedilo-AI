// Still frames of a playing media element, for the model questions of the 1.2.x checks (decision
// #272). Or approved on Ally-AI#22 that frames may go to Claude for #76's checks only, as quoted data.
//
// The sampler never plays, seeks or pauses the element: the caller starts it, and the sampler waits
// for the element's own clock to pass each sample time, then takes a JPEG of the element's visible
// box through capture's `screenshot` (so a zoomed state keeps its zoom), scaled so its long edge is
// at most MEDIA_FRAME_LIMITS.maxEdgePx. Frames are kept in memory and handed back. They are written
// only to an evidence store that keeps screenshots.

import type { Locator } from "playwright";
import type { EvidenceRef } from "@vedilo/shared";
import type { EvidenceStore } from "./evidence.ts";
import { screenshot } from "./states.ts";

/**
 * Caps on the frames of one model call, so a task's request log and answers fit agentd's 16 MiB per
 * task at its 40 calls per task (the arithmetic is in decision #272): the largest call is 295,651
 * bytes of request log and 37,122 of cassette, and 40 of them are 13,310,920 bytes (12.7 MiB).
 */
export const MEDIA_FRAME_LIMITS = {
  /** Frames in one call: one call per media element. */
  maxFramesPerCall: 8,
  /** Encoded bytes of one frame. A frame above it is taken again at a lower quality, then dropped. */
  maxFrameBytes: 24 * 1024,
  /** The long edge of a frame, in image pixels. */
  maxEdgePx: 512,
} as const;

/** Where the sampler waits between frames when no times are given: one frame per this many seconds of media time. */
export const MEDIA_FRAME_INTERVAL_SEC = 2;
/** How long the sampler waits in all, in wall-clock time. */
export const MEDIA_FRAME_TIMEOUT_MS = 30_000;
/** JPEG qualities tried in turn until a frame fits maxFrameBytes. */
const QUALITIES = [70, 50, 30] as const;

export interface MediaFrame {
  /** From code: f1, f2, … in time order. */
  id: string;
  /** The element's currentTime when the frame was taken, in seconds, to the millisecond. */
  timeSec: number;
  mediaType: "image/jpeg";
  /** The JPEG, base64. In memory only. */
  data: string;
  width: number;
  height: number;
}

/** Why sampling stopped: every time was sampled, or the element ended, paused, left the view or the wait ran out. */
export type MediaFramesStop = "done" | "ended" | "paused" | "not_in_view" | "timeout" | "gone";

export interface MediaFramesSample {
  frames: MediaFrame[];
  stop: MediaFramesStop;
  /** Frames that stayed above maxFrameBytes at the lowest quality and were not kept. */
  dropped: number;
  /** The kept frames' files, only when the evidence store keeps screenshots. */
  evidence: EvidenceRef[];
}

export interface MediaFramesOptions {
  /** Media times to sample, in seconds, such as the speech step's timestamps. Default: 0, then every intervalSec. */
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

interface InPageState {
  state: "ready" | "ended" | "paused" | "timeout" | "gone";
  time: number;
  /** The element's visible box in the viewport, in CSS pixels. */
  rect: { x: number; y: number; width: number; height: number } | null;
  /** Image pixels per CSS pixel: the zoom of a zoomed state, or the device's scale. */
  pixelRatio: number;
}

/**
 * Runs in the page: waits until the element's currentTime reaches `target`, it ends or pauses, or
 * `waitMs` pass, then reads its time and its visible box in the viewport. Reads only.
 */
function inPageWait(element: Element, options: { target: number; waitMs: number }): Promise<InPageState> {
  const media = element as HTMLMediaElement;
  const visibleBox = () => {
    const box = media.getBoundingClientRect();
    const viewport = window.visualViewport;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const right = Math.min(width, box.right);
    const bottom = Math.min(height, box.bottom);
    if (right - left < 1 || bottom - top < 1) return null;
    return { x: left, y: top, width: right - left, height: bottom - top };
  };
  const started = performance.now();
  const pixelRatio = window.devicePixelRatio || 1;
  return new Promise((resolve) => {
    const tick = () => {
      if (!media.isConnected) return resolve({ state: "gone", time: 0, rect: null, pixelRatio });
      const time = media.currentTime;
      // Only a playing element is sampled: an ended one shows its last picture, a paused one its poster or a still.
      if (media.ended) return resolve({ state: "ended", time, rect: null, pixelRatio });
      if (media.paused) return resolve({ state: "paused", time, rect: null, pixelRatio });
      if (time >= options.target) return resolve({ state: "ready", time, rect: visibleBox(), pixelRatio });
      if (performance.now() - started >= options.waitMs) return resolve({ state: "timeout", time, rect: null, pixelRatio });
      setTimeout(tick, 20);
    };
    tick();
  });
}

/** The in-page function as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
const IN_PAGE_WAIT = new Function("element", "options", `const __name = (target) => target; return (${inPageWait.toString()})(element, options);`) as typeof inPageWait;

/** The sample times: the given ones, sorted and capped, or 0 and every `intervalSec` after it. */
export function sampleTimes(options: Pick<MediaFramesOptions, "times" | "intervalSec" | "maxFrames">): number[] {
  const max = Math.min(Math.max(0, Math.floor(options.maxFrames ?? MEDIA_FRAME_LIMITS.maxFramesPerCall)), MEDIA_FRAME_LIMITS.maxFramesPerCall);
  if (options.times) return [...new Set(options.times.filter((time) => Number.isFinite(time) && time >= 0))].sort((a, b) => a - b).slice(0, max);
  const interval = options.intervalSec ?? MEDIA_FRAME_INTERVAL_SEC;
  if (!(interval > 0)) throw new Error("intervalSec must be above 0");
  return Array.from({ length: max }, (_, index) => index * interval);
}

/**
 * Samples still frames of the playing media element `media` at the sample times, in the element's
 * own time. Stops early when it ends, pauses, leaves the view or the wait runs out, and says which.
 */
export async function sampleMediaFrames(media: Locator, options: MediaFramesOptions = {}): Promise<MediaFramesSample> {
  const page = media.page();
  const times = sampleTimes(options);
  const deadline = Date.now() + (options.timeoutMs ?? MEDIA_FRAME_TIMEOUT_MS);
  const store = options.evidence && options.evidence.accepts?.("screenshot") !== false ? options.evidence : undefined;
  const handle = await media.elementHandle({ timeout: 1000 }).catch(() => null);
  if (!handle) return { frames: [], stop: "gone", dropped: 0, evidence: [] };
  const frames: MediaFrame[] = [];
  let dropped = 0;
  let stop: MediaFramesStop = "done";
  try {
    // Default times are offsets from where the element is when sampling starts. Given times are the
    // element's own, and one it has already passed when the last frame was taken is skipped.
    let offset: number | undefined = options.times ? 0 : undefined;
    let last = -1;
    for (const time of times) {
      const target = offset === undefined ? time : time + offset;
      if (target <= last) continue;
      const waitMs = Math.max(0, deadline - Date.now());
      const read = (await handle.evaluate(IN_PAGE_WAIT, { target, waitMs }).catch(() => null)) ?? { state: "gone" as const, time: 0, rect: null, pixelRatio: 1 };
      if (read.state !== "ready") {
        stop = read.state;
        break;
      }
      if (!read.rect) {
        stop = "not_in_view";
        break;
      }
      offset ??= read.time;
      last = read.time;
      const { rect, pixelRatio } = read;
      const scale = Math.min(1, MEDIA_FRAME_LIMITS.maxEdgePx / (Math.max(rect.width, rect.height) * pixelRatio));
      let kept: string | undefined;
      for (const quality of QUALITIES) {
        const shot = await screenshot(page, { clip: rect, jpeg: { quality, scale } });
        if (shot.length <= MEDIA_FRAME_LIMITS.maxFrameBytes) {
          kept = shot.toString("base64");
          break;
        }
      }
      if (!kept) {
        dropped += 1;
        continue;
      }
      frames.push({
        id: `f${frames.length + 1}`,
        timeSec: Math.round(read.time * 1000) / 1000,
        mediaType: "image/jpeg",
        data: kept,
        width: Math.max(1, Math.round(rect.width * scale * pixelRatio)),
        height: Math.max(1, Math.round(rect.height * scale * pixelRatio)),
      });
    }
  } finally {
    await handle.dispose().catch(() => undefined);
  }
  const evidence: EvidenceRef[] = [];
  if (store) for (const frame of frames) evidence.push(await store.put("screenshot", `${options.name ?? "media"}-frame-${frame.id}.jpg`, Buffer.from(frame.data, "base64")));
  return { frames, stop, dropped, evidence };
}
