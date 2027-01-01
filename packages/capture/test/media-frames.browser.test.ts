// The media frame sampler (decision #272): the same frames in every run, at the asked times, inside
// the caps, with the page and the element put back as they were, and in memory only unless the
// evidence store keeps screenshots. The test video (media/colours.webm, 640×360) is red for its first
// second, then green, blue, yellow, magenta and cyan, so each frame's colour shows which moment it is
// of. Each frame is decoded by the browser itself (an <img> drawn to a canvas), not by the sampler.
//
//   ffmpeg -f lavfi -i "color=c=red:s=640x360:d=1:r=10" (then lime, blue, yellow, magenta, cyan, the same)
//     -filter_complex "[0][1][2][3][4][5]concat=n=6:v=1[v]" -map "[v]" -c:v libvpx -b:v 50k -g 10 colours.webm

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page, Route } from "playwright";
import { RUN_STATES } from "@vedilo/shared";
import { applyState, MEDIA_FRAME_LIMITS, MemoryEvidenceStore, sampleMediaFrames, sampleTimes, stateReached, type EvidenceStore, type MediaFrame } from "../src/index.ts";
import { launch, ORIGIN } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

const COLOURS_WEBM = readFileSync(new URL("./media/colours.webm", import.meta.url));
/** Another origin, which serves the video without CORS headers. */
const OTHER_ORIGIN = "https://other.test";
/** The frame of the 640×360 video, scaled to the long-edge cap. */
const FRAME_SIZE = { width: 512, height: 288 };

/** Answers a request for the video as a server does: with the byte range asked for, so it can be sought in; or, with `ranged` false, whole, so it can't. */
function serveVideo(route: Route, ranged: boolean): Promise<void> {
  const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers()["range"] ?? "");
  if (!ranged || !range) return route.fulfill({ status: 200, contentType: "video/webm", headers: ranged ? { "accept-ranges": "bytes" } : {}, body: COLOURS_WEBM });
  const first = Number(range[1]);
  const last = range[2] ? Math.min(Number(range[2]), COLOURS_WEBM.length - 1) : COLOURS_WEBM.length - 1;
  return route.fulfill({
    status: 206,
    contentType: "video/webm",
    headers: { "accept-ranges": "bytes", "content-range": `bytes ${first}-${last}/${COLOURS_WEBM.length}` },
    body: COLOURS_WEBM.subarray(first, last + 1),
  });
}

/** The six-second colour video from the test page's own origin. */
const video = (id: string, style = "width:480px;height:270px", src = "/colours.webm") => `<video id="${id}" muted preload="auto" src="${src}" style="${style}"></video>`;

/**
 * A page in a context of its own. The colour video is at /colours.webm (ranges answered), at
 * /whole.webm (no ranges) and on another origin without CORS; /stall.webm never answers.
 */
async function open(body: string, context: BrowserContextOptions = {}): Promise<{ page: Page; close(): Promise<void> }> {
  const created = await browser.newContext({ viewport: { width: 1000, height: 700 }, ...context });
  const page = await created.newPage();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Test page</title></head><body style="margin:0">${body}</body></html>`;
  await page.route(`${OTHER_ORIGIN}/**`, (route) => serveVideo(route, true));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/colours.webm") return serveVideo(route, true);
    if (path === "/whole.webm") return serveVideo(route, false);
    if (path === "/stall.webm") return; // never answered: the element stays loading
    return route.fulfill({ status: 200, contentType: "text/html", body: html });
  });
  // Not the load event: a media element that is still loading holds it back.
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Array.from(document.querySelectorAll("video[src]:not([preload=none]):not([src='/stall.webm'])")).every((element) => (element as HTMLVideoElement).readyState >= 1));
  return { page, close: () => created.close() };
}

/** The frame's middle pixel, decoded by the browser. */
async function middleColour(page: Page, frame: MediaFrame): Promise<[number, number, number]> {
  return page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const [r, g, b] = context.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
    return [r!, g!, b!] as [number, number, number];
  }, `data:${frame.mediaType};base64,${frame.data}`);
}

const NAMES: [string, [number, number, number]][] = [
  ["red", [255, 0, 0]],
  ["green", [0, 255, 0]],
  ["blue", [0, 0, 255]],
  ["yellow", [255, 255, 0]],
  ["magenta", [255, 0, 255]],
  ["cyan", [0, 255, 255]],
];
const colourName = (rgb: [number, number, number]) => NAMES.find(([, want]) => want.every((value, index) => Math.abs(value - rgb[index]!) < 70))?.[0] ?? `other ${rgb.join(",")}`;
const coloursOf = (page: Page, frames: MediaFrame[]) => Promise.all(frames.map(async (frame) => colourName(await middleColour(page, frame))));

/** Where the element is and whether it plays. */
const playState = (page: Page, id: string) =>
  page.evaluate((selector) => {
    const element = document.getElementById(selector) as HTMLVideoElement;
    return { paused: element.paused, time: element.currentTime };
  }, id);

/** The page's layout size and device scale. */
const metrics = (page: Page) => page.evaluate(() => [window.innerWidth, window.innerHeight, window.devicePixelRatio]);

/** A store that records every write, and whether it keeps screenshots. */
function spyStore(keepsScreenshots: boolean): EvidenceStore & { writes: string[] } {
  const inner = new MemoryEvidenceStore("run-1");
  const writes: string[] = [];
  return {
    writes,
    accepts: (kind) => kind !== "screenshot" || keepsScreenshots,
    put: (kind, name, content) => (writes.push(`${kind}/${name}`), inner.put(kind, name, content)),
    putJson: (kind, name, value) => (writes.push(`${kind}/${name}`), inner.putJson(kind, name, value)),
    putSnapshot: (name, snapshot) => (writes.push(`tree_diff/${name}`), inner.putSnapshot(name, snapshot)),
  };
}

describe("sampleTimes", () => {
  it("is 0 and every interval after it, capped at the frames per call", () => {
    expect(sampleTimes({ intervalSec: 1.5, maxFrames: 3 })).toEqual([0, 1.5, 3]);
    expect(sampleTimes({})).toHaveLength(MEDIA_FRAME_LIMITS.maxFramesPerCall);
    expect(sampleTimes({ maxFrames: 99 })).toHaveLength(MEDIA_FRAME_LIMITS.maxFramesPerCall);
  });

  it("takes given times (the speech step's hook) sorted, once each, without negative or non-finite ones", () => {
    expect(sampleTimes({ times: [4, 1, 4, -1, Number.NaN, 2.5] })).toEqual([1, 2.5, 4]);
    expect(sampleTimes({ times: Array.from({ length: 20 }, (_, index) => index) })).toHaveLength(MEDIA_FRAME_LIMITS.maxFramesPerCall);
  });
});

describe("sampleMediaFrames", () => {
  it("takes JPEG frames of the picture at the asked media times, each inside the caps, and writes none without a store", async () => {
    const { page, close } = await open(video("clip"));
    try {
      const sample = await sampleMediaFrames(page.locator("#clip"), { times: [0.5, 1.5, 2.5, 5.5] });
      expect(sample.stop).toBe("done");
      expect(sample.evidence).toEqual([]);
      expect(sample.frames.map((frame) => [frame.id, frame.timeSec])).toEqual([["f1", 0.5], ["f2", 1.5], ["f3", 2.5], ["f4", 5.5]]);
      for (const frame of sample.frames) {
        const bytes = Buffer.from(frame.data, "base64");
        expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
        expect(bytes.length).toBeLessThanOrEqual(MEDIA_FRAME_LIMITS.maxFrameBytes);
        expect(frame).toMatchObject({ mediaType: "image/jpeg", ...FRAME_SIZE });
      }
      expect(await coloursOf(page, sample.frames)).toEqual(["red", "green", "blue", "cyan"]);
    } finally {
      await close();
    }
  });

  it("gives the same frames, bytes and times, for the same video in fresh pages: paused or playing, in view or not, one after another or side by side", async () => {
    const layouts = { top: video("clip"), below: `<div style="height:1500px"></div>${video("clip")}` };
    const run = async (layout: keyof typeof layouts, playing: boolean) => {
      const { page, close } = await open(layouts[layout]);
      try {
        if (playing) await page.evaluate(() => (document.getElementById("clip") as HTMLVideoElement).play());
        const sample = await sampleMediaFrames(page.locator("#clip"), { intervalSec: 1.25 });
        expect(sample.stop).toBe("done");
        return { frames: sample.frames.map(({ id, timeSec, data }) => ({ id, timeSec, data })), colours: await coloursOf(page, sample.frames) };
      } finally {
        await close();
      }
    };
    const first = await run("top", false);
    expect(first.frames.map((frame) => frame.timeSec)).toEqual([0, 1.25, 2.5, 3.75, 5]); // 6.25 and on are past the end
    expect(first.colours).toEqual(["red", "green", "blue", "yellow", "cyan"]);
    const cases: [keyof typeof layouts, boolean][] = [["top", false], ["top", true], ["below", false], ["below", true]];
    for (const [layout, playing] of cases) expect((await run(layout, playing)).frames, `${layout}, ${playing ? "playing" : "paused"}`).toEqual(first.frames);
    const sideBySide = await Promise.all(cases.map(([layout, playing]) => run(layout, playing)));
    sideBySide.forEach((result, index) => expect(result.frames, `side by side: ${cases[index]!.join(", ")}`).toEqual(first.frames));
  }, 90_000);

  it("puts the element back at its time, playing again if it was, and paused if it was", async () => {
    const { page, close } = await open(`${video("playing")}${video("paused")}`);
    try {
      await page.evaluate(async () => {
        const paused = document.getElementById("paused") as HTMLVideoElement;
        paused.currentTime = 3.2;
        await new Promise((resolve) => paused.addEventListener("seeked", resolve, { once: true }));
        await (document.getElementById("playing") as HTMLVideoElement).play();
      });
      const before = await playState(page, "playing");
      await sampleMediaFrames(page.locator("#playing"), { times: [4, 5] });
      const after = await playState(page, "playing");
      expect(after.paused).toBe(false);
      expect(after.time).toBeGreaterThanOrEqual(before.time);
      expect(after.time).toBeLessThan(before.time + 2); // back near where it was, not at 5 s

      await sampleMediaFrames(page.locator("#paused"), { times: [0, 1] });
      expect(await playState(page, "paused")).toEqual({ paused: true, time: 3.2 });
    } finally {
      await close();
    }
  });

  // Each device: the same frames, and the page keeps its size and device scale.
  const DEVICES: { name: string; context: BrowserContextOptions }[] = [
    { name: "desktop at a scale of 1", context: { viewport: { width: 1280, height: 800 } } },
    { name: "desktop at a scale of 2", context: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } },
    { name: "phone at a scale of 3", context: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
    { name: "phone at a scale of 2", context: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true } },
  ];
  it("leaves the page's size and device scale as they were, and gives the same frames at every device scale", async () => {
    const results: string[][] = [];
    for (const device of DEVICES) {
      const { page, close } = await open(video("clip", "width:200px;height:100px"), device.context);
      try {
        const before = await metrics(page);
        expect(before[2], device.name).toBe(device.context.deviceScaleFactor ?? 1);
        const first = await sampleMediaFrames(page.locator("#clip"), { times: [0.5, 1.5, 2.5] });
        const second = await sampleMediaFrames(page.locator("#clip"), { times: [3.5] });
        expect(await metrics(page), device.name).toEqual(before);
        const frames = [...first.frames, ...second.frames];
        expect(frames.map(({ width, height }) => ({ width, height })), device.name).toEqual(Array(4).fill(FRAME_SIZE));
        results.push(frames.map((frame) => frame.data));
      } finally {
        await close();
      }
    }
    for (const result of results.slice(1)) expect(result).toEqual(results[0]);
  }, 60_000);

  it("keeps a zoomed state in its zoom, with the same frames as without it", async () => {
    const { page, close } = await open(video("clip", "width:200px;height:100px"), { viewport: { width: 1280, height: 800 } });
    try {
      const before = await metrics(page);
      const plain = await sampleMediaFrames(page.locator("#clip"), { times: [1.5, 2.5] });
      const zoomed = await applyState(page, RUN_STATES["zoom-200"]);
      const inZoom = await sampleMediaFrames(page.locator("#clip"), { times: [1.5, 2.5] });
      expect(inZoom.frames).toEqual(plain.frames);
      expect(await coloursOf(page, inZoom.frames)).toEqual(["green", "blue"]);
      expect((await stateReached(page, RUN_STATES["zoom-200"])).reached).toBe(true);
      await zoomed.undo();
      expect(await metrics(page)).toEqual(before);
    } finally {
      await close();
    }
  });

  it("writes the frames only to a store that keeps screenshots", async () => {
    const { page, close } = await open(video("clip"));
    try {
      const refusing = spyStore(false);
      const kept = await sampleMediaFrames(page.locator("#clip"), { maxFrames: 2, evidence: refusing });
      expect(kept.frames).toHaveLength(2);
      expect(refusing.writes).toEqual([]);
      expect(kept.evidence).toEqual([]);

      const keeping = spyStore(true);
      const stored = await sampleMediaFrames(page.locator("#clip"), { maxFrames: 2, evidence: keeping, name: "video-1" });
      expect(keeping.writes).toEqual(["screenshot/video-1-frame-f1.jpg", "screenshot/video-1-frame-f2.jpg"]);
      expect(stored.evidence.map((ref) => ref.ref)).toEqual(["run-1/screenshot/video-1-frame-f1.jpg", "run-1/screenshot/video-1-frame-f2.jpg"]);
    } finally {
      await close();
    }
  });

  it("drops times past the end, and stops and says why for every element it can't take a true frame of", async () => {
    const { page, close } = await open(
      `${video("clip")}${video("whole", undefined, "/whole.webm")}${video("foreign", undefined, `${OTHER_ORIGIN}/colours.webm`)}` +
        `<video id="unloaded" muted preload="none" src="/colours.webm"></video><audio id="sound" preload="auto" src="/colours.webm"></audio><video id="stalled" muted src="/stall.webm"></video>` +
        `<video id="live" muted></video><canvas id="paint" width="16" height="9"></canvas>` +
        `<script>const paint = document.getElementById("paint"); const draw = () => { paint.getContext("2d").fillRect(0, 0, 16, 9); requestAnimationFrame(draw); }; draw(); document.getElementById("live").srcObject = paint.captureStream(5);</script>`,
    );
    try {
      const started = Date.now();
      expect(await sampleMediaFrames(page.locator("#clip"), { times: [1, 600] })).toMatchObject({ stop: "done", frames: [{ timeSec: 1 }] });
      expect(Date.now() - started).toBeLessThan(10_000); // no wait for a time that never comes

      expect(await sampleMediaFrames(page.locator("#whole"), { times: [2] })).toMatchObject({ frames: [], stop: "not_seekable" });
      expect(await sampleMediaFrames(page.locator("#foreign"), { times: [2] })).toMatchObject({ frames: [], stop: "cross_origin" });
      expect(await sampleMediaFrames(page.locator("#unloaded"), {})).toMatchObject({ frames: [], stop: "no_data" });
      expect(await page.evaluate(() => (document.getElementById("unloaded") as HTMLVideoElement).readyState)).toBe(0); // not loaded by the sampler
      expect(await sampleMediaFrames(page.locator("#sound"), {})).toMatchObject({ frames: [], stop: "no_picture" });
      await page.evaluate(() => (document.getElementById("live") as HTMLVideoElement).play());
      expect(await sampleMediaFrames(page.locator("#live"), {})).toMatchObject({ frames: [], stop: "live" });
      expect(await sampleMediaFrames(page.locator("#stalled"), { timeoutMs: 500 })).toMatchObject({ frames: [], stop: "timeout" });
      expect(await sampleMediaFrames(page.locator("#missing"), {})).toMatchObject({ frames: [], stop: "gone" });
    } finally {
      await close();
    }
  }, 30_000);
});
