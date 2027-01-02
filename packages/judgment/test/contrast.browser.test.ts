// The contrast checks (decision #94) end to end: pages built in the test from card #94's acceptance
// criteria, read by the real view-facts probe. Then every benchmark fixture page, read only (nothing
// in fixtures/ is edited): they fire only on the pages that seed them (#202), and two runs give
// byte-identical results. The tests define their own rules, so a later rule version doesn't move them.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import { MemoryEvidenceStore, observeViewFacts, type ObserveContext } from "@vedilo/capture";
import type { Environment, Observation, Rule } from "@vedilo/shared";
import { CONTRAST_CHECKS, nonTextContrast, textContrast } from "../src/checks/contrast.ts";
import type { Check } from "../src/types.ts";
import { launch } from "./pages.ts";

const ORIGIN = "https://contrast-checks.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "contrast-checks-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

const ruleFor = (check: Check): Rule => ({
  id: check.ruleId, version: 1, wcag: [check === textContrast ? "1.4.3" : "1.4.11"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { [check.emits.includes("confirmed_failure") ? "confirmed_failure" : "suspected_failure"]: ["the colours show the defect"], pass: ["it is met"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the background is unknown"], limitations: ["test rule"], minEvidenceStrength: "dom",
});
const judged = (check: Check, observation: Observation) => check.run([observation], ruleFor(check)).map((entry) => entry.verdict);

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
    return (await observeViewFacts(page, contextFor("contrast"), { resampleMs: 10 })).observation;
  } finally {
    await context.close();
  }
}

const FIELD = `<label for="email">Email</label><input id="email" style="border:1px solid #767676;background:#fff">`;

describe("1.4.3 on built pages", () => {
  it("reports grey hint text at 2.8:1", async () => {
    const observation = await factsOn(`<main>${FIELD}<p style="font-size:14px;color:#9a9a9a">At least 8 characters.</p></main>`);
    const results = textContrast.run([observation], ruleFor(textContrast));
    expect(results.map((entry) => entry.verdict)).toEqual(["confirmed_failure", "pass"]);
    expect(results[0]!.observed).toBe('text "At least 8 characters." is painted #9a9a9a on #ffffff: 2.81:1, under the 4.5:1 normal text, 14 px at weight 400 needs');
    expect(results[0]!.element?.key).toBeDefined();
  });

  it("passes large text just over 3:1 and normal text at 4.5:1", async () => {
    // #949494 is 3.03:1 on white and #767676 4.54:1.
    expect(judged(textContrast, await factsOn(`<main><h1 style="font-size:24px;font-weight:400;color:#949494">Welcome</h1><p style="color:#767676">Create your account.</p></main>`))).toEqual(["pass"]);
    expect(judged(textContrast, await factsOn(`<main><p style="color:#949494">Create your account.</p></main>`))).toEqual(["confirmed_failure"]);
  });

  it("gives one inconclusive per page for text over an image or a gradient, never a pass or a failure for it", async () => {
    const image = "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";
    const observation = await factsOn(`<main>
      <div style="background:linear-gradient(#fff,#ddd);color:#bbb"><p>Over a gradient</p><p>And more</p></div>
      <div style="position:relative"><img src="${image}" alt="" style="display:block;width:400px;height:120px"><p style="position:absolute;top:20px;left:20px;margin:0;color:#ccc">Over an image</p></div>
    </main>`);
    expect(judged(textContrast, observation)).toEqual(["inconclusive"]);
    expect(judged(nonTextContrast, observation)).toEqual([]);
  });
});

describe("1.4.11 on built pages", () => {
  it("reports a low-contrast field border, and passes a 3:1 one", async () => {
    const low = await factsOn(`<main><label for="email">Email</label><input id="email" style="border:1px solid #d9dee8;background:#fff"></main>`);
    const results = nonTextContrast.run([low], ruleFor(nonTextContrast));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure"]);
    expect(results[0]!.observed).toMatch(/^the textbox's boundary: its strongest border \(top, #d9dee8\) is 1\.3\d:1/);
    expect(judged(nonTextContrast, await factsOn(`<main>${FIELD}</main>`))).toEqual(["pass"]);
  });

  it("gives one inconclusive per page for fields over a gradient", async () => {
    const observation = await factsOn(`<main style="background:linear-gradient(#fff,#eee)"><input aria-label="One" style="border:1px solid #eee"><input aria-label="Two" style="border:1px solid #eee"></main>`);
    expect(judged(nonTextContrast, observation)).toEqual(["inconclusive"]);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = fixturePageIds();
const FIXTURE_ORIGIN = "http://fixtures.test";

/** Both checks' verdicts and observed text on one fixture, as JSON. */
async function contrastResults(id: string): Promise<string> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await page.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await page.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  try {
    const { observation } = await observeViewFacts(page, contextFor(id));
    return JSON.stringify(CONTRAST_CHECKS.flatMap((check) => check.run([observation], ruleFor(check)).map((entry) => ({ rule: entry.ruleId, verdict: entry.verdict, observed: entry.observed }))));
  } finally {
    await context.close();
  }
}

describe(`the contrast checks over the ${FIXTURE_IDS.length} fixture pages`, () => {
  it("reads every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it("fails only the pages that seed 1.4.3 and 1.4.11 (#202), is inconclusive only where the view can't show the colours, and gives byte-identical results on a second run", { timeout: 120_000 }, async () => {
    const first = new Map<string, string>();
    for (const id of FIXTURE_IDS) first.set(id, await contrastResults(id));
    const verdicts = (verdict: string) => [...first].flatMap(([id, json]) => (JSON.parse(json) as { rule: string; verdict: string }[]).filter((entry) => entry.verdict === verdict).map((entry) => `${id} ${entry.rule}`));
    // fx-78 seeds 1.4.3 and fx-79 1.4.11, once per text field (#202). Any other failure needs a look (decision 0007: a new fixture, never an edit).
    expect(verdicts("confirmed_failure")).toEqual(["fx-78 rule.contrast.text-minimum"]);
    expect(verdicts("suspected_failure")).toEqual(["fx-79 rule.contrast.non-text", "fx-79 rule.contrast.non-text", "fx-79 rule.contrast.non-text"]);
    // fx-13's cookie banner is fixed over the bottom 220 px of the view, so the text under it can't be measured;
    // fx-16's nine picture tiles are buttons with an icon and no 3:1 boundary, and the icon isn't measured;
    // fx-77's audio player is the browser's own, which draws its 3 controls and their text over a background image, as does fx-86's video player (#286).
    expect(verdicts("inconclusive")).toEqual(["fx-13 rule.contrast.text-minimum", "fx-16 rule.contrast.non-text", "fx-77 rule.contrast.text-minimum", "fx-77 rule.contrast.non-text", "fx-86 rule.contrast.text-minimum", "fx-86 rule.contrast.non-text"]);
    for (const [id, json] of first) {
      expect(json, id).toMatch(/rule\.contrast\.text-minimum","verdict":"pass"/);
      expect(await contrastResults(id), id).toBe(json);
    }
  });
});
