// The media-frames probe (decision #285) on pages built in the test, with fake ffmpeg and
// whisper-cli on PATH for the speech-check probe it follows: frames over the speech found, else at
// fixed intervals; refs only in the result and its evidence, the pictures in memory, and written
// only to a store that keeps screenshots; the element cap and the frame caps.
// The test video (media/colours.webm, 6 s, 640×360) is described in media-frames.browser.test.ts.

import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page, Route } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EvidenceRef } from "@vedilo/shared";
import {
  captureTree,
  heldMediaFrames,
  MAX_FRAME_ELEMENTS,
  MEDIA_FRAME_LIMITS,
  mediaFramesProbe,
  MemoryEvidenceStore,
  observeMediaFrames,
  SpeechCassetteStore,
  speechProbe,
  sampleMediaFrames,
  SPEECH_FRAME_GAP_MS,
  speechSampleTimes,
  type EvidenceStore,
  type ObserveContext,
} from "../src/index.ts";
import { launch } from "./helpers.ts";
import { fakeTools, SPOKEN } from "./speech-fakes.ts";

const ORIGIN = "https://frames.test";
const COLOURS_WEBM = readFileSync(new URL("./media/colours.webm", import.meta.url));
const tools = fakeTools();
const cassetteDir = mkdtempSync(join(tmpdir(), "vedilo-frames-speech-"));
let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => {
  await browser?.close();
  tools.remove();
  rmSync(cassetteDir, { recursive: true, force: true });
});

/** The video with the byte range asked for, as a server that can be sought in answers. */
function serveVideo(route: Route): Promise<void> {
  const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers()["range"] ?? "");
  if (!range) return route.fulfill({ status: 200, contentType: "video/webm", headers: { "accept-ranges": "bytes" }, body: COLOURS_WEBM });
  const first = Number(range[1]);
  const last = range[2] ? Math.min(Number(range[2]), COLOURS_WEBM.length - 1) : COLOURS_WEBM.length - 1;
  return route.fulfill({ status: 206, contentType: "video/webm", headers: { "accept-ranges": "bytes", "content-range": `bytes ${first}-${last}/${COLOURS_WEBM.length}` }, body: COLOURS_WEBM.subarray(first, last + 1) });
}

async function open(body: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clips</title></head><body>${body}</body></html>`;
  await page.route(`${ORIGIN}/**`, (route) => (route.request().url().endsWith(".webm") ? serveVideo(route) : route.fulfill({ status: 200, contentType: "text/html", body: html })));
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Array.from(document.querySelectorAll("video[src]")).every((element) => (element as HTMLVideoElement).readyState >= 1));
  return { page, close: () => context.close() };
}

const SPEAKING = `<video controls preload="auto" src="/colours.webm" style="width:320px;height:180px"></video>`;
const speechOn = async (page: Page) => speechProbe(page, await captureTree(page), { mode: "live", env: tools.env, cassettes: new SpeechCassetteStore(cassetteDir) });
const sha = (data: string) => createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");
const storeThat = (keepsScreenshots: boolean): MemoryEvidenceStore & EvidenceStore => Object.assign(new MemoryEvidenceStore("run_frames"), { accepts: (kind: EvidenceRef["kind"]) => kind !== "screenshot" || keepsScreenshots });
const contextFor = (evidence: EvidenceStore): ObserveContext => ({ runId: "run_frames", flowId: "f", scenario: "initial-state", evidence, environment: { browser: "chromium", userAgent: "test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] }, steps: 0 });

describe("media-frames: where the frames are taken", () => {
  it("samples over the speech the speech-check probe found, and keeps the pictures in memory, by the refs it stores", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8, audioMs: 6000, sourceMs: 6000 });
    const { page, close } = await open(SPEAKING);
    try {
      const speech = await speechOn(page);
      expect(speech.elements[0]).toMatchObject({ speech: "found", firstWordMs: 120, lastWordMs: 1500 });
      const probe = await mediaFramesProbe(page, await captureTree(page), { speech: speech.elements });
      const [element, ...rest] = probe.elements;
      expect(rest).toEqual([]);
      expect(element).toMatchObject({ tag: "video", index: 0, times: "speech", speechFromMs: 120, speechToMs: 1500, stop: "done", dropped: 0 });
      expect(element!.frames.map((frame) => frame.timeSec)).toEqual(speechSampleTimes(speech.elements[0]!));
      expect(element!.frames.map((frame) => frame.timeSec)).toEqual([0.465, 1.155]);
      const held = heldMediaFrames(element!)!;
      expect(held.map((frame) => ({ id: frame.id, timeSec: frame.timeSec, mediaType: frame.mediaType, bytes: Buffer.from(frame.data, "base64").length, sha256: sha(frame.data) }))).toEqual(element!.frames);
      // The record is refs and facts only: no picture, no URL.
      const stored = JSON.stringify(probe);
      for (const frame of held) expect(stored).not.toContain(frame.data.slice(0, 64));
      expect(stored).not.toContain("colours.webm");
      expect(stored).not.toContain("Welcome");
    } finally {
      await close();
    }
  });

  it("samples 0 and every 2 s without a speech result for the element", async () => {
    const { page, close } = await open(SPEAKING);
    try {
      const probe = await mediaFramesProbe(page, await captureTree(page));
      expect(probe.elements[0]).toMatchObject({ times: "interval", stop: "done" });
      expect(probe.elements[0]!.frames.map((frame) => frame.timeSec)).toEqual([0, 2, 4]);
      expect(probe.elements[0]).not.toHaveProperty("speechFromMs");
    } finally {
      await close();
    }
  });

  it("takes each time in the middle of an equal part of the speech, off its edges, at most 8 and at least 0.5 s apart", () => {
    const cases: [number, number, number[]][] = [
      [1000, 1000, [1]],
      [1000, 1400, [1.2]],
      [0, 500, [0.25]],
      [0, 1000, [0.25, 0.75]],
      [120, 1480, [0.46, 1.14]],
      [0, 60_000, [3.75, 11.25, 18.75, 26.25, 33.75, 41.25, 48.75, 56.25]],
    ];
    for (const [firstWordMs, lastWordMs, times] of cases) expect(speechSampleTimes({ speech: "found", firstWordMs, lastWordMs })).toEqual(times);
    expect(speechSampleTimes({ speech: "none" })).toBeUndefined();
    expect(speechSampleTimes({ speech: "unclear" })).toBeUndefined();
  });

  it("keeps every time inside the speech and off its edges, for spans from 0 to 60 s", () => {
    const wrong: string[] = [];
    for (const from of [0, 37, 1000, 12_345]) {
      for (let span = 0; span <= 60_000; span += 7) {
        const times = speechSampleTimes({ speech: "found", firstWordMs: from, lastWordMs: from + span })!.map((time) => time * 1000);
        // Off the edges by at least half a part: a quarter second, or half the span when it is shorter than the gap.
        const margin = Math.min(span / 2, SPEECH_FRAME_GAP_MS / 2) - 1;
        const gaps = times.slice(1).map((time, index) => time - times[index]!);
        const ok = times.length >= 1 && times.length <= MEDIA_FRAME_LIMITS.maxFramesPerCall && times[0]! - from >= margin && from + span - times.at(-1)! >= margin && gaps.every((gap) => gap >= SPEECH_FRAME_GAP_MS - 1);
        if (!ok) wrong.push(`${from}+${span}: ${times.join(", ")}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("samples the video its record names when a video in an open shadow root comes before it", async () => {
    const shadow = `<div id="host"></div><script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<video muted></video>";</script>`;
    const { page, close } = await open(`${shadow}<video id="light" controls preload="auto" src="/colours.webm" style="width:320px;height:180px"></video>`);
    try {
      expect(await page.locator("audio, video").count()).toBe(2); // a locator would count the shadow video first
      const probe = await mediaFramesProbe(page, await captureTree(page));
      expect(probe.elements).toMatchObject([{ index: 0, times: "interval", stop: "done" }]);
      const direct = await sampleMediaFrames(page.locator("#light"), { times: probe.elements[0]!.frames.map((frame) => frame.timeSec) });
      expect(probe.elements[0]!.frames.map((frame) => frame.sha256)).toEqual(direct.frames.map((frame) => sha(frame.data)));
      expect(probe.elements[0]!.frames.length).toBeGreaterThan(0);
    } finally {
      await close();
    }
  });
});

describe("media-frames: what is kept", () => {
  it("writes frames only to a store that keeps screenshots, and stores no picture otherwise", async () => {
    for (const keepsScreenshots of [false, true]) {
      const { page, close } = await open(SPEAKING);
      const evidence = storeThat(keepsScreenshots);
      try {
        const observed = await observeMediaFrames(page, contextFor(evidence));
        const [probe] = observed.observation.browser.probes;
        if (probe?.kind !== "media-frames") throw new Error("no media-frames probe");
        const pictures = [...evidence.items.keys()].filter((ref) => ref.includes("/screenshot/"));
        expect({ keepsScreenshots, pictures: pictures.length }).toEqual({ keepsScreenshots, pictures: keepsScreenshots ? probe.elements[0]!.frames.length : 0 });
        expect(probe.evidence[0]).toEqual({ kind: "tree_diff", ref: "run_frames/tree_diff/f-s1-media-frames.json" });
        const text = [JSON.stringify(observed.observation), ...[...evidence.items.entries()].filter(([ref]) => !ref.includes("/screenshot/")).map(([, item]) => (typeof item === "string" ? item : Buffer.from(item).toString("latin1")))].join("\n");
        for (const frame of heldMediaFrames(probe.elements[0]!)!) expect(text).not.toContain(frame.data.slice(0, 64));
        expect(text).not.toContain("colours.webm");
      } finally {
        await close();
      }
    }
  });

  it("samples at most three video elements, skips those it can't sample, and keeps each call inside the frame caps", async () => {
    const videos = Array.from({ length: MAX_FRAME_ELEMENTS + 1 }, () => SPEAKING).join("");
    const { page, close } = await open(`<video></video><audio controls src="/colours.webm"></audio>${videos}`);
    try {
      const probe = await mediaFramesProbe(page, await captureTree(page));
      expect(probe.elements.map((element) => element.notSampled ?? element.stop)).toEqual(["no-source", "done", "done", "done", "past-limit"]);
      for (const element of probe.elements) {
        expect(element.frames.length).toBeLessThanOrEqual(MEDIA_FRAME_LIMITS.maxFramesPerCall);
        for (const frame of element.frames) expect(frame.bytes).toBeLessThanOrEqual(MEDIA_FRAME_LIMITS.maxFrameBytes);
      }
    } finally {
      await close();
    }
  });

  it("finds no element on a page with no video", async () => {
    const { page, close } = await open(`<p>${randomBytes(4).toString("hex")}</p><audio controls src="/colours.webm"></audio>`);
    try {
      expect((await mediaFramesProbe(page, await captureTree(page))).elements).toEqual([]);
    } finally {
      await close();
    }
  });
});
