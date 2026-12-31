// The 1.4.1 link check (decision #193) end to end: pages built in the test from card #193's acceptance
// criteria, read by the real view-facts probe. Then every benchmark fixture page, read only (nothing
// in fixtures/ is edited): the check fires on none, and two reads give byte-identical link cue facts.
// The rule isn't in kb/rules yet, so it is defined here.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import { MemoryEvidenceStore, observeViewFacts, readLinkCues, type ObserveContext } from "@ally-ai/capture";
import type { Environment, LinkCuesFacts, Observation, Rule } from "@ally-ai/shared";
import { linksByColorOnly } from "../src/checks/use-of-color.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";
import { launch } from "./pages.ts";

const ORIGIN = "https://use-of-color.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "use-of-color-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

const RULE: Rule = {
  id: "rule.color.link-in-text", version: 1, wcag: ["1.4.1"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["the link shows no cue but colour"], pass: ["the link shows another cue"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the colours are unknown"], limitations: ["test rule"], minEvidenceStrength: "dom",
};
const judged = (observation: Observation) => linksByColorOnly.run([observation], RULE).map((entry) => entry.verdict);

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

async function factsOn(body: string): Promise<Observation> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport });
  const page = await context.newPage();
  const html = `<!doctype html><html lang="en"><title>Sign up</title><body style="margin:0;font:16px/1.5 sans-serif;color:#1b2230;background:#fff">${body}</body></html>`;
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/`);
  try {
    return (await observeViewFacts(page, contextFor("use-of-color"), { resampleMs: 10 })).observation;
  } finally {
    await context.close();
  }
}

describe("1.4.1 on built pages", () => {
  it("reports a coloured link with no underline at under 3:1 against the text", async () => {
    const observation = await factsOn(`<main><p>By signing up you accept <a href="/terms" style="color:#3a4a6b;text-decoration:none">the terms</a> of use.</p></main>`);
    const results = linksByColorOnly.run([observation], RULE);
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure"]);
    expect(results[0]!.observed).toBe("the link inside a sentence shows no cue but its colour, and its colour is #3a4a6b against the #1b2230 of the text around it: 1.79:1, under 3:1");
    expect(observation.browser.after.nodes[results[0]!.element!.key]!.role).toBe("link");
  });

  it("passes a link at 3:1 or more with an underline on hover and focus", async () => {
    const style = `<style>a.c { color: #0b5fff; text-decoration: none } a.c:hover, a.c:focus { text-decoration: underline }</style>`;
    expect(judged(await factsOn(`${style}<main><p>By signing up you accept <a class="c" href="/terms">the terms</a> of use.</p></main>`))).toEqual(["pass"]);
  });

  it("reports that link when focus shows nothing new", async () => {
    const style = `<style>a.c { color: #0b5fff; text-decoration: none } a.c:hover { text-decoration: underline } a.c:focus { outline: none }</style>`;
    const results = linksByColorOnly.run([await factsOn(`${style}<main><p>By signing up you accept <a class="c" href="/terms">the terms</a> of use.</p></main>`)], RULE);
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure"]);
    expect(results[0]!.observed).toMatch(/3\.10:1\), and nothing but its colour changes when it is focused$/);
  });

  it("passes an underlined link, also over a gradient", async () => {
    expect(judged(await factsOn(`<main><p>By signing up you accept <a href="/terms" style="color:#3a4a6b">the terms</a> of use.</p></main>`))).toEqual(["pass"]);
    expect(judged(await factsOn(`<main><p style="background:linear-gradient(#fff,#eee)">By signing up you accept <a href="/terms" style="color:#3a4a6b">the terms</a> of use.</p></main>`))).toEqual(["pass"]);
  });

  it("is inconclusive for a link with no other cue over an image or a gradient", async () => {
    for (const background of ["linear-gradient(#fff,#eee)", "url(data:image/gif;base64,R0lGODlhAQABAAAAACw=) #fff"]) {
      const observation = await factsOn(`<main><p style="background:${background}">By signing up you accept <a href="/terms" style="color:#3a4a6b;text-decoration:none">the terms</a> of use.</p></main>`);
      expect(judged(observation), background).toEqual(["inconclusive"]);
    }
  });

  it("gives no verdict on a link that isn't inside a sentence", async () => {
    expect(judged(await factsOn(`<nav><ul><li><a href="/terms" style="color:#3a4a6b;text-decoration:none">Terms</a></li></ul></nav>`))).toEqual([]);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = fixturePageIds();
const FIXTURE_ORIGIN = "http://fixtures.test";

async function openFixture(id: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await page.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await page.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  return { page, close: () => context.close() };
}

/** The check over link cue facts alone, as an observation of the page would carry them. */
function verdictsOver(linkCues: LinkCuesFacts): string[] {
  const observation = fakeObservation({ scenario: "initial-state", after: fakeSnapshot([]) });
  observation.browser.facts = { page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: 0 }, linkCues };
  return linksByColorOnly.run([observation], RULE).map((entry) => `${entry.verdict}: ${entry.observed}`);
}

describe("the check over the fixture pages", () => {
  it("reads every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it("fails none, gives byte-identical facts on a second read, and leaves each page as it was", { timeout: 300_000 }, async () => {
    const outcomes: { id: string; links: number; verdicts: string[]; same: boolean; unchanged: boolean; animatesForever: boolean }[] = [];
    for (const id of FIXTURE_IDS) {
      const { page, close } = await openFixture(id);
      try {
        const html = () => page.evaluate(() => document.documentElement.outerHTML);
        const before = await html();
        const first = await readLinkCues(page);
        // The second read waits for every animation that ends to end. One that never ends (the 2.3.1
        // pages animate by design, decision #221) runs on through it: it only ever changes a computed
        // style, never the markup, so both comparisons below still hold on those pages.
        await page.waitForFunction(() => document.getAnimations().every((animation) => animation.effect?.getComputedTiming().endTime === Infinity), null, { timeout: 10_000 });
        const second = await readLinkCues(page);
        const animatesForever = await page.evaluate(() => document.getAnimations().length > 0);
        outcomes.push({ id, links: first.links.length, verdicts: verdictsOver(first), same: JSON.stringify(first) === JSON.stringify(second), unchanged: (await html()) === before, animatesForever });
      } finally {
        await close();
      }
    }
    expect(outcomes.map((outcome) => outcome.id)).toEqual(FIXTURE_IDS);
    // The pages that never stop animating are read and checked like the rest.
    expect(outcomes.filter((outcome) => outcome.animatesForever).map((outcome) => outcome.id)).toEqual(expect.arrayContaining(["fx-45", "fx-46", "fx-47", "fx-48"]));
    // A failure here needs a look before the rule lands (decision 0007: a new fixture, never an edit).
    expect(outcomes.flatMap((outcome) => outcome.verdicts.filter((verdict) => !verdict.startsWith("pass")).map((verdict) => `${outcome.id} ${verdict}`))).toEqual([]);
    expect(outcomes.filter((outcome) => !outcome.same || !outcome.unchanged).map((outcome) => outcome.id)).toEqual([]);
  });
});
