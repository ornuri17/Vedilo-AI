// Capture waits for native media players to build their controls (#298). Chromium lays out an
// <audio controls> or <video controls> player a frame or two after load, so a read right after load
// could hold only the scrubber and "show more media controls". Every read here is taken right after
// load, when that happens, and must hold the player's whole control set for its media state. Pages are
// written from the behaviour under test; the media are the tone built in helpers.ts and the test's
// own clip.

import { readFileSync } from "node:fs";
import type { A11ySnapshot } from "@vedilo/shared";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RUN_STATES } from "@vedilo/shared";
import { applyState, captureTree, PLAYER_SETTLE_CAP_MS } from "../src/index.ts";
import { cdpSession } from "../src/cdp.ts";
import { launch, ORIGIN, toneWav } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

const TONE = `data:audio/wav;base64,${toneWav(2).toString("base64")}`;
const CLIP = readFileSync(new URL("./media/tone-and-picture.webm", import.meta.url));
const CLIP_URL = `data:video/webm;base64,${CLIP.toString("base64")}`;
/** Longer than any read here takes: a video asking for /late.webm has no metadata while it is read. */
const HELD_MS = 5000;
const READS = 32;
const AT_ONCE = 4;

/** Loads `body` at `viewport` (1280 by 800 unless given), with /late.webm answered only after HELD_MS. */
async function open(body: string, waitUntil: "load" | "domcontentloaded" = "load", viewport = { width: 1280, height: 800 }): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Players</title></head><body><main>${body}</main></body></html>`;
  await page.route(`${ORIGIN}/late.webm`, async (route) => {
    await new Promise((done) => setTimeout(done, HELD_MS));
    await route.fulfill({ status: 200, contentType: "video/webm", body: CLIP }).catch(() => undefined);
  });
  await page.route(`${ORIGIN}/`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/`, { waitUntil });
  return { page, close: () => context.close() };
}

// A player's state renames some of its controls; the set is the same.
const STATE_NAMES: Record<string, string> = { pause: "play", unmute: "mute", "exit full screen": "enter full screen" };

/** Each media element's controls (buttons and sliders), by role and name, in document order. */
function controlSets(snapshot: A11ySnapshot): string[] {
  const media = snapshot.order.filter((key) => ["audio", "video"].includes(snapshot.nodes[key]!.dom?.tag ?? ""));
  return media.map((key) => {
    const controls: string[] = [];
    const walk = (at: string) => {
      for (const child of snapshot.nodes[at]!.children) {
        const node = snapshot.nodes[child]!;
        if (node.role === "button" || node.role === "slider") controls.push(`${node.role} ${STATE_NAMES[node.name] ?? node.name}`);
        walk(child);
      }
    };
    walk(key);
    return `${snapshot.nodes[key]!.dom!.tag}: ${controls.join(", ")}`;
  });
}

/** Counts the page's tree reads on the session capture uses. */
async function countTreeReads(page: Page): Promise<{ reads(): number }> {
  const cdp = await cdpSession(page);
  const send = cdp.send.bind(cdp);
  let reads = 0;
  cdp.send = ((method: string, params?: object) => {
    if (method === "Accessibility.getFullAXTree") reads += 1;
    return send(method as never, params as never);
  }) as typeof cdp.send;
  return { reads: () => reads };
}

const AUDIO = `button play, slider audio time scrubber, slider volume, button mute, button show more media controls`;
const VIDEO = `button play, slider volume, button mute, button enter full screen, button show more media controls, slider video time scrubber`;
const VIDEO_NO_METADATA = `button play, button mute, button enter full screen, button show more media controls, slider video time scrubber`;

describe("a read right after load holds every player's whole control set", () => {
  const pages = [
    { name: "loaded audio and video", body: `<audio controls src="${TONE}"></audio><video controls width="400" src="${CLIP_URL}"></video>`, sets: [`audio: ${AUDIO}`, `video: ${VIDEO}`] },
    // The browser shows a volume slider only once the metadata says there is sound: until then the player is whole without it.
    // The load event would wait for the video, so the read comes at DOMContentLoaded.
    { name: "a video whose metadata comes late", body: `<video controls width="400" src="/late.webm"></video>`, waitUntil: "domcontentloaded" as const, sets: [`video: ${VIDEO_NO_METADATA}`] },
    { name: "autoplaying audio and muted video", body: `<audio controls autoplay loop src="${TONE}"></audio><video controls autoplay muted loop width="400" src="${CLIP_URL}"></video>`, sets: [`audio: ${AUDIO}`, `video: ${VIDEO}`] },
  ];
  for (const example of pages) {
    it(`${example.name}: ${READS} reads`, { timeout: 180_000 }, async () => {
      // A few pages load at once: the early read that misses controls comes on a busy machine.
      const readOnce = async () => {
        const { page, close } = await open(example.body, example.waitUntil);
        const { snapshot } = await captureTree(page);
        await close();
        return [...controlSets(snapshot), ...(snapshot.playersBuilding ? ["still building"] : [])];
      };
      const seen: string[][] = [];
      for (let batch = 0; batch < READS / AT_ONCE; batch += 1) seen.push(...(await Promise.all(Array.from({ length: AT_ONCE }, readOnce))));
      expect(seen).toEqual(Array.from({ length: READS }, () => example.sets));
    });
  }
});

describe("what the wait costs", () => {
  it("reads a page with no player once", async () => {
    const { page, close } = await open(`<p>No player here.</p><video width="200" src="${CLIP_URL}"></video><audio src="${TONE}"></audio>`);
    const counter = await countTreeReads(page);
    const { snapshot } = await captureTree(page);
    expect(counter.reads()).toBe(1);
    expect(snapshot.playersBuilding).toBeUndefined();
    await close();
  });

  it("reads again only until the player is settled, then once per capture, also after a route change in the page, and again after a navigation", async () => {
    const { page, close } = await open(`<audio controls src="${TONE}"></audio>`);
    const counter = await countTreeReads(page);
    await captureTree(page);
    const first = counter.reads();
    expect(first).toBeGreaterThanOrEqual(2);
    await captureTree(page);
    expect(counter.reads() - first).toBe(1);
    // A same-document navigation (a single-page app's route change) leaves the player as it was.
    await page.evaluate(() => history.pushState({}, "", "/next"));
    const routed = counter.reads();
    await captureTree(page);
    expect(counter.reads() - routed).toBe(1);
    await page.goto(`${ORIGIN}/`);
    const before = counter.reads();
    const { snapshot } = await captureTree(page);
    expect(counter.reads() - before).toBeGreaterThanOrEqual(2);
    expect(controlSets(snapshot)).toEqual([`audio: ${AUDIO}`]);
    await close();
  });

  it("names a player whose controls never settle once the cap runs out, and still returns the tree", async () => {
    // The page puts a new player in the old one's place every few milliseconds, so no two reads hold the same one.
    const { page, close } = await open(`<div id="holder"><audio controls src="${TONE}"></audio></div>
      <script>
        const holder = document.getElementById("holder");
        setInterval(() => { holder.innerHTML = '<audio controls src="${TONE}"></audio>'; }, 4);
      </script>`);
    const started = Date.now();
    const { snapshot } = await captureTree(page);
    const elapsed = Date.now() - started;
    const audio = snapshot.order.filter((key) => snapshot.nodes[key]!.dom?.tag === "audio");
    expect(audio).toHaveLength(1);
    expect(snapshot.playersBuilding).toEqual(audio);
    expect(elapsed).toBeGreaterThanOrEqual(PLAYER_SETTLE_CAP_MS);
    // Bounded: the cap plus a last read and a frame wait, not a wait for ever.
    expect(elapsed).toBeLessThan(PLAYER_SETTLE_CAP_MS + 5000);
    await close();
  });

  it("waits for a player in a frame too, and names it by its key in the frame", async () => {
    const { page, close } = await open(`<iframe title="Player" width="600" height="200" srcdoc='<!doctype html><html lang="en"><title>In a frame</title><body><div id="holder"></div><script>
        const holder = document.getElementById("holder");
        setInterval(() => { holder.innerHTML = "<audio controls></audio>"; }, 4);
      </script></body>'></iframe>`);
    const { snapshot } = await captureTree(page);
    const audio = snapshot.order.filter((key) => snapshot.nodes[key]!.dom?.tag === "audio");
    expect(audio).toHaveLength(1);
    expect(audio[0]).toContain("_");
    expect(snapshot.playersBuilding).toEqual(audio);
    await close();
  });

  it("leaves out a player that settled, and names only the one still changing", async () => {
    const { page, close } = await open(`<p><audio controls src="${TONE}"></audio></p><div id="holder"><video controls width="300" src="${CLIP_URL}"></video></div>
      <script>
        const holder = document.getElementById("holder");
        setInterval(() => { holder.innerHTML = '<video controls width="300" src="${CLIP_URL}"></video>'; }, 4);
      </script>`);
    const { snapshot } = await captureTree(page);
    const video = snapshot.order.filter((key) => snapshot.nodes[key]!.dom?.tag === "video");
    expect(snapshot.playersBuilding).toEqual(video);
    await close();
  });
});

describe("a read right after a settled player changes size holds its controls for the new size", () => {
  // The browser rebuilds a player's controls a frame after its size changes, so the first read after
  // a resize used to equal the set seen settled before it. Each case settles the player, changes its
  // size, reads at once, and compares that read with the player's set half a second later. Sizes run
  // from wide to narrow enough to drop controls, and back, by the viewport, the zoom and the page's CSS.
  const resizes: { name: string; body: string; viewport?: { width: number; height: number }; resize(page: Page): Promise<unknown> }[] = [
    ...[90, 105, 120].map((width) => ({
      name: `the viewport goes from 1280 to ${width} px`,
      body: `<audio controls style="width:100%" src="${TONE}"></audio>`,
      resize: (page: Page) => page.setViewportSize({ width, height: 800 }),
    })),
    {
      name: "the viewport goes from 120 to 1280 px",
      body: `<audio controls style="width:100%" src="${TONE}"></audio>`,
      viewport: { width: 120, height: 800 },
      resize: (page: Page) => page.setViewportSize({ width: 1280, height: 800 }),
    },
    ...[50, 70, 100].map((width) => ({
      name: `the page sets the audio's width to ${width} px`,
      body: `<audio controls style="width:100%" src="${TONE}"></audio>`,
      resize: (page: Page) => page.evaluate((px) => (document.querySelector("audio")!.style.width = `${px}px`), width),
    })),
    {
      name: "the page sets the audio's width from 70 to 600 px",
      body: `<audio controls style="width:70px" src="${TONE}"></audio>`,
      resize: (page: Page) => page.evaluate(() => (document.querySelector("audio")!.style.width = "600px")),
    },
    {
      name: "the page sets the video's width from 400 to 90 px",
      body: `<video controls width="400" src="${CLIP_URL}"></video>`,
      resize: (page: Page) => page.evaluate(() => document.querySelector("video")!.setAttribute("width", "90")),
    },
    {
      name: "the page goes to 200% zoom",
      body: `<audio controls style="width:12vw" src="${TONE}"></audio>`,
      resize: (page: Page) => applyState(page, RUN_STATES["zoom-200"]),
    },
  ];
  const TIMES = 4;
  for (const example of resizes) {
    it(`${example.name}: ${TIMES} times`, { timeout: 60_000 }, async () => {
      for (let time = 0; time < TIMES; time += 1) {
        const { page, close } = await open(example.body, "load", example.viewport);
        const before = controlSets((await captureTree(page)).snapshot);
        await example.resize(page);
        const { snapshot } = await captureTree(page);
        await page.waitForTimeout(500);
        const after = controlSets((await captureTree(page)).snapshot);
        await close();
        // The case must change the player's controls, or it proves nothing.
        expect(after).not.toEqual(before);
        // A read may say the player is still building; it must never hold the old set as if it were settled.
        if (!snapshot.playersBuilding) expect(controlSets(snapshot)).toEqual(after);
      }
    });
  }
});
