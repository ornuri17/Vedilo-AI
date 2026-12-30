// The media and refresh groups of the view facts (decision #172) on pages built in the test: what
// they read about each audio and video element and the page's meta refresh, what they never keep (a
// source, a URL, a label's or the page's text), and that reading changes nothing on the page.
//
// The two clips in test/media/ were made here with ffmpeg, from a test pattern and a sine tone:
//   ffmpeg -f lavfi -i "color=c=blue:s=16x16:d=1:r=5" -f lavfi -i "sine=f=440:d=1:r=8000" -c:v libvpx -b:v 20k -c:a libopus -b:a 6k -ac 1 -shortest tone-and-picture.webm
//   ffmpeg -f lavfi -i "color=c=blue:s=16x16:d=1:r=5" -c:v libvpx -b:v 20k picture-only.webm

import { readFileSync } from "node:fs";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MediaElementFacts, ViewFacts } from "@ally-ai/shared";
import { captureTree, readViewFacts } from "../src/index.ts";
import { keyOf, launch, toneWav } from "./helpers.ts";

const ORIGIN = "https://media-facts.test";
const CLIPS: Record<string, Buffer> = {
  "tone-and-picture.webm": readFileSync(new URL("./media/tone-and-picture.webm", import.meta.url)),
  "picture-only.webm": readFileSync(new URL("./media/picture-only.webm", import.meta.url)),
};

let browser: Browser;
let tracksOn: Browser;
beforeAll(async () => {
  browser = await launch();
  // The launch flag card L8 adds to the harness, so Chromium lists a file's audio and video tracks.
  tracksOn = await launch({ args: ["--enable-blink-features=AudioVideoTracks"] });
});
afterAll(async () => {
  await browser?.close();
  await tracksOn?.close();
});

/** Serves `html` at the origin's root, the clips and a 2 s tone.wav by name, and answers /stay with 204. */
async function open(on: Browser, html: string, path = "/"): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await on.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    // No Content: a navigation to it is dropped, so a refresh to it never leaves the page.
    if (name === "stay") return route.fulfill({ status: 204 });
    if (CLIPS[name]) return route.fulfill({ status: 200, contentType: "video/webm", body: CLIPS[name] });
    if (name === "tone.wav") return route.fulfill({ status: 200, contentType: "audio/wav", body: toneWav(2) });
    if (name.endsWith(".vtt")) return route.fulfill({ status: 200, contentType: "text/vtt", body: "WEBVTT\n" });
    return route.fulfill({ status: 200, contentType: "text/html", body: html });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return { page, close: () => context.close() };
}

const doc = (body: string, head = "") => `<!doctype html><html lang="en"><head><title>Media</title>${head}</head><body>${body}</body></html>`;

/** Reads the facts of `html` once every media element has its metadata (or `wait` is false), with the tree. */
async function factsOf(html: string, { on = browser, wait = true }: { on?: Browser; wait?: boolean } = {}): Promise<{ facts: ViewFacts; keys: (role: string, name: string) => string }> {
  const { page, close } = await open(on, html);
  try {
    if (wait) await page.waitForFunction(() => Array.from(document.querySelectorAll("audio, video")).every((media) => (media as HTMLMediaElement).readyState >= 2 || (media as HTMLMediaElement).srcObject !== null || (media as HTMLMediaElement).networkState === 3), undefined, { timeout: 15_000 });
    const tree = await captureTree(page);
    const facts = await readViewFacts(page, { tree, resampleMs: 100 });
    return { facts, keys: (role, name) => keyOf(tree.snapshot, role, name) };
  } finally {
    await close();
  }
}
const mediaOf = async (html: string, options?: { on?: Browser; wait?: boolean }): Promise<MediaElementFacts[]> => (await factsOf(html, options)).facts.media!.elements;

describe("media facts: sound and picture", () => {
  it("reads a video with sound and a picture, and no tracks, without the launch flag", async () => {
    const [video] = await mediaOf(doc(`<figure><video src="/tone-and-picture.webm" preload="auto"></video></figure>`));
    expect(video).toMatchObject({ tag: "video", index: 0, controls: false, autoplay: false, muted: false, loop: false, hidden: false, noSource: false, stream: false, live: false, hasAudio: true, hasVideo: true, tracks: [], section: "figure", nearby: [], nearbyNotRead: 0, describedBy: [], details: [] });
  });

  it("tells a video with no sound only with the launch flag; without it the sound is unknown", async () => {
    const html = doc(`<video src="/picture-only.webm" preload="auto"></video>`);
    expect((await mediaOf(html))[0]).toMatchObject({ hasAudio: "unknown", hasVideo: true });
    expect((await mediaOf(html, { on: tracksOn }))[0]).toMatchObject({ hasAudio: false, hasVideo: true });
    expect((await mediaOf(doc(`<video src="/tone-and-picture.webm" preload="auto"></video>`), { on: tracksOn }))[0]).toMatchObject({ hasAudio: true, hasVideo: true });
  });

  it("reads both as unknown before metadata has loaded, with the flag too", async () => {
    const [video] = await mediaOf(doc(`<video src="/tone-and-picture.webm" preload="none"></video>`), { on: tracksOn, wait: false });
    expect(video).toMatchObject({ hasAudio: "unknown", hasVideo: "unknown", noSource: false });
  });

  it("reads audio as having no picture, and a sound file in a video element as having none either", async () => {
    expect((await mediaOf(doc(`<audio src="/tone.wav" preload="auto"></audio>`)))[0]).toMatchObject({ tag: "audio", hasAudio: true, hasVideo: false });
    expect((await mediaOf(doc(`<video src="/tone.wav" preload="auto"></video>`)))[0]).toMatchObject({ tag: "video", hasAudio: true, hasVideo: false });
  });

  it("marks media with nothing to play", async () => {
    expect((await mediaOf(doc(`<video></video>`), { wait: false }))[0]).toMatchObject({ noSource: true, hasAudio: "unknown", hasVideo: "unknown" });
  });
});

describe("media facts: live", () => {
  const stream = (withSound: boolean) =>
    doc(`<section><video id="live" autoplay muted></video><canvas id="c" width="16" height="16"></canvas></section><script>
      const canvas = document.getElementById("c"); canvas.getContext("2d").fillRect(0, 0, 16, 16);
      const tracks = canvas.captureStream(5).getVideoTracks();
      ${withSound ? "tracks.push(...new AudioContext().createMediaStreamDestination().stream.getAudioTracks());" : ""}
      document.getElementById("live").srcObject = new MediaStream(tracks);
    </script>`);

  it("reads a captureStream video as a live stream, with sound only when the stream has an audio track", async () => {
    const [silent] = await mediaOf(stream(false));
    expect(silent).toMatchObject({ stream: true, live: true, hasAudio: false, hasVideo: true, noSource: false, autoplay: true, muted: true });
    expect((await mediaOf(stream(true)))[0]).toMatchObject({ stream: true, live: true, hasAudio: true, hasVideo: true });
  });
});

describe("media facts: tracks, neighbours and references", () => {
  it("reads each track's kind, language and whether it has a label, never its src or label text", async () => {
    const { facts } = await factsOf(doc(`<video controls src="/tone-and-picture.webm" preload="auto">
        <track kind="captions" srclang="en" label="English captions" src="/captions.vtt?token=s3cr3t-in-the-url">
        <track kind="descriptions" srclang="sam@example.com" src="/described.vtt">
        <track kind="nonsense" src="/x.vtt"><track srclang="de" label=" "><track kind="captions" src="">
      </video><script>document.querySelector("video").addTextTrack("subtitles", "Français", "fr");</script>`));
    expect(facts.media!.elements[0]!.tracks).toEqual([
      { kind: "captions", srclang: "en", labelled: true, empty: false },
      { kind: "descriptions", srclang: null, labelled: false, empty: false },
      { kind: "metadata", srclang: null, labelled: false, empty: false },
      { kind: "subtitles", srclang: "de", labelled: false, empty: true },
      { kind: "captions", srclang: null, labelled: false, empty: true },
      { kind: "subtitles", srclang: "fr", labelled: true, empty: false },
    ]);
    expect(JSON.stringify(facts)).not.toMatch(/vtt|token|s3cr3t|example\.com|English captions|Français|webm|media-facts\.test/);
  });

  it("keys the links and buttons in the media's section and not the ones outside it", async () => {
    const { facts, keys } = await factsOf(doc(`<a href="/elsewhere">Outside</a>
      <section><h2>Episode 1</h2><audio controls src="/tone.wav" preload="auto"><a href="/fallback">Fallback</a></audio>
        <p><a href="/transcript">Read the transcript</a> <button>Download</button> <a>No href</a></p></section>
      <button>Also outside</button>`));
    const [audio] = facts.media!.elements;
    expect(audio!.section).toBe("section");
    expect(audio!.nearby).toEqual([{ key: keys("link", "Read the transcript") }, { key: keys("button", "Download") }]);
    expect(audio!.key).toBeDefined();
    expect(JSON.stringify(facts.media)).not.toMatch(/transcript|Download|Episode/i);
  });

  it("takes the body as the section when nothing closer is one, keeps no key for a link outside the tree, and counts past ten", async () => {
    const links = Array.from({ length: 12 }, (_, index) => `<a href="/page-${index}">Page ${index}</a>`).join(" ");
    const [audio] = await mediaOf(doc(`<div><audio src="/tone.wav" preload="auto"></audio></div><a href="/hidden" aria-hidden="true" style="display:none">Hidden</a> ${links}`));
    expect(audio!.section).toBe("body");
    expect(audio!.key).toBeUndefined();
    expect(audio!.nearby).toHaveLength(10);
    expect(audio!.nearby[0]).toEqual({});
    expect(audio!.nearby.slice(1).every((entry) => entry.key !== undefined)).toBe(true);
    expect(audio!.nearbyNotRead).toBe(3);
  });

  it("names a section found by its role with the role, not the page's tag", async () => {
    const [video] = await mediaOf(doc(`<x-player-region role="region" aria-label="Player"><video src="/tone-and-picture.webm" preload="auto"></video><a href="/t">Transcript</a></x-player-region>`));
    expect(video!.section).toBe("role=region");
    expect(video!.nearby).toHaveLength(1);
  });

  it("keys the targets of aria-describedby and aria-details that exist, a hidden one with no key", async () => {
    const { facts, keys } = await factsOf(doc(`<main><video controls src="/tone-and-picture.webm" preload="auto" aria-describedby="shown hidden missing" aria-details="more"></video>
      <p id="shown">A short summary</p><p id="hidden" hidden>Said when focused</p><section id="more" aria-label="Full description"><p>Long text</p></section></main>`));
    const [video] = facts.media!.elements;
    expect(video!.section).toBe("main");
    // "missing" names no element, so it isn't listed; "hidden" describes the video but isn't in the tree.
    expect(video!.describedBy).toHaveLength(2);
    expect(video!.describedBy[0]!.key).toEqual(expect.any(String));
    expect(video!.describedBy[1]).toEqual({});
    expect(video!.details).toEqual([{ key: keys("region", "Full description") }]);
  });

  it("reads a media element the author hides from assistive technology", async () => {
    const elements = await mediaOf(doc(`<div aria-hidden="true"><video src="/picture-only.webm" autoplay muted loop></video></div><video role="presentation" src="/picture-only.webm"></video><video src="/picture-only.webm"></video>`));
    expect(elements.map((media) => media.hidden)).toEqual([true, true, false]);
    expect(elements[0]).toMatchObject({ autoplay: true, muted: true, loop: true, controls: false });
    expect(elements.map((media) => media.index)).toEqual([0, 1, 2]);
  });
});

describe("media facts: reading changes nothing", () => {
  it("leaves the DOM, the focus and the media's state as they were, and costs nothing on a page with no media", async () => {
    const { page, close } = await open(browser, doc(`<section><video controls src="/tone-and-picture.webm" preload="auto" aria-describedby="d"></video><p id="d">About it</p><button>Play</button></section>`));
    try {
      await page.waitForFunction(() => (document.querySelector("video") as HTMLVideoElement).readyState >= 2);
      await page.focus("button");
      const state = () => page.evaluate(() => {
        const video = document.querySelector("video") as HTMLVideoElement;
        return [document.documentElement.outerHTML, document.activeElement?.tagName, video.paused, video.currentTime, video.muted, video.textTracks.length];
      });
      const before = await state();
      const facts = await readViewFacts(page, { resampleMs: 100 });
      expect(facts.media!.elements).toHaveLength(1);
      expect(await state()).toEqual(before);
    } finally {
      await close();
    }
    const { facts } = await factsOf(doc(`<main><p>No media</p></main>`), { wait: false });
    expect(facts.media).toEqual({ elements: [], elementsNotRead: 0 });
  });
});

describe("refresh facts", () => {
  const refreshOf = async (head: string, path = "/") => {
    const { page, close } = await open(browser, doc("<main><p>Hi</p></main>", head), path);
    try {
      return (await readViewFacts(page, { resampleMs: 100 })).refresh;
    } finally {
      await close();
    }
  };

  it("reads a redirect after 300 s, and never its URL", async () => {
    const refresh = await refreshOf(`<meta http-equiv="refresh" content="300; url=/next?token=s3cr3t-value&user=sam%40example.com">`);
    expect(refresh).toEqual({ meta: { delaySeconds: 300, kind: "redirect", sameOrigin: true }, ignored: 0 });
    expect(JSON.stringify(refresh)).not.toMatch(/next|token|s3cr3t|example/);
  });

  it("tells a redirect to another origin, and a reload (no URL, or the page's own URL)", async () => {
    expect((await refreshOf(`<meta http-equiv="Refresh" content="60;URL='https://elsewhere.test/'">`))?.meta).toEqual({ delaySeconds: 60, kind: "redirect", sameOrigin: false });
    expect((await refreshOf(`<meta http-equiv="refresh" content="600">`))?.meta).toEqual({ delaySeconds: 600, kind: "reload", sameOrigin: true });
    expect((await refreshOf(`<meta http-equiv="refresh" content="600; url=/page#top">`, "/page"))?.meta).toEqual({ delaySeconds: 600, kind: "reload", sameOrigin: true });
  });

  it("reads a delay of 0 and one of 20 hours", async () => {
    expect((await refreshOf(`<meta http-equiv="refresh" content="0; url=/stay">`))?.meta).toEqual({ delaySeconds: 0, kind: "redirect", sameOrigin: true });
    expect((await refreshOf(`<meta http-equiv="refresh" content="72000; url=/next">`))?.meta).toEqual({ delaySeconds: 72000, kind: "redirect", sameOrigin: true });
  });

  it("takes the soonest one the browser can parse and counts the rest as ignored, and reads none on a page with none", async () => {
    expect(await refreshOf(`<meta http-equiv="refresh" content="soon"><meta http-equiv="refresh" content="120"><meta http-equiv="refresh" content="300; url=/next">`)).toEqual({ meta: { delaySeconds: 120, kind: "reload", sameOrigin: true }, ignored: 2 });
    expect(await refreshOf(`<meta name="refresh" content="5">`)).toEqual({ ignored: 0 });
  });
});

// The facts against where Chromium actually goes: each page is read, then left to refresh.
describe("refresh facts agree with Chromium", () => {
  const DELAY_S = 2;
  /** The facts right after load, and the path the page is on once its short refresh has had time to fire. */
  const factsThenPath = async (head: string, arrivesAt?: string) => {
    const { page, close } = await open(browser, doc("<main><p>Hi</p></main>", head));
    try {
      const refresh = (await readViewFacts(page, { resampleMs: 100 })).refresh;
      // A measurement wait, not input: the page refreshes on its own.
      if (arrivesAt) await page.waitForURL(`${ORIGIN}${arrivesAt}`, { timeout: (DELAY_S + 5) * 1000 });
      else await page.waitForTimeout((DELAY_S + 1.5) * 1000);
      return { refresh, path: new URL(page.url()).pathname };
    } finally {
      await close();
    }
  };

  it("reads no refresh from a padded http-equiv, which Chromium ignores", async () => {
    const { refresh, path } = await factsThenPath(`<meta http-equiv=" refresh " content="${DELAY_S}; url=/spaced">`);
    expect(refresh).toEqual({ ignored: 0 });
    expect(path).toBe("/");
  });

  it("reads the short refresh after a long one, which is where Chromium goes", async () => {
    const { refresh, path } = await factsThenPath(`<meta http-equiv="refresh" content="86400; url=https://elsewhere.test/"><meta http-equiv="REFRESH" content="${DELAY_S}; url=/second">`, "/second");
    expect(refresh).toEqual({ meta: { delaySeconds: DELAY_S, kind: "redirect", sameOrigin: true }, ignored: 1 });
    expect(path).toBe("/second");
  });

  it("reads the last of two as soon, which is where Chromium goes", async () => {
    const { refresh, path } = await factsThenPath(`<meta http-equiv="refresh" content="${DELAY_S}; url=https://elsewhere.test/"><meta http-equiv="refresh" content="${DELAY_S}; url=/second">`, "/second");
    expect(refresh).toEqual({ meta: { delaySeconds: DELAY_S, kind: "redirect", sameOrigin: true }, ignored: 1 });
    expect(path).toBe("/second");
  });
});
