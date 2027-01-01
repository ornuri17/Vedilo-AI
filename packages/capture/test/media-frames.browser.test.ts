// The media frame sampler (decision #272): frames at the element's own times, inside the caps, in
// memory only unless the evidence store keeps screenshots. The test pages play a canvas stream whose
// colour changes every second, so each frame's colour shows which moment it is of. Each frame is
// decoded by the browser itself (an <img> drawn to a canvas), not by the sampler's code.

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright";
import { RUN_STATES } from "@vedilo/shared";
import { applyState, MEDIA_FRAME_LIMITS, MemoryEvidenceStore, sampleMediaFrames, sampleTimes, stateReached, type EvidenceStore, type MediaFrame } from "../src/index.ts";
import { launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/** A video of a canvas that is red for its first second, then green, then blue, and so on. */
const COLOUR_VIDEO = (style = "width:480px;height:270px") => `
<video id="clip" muted style="${style}"></video>
<canvas id="paint" width="160" height="90" hidden></canvas>
<script>
  const canvas = document.getElementById("paint");
  const context = canvas.getContext("2d");
  const colours = ["#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff", "#00ffff"];
  const start = performance.now();
  const paint = () => {
    const second = Math.floor((performance.now() - start) / 1000);
    context.fillStyle = colours[second % colours.length];
    context.fillRect(0, 0, 160, 90);
    requestAnimationFrame(paint);
  };
  paint();
  document.getElementById("clip").srcObject = canvas.captureStream(30);
</script>`;

/** Starts the test page's own video, as the caller of the sampler does. */
const play = (page: Page) => page.evaluate(() => (document.getElementById("clip") as HTMLVideoElement).play());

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

const dominant = ([r, g, b]: [number, number, number]) => (r > 180 && g < 80 && b < 80 ? "red" : g > 180 && r < 80 && b < 80 ? "green" : b > 180 && r < 80 && g < 80 ? "blue" : "other");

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
  it("takes JPEG frames of the playing element at its own times, each inside the caps, and writes none without a store", async () => {
    const { page, close } = await openHtml(browser, COLOUR_VIDEO());
    try {
      await play(page);
      const sample = await sampleMediaFrames(page.locator("#clip"), { intervalSec: 1, maxFrames: 3 });
      expect(sample.stop).toBe("done");
      expect(sample.evidence).toEqual([]);
      expect(sample.frames.map((frame) => frame.id)).toEqual(["f1", "f2", "f3"]);
      const times = sample.frames.map((frame) => frame.timeSec);
      expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(1);
      expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(0.9);
      for (const frame of sample.frames) {
        const bytes = Buffer.from(frame.data, "base64");
        expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
        expect(bytes.length).toBeLessThanOrEqual(MEDIA_FRAME_LIMITS.maxFrameBytes);
        expect(Math.max(frame.width, frame.height)).toBeLessThanOrEqual(MEDIA_FRAME_LIMITS.maxEdgePx);
        expect(frame).toMatchObject({ mediaType: "image/jpeg", width: 480, height: 270 });
      }
      // One frame a second into a picture that changes colour every second: the frames differ.
      const colours = await Promise.all(sample.frames.map((frame) => middleColour(page, frame)));
      expect(new Set(colours.map(dominant)).size).toBeGreaterThanOrEqual(2);
      expect(colours.map(dominant)).not.toContain("other");
    } finally {
      await close();
    }
  });

  it("scales a large element down to the long-edge cap and shoots it where it is after a scroll", async () => {
    const { page, close } = await openHtml(browser, `<div style="height:900px"></div>${COLOUR_VIDEO("width:1200px;height:600px")}`, { width: 1280, height: 800 });
    try {
      await page.evaluate(() => window.scrollTo(0, 800));
      await play(page);
      const sample = await sampleMediaFrames(page.locator("#clip"), { maxFrames: 1 });
      expect(sample.stop).toBe("done");
      const [frame] = sample.frames;
      expect(frame).toMatchObject({ width: 512, height: 256 });
      expect(dominant(await middleColour(page, frame!))).toBe("red"); // the video, not the empty block above it
    } finally {
      await close();
    }
  });

  it("leaves the page's size and scale as they were, and a zoomed state in its zoom, with frames at the zoom's pixels", async () => {
    const { page, close } = await openHtml(browser, COLOUR_VIDEO("width:200px;height:100px"), { width: 1280, height: 800 });
    try {
      const size = () => page.evaluate(() => [window.innerWidth, window.innerHeight, window.devicePixelRatio]);
      const before = await size();
      await play(page);
      const plain = await sampleMediaFrames(page.locator("#clip"), { maxFrames: 1 });
      expect(plain.frames[0]).toMatchObject({ width: 200, height: 100 });
      expect(await size()).toEqual(before);

      const zoomed = await applyState(page, RUN_STATES["zoom-200"]);
      const inZoom = await sampleMediaFrames(page.locator("#clip"), { maxFrames: 1 });
      expect(inZoom.frames[0]).toMatchObject({ width: 400, height: 200 });
      expect(dominant(await middleColour(page, inZoom.frames[0]!))).not.toBe("other");
      expect((await stateReached(page, RUN_STATES["zoom-200"])).reached).toBe(true);
      await zoomed.undo();
      expect(await size()).toEqual(before);
    } finally {
      await close();
    }
  });

  it("writes the frames only to a store that keeps screenshots", async () => {
    const { page, close } = await openHtml(browser, COLOUR_VIDEO());
    try {
      await play(page);
      const refusing = spyStore(false);
      const kept = await sampleMediaFrames(page.locator("#clip"), { maxFrames: 2, intervalSec: 0.2, evidence: refusing });
      expect(kept.frames).toHaveLength(2);
      expect(refusing.writes).toEqual([]);
      expect(kept.evidence).toEqual([]);

      const keeping = spyStore(true);
      const stored = await sampleMediaFrames(page.locator("#clip"), { maxFrames: 2, intervalSec: 0.2, evidence: keeping, name: "video-1" });
      expect(keeping.writes).toEqual(["screenshot/video-1-frame-f1.jpg", "screenshot/video-1-frame-f2.jpg"]);
      expect(stored.evidence.map((ref) => ref.ref)).toEqual(["run-1/screenshot/video-1-frame-f1.jpg", "run-1/screenshot/video-1-frame-f2.jpg"]);
    } finally {
      await close();
    }
  });

  it("stops and says why when the element is paused, ended, out of view or the wait runs out", async () => {
    const webm = readFileSync(new URL("./media/picture-only.webm", import.meta.url));
    const { page, close } = await openHtml(browser, `${COLOUR_VIDEO()}<div style="height:2000px"></div><video id="far" muted src="data:video/webm;base64,${webm.toString("base64")}"></video><video id="short" muted src="data:video/webm;base64,${webm.toString("base64")}"></video>`);
    try {
      const paused = await sampleMediaFrames(page.locator("#clip"), { maxFrames: 2 });
      expect(paused).toMatchObject({ frames: [], stop: "paused" });

      await play(page);
      const timedOut = await sampleMediaFrames(page.locator("#clip"), { times: [0, 600], timeoutMs: 500 });
      expect(timedOut.frames).toHaveLength(1);
      expect(timedOut.stop).toBe("timeout");

      await page.evaluate(() => (document.getElementById("far") as HTMLVideoElement).play());
      const offscreen = await sampleMediaFrames(page.locator("#far"), { maxFrames: 2 });
      expect(offscreen).toMatchObject({ frames: [], stop: "not_in_view" });

      // The one-second clip ends before its fifth second.
      await page.evaluate(() => {
        const short = document.getElementById("short") as HTMLVideoElement;
        short.scrollIntoView();
        return short.play();
      });
      const ended = await sampleMediaFrames(page.locator("#short"), { times: [0, 5] });
      expect(ended.stop).toBe("ended");
      expect(ended.frames.length).toBeLessThanOrEqual(1);

      const gone = await sampleMediaFrames(page.locator("#missing"), {});
      expect(gone).toMatchObject({ frames: [], stop: "gone" });
    } finally {
      await close();
    }
  }, 30_000);
});
