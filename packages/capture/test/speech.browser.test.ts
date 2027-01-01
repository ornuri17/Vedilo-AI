// The speech-check probe (decision #275) on pages built in the test, with fake ffmpeg and
// whisper-cli on PATH: media is started by Space on a control with confirmed focus and never by a
// script, a page whose media can't be started gets a named reason, the caps hold, the temp folder is
// removed, a recorded transcript replays the same result with no program, a miss is named, and no
// transcript text, URL or byte of the media is stored. Then the probe over every fixture page (no
// call on a page with no media), and a real whisper-cli test, skipped where it isn't installed.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, MemoryEvidenceStore, observeSpeech, SpeechCassetteStore, speechProbe, takeTranscript, type ObserveContext, type SpeechOptions } from "../src/index.ts";
import { findSpeechTools } from "../src/speech-run.ts";
import { launch, toneWav } from "./helpers.ts";
import { fakeTools, silentWav, SPOKEN } from "./speech-fakes.ts";

const ORIGIN = "https://speech.test";
const tools = fakeTools();
const cassetteDir = mkdtempSync(join(tmpdir(), "vedilo-speech-cassettes-"));
let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => {
  await browser?.close();
  tools.remove();
  rmSync(cassetteDir, { recursive: true, force: true });
});

/** Logs every keydown (its key, whether trusted, and where focus was) and every play() a script calls. */
const WATCH = `<script>
window.keys = []; window.scriptPlays = 0;
document.addEventListener("keydown", (event) => keys.push([event.key, event.isTrusted, document.activeElement && document.activeElement.localName]), true);
const realPlay = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function () { window.scriptPlays += 1; return realPlay.apply(this, arguments); };
</script>`;

/** A page of `body`, with `clip.wav` served as `audio` (a 3 s tone by default). */
async function open(body: string, { audio = toneWav(3), launched = browser } = {}): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await launched.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Media</title>${WATCH}</head><body>${body}</body></html>`;
  await page.route(`${ORIGIN}/**`, (route) => (route.request().url().includes(".wav") ? route.fulfill({ status: 200, contentType: "audio/wav", body: audio }) : route.fulfill({ status: 200, contentType: "text/html", body: html })));
  await page.goto(`${ORIGIN}/`);
  return { page, close: () => context.close() };
}

const options = (over: SpeechOptions = {}): SpeechOptions => ({ mode: "live", env: tools.env, cassettes: new SpeechCassetteStore(cassetteDir), ...over });
const probeOn = async (page: Page, over: SpeechOptions = {}) => speechProbe(page, await captureTree(page), options(over));
const calls = (program: "ffmpeg" | "whisper-cli") => tools.calls().filter((call) => call.program === program).length;
const pageLog = (page: Page) => page.evaluate(() => ({ keys: (window as unknown as { keys: [string, boolean, string][] }).keys, scriptPlays: (window as unknown as { scriptPlays: number }).scriptPlays }));

describe("speech-check: starting the media by keyboard", () => {
  it("presses Space on the audio's own controls, with focus on it, and finds the speech", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8, audioMs: 3000, sourceMs: 3000 });
    const { page, close } = await open(`<p>Listen:</p><audio controls src="/clip.wav"></audio>`);
    try {
      const before = { ffmpeg: calls("ffmpeg"), whisper: calls("whisper-cli") };
      const probe = await probeOn(page);
      expect(probe.elements).toHaveLength(1);
      const [element] = probe.elements;
      expect(element).toMatchObject({ tag: "audio", index: 0, control: { kind: "own-controls" }, durationMs: 3000, transcribedMs: 3000, speech: "found", words: 5, firstWordMs: 120, lastWordMs: 1500 });
      expect(element!.control!.key).toBe(element!.key);
      expect(element!.playedMs).toBeGreaterThan(500);
      expect(element!.notTested).toBeUndefined();
      const log = await pageLog(page);
      // Tab to it, then a trusted Space on it to start and another to stop; never a script's play().
      expect(log.scriptPlays).toBe(0);
      expect(log.keys.filter(([key]) => key === " ")).toEqual([[" ", true, "audio"], [" ", true, "audio"]]);
      expect(log.keys.every(([key, trusted]) => trusted && (key === "Tab" || key === " "))).toBe(true);
      expect(await page.evaluate(() => document.querySelector("audio")!.paused)).toBe(true);
      expect({ ffmpeg: calls("ffmpeg") - before.ffmpeg, whisper: calls("whisper-cli") - before.whisper }).toEqual({ ffmpeg: 1, whisper: 1 });
      // ffmpeg got the whole file the browser received, and its temp folder is gone.
      const ffmpeg = tools.calls().filter((call) => call.program === "ffmpeg").at(-1)!;
      expect(ffmpeg.inputBytes).toBe(toneWav(3).length);
      expect(existsSync(dirname(ffmpeg.args[ffmpeg.args.indexOf("-i") + 1]!.replace(/^file:/, "")))).toBe(false);
      // The text is held for a check, once.
      expect(takeTranscript(element!)).toBe("Welcome to the sign-up page.");
      expect(takeTranscript(element!)).toBeUndefined();
    } finally {
      await close();
    }
  });

  it("presses Space on a button named Play near media with no controls of its own", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8 });
    const body = `<figure><audio id="a" src="/clip.wav"></audio><button type="button" id="b">Play the interview</button></figure>
<script>document.getElementById("b").addEventListener("click", () => { const a = document.getElementById("a"); if (a.paused) a.play(); else a.pause(); });</script>`;
    const { page, close } = await open(body);
    try {
      const probe = await probeOn(page);
      expect(probe.elements[0]).toMatchObject({ control: { kind: "play-button" }, speech: "found" });
      const log = await pageLog(page);
      // The page's own handler called play() on the click Space gave its button.
      expect(log.scriptPlays).toBe(1);
      expect(log.keys.filter(([key]) => key === " ")).toEqual([[" ", true, "button"], [" ", true, "button"]]);
    } finally {
      await close();
    }
  });

  it("names media no control Vedilo can reach starts, and presses nothing", async () => {
    const { page, close } = await open(`<audio src="/clip.wav"></audio><button type="button">Share</button>`);
    try {
      const before = calls("ffmpeg");
      const probe = await probeOn(page);
      // An audio element with no controls isn't in the tree, so it has no key.
      expect(probe.elements).toEqual([{ tag: "audio", index: 0, playedMs: 0, durationMs: 3000, notTested: "no-control" }]);
      expect((await pageLog(page)).keys).toEqual([]);
      expect(calls("ffmpeg")).toBe(before);
    } finally {
      await close();
    }
  });

  it("names media whose play the browser's autoplay policy refused after Space", async () => {
    const strict = await launch({ args: ["--autoplay-policy=user-gesture-required"] });
    // The handler uses up the key press's activation (a window.open) before it calls play().
    const body = `<audio id="a" src="/clip.wav"></audio><button type="button" id="b">Play</button>
<script>document.getElementById("b").addEventListener("click", () => { const w = window.open("about:blank"); if (w) w.close(); document.getElementById("a").play(); });</script>`;
    const { page, close } = await open(body, { launched: strict });
    try {
      const probe = await probeOn(page);
      expect(probe.elements[0]).toMatchObject({ control: { kind: "play-button" }, notTested: "autoplay-blocked", playedMs: 0 });
      expect(probe.elements[0]!.speech).toBeUndefined();
    } finally {
      await close();
      await strict.close();
    }
  });

  it("names media Space didn't start, and media with no source", async () => {
    const body = `<audio id="a" src="/clip.wav"></audio><button type="button" id="b">Play</button><audio></audio>
<script>document.getElementById("b").addEventListener("click", () => {});</script>`;
    const { page, close } = await open(body);
    try {
      const probe = await probeOn(page);
      expect(probe.elements.map((element) => element.notTested)).toEqual(["not-started", "no-source"]);
    } finally {
      await close();
    }
  });

  it("presses no Play control that submits a form or is in a link, and names why", { timeout: 120_000 }, async () => {
    // Each page logs a submit and a click on its Play control; the probe must give neither, nor leave the page.
    const SUBMITS = `<script>window.submits = 0; window.clicks = 0; addEventListener("submit", () => (window.submits += 1), true); addEventListener("click", () => (window.clicks += 1), true);</script>`;
    const cases: [string, string][] = [
      ["a button with no type in a form", `<form action="/submitted"><video src="/clip.wav"></video><button>Play</button></form>`],
      ["a type=submit button in a form", `<form action="/submitted"><audio src="/clip.wav"></audio><button type="submit">Play</button></form>`],
      ["a submit button of a form by form=", `<audio src="/clip.wav"></audio><button form="f">Play</button><form id="f" action="/submitted" method="post"></form>`],
      ["an input type=submit in a form", `<form action="/submitted"><audio src="/clip.wav"></audio><input type="submit" value="Play"></form>`],
      ["an input type=image in a form", `<form action="/submitted"><audio src="/clip.wav"></audio><input type="image" alt="Play" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></form>`],
      ["a role=button link", `<audio src="/clip.wav"></audio><a href="/submitted" role="button">Play</a>`],
      ["a button inside a link", `<audio src="/clip.wav"></audio><a href="/submitted"><span role="button" tabindex="0">Play</span></a>`],
    ];
    for (const [name, body] of cases) {
      const { page, close } = await open(SUBMITS + body);
      try {
        const url = page.url();
        const probe = await probeOn(page);
        expect(probe.elements.map((element) => element.notTested), name).toEqual(["control-leaves-page"]);
        expect(probe.elements[0]!.control, name).toBeUndefined();
        expect(page.url(), name).toBe(url);
        expect(await page.evaluate(() => [(window as unknown as { submits: number }).submits, (window as unknown as { clicks: number }).clicks]), name).toEqual([0, 0]);
        expect((await pageLog(page)).keys, name).toEqual([]);
      } finally {
        await close();
      }
    }
  });

  it("passes over a Play that submits to a Play button that doesn't, and submits nothing", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8 });
    const body = `<form action="/submitted"><audio id="a" src="/clip.wav"></audio><button>Play and send</button><button type="button" id="b">Play</button></form>
<script>window.submits = 0; addEventListener("submit", () => (window.submits += 1), true);
document.getElementById("b").addEventListener("click", () => { const a = document.getElementById("a"); if (a.paused) a.play(); else a.pause(); });</script>`;
    const { page, close } = await open(body);
    try {
      const url = page.url();
      const probe = await probeOn(page);
      expect(probe.elements[0]).toMatchObject({ control: { kind: "play-button" }, speech: "found" });
      expect(page.url()).toBe(url);
      expect(await page.evaluate(() => (window as unknown as { submits: number }).submits)).toBe(0);
      expect(await page.evaluate(() => document.activeElement!.id)).toBe("b");
    } finally {
      await close();
    }
  });

  it("doesn't press media that already plays, and reads it as it is", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8 });
    // Chromium lets a muted video (not a muted audio element) play by itself with no press.
    const { page, close } = await open(`<video controls autoplay muted loop src="/clip.wav"></video>`);
    try {
      await page.waitForFunction(() => !document.querySelector("video")!.paused);
      const probe = await probeOn(page);
      expect(probe.elements[0]).toMatchObject({ speech: "found" });
      expect(probe.elements[0]!.control).toBeUndefined();
      expect((await pageLog(page)).keys).toEqual([]);
    } finally {
      await close();
    }
  });
});

describe("speech-check: caps, silence and stored results", () => {
  it("gives no speech found for a silent clip, with its played duration, and runs no whisper-cli", async () => {
    tools.set({ maxVolumeDb: -91, tokens: [], audioMs: 3000, sourceMs: 3000 });
    const { page, close } = await open(`<audio controls src="/clip.wav"></audio>`, { audio: silentWav(3000) });
    try {
      const before = calls("whisper-cli");
      const probe = await probeOn(page);
      expect(probe.elements[0]).toMatchObject({ speech: "none", transcribedMs: 3000 });
      expect(probe.elements[0]!.playedMs).toBeGreaterThan(500);
      expect(probe.elements[0]!.words).toBeUndefined();
      expect(calls("whisper-cli")).toBe(before);
    } finally {
      await close();
    }
  });

  it("holds the caps: the size cap before any program, the element cap, and the programs' time", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8 });
    const { page, close } = await open(`<audio controls src="/clip.wav"></audio><audio controls src="/clip.wav?2"></audio>`);
    try {
      const before = calls("ffmpeg");
      const small = await probeOn(page, { maxBytes: 1000, maxElements: 1 });
      expect(small.elements.map((element) => element.notTested)).toEqual(["too-large", "past-limit"]);
      expect(calls("ffmpeg")).toBe(before);
      tools.set({ whisperSleep: 3 });
      const slow = await probeOn(page, { maxElements: 1, caps: { whisperTimeoutMs: 300 }, cassettes: new SpeechCassetteStore(join(cassetteDir, "slow")) });
      expect(slow.elements[0]!.notTested).toBe("transcriber-failed");
    } finally {
      tools.set({ whisperSleep: 0 });
      await close();
    }
  });

  it("records a transcript, replays it with no program for the same result, and names a miss", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8, audioMs: 3000, sourceMs: 3000 });
    const dir = join(cassetteDir, "replay");
    const audio = toneWav(2);
    const { page, close } = await open(`<audio controls src="/clip.wav"></audio>`, { audio });
    try {
      const recorded = await probeOn(page, { mode: "record", cassettes: new SpeechCassetteStore(dir) });
      expect(readdirSync(dir)).toHaveLength(1);
      const before = calls("ffmpeg") + calls("whisper-cli");
      // No program on PATH, as on CI: the cassette gives the same result.
      const replayed = await probeOn(page, { mode: "replay", env: { PATH: "/nonexistent" }, cassettes: new SpeechCassetteStore(dir) });
      expect(calls("ffmpeg") + calls("whisper-cli")).toBe(before);
      const stable = (probe: typeof recorded) => probe.elements.map(({ playedMs: _, ...rest }) => rest);
      expect(stable(replayed)).toEqual(stable(recorded));
      expect(replayed.elements[0]!.speech).toBe("found");
      // Live with no whisper-cli, or replay with no cassette: named, never a guess.
      const missing = await probeOn(page, { mode: "replay", cassettes: new SpeechCassetteStore(join(cassetteDir, "empty")) });
      expect(missing.elements[0]).toMatchObject({ notTested: "no-recorded-transcript" });
      expect(missing.elements[0]!.speech).toBeUndefined();
      const noTools = await probeOn(page, { env: { PATH: "/nonexistent" }, cassettes: new SpeechCassetteStore(join(cassetteDir, "empty")) });
      expect(noTools.elements[0]!.notTested).toBe("no-recorded-transcript");
      expect(calls("ffmpeg") + calls("whisper-cli")).toBe(before);
    } finally {
      await close();
    }
  });

  it("stores no transcript text, URL or byte of the media in the observation or its evidence", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8 });
    const audio = toneWav(2);
    const { page, close } = await open(`<audio controls src="/clip.wav?private-token=abc"></audio>`, { audio });
    const evidence = new MemoryEvidenceStore("run_speech");
    const context: ObserveContext = { runId: "run_speech", flowId: "f", scenario: "initial-state", evidence, environment: { browser: "chromium", userAgent: "test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] }, steps: 0 };
    try {
      const observed = await observeSpeech(page, context, options({ cassettes: new SpeechCassetteStore(join(cassetteDir, "stored")) }));
      const [probe] = observed.observation.browser.probes;
      expect(probe).toMatchObject({ kind: "speech", elements: [{ speech: "found" }], evidence: [{ kind: "tree_diff", ref: "run_speech/tree_diff/f-s1-speech.json" }] });
      const stored = [JSON.stringify(observed.observation), ...[...evidence.items.values()].map((item) => (typeof item === "string" ? item : Buffer.from(item).toString("latin1")))].join("\n");
      for (const word of ["Welcome", "sign-up", "clip.wav", "private-token"]) expect(stored).not.toContain(word);
      expect(stored).not.toContain(audio.subarray(44, 200).toString("base64"));
      expect(stored).not.toContain(audio.subarray(44, 200).toString("latin1"));
    } finally {
      await close();
    }
  });

  it("reads a data: URL the page holds, with no request", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8 });
    const audio = toneWav(2);
    const { page, close } = await open(`<audio controls src="data:audio/wav;base64,${audio.toString("base64")}"></audio>`);
    try {
      const probe = await probeOn(page, { cassettes: new SpeechCassetteStore(join(cassetteDir, "data")) });
      expect(probe.elements[0]).toMatchObject({ speech: "found" });
      expect(tools.calls().filter((call) => call.program === "ffmpeg").at(-1)!.inputBytes).toBe(audio.length);
    } finally {
      await close();
    }
  });

  it("reads a percent-encoded binary data: URL as the same file as its base64 form", async () => {
    tools.set({ tokens: SPOKEN, maxVolumeDb: -8 });
    const audio = toneWav(2);
    const encoded = [...audio].map((byte) => `%${byte.toString(16).padStart(2, "0").toUpperCase()}`).join("");
    const store = new SpeechCassetteStore(join(cassetteDir, "percent"));
    const { page, close } = await open(`<audio controls src="data:audio/wav,${encoded}"></audio>`);
    try {
      const probe = await probeOn(page, { mode: "record", cassettes: store });
      expect(probe.elements[0]).toMatchObject({ speech: "found" });
      expect(tools.calls().filter((call) => call.program === "ffmpeg").at(-1)!.inputBytes).toBe(audio.length);
    } finally {
      await close();
    }
    // The base64 form of the same file replays the transcript recorded from the percent-encoded one.
    const again = await open(`<audio controls src="data:audio/wav;base64,${audio.toString("base64")}"></audio>`);
    try {
      const before = calls("whisper-cli");
      const probe = await probeOn(again.page, { mode: "replay", cassettes: store });
      expect(probe.elements[0]).toMatchObject({ speech: "found" });
      expect(calls("whisper-cli")).toBe(before);
    } finally {
      await again.close();
    }
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = readdirSync(FIXTURES).filter((name) => /^fx-\d{2}$/.test(name)).sort();

describe("speech-check over every fixture page", () => {
  it("finds the fixtures", () => expect(FIXTURE_IDS.length).toBeGreaterThanOrEqual(29));

  it("gives no element and runs no program on a page with no media, and never throws", { timeout: 300_000 }, async () => {
    const outcomes: { id: string; media: number; elements: number; calls: number; error?: string }[] = [];
    for (const id of FIXTURE_IDS) {
      const html = readFileSync(join(FIXTURES, id, "index.html"), "utf8");
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      await context.route("**/*", (route) => (route.request().url() === `http://fixtures.test/${id}/index.html` ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }) : route.abort()));
      try {
        await page.goto(`http://fixtures.test/${id}/index.html`);
        const before = tools.calls().length;
        const media = await page.evaluate(() => document.querySelectorAll("audio, video").length);
        const probe = await probeOn(page, { cassettes: new SpeechCassetteStore(join(cassetteDir, "fixtures")) });
        outcomes.push({ id, media, elements: probe.elements.length, calls: tools.calls().length - before });
      } catch (error) {
        outcomes.push({ id, media: -1, elements: -1, calls: -1, error: (error as Error).message });
      } finally {
        await context.close();
      }
    }
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    expect(outcomes.filter((outcome) => outcome.media === 0 && (outcome.elements > 0 || outcome.calls > 0))).toEqual([]);
    expect(outcomes.filter((outcome) => outcome.media > 0 && outcome.elements === 0)).toEqual([]);
    // The 29 locked fixtures have no media.
    expect(outcomes.filter((outcome) => Number(outcome.id.slice(3)) <= 29 && outcome.media > 0)).toEqual([]);
  });
});

const realTools = findSpeechTools(process.env);
const espeak = ["/usr/bin/espeak-ng", "/usr/local/bin/espeak-ng"].find((path) => existsSync(path));

describe.skipIf(!realTools || !espeak)("speech-check with the real whisper-cli (skipped where it isn't installed)", () => {
  it("finds the words of a spoken clip, and no speech in a silent one", { timeout: 600_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "vedilo-espeak-"));
    try {
      execFileSync(espeak!, ["-w", join(dir, "spoken.wav"), "Welcome to the sign up page. Please enter your email address and choose a password."]);
      const spoken = readFileSync(join(dir, "spoken.wav"));
      const cassettes = new SpeechCassetteStore(join(cassetteDir, "real"));
      const heard = await open(`<audio controls src="/clip.wav"></audio>`, { audio: spoken });
      try {
        const probe = await speechProbe(heard.page, await captureTree(heard.page), { mode: "live", env: process.env, cassettes });
        expect(probe.elements[0]).toMatchObject({ speech: "found", control: { kind: "own-controls" } });
        expect(probe.elements[0]!.words).toBeGreaterThanOrEqual(10);
        expect(probe.elements[0]!.firstWordMs).toBeLessThan(1_000);
        expect(probe.elements[0]!.lastWordMs).toBeGreaterThan(3_000);
        expect(takeTranscript(probe.elements[0]!)?.toLowerCase()).toContain("password");
      } finally {
        await heard.close();
      }
      const quiet = await open(`<audio controls src="/clip.wav"></audio>`, { audio: silentWav(3000) });
      try {
        const probe = await speechProbe(quiet.page, await captureTree(quiet.page), { mode: "live", env: process.env, cassettes });
        expect(probe.elements[0]).toMatchObject({ speech: "none", transcribedMs: 3000 });
      } finally {
        await quiet.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
