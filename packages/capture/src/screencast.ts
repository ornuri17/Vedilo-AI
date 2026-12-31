// The flash-record probe (decision #102, 2.3.1 Three Flashes or Below Threshold). It records the
// view with Chromium's screencast (CDP Page.startScreencast), which sends a PNG frame each time the
// screen changes, and measures each frame cell by cell in a blank page of its own browser context,
// through a canvas: no image decoder is a dependency, and nothing runs in the page under test.
//
// Frames are only kept while recording, and measured after it stops (decision 173-flash-rule):
// decoding beside the screencast took the CPU it needs, and under load cut it from about 60 frames
// a second to 8, so flashes were lost. Each distinct picture is kept and measured once: a flash
// switches between a few pictures, so a page that flashes costs a few decodes, and one that moves
// smoothly one per frame. The pictures are let go when the probe returns, with the cells' numbers
// counted into flashes (flash-math.ts); only the peak's can go to evidence, when screenshots are on.
//
// It stops when nothing changed on screen in the STILL_MS after the first frame (a frame comes
// only on a change, so a still view sends one), and records for 10 s at most otherwise. The wait
// runs from the first frame, so a browser slow to send it isn't taken for a still view. Only the view is
// recorded: what is scrolled away, and states the page wasn't put in, are not seen.

import { createHash } from "node:crypto";
import type { BrowserContext, CDPSession, Page } from "playwright";
import type { EvidenceRef, FlashSummary, ProbeResult } from "@ally-ai/shared";
import type { EvidenceStore } from "./evidence.ts";
import { flashGrid, measureFlashes, type FlashCount, type FlashFrame, type FlashGrid } from "./flash-math.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { captureTree } from "./snapshot.ts";

export type FlashesProbe = Extract<ProbeResult, { kind: "flashes" }>;

/** The longest recording. */
export const FLASH_RECORD_MAX_MS = 10_000;
/**
 * With no change on screen in this long after the first frame, the view is still and recording
 * stops (decision 173-flash-rule). Every plan's first flow pays it on a still page, a site run on
 * each page. A flash over three a second changes at least every 167 ms, and a page that animates
 * sends a frame each time the browser draws.
 */
export const FLASH_RECORD_STILL_MS = 500;
/** Frames are at most this wide, in device px. */
export const FLASH_FRAME_MAX_WIDTH = 640;

export interface FlashRecordOptions {
  maxMs?: number;
  stillMs?: number;
  /** Where the peak frames go, when it keeps screenshots. Without it, or when it refuses screenshots, none is kept. */
  evidence?: EvidenceStore;
  /** Put before the peak frames' names, such as the flow and step. */
  prefix?: string;
}

interface ScreencastFrameEvent {
  data: string;
  sessionId: number;
  metadata: { deviceWidth: number; deviceHeight: number; timestamp?: number };
}

/** One distinct picture of the recording, as it came, and the view it shows, in CSS px. */
interface Picture {
  png: string;
  viewWidth: number;
  viewHeight: number;
}

interface DecodeInput {
  png: string;
  viewWidth: number;
  viewHeight: number;
  columns: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
}

/**
 * Runs in the blank decoder page: the mean linear R, G and B of each cell of a PNG frame, three
 * numbers per cell, row by row. A pixel belongs to the cell its centre falls in, in CSS px.
 */
async function decodeCells({ png, viewWidth, viewHeight, columns, rows, cellWidth, cellHeight }: DecodeInput): Promise<number[]> {
  const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  bitmap.close();
  const linear = new Float64Array(256);
  for (let value = 0; value < 256; value += 1) {
    const channel = value / 255;
    linear[value] = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }
  const columnOf = new Int32Array(width);
  for (let x = 0; x < width; x += 1) columnOf[x] = Math.min(columns - 1, Math.floor((((x + 0.5) * viewWidth) / width) / cellWidth));
  const rowOf = new Int32Array(height);
  for (let y = 0; y < height; y += 1) rowOf[y] = Math.min(rows - 1, Math.floor((((y + 0.5) * viewHeight) / height) / cellHeight));
  const sums = new Float64Array(columns * rows * 3);
  const counts = new Uint32Array(columns * rows);
  for (let y = 0; y < height; y += 1) {
    const rowStart = rowOf[y]! * columns;
    for (let x = 0; x < width; x += 1) {
      const cell = rowStart + columnOf[x]!;
      const pixel = (y * width + x) * 4;
      sums[cell * 3] = sums[cell * 3]! + linear[data[pixel]!]!;
      sums[cell * 3 + 1] = sums[cell * 3 + 1]! + linear[data[pixel + 1]!]!;
      sums[cell * 3 + 2] = sums[cell * 3 + 2]! + linear[data[pixel + 2]!]!;
      counts[cell] = counts[cell]! + 1;
    }
  }
  return Array.from(sums, (sum, index) => {
    const count = counts[Math.floor(index / 3)]!;
    return count === 0 ? 0 : Math.round((sum / count) * 1e6) / 1e6;
  });
}

/** A blank page in a browser context of its own, where frames are decoded. */
async function openDecoder(page: Page): Promise<{ decode(input: DecodeInput): Promise<number[]>; close(): Promise<void> }> {
  const browser = page.context().browser();
  // A page from connectOverCDP's default context or a persistent context has no browser to open a
  // context in; a blank page beside it then decodes, still apart from the page under test.
  const context: BrowserContext | null = browser ? await browser.newContext({ viewport: { width: 64, height: 64 } }) : null;
  const decoder = context ? await context.newPage() : await page.context().newPage();
  await decoder.route("**/*", (route) => route.abort());
  return {
    decode: (input) => decoder.evaluate(decodeCells, input),
    close: async () => {
      if (context) await context.close();
      else await decoder.close();
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function summary(count: FlashCount): FlashSummary {
  return {
    worstPerSecond: count.worstPerSecond,
    area: Math.round(count.area * 1e4) / 1e4,
    together: { perSecond: count.together.perSecond, area: Math.round(count.together.area * 1e4) / 1e4 },
    ...(count.peakAt !== null ? { peakAtMs: Math.round(count.peakAt * 1000) } : {}),
  };
}

/** Records the view and counts its flashes. Sends no input and runs nothing in the page. */
export async function recordFlashes(page: Page, options: FlashRecordOptions = {}): Promise<FlashesProbe> {
  const maxMs = options.maxMs ?? FLASH_RECORD_MAX_MS;
  const stillMs = Math.min(options.stillMs ?? FLASH_RECORD_STILL_MS, maxMs);
  const store = options.evidence?.accepts?.("screenshot") === false ? undefined : options.evidence;
  let decoder: Awaited<ReturnType<typeof openDecoder>> | undefined;
  let cdp: CDPSession | undefined;
  try {
    cdp = await page.context().newCDPSession(page);
    const session = cdp;
    const pictures: Picture[] = [];
    // A picture's index by a hash of its view and bytes: V8 hashes a long string by its length only,
    // so the frames themselves would make a slow key.
    const pictureIndex = new Map<string, number>();
    // Each frame received: its time, and the index of its picture.
    const recorded: { time: number; picture: number }[] = [];
    let grid: FlashGrid | undefined;
    let view = { width: 0, height: 0 };
    let recording = true;
    let firstFrame = () => {};
    const first = new Promise<void>((resolve) => (firstFrame = resolve));
    const onFrame = (event: ScreencastFrameEvent) => {
      // Every frame is acknowledged at once, or Chromium sends no more.
      session.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined);
      if (!recording) return;
      const time = event.metadata.timestamp ?? performance.now() / 1000;
      const { deviceWidth, deviceHeight } = event.metadata;
      if (!grid) {
        view = { width: Math.round(deviceWidth), height: Math.round(deviceHeight) };
        grid = flashGrid(deviceWidth, deviceHeight);
      }
      const key = createHash("sha1").update(`${deviceWidth}x${deviceHeight}:`).update(event.data).digest("base64");
      let picture = pictureIndex.get(key);
      if (picture === undefined) {
        picture = pictures.push({ png: event.data, viewWidth: deviceWidth, viewHeight: deviceHeight }) - 1;
        pictureIndex.set(key, picture);
      }
      recorded.push({ time, picture });
      if (recorded.length === 1) firstFrame();
    };
    session.on("Page.screencastFrame", onFrame);
    const started = Date.now();
    await session.send("Page.startScreencast", { format: "png", maxWidth: FLASH_FRAME_MAX_WIDTH, maxHeight: 8 * FLASH_FRAME_MAX_WIDTH, everyNthFrame: 1 });
    // One frame comes as recording starts; a second only when something on screen changed.
    await Promise.race([first, sleep(maxMs)]);
    await sleep(Math.min(stillMs, Math.max(0, started + maxMs - Date.now())));
    const still = recorded.length <= 1;
    if (!still) await sleep(Math.max(0, started + maxMs - Date.now()));
    recording = false;
    const windowMs = Date.now() - started;
    await session.send("Page.stopScreencast").catch(() => undefined);
    session.off("Page.screencastFrame", onFrame);

    // Measured one picture at a time, now that nothing records. One picture can't flash, so a still
    // view opens no decoder. A picture implies a grid.
    const cellsOf: number[][] = [];
    const { columns, rows, cellWidth, cellHeight } = grid ?? flashGrid(1, 1);
    if (pictures.length > 1) decoder = await openDecoder(page);
    for (const { png, viewWidth, viewHeight } of pictures.length > 1 ? pictures : []) {
      try {
        cellsOf.push(await decoder!.decode({ png, viewWidth, viewHeight, columns, rows, cellWidth, cellHeight }));
      } catch (error) {
        throw new Error(`a recorded frame couldn't be decoded: ${(error as Error).message}`);
      }
    }
    const frames: FlashFrame[] = pictures.length > 1 ? recorded.map(({ time, picture }) => ({ time, cells: cellsOf[picture]! })) : [];

    const order = frames.map((_, index) => index).sort((a, b) => frames[a]!.time - frames[b]!.time);
    const sorted = order.map((index) => frames[index]!);
    const measure = grid && sorted.length > 0 ? measureFlashes(grid, sorted) : undefined;
    const evidence: EvidenceRef[] = [];
    if (store && measure) {
      // The peak of the kind that covered more flashing together, else more apart, else the one with
      // more flashes: both of its states.
      const peak = [measure.general, measure.red].sort((a, b) => b.together.area - a.together.area || b.area - a.area || b.worstPerSecond - a.worstPerSecond)[0]!;
      const prefix = options.prefix ? `${options.prefix}-` : "";
      for (const [side, index] of peak.peakFrames.entries()) {
        const frame = recorded[order[index]!];
        if (frame) evidence.push(await store.put("screenshot", `${prefix}flash-peak-${side + 1}.png`, Buffer.from(pictures[frame.picture]!.png, "base64")));
      }
    }
    const none: FlashSummary = { worstPerSecond: 0, area: 0, together: { perSecond: 0, area: 0 } };
    return {
      kind: "flashes",
      windowMs,
      frames: recorded.length,
      stopped: still ? "static" : "limit",
      viewport: view.width > 0 ? view : (page.viewportSize() ?? view),
      general: measure ? summary(measure.general) : none,
      red: measure ? summary(measure.red) : none,
      evidence,
    };
  } finally {
    await cdp?.detach().catch(() => undefined);
    await decoder?.close();
  }
}

/** The flash-record plan probe: the view as it is, with its flashes counted. Sends no input. */
export async function observeFlashes(page: Page, context: ObserveContext, options: Omit<FlashRecordOptions, "evidence" | "prefix"> = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const prefix = `${context.flowId}-${stepId}`;
  const probe = await recordFlashes(page, { ...options, evidence: context.evidence, prefix });
  const tree = await captureTree(page);
  const evidence = [await context.evidence.putSnapshot(`${prefix}-after.json`, tree.snapshot), ...probe.evidence];
  const browser = { after: tree.snapshot, probes: [probe], evidence };
  return { observation: stepObservation(context, stepId, "record the view's frames and count its flashes", browser), tree };
}
