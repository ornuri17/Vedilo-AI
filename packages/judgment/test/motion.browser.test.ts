// The 2.2.2 check (decision #195) end to end: pages built in the test from card #195's acceptance
// criteria, read by the real view-facts probe and the real 5.5 s motion watch. Then every benchmark
// fixture page, read only (nothing in fixtures/ is edited): the check gives nothing on any of them and
// each page is left as it was. The rule isn't in kb/rules yet, so it is defined here.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore, observeMotion, observeViewFacts, type ObserveContext } from "@ally-ai/capture";
import type { Environment, MotionWatchProbe, Observation, Rule } from "@ally-ai/shared";
import { pauseStopHide } from "../src/checks/motion.ts";
import { launch } from "./pages.ts";

const ORIGIN = "https://motion.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "motion-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });
const CLIP = readFileSync(fileURLToPath(new URL("../../capture/test/media/picture-only.webm", import.meta.url)));

const RULE: Rule = {
  id: "rule.motion.pause-stop-hide", version: 1, wcag: ["2.2.2"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["content moves or updates by itself for more than 5 s with no control near"], pass: ["it can be paused, stopped or hidden"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["a control is near"], limitations: ["test rule"], minEvidenceStrength: "browser_interaction",
};

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/** The view facts and the motion watch of `body`, as the plan probes read them, once its media plays. */
async function watched(body: string): Promise<Observation[]> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport });
  const page = await context.newPage();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign up</title></head><body>${body}</body></html>`;
  await page.route(`${ORIGIN}/**`, (route) => (new URL(route.request().url()).pathname === "/clip.webm" ? route.fulfill({ status: 200, contentType: "video/webm", body: CLIP }) : route.fulfill({ status: 200, contentType: "text/html", body: html })));
  await page.goto(`${ORIGIN}/`);
  try {
    await page.waitForFunction(() => Array.from(document.querySelectorAll("video")).every((video) => !video.paused && video.readyState >= 2), undefined, { timeout: 15_000 });
    const run = contextFor("motion");
    return [(await observeViewFacts(page, run, { resampleMs: 10 })).observation, (await observeMotion(page, run)).observation];
  } finally {
    await context.close();
  }
}
const verdictsOf = (observations: Observation[]) => pauseStopHide.run(observations, RULE).map((entry) => `${entry.verdict}: ${entry.observed}`);

const SPIN = `<style>@keyframes spin { to { transform: rotate(360deg) } } .spin { display: inline-block; width: 40px; height: 40px; background: #345 }</style>`;
const CAROUSEL = `<p id="slide">Spring sale: 1</p><script>let n = 1; setInterval(() => { n += 1; document.getElementById("slide").textContent = "Spring sale: " + n; }, 1000);</script>`;

describe("2.2.2 on built pages, with the real 5.5 s watch", () => {
  it("reports an infinite CSS animation, a marquee, rotating carousel text and a looping muted video with no controls; passes over a short, a user-started and a reduced-motion-only animation; is inconclusive with a pause control near", { timeout: 60_000 }, async () => {
    const cases: Record<string, string> = {
      infinite: `${SPIN}<main><h1>Sign up</h1><div class="spin" style="animation: spin 1s linear infinite"></div></main>`,
      marquee: `<main><h1>Sign up</h1><marquee>Free shipping on every order</marquee></main>`,
      carousel: `<main><h1>Sign up</h1><section aria-label="Offers">${CAROUSEL}</section></main>`,
      video: `<main><h1>Sign up</h1><figure><video src="/clip.webm" autoplay muted loop playsinline></video></figure></main>`,
      short: `${SPIN}<main><h1>Sign up</h1><div class="spin" style="animation: spin 2s linear 1"></div></main>`,
      userStarted: `${SPIN}<style>.go:hover, .go:focus { animation: spin 1s linear infinite }</style><main><h1>Sign up</h1><button class="go spin">Start</button></main>`,
      reducedOnly: `${SPIN}<style>@media (prefers-reduced-motion: reduce) { .r { animation: spin 1s linear infinite } }</style><main><h1>Sign up</h1><div class="spin r"></div></main>`,
      pauseNear: `${SPIN}<main><h1>Sign up</h1><section aria-label="Offers">${CAROUSEL}<button type="button">Pause</button><div class="spin" style="animation: spin 1s linear infinite"></div></section></main>`,
    };
    const ids = Object.keys(cases);
    const judged = Object.fromEntries((await Promise.all(ids.map((id) => watched(cases[id]!)))).map((observations, index) => [ids[index]!, observations] as const));
    const outcome = (id: string) => verdictsOf(judged[id]!).map((entry) => entry.split(":")[0]);

    expect(outcome("infinite")).toEqual(["suspected_failure"]);
    expect(outcome("marquee")).toEqual(["suspected_failure"]);
    expect(outcome("carousel")).toEqual(["suspected_failure"]);
    expect(outcome("video")).toEqual(["suspected_failure"]);
    expect(outcome("short")).toEqual([]);
    expect(outcome("userStarted")).toEqual([]);
    expect(outcome("reducedOnly")).toEqual([]);
    expect(outcome("pauseNear")).toEqual(["inconclusive", "inconclusive"]);

    expect(verdictsOf(judged.infinite!)).toEqual(['suspected_failure: a CSS animation "spin" (transform) that repeats forever was still running at the end of a watch of more than 5 s with no input, with no control in its <main> to pause, stop or hide it']);
    expect(verdictsOf(judged.video!)).toEqual(["suspected_failure: the page's 1st video element (muted) plays by itself on a loop without the browser's controls, with no control in its <figure> to pause, stop or hide it"]);
    expect(verdictsOf(judged.carousel!)).toEqual(["suspected_failure: the text of a paragraph changed by itself again and again (in two or more half-second intervals) during a watch of more than 5 s with no input, with no control in its <section> to pause, stop or hide it"]);
    expect(verdictsOf(judged.pauseNear!).every((entry) => entry.endsWith("with 1 control in its <section>; whether one pauses, stops or hides it can't be told"))).toBe(true);
    const watch = judged.infinite![1]!.browser.probes[0] as MotionWatchProbe;
    expect(watch.windowMs).toBeGreaterThanOrEqual(5_500);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = readdirSync(FIXTURES).filter((name) => /^fx-\d{2}$/.test(name)).sort();
const FIXTURE_ORIGIN = "http://fixtures.test";
/** Fixtures watched at once: each watch is 5.5 s of mostly waiting. */
const AT_ONCE = 4;

async function openFixture(id: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await page.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await page.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  return { page, close: () => context.close() };
}

describe("the check over the fixture pages", () => {
  it("finds all 43", () => expect(FIXTURE_IDS).toHaveLength(43));

  it("gives nothing on any, and leaves each page as it was", { timeout: 300_000 }, async () => {
    const outcomes: { id: string; verdicts: string[]; unchanged: boolean; ms: number }[] = [];
    const queue = [...FIXTURE_IDS];
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          const { page, close } = await openFixture(id);
          try {
            const html = () => page.evaluate(() => document.documentElement.outerHTML);
            const before = await html();
            const context = contextFor(id);
            const facts = (await observeViewFacts(page, context)).observation;
            const started = Date.now();
            const motion = (await observeMotion(page, context)).observation;
            outcomes.push({ id, verdicts: verdictsOf([facts, motion]), unchanged: (await html()) === before, ms: Date.now() - started });
          } finally {
            await close();
          }
        }
      }),
    );
    // A result here needs a look before the rule lands (decision 0007: a new fixture, never an edit).
    expect(outcomes.flatMap((outcome) => outcome.verdicts.map((verdict) => `${outcome.id} ${verdict}`))).toEqual([]);
    expect(outcomes.filter((outcome) => !outcome.unchanged).map((outcome) => outcome.id)).toEqual([]);
    expect(outcomes).toHaveLength(43);
  });
});
