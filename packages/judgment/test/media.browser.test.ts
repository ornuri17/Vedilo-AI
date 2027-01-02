// The media and refresh checks (decision #172) end to end: pages built in the test from card #172's
// conditions, read by the real view-facts probe. Then every benchmark fixture page but the media
// fixtures, read only (nothing in fixtures/ is edited): none has media or a meta refresh, no check
// gives a result, and two runs give byte-identical facts. Then the media fixtures fx-49 to fx-52
// (#179), read with the harness's launch flag. Rules are defined here, so the checks are tested apart
// from the rule files.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import { MEDIA_LAUNCH_ARGS, MemoryEvidenceStore, observeViewFacts, type ObserveContext } from "@vedilo/capture";
import type { Environment, Observation, Rule } from "@vedilo/shared";
import { toneWav } from "../../capture/test/helpers.ts";
import { alternativePresent, captionsPresent, descriptionOrAlternative, liveCaptions, MEDIA_CHECKS } from "../src/checks/media.ts";
import { metaRefresh, REFRESH_CHECKS } from "../src/checks/refresh.ts";
import type { Check } from "../src/types.ts";
import { launch } from "./pages.ts";

const ORIGIN = "https://media-checks.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "media-checks-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });
const CLIP = readFileSync(fileURLToPath(new URL("../../capture/test/media/tone-and-picture.webm", import.meta.url)));

const ruleFor = (check: Check): Rule => ({
  id: check.ruleId, version: 1, wcag: ["1.2.1"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { [check.emits.includes("confirmed_failure") ? "confirmed_failure" : "suspected_failure"]: ["the facts show the defect"], pass: ["it is met"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["untested"], limitations: ["test rule"], minEvidenceStrength: "dom",
});
const judged = (check: Check, observation: Observation) => check.run([observation], ruleFor(check)).map((entry) => entry.verdict);

let browser: Browser;
let tracksOn: Browser;
beforeAll(async () => {
  browser = await launch();
  tracksOn = await launch({ args: [...MEDIA_LAUNCH_ARGS] });
});
afterAll(async () => {
  await browser?.close();
  await tracksOn?.close();
});

/** The view facts of `html` once its media has loaded what it will, read by the real probe. */
async function factsOn(html: string, on = browser): Promise<Observation> {
  const context = await on.newContext({ viewport: ENVIRONMENT.viewport });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/clip.webm") return route.fulfill({ status: 200, contentType: "video/webm", body: CLIP });
    if (path === "/tone.wav") return route.fulfill({ status: 200, contentType: "audio/wav", body: toneWav(2) });
    if (path === "/stay") return route.fulfill({ status: 204 });
    return route.fulfill({ status: 200, contentType: "text/html", body: html });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForFunction(() => Array.from(document.querySelectorAll("audio, video")).every((media) => (media as HTMLMediaElement).readyState >= 2 || (media as HTMLMediaElement).srcObject !== null), undefined, { timeout: 15_000 });
    return (await observeViewFacts(page, contextFor("media"), { resampleMs: 100 })).observation;
  } finally {
    await context.close();
  }
}
const doc = (body: string, head = "") => `<!doctype html><html lang="en"><head><title>Media</title>${head}</head><body><main>${body}</main></body></html>`;

describe("1.2.1 to 1.2.5 on built pages", () => {
  it("suspects a video with sound and no tracks, and passes captions and descriptions tracks", async () => {
    const bare = await factsOn(doc(`<figure><video controls src="/clip.webm" preload="auto"></video></figure>`));
    expect([captionsPresent, descriptionOrAlternative].map((check) => judged(check, bare))).toEqual([["suspected_failure"], ["suspected_failure"]]);
    expect(judged(alternativePresent, bare)).toEqual([]);
    const tracked = await factsOn(doc(`<figure><video controls src="/clip.webm" preload="auto"><track kind="captions" srclang="en" src="/c.vtt"><track kind="descriptions" srclang="en" src="/d.vtt"></video></figure>`));
    expect([captionsPresent, descriptionOrAlternative].map((check) => judged(check, tracked))).toEqual([["pass"], ["pass"]]);
  });

  it("is inconclusive for audio with a transcript link in its section, and suspects it with none", async () => {
    expect(judged(alternativePresent, await factsOn(doc(`<section><h2>Episode 1</h2><audio controls src="/tone.wav" preload="auto"></audio><a href="/transcript">Transcript</a></section>`)))).toEqual(["inconclusive"]);
    expect(judged(alternativePresent, await factsOn(doc(`<section><h2>Episode 1</h2><audio controls src="/tone.wav" preload="auto"></audio></section><a href="/elsewhere">Elsewhere</a>`)))).toEqual(["suspected_failure"]);
  });

  it("suspects a live captureStream video with sound and no caption control, and gives nothing for one with no sound", async () => {
    const live = (withSound: boolean) =>
      doc(`<figure><video id="live" autoplay muted controls></video></figure><canvas id="c" width="16" height="16"></canvas><script>
        const canvas = document.getElementById("c"); canvas.getContext("2d").fillRect(0, 0, 16, 16);
        const tracks = canvas.captureStream(5).getVideoTracks();
        ${withSound ? "tracks.push(...new AudioContext().createMediaStreamDestination().stream.getAudioTracks());" : ""}
        document.getElementById("live").srcObject = new MediaStream(tracks);
      </script>`);
    expect(judged(liveCaptions, await factsOn(live(true)))).toEqual(["suspected_failure"]);
    const silent = await factsOn(live(false));
    expect(MEDIA_CHECKS.flatMap((check) => judged(check, silent))).toEqual([]);
  });

  it("is inconclusive when the sound is unknown, as inside audit(page), and sure of it with the launch flag", async () => {
    // A video that hasn't loaded its metadata: no browser can tell its sound yet.
    const unloaded = doc(`<figure><video controls src="/clip.webm" preload="none"></video></figure>`);
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: unloaded }));
    await page.goto(`${ORIGIN}/`);
    const observation = (await observeViewFacts(page, contextFor("unloaded"), { resampleMs: 100 })).observation;
    await context.close();
    expect(MEDIA_CHECKS.map((check) => judged(check, observation))).toEqual([["inconclusive"], ["inconclusive"], ["inconclusive"], ["inconclusive"], []]);
    expect(judged(captionsPresent, await factsOn(doc(`<figure><video controls src="/clip.webm" preload="auto"></video></figure>`), tracksOn))).toEqual(["suspected_failure"]);
  });
});

describe("2.2.1 meta refresh on built pages", () => {
  it("confirms a meta redirect after 300 s, and passes a delay of 0 and one of 20 hours", async () => {
    expect(judged(metaRefresh, await factsOn(doc("<p>Hi</p>", `<meta http-equiv="refresh" content="300; url=/next">`)))).toEqual(["confirmed_failure"]);
    expect(judged(metaRefresh, await factsOn(doc("<p>Hi</p>", `<meta http-equiv="refresh" content="600">`)))).toEqual(["confirmed_failure"]);
    expect(judged(metaRefresh, await factsOn(doc("<p>Hi</p>", `<meta http-equiv="refresh" content="0; url=/stay">`)))).toEqual(["pass"]);
    expect(judged(metaRefresh, await factsOn(doc("<p>Hi</p>", `<meta http-equiv="refresh" content="72000; url=/next">`)))).toEqual(["pass"]);
    expect(judged(metaRefresh, await factsOn(doc("<p>Hi</p>")))).toEqual([]);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const ALL_FIXTURE_IDS = fixturePageIds();
/** The media fixtures (#179), the autoplaying audio of #201 and the speech fixture of #286; every other page has no media. */
const MEDIA_FIXTURES = ["fx-49", "fx-50", "fx-51", "fx-52", "fx-72", "fx-77", "fx-86"];
/** The meta refresh fixtures (#180); every other page has none. */
const REFRESH_FIXTURES = ["fx-53", "fx-54"];
const FIXTURE_IDS = ALL_FIXTURE_IDS.filter((id) => !MEDIA_FIXTURES.includes(id) && !REFRESH_FIXTURES.includes(id));
const FIXTURE_ORIGIN = "http://fixtures.test";

/** The media and refresh facts, and every result of the media and refresh checks, on one fixture, as JSON. */
async function fixtureResults(id: string, on = browser): Promise<string> {
  const context = await on.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await page.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await page.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  try {
    const { observation } = await observeViewFacts(page, contextFor(id), { resampleMs: 100 });
    const results = [...MEDIA_CHECKS, ...REFRESH_CHECKS].flatMap((check) => check.run([observation], ruleFor(check)).map((entry) => ({ rule: entry.ruleId, verdict: entry.verdict, observed: entry.observed })));
    const facts = observation.browser.facts!;
    return JSON.stringify({ media: facts.media, refresh: facts.refresh, playback: facts.page.media, results });
  } finally {
    await context.close();
  }
}

describe(`the media and refresh checks over the ${FIXTURE_IDS.length} fixture pages without media or a meta refresh`, () => {
  it("reads every locked page, the media and refresh fixtures in the blocks below", () => {
    expect(ALL_FIXTURE_IDS).toEqual(expect.arrayContaining([...lockedPageIds(), ...MEDIA_FIXTURES, ...REFRESH_FIXTURES]));
    expect(FIXTURE_IDS).toHaveLength(ALL_FIXTURE_IDS.length - MEDIA_FIXTURES.length - REFRESH_FIXTURES.length);
  });

  it("finds no media or meta refresh, gives no result, and reads the same on a second run", { timeout: 180_000 }, async () => {
    const first = new Map<string, string>();
    for (const id of FIXTURE_IDS) first.set(id, await fixtureResults(id));
    // Anything here needs a look before the rules land (decision 0007 if a frozen fixture fails one).
    for (const [id, json] of first) expect(JSON.parse(json), id).toEqual({ media: { elements: [], elementsNotRead: 0 }, refresh: { ignored: 0 }, playback: [], results: [] });
    for (const [id, json] of first) expect(await fixtureResults(id), id).toBe(json);
  });
});

describe("the media checks on the media fixtures (#179)", () => {
  /** Each check's verdicts on one fixture, read with the AudioVideoTracks flag, as the harness launches. */
  const verdictsOn = async (id: string) => {
    const { results } = JSON.parse(await fixtureResults(id, tracksOn)) as { results: { rule: string; verdict: string }[] };
    return results.map((entry) => `${entry.rule} ${entry.verdict}`);
  };

  it("finds each seeded defect once, as suspected, and reads the correct page's tracks as passes only", { timeout: 60_000 }, async () => {
    expect(await verdictsOn("fx-49")).toEqual(["rule.media.captions-present suspected_failure", "rule.media.description-or-alternative suspected_failure"]);
    expect(await verdictsOn("fx-50")).toEqual(["rule.media.alternative-present suspected_failure"]);
    expect(await verdictsOn("fx-51")).toEqual(["rule.media.live-captions suspected_failure"]);
    expect(await verdictsOn("fx-52")).toEqual(["rule.media.captions-present pass", "rule.media.description-or-alternative pass", "rule.media.audio-description pass"]);
    // fx-72 (#201) seeds 1.4.2, and fx-77 is its correct alternative; their transcript, tied with aria-describedby, leaves 1.2.1 to a person.
    expect(await verdictsOn("fx-72")).toEqual(["rule.media.alternative-present inconclusive"]);
    expect(await verdictsOn("fx-77")).toEqual(["rule.media.alternative-present inconclusive"]);
    // The speech fixture (#286), as the media facts alone read it: what v1 gave, before the speech and frame answers.
    expect(await verdictsOn("fx-86")).toEqual(["rule.media.captions-present suspected_failure", "rule.media.description-or-alternative suspected_failure"]);
  });
});

describe("the meta refresh check on the refresh fixtures (#180)", () => {
  it("reads fx-53's redirect after 300 s and fx-54's reload after 600 s, keeps no URL, and confirms each once", { timeout: 60_000 }, async () => {
    const fx53 = JSON.parse(await fixtureResults("fx-53"));
    expect(fx53.refresh).toEqual({ meta: { delaySeconds: 300, kind: "redirect", sameOrigin: true }, ignored: 0 });
    expect(fx53.results).toEqual([{ rule: "rule.timing.meta-refresh", verdict: "confirmed_failure", observed: "a meta refresh redirects to another page of the same origin after 300 s (5 minutes), a time limit the user can't turn off, adjust or extend (W3C failure F40)" }]);
    const fx54 = JSON.parse(await fixtureResults("fx-54"));
    expect(fx54.refresh).toEqual({ meta: { delaySeconds: 600, kind: "reload", sameOrigin: true }, ignored: 0 });
    expect(fx54.results).toEqual([{ rule: "rule.timing.meta-refresh", verdict: "confirmed_failure", observed: "a meta refresh reloads the page after 600 s (10 minutes), a time limit the user can't turn off, adjust or extend (W3C failure F41)" }]);
    for (const json of [fx53, fx54].map((entry) => JSON.stringify(entry))) expect(json).not.toContain("signed-out");
    expect({ media: fx53.media, playback: fx53.playback }).toEqual({ media: { elements: [], elementsNotRead: 0 }, playback: [] });
  });
});
