// The page checks (decision #93) end to end: pages built in the test from card #93's conditions,
// read by the real view-facts probe, each defect next to its correct version. Then every benchmark
// fixture page, read only (nothing in fixtures/ is edited): the checks fire only on #201's seeded pages, and two
// runs give byte-identical results. The tests define their own rules, so a later rule version doesn't move them.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import { MemoryEvidenceStore, observeViewFacts, type ObserveContext } from "@vedilo/capture";
import type { Environment, Observation, Rule } from "@vedilo/shared";
import { toneWav } from "../../capture/test/helpers.ts";
import { audioControl, bypassBlocks, PAGE_CHECKS, pageLanguage, pageTitle } from "../src/checks/page.ts";
import type { Check } from "../src/types.ts";
import { launch } from "./pages.ts";

const ORIGIN = "https://page-checks.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "page-checks-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

const ruleFor = (check: Check, wcag: string): Rule => ({
  id: check.ruleId, version: 1, wcag: [wcag], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { [check.emits.includes("confirmed_failure") ? "confirmed_failure" : "suspected_failure"]: ["the facts show the defect"], pass: ["it is met"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["untested"], limitations: ["test rule"], minEvidenceStrength: "dom",
});
const WCAG: Record<string, string> = { "rule.page.title": "2.4.2", "rule.page.language": "3.1.1", "rule.media.audio-control": "1.4.2", "rule.page.bypass-blocks": "2.4.1" };
const judged = (check: Check, observation: Observation) => check.run([observation], ruleFor(check, WCAG[check.ruleId]!)).map((entry) => entry.verdict);

let browser: Browser;
let playing: Browser;
beforeAll(async () => {
  browser = await launch();
  playing = await launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
});
afterAll(async () => {
  await browser?.close();
  await playing?.close();
});

/**
 * Reads the facts of `html`, with tone.wav a tone of `toneSeconds`. `readWhen` is a condition on the
 * page's first media element to wait for before the read, so a read can come well after load.
 */
async function factsOn(html: string, on = browser, { toneSeconds = 6, readWhen }: { toneSeconds?: number; readWhen?: string } = {}): Promise<Observation> {
  const context = await on.newContext({ viewport: ENVIRONMENT.viewport });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) =>
    route.request().url().endsWith("/tone.wav") ? route.fulfill({ status: 200, contentType: "audio/wav", body: toneWav(toneSeconds) }) : route.fulfill({ status: 200, contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/`);
  if (readWhen) await page.waitForFunction(`(() => { const media = document.querySelector("audio, video"); return media !== null && (${readWhen}); })()`, undefined, { timeout: 20_000 });
  try {
    return (await observeViewFacts(page, contextFor("page"))).observation;
  } finally {
    await context.close();
  }
}

const doc = ({ head = `<html lang="en"><title>Sign up</title>`, body = "<main><p>Create your account</p></main>" } = {}) => `<!doctype html>${head}<body>${body}</body></html>`;

describe("2.4.2 and 3.1.1 on built pages", () => {
  it("confirms a missing or empty title, and passes a title", async () => {
    expect(judged(pageTitle, await factsOn(doc({ head: `<html lang="en">` })))).toEqual(["confirmed_failure"]);
    expect(judged(pageTitle, await factsOn(doc({ head: `<html lang="en"><title></title>` })))).toEqual(["confirmed_failure"]);
    expect(judged(pageTitle, await factsOn(doc()))).toEqual(["pass"]);
  });

  it("confirms a missing or invalid lang, and passes a valid one", async () => {
    expect(judged(pageLanguage, await factsOn(doc({ head: `<html><title>Sign up</title>` })))).toEqual(["confirmed_failure"]);
    expect(judged(pageLanguage, await factsOn(doc({ head: `<html lang="english"><title>Sign up</title>` })))).toEqual(["confirmed_failure"]);
    expect(judged(pageLanguage, await factsOn(doc({ head: `<html lang="en-GB"><title>Sign up</title>` })))).toEqual(["pass"]);
  });
});

describe("1.4.2 on built pages", () => {
  const audio = (attributes: string) => doc({ body: `<main><audio ${attributes} src="/tone.wav"></audio><p>Welcome</p></main>` });

  it("confirms looping or long autoplay audio with no control, and passes it with controls", { timeout: 30_000 }, async () => {
    expect(judged(audioControl, await factsOn(audio("autoplay loop"), playing))).toEqual(["confirmed_failure"]);
    expect(judged(audioControl, await factsOn(audio("autoplay"), playing))).toEqual(["confirmed_failure"]);
    expect(judged(audioControl, await factsOn(audio("autoplay loop controls"), playing))).toEqual(["pass"]);
    expect(judged(audioControl, await factsOn(audio("autoplay loop muted"), playing))).toEqual(["pass"]);
  });

  it("confirms autoplay that already played with sound for more than 3 s when it is read", { timeout: 60_000 }, async () => {
    // A 5 s clip read at 2.5 s, which ends before the second read.
    expect(judged(audioControl, await factsOn(audio("autoplay"), playing, { toneSeconds: 5, readWhen: "media.currentTime >= 2.5" }))).toEqual(["confirmed_failure"]);
    // A 10 s clip read at 8 s.
    expect(judged(audioControl, await factsOn(audio("autoplay"), playing, { toneSeconds: 10, readWhen: "media.currentTime >= 8" }))).toEqual(["confirmed_failure"]);
    // A 4 s clip that has ended when it is read.
    const ended = await factsOn(audio("autoplay"), playing, { toneSeconds: 4, readWhen: "media.ended" });
    expect(ended.browser.facts?.page.media[0]).toMatchObject({ ended: true });
    expect(ended.browser.facts?.page.media[0]?.later).toBeUndefined();
    expect(judged(audioControl, ended)).toEqual(["confirmed_failure"]);
    expect(judged(audioControl, await factsOn(audio("autoplay controls"), playing, { toneSeconds: 4, readWhen: "media.ended" }))).toEqual(["pass"]);
  });

  it("passes autoplay that stops with 3 s or less played, read while it plays or after it ended", { timeout: 30_000 }, async () => {
    expect(judged(audioControl, await factsOn(audio("autoplay"), playing, { toneSeconds: 2, readWhen: "media.currentTime > 0" }))).toEqual(["pass"]);
    expect(judged(audioControl, await factsOn(audio("autoplay"), playing, { toneSeconds: 1.5, readWhen: "media.ended" }))).toEqual(["pass"]);
  });

  it("is inconclusive, never a pass, for a short loop the page paused after more than 3 s", { timeout: 30_000 }, async () => {
    const paused = doc({ body: `<main><audio autoplay loop src="/tone.wav"></audio><p>Welcome</p><script>setTimeout(() => document.querySelector("audio").pause(), 4000)</script></main>` });
    const observation = await factsOn(paused, playing, { toneSeconds: 1, readWhen: "media.paused && media.played.length > 0" });
    expect(observation.browser.facts?.page.media[0]).toMatchObject({ loop: true, paused: true });
    expect(judged(audioControl, observation)).toEqual(["inconclusive"]);
  });

  it("is inconclusive, never a pass, when the browser blocks the autoplay", async () => {
    expect(judged(audioControl, await factsOn(audio("autoplay loop")))).toEqual(["inconclusive"]);
  });

  it("judges nothing for audio that waits for the user to press play", async () => {
    expect(judged(audioControl, await factsOn(audio("controls loop"), playing))).toEqual([]);
  });
});

describe("2.4.1 on built pages", () => {
  const nav = `<div class="top">${Array.from({ length: 8 }, (_, index) => `<a href="/section-${index + 1}">Section ${index + 1}</a>`).join(" | ")}</div>`;
  const content = `<div id="content"><p>Create your account to get started.</p><button>Continue</button></div>`;

  it("suspects a long run of links before the content with no bypass", async () => {
    expect(judged(bypassBlocks, await factsOn(doc({ body: nav + content })))).toEqual(["suspected_failure"]);
  });

  it("passes it with a skip link alone, with a main landmark, or with a heading", async () => {
    expect(judged(bypassBlocks, await factsOn(doc({ body: `<a href="#content">Skip to content</a>${nav}${content}` })))).toEqual(["pass"]);
    expect(judged(bypassBlocks, await factsOn(doc({ body: `${nav}<main>${content}</main>` })))).toEqual(["pass"]);
    expect(judged(bypassBlocks, await factsOn(doc({ body: `${nav}<h1>Sign up</h1>${content}` })))).toEqual(["pass"]);
  });

  it("doesn't take a skip link whose target doesn't exist", async () => {
    expect(judged(bypassBlocks, await factsOn(doc({ body: `<a href="#missing">Skip to content</a>${nav}${content}` })))).toEqual(["suspected_failure"]);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = fixturePageIds();
const FIXTURE_ORIGIN = "http://fixtures.test";

async function openFixture(id: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  const tab = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await tab.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await tab.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  return { page: tab, close: () => context.close() };
}

/** Every page check's verdicts and observed text on one fixture, as JSON. */
async function pageResults(id: string): Promise<string> {
  const { page, close } = await openFixture(id);
  try {
    const { observation } = await observeViewFacts(page, contextFor(id));
    const results = PAGE_CHECKS.flatMap((check) => check.run([observation], ruleFor(check, WCAG[check.ruleId]!)).map((entry) => ({ rule: entry.ruleId, verdict: entry.verdict, observed: entry.observed })));
    return JSON.stringify(results);
  } finally {
    await close();
  }
}

describe(`the page checks over the ${FIXTURE_IDS.length} fixture pages`, () => {
  it("reads every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it("fires only on the pages that seed their criteria (#201), and gives byte-identical results on a second run", { timeout: 120_000 }, async () => {
    const first = new Map<string, string>();
    for (const id of FIXTURE_IDS) first.set(id, await pageResults(id));
    const failures = [...first].flatMap(([id, json]) => (JSON.parse(json) as { rule: string; verdict: string }[]).filter((entry) => entry.verdict !== "pass").map((entry) => `${id} ${entry.rule} ${entry.verdict}`));
    // The #201 pages that seed these criteria. fx-72's and fx-77's audio autoplays, and this browser has the default
    // autoplay policy, not the harness's, so its sound is blocked and 1.4.2 reads inconclusive here.
    // Anything else needs a look (decision 0007 if a frozen fixture fails one).
    expect(failures).toEqual([
      "fx-69 rule.page.title confirmed_failure",
      "fx-70 rule.page.language confirmed_failure",
      "fx-71 rule.page.bypass-blocks suspected_failure",
      "fx-72 rule.media.audio-control inconclusive",
      "fx-74 rule.page.language confirmed_failure",
      "fx-77 rule.media.audio-control inconclusive",
    ]);
    for (const [id, json] of first) {
      expect(json).toMatch(/rule\.page\.title/);
      expect(await pageResults(id), id).toBe(json);
    }
  });
});
