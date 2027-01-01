// The 2.5.8 and 2.5.3 checks (decision #95) end to end: pages built in the test from card #95's
// acceptance criteria, read by the real view-facts probe. Then every benchmark fixture page, read
// only (nothing in fixtures/ is edited): only fx-73's seeded 2.5.3 and fx-80's 2.5.8 fire, and two runs give byte-identical
// results. The tests define their own rules, so a later rule version doesn't move them.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import { MemoryEvidenceStore, observeViewFacts, type ObserveContext } from "@vedilo/capture";
import type { Environment, Observation, Rule } from "@vedilo/shared";
import { LABEL_CHECKS, labelInName } from "../src/checks/label-in-name.ts";
import { TARGET_CHECKS, targetSize } from "../src/checks/targets.ts";
import type { Check } from "../src/types.ts";
import { launch } from "./pages.ts";

const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "control-checks-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

const ruleFor = (check: Check): Rule => ({
  id: check.ruleId, version: 1, wcag: [check === targetSize ? "2.5.8" : "2.5.3"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { [check.emits.includes("confirmed_failure") ? "confirmed_failure" : "suspected_failure"]: ["the facts show the defect"], pass: ["it is met"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the facts can't settle it"], limitations: ["test rule"], minEvidenceStrength: "dom",
});
const CHECKS_UNDER_TEST = [...TARGET_CHECKS, ...LABEL_CHECKS];

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

const ORIGIN = "https://control-checks.test";

async function factsOn(body: string): Promise<Observation> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport });
  const page = await context.newPage();
  const html = `<!doctype html><html lang="en"><title>Sign up</title><body style="margin:0;font:16px/1.5 sans-serif">${body}</body></html>`;
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/`);
  try {
    return (await observeViewFacts(page, contextFor("controls"), { resampleMs: 10 })).observation;
  } finally {
    await context.close();
  }
}
const judged = (check: Check, observation: Observation) => check.run([observation], ruleFor(check)).map((entry) => entry.verdict);
const ICON = "width:16px;height:16px;padding:0;border:0;margin:0;background:#333";
const SR_ONLY = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap";

describe("2.5.8 on built pages", () => {
  it("reports adjacent 16 px icon buttons", async () => {
    const observation = await factsOn(`<main><div style="display:flex"><button aria-label="Bold" style="${ICON}"></button><button aria-label="Italic" style="${ICON}"></button><button aria-label="Underline" style="${ICON}"></button></div></main>`);
    const results = targetSize.run([observation], ruleFor(targetSize));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure", "suspected_failure", "suspected_failure"]);
    expect(results[0]!.observed).toBe('button "Bold" is 16 by 16 px, under 24 by 24, and a 24 px circle on it meets 1 other target(s), the first button "Italic"');
  });

  it("passes 16 px buttons spaced so 24 px circles don't overlap, and a link inside a sentence as exempt", async () => {
    expect(judged(targetSize, await factsOn(`<main><div style="display:flex;gap:8px"><button aria-label="Bold" style="${ICON}"></button><button aria-label="Italic" style="${ICON}"></button><button aria-label="Underline" style="${ICON}"></button></div></main>`))).toEqual(["pass"]);
    const sentence = await factsOn(`<main><p style="font-size:12px;line-height:14px">By signing up you agree to the <a href="/terms">Terms</a> and the <a href="/privacy">Privacy policy</a>.</p></main>`);
    expect(judged(targetSize, sentence)).toEqual(["pass"]);
  });

  it("passes a link-styled button in a sentence that wraps onto the line next to a target as exempt, and reports an icon button there", async () => {
    // fx-13's terms button: with a wider font it starts its own line, right above a cookie banner's button.
    // The same in the browser's default line-height, `normal`, which has no number to compare with, where the
    // line box holds the font's line gap, so the button is taller than its text (16px sans-serif, the default with
    // no CSS: 18 against 17; FreeSans 16 px: 18 against 16).
    for (const font of ["14px/1.5 sans-serif", "14px/normal sans-serif", "16px/normal sans-serif", "16px/normal serif", "13px/normal FreeSans", "16px/normal FreeSans", "18px/normal 'WenQuanYi Zen Hei'"]) {
      const near = (control: string) => `<main style="font:${font}"><p style="margin:0">You agree to the ${control} first.</p><button style="width:120px;height:40px">Next</button></main>`;
      expect(judged(targetSize, await factsOn(near(`<button style="padding:0;border:0;font:inherit;background:none">Terms</button>`))), font).toEqual(["pass"]);
      // A 16 px icon button there is never in the sentence. In a 14 px font it is near enough to the 40 px button to fail.
      if (font.startsWith("14px")) expect(judged(targetSize, await factsOn(near(`<button aria-label="Terms" style="${ICON};vertical-align:bottom"></button>`))), font).toEqual(["suspected_failure", "pass"]);
    }
  });

  it("passes native checkboxes the browser sizes as exempt, and reports the same ones an author sized", async () => {
    expect(judged(targetSize, await factsOn(`<main><input type="checkbox" aria-label="A" style="margin:0"><input type="checkbox" aria-label="B" style="margin:0"></main>`))).toEqual(["pass"]);
    expect(judged(targetSize, await factsOn(`<main><input type="checkbox" aria-label="A" style="margin:0;width:16px;height:16px"><input type="checkbox" aria-label="B" style="margin:0;width:16px;height:16px"></main>`))).toEqual(["suspected_failure", "suspected_failure"]);
  });

  it("reports adjacent icon buttons reset with all: unset (the author sets their size)", async () => {
    const reset = `all:unset;font-size:10px`;
    const observation = await factsOn(`<main><div><button aria-label="Close" style="${reset}">&times;</button><button aria-label="Pin" style="${reset}">&times;</button><button aria-label="Hide" style="${reset}">&times;</button></div></main>`);
    expect(judged(targetSize, observation)).toEqual(["suspected_failure", "suspected_failure", "suspected_failure"]);
  });

  it("is inconclusive for an undersized target with an equivalent of 24 px, or a pseudo-element that may widen it", async () => {
    const equivalent = await factsOn(`<main><button aria-label="Close" style="${ICON}"></button><button aria-label="Close" style="${ICON}"></button><p><button style="padding:12px 24px">Close</button></p></main>`);
    expect(judged(targetSize, equivalent)).toEqual(["inconclusive", "pass"]);
    const widened = await factsOn(`<style>.hit{position:relative}.hit::after{content:"";position:absolute;inset:-4px}</style><main><button class="hit" aria-label="Up" style="${ICON}"></button><button class="hit" aria-label="Down" style="${ICON}"></button></main>`);
    expect(judged(targetSize, widened)).toEqual(["inconclusive"]);
  });
});

describe("2.5.3 on built pages", () => {
  it('reports a control named "Go" whose visible label is "Submit order", and passes one whose name contains it', async () => {
    const observation = await factsOn(`<main><button aria-label="Go">Submit order</button><button aria-label="Submit order now">Submit order</button><label for="e">Email address</label><input id="e" aria-label="Mail"></main>`);
    const results = labelInName.run([observation], ruleFor(labelInName));
    expect(results.map((entry) => [entry.verdict, entry.observed])).toEqual([
      ["confirmed_failure", `the button's name "Go" doesn't contain the text it shows, "Submit order"`],
      ["confirmed_failure", `the textbox's name "Mail" doesn't contain the text its label element shows, "Email address"`],
      ["pass", "1 control(s) have a name that contains the text of their visible label"],
    ]);
  });

  it("reports visible text a screen reader skips (aria-hidden), and passes case and punctuation differences", async () => {
    expect(judged(labelInName, await factsOn(`<main><button aria-label="Go"><span aria-hidden="true">Submit order</span></button></main>`))).toEqual(["confirmed_failure"]);
    expect(judged(labelInName, await factsOn(`<main><a href="/next" aria-label="next page">Next&hellip;</a></main>`))).toEqual(["pass"]);
    // A line break is a space in both the label and Chromium's name.
    expect(judged(labelInName, await factsOn(`<main><button>Save<br>draft</button></main>`))).toEqual(["pass"]);
    // A <br> under a hidden wrapper is no break: Chromium names this "Submit".
    expect(judged(labelInName, await factsOn(`<main><button>Sub<span style="display:none"><br></span>mit</button></main>`))).toEqual(["pass"]);
  });

  it("never confirms a failure on an icon font's word, and judges an icon and text on the text (#294)", async () => {
    // The pages as the review of PR #291 ran them: the icon classes with no icon font on the page.
    for (const body of [
      `<button aria-label="Open menu"><span class="material-icons" aria-hidden="true">more_vert</span></button>`,
      `<button aria-label="Toggle navigation"><span class="material-icons">menu</span></button>`,
      `<a href="/cart" aria-label="Cart, 3 items"><span class="material-symbols-outlined">shopping_cart</span></a>`,
      `<button aria-label="More actions"><mat-icon>more_vert</mat-icon></button>`,
    ]) expect(judged(labelInName, await factsOn(`<main>${body}</main>`)), body).toEqual(["inconclusive"]);
    expect(judged(labelInName, await factsOn(`<main><button aria-label="Delete file"><span class="material-icons">delete</span> Delete</button></main>`))).toEqual(["pass"]);
    expect(judged(labelInName, await factsOn(`<main><button aria-label="Remove file"><span class="material-icons">delete</span> Delete</button></main>`))).toEqual(["confirmed_failure"]);
    expect(judged(labelInName, await factsOn(`<main><button aria-label="Join">Subscribe</button></main>`))).toEqual(["confirmed_failure"]);
  });

  it("never confirms a failure on a word between two others that the probe reads as an icon (#294)", async () => {
    // "the" under an icon class is read as an icon's word; the name holds the text with it in place.
    expect(judged(labelInName, await factsOn(`<main><button aria-label="Open the menu">Open <span class="material-icons">the</span> menu</button></main>`))).toEqual(["inconclusive"]);
    // The review's pages: a short word between two, in a joined, a conjunct and a caps-variant text.
    for (const [name, body] of [
      ["हिंदी में खोज", "हिंदी <b>में</b> खोज"],
      ["আমি কি করব", "আমি <b>কি</b> করব"],
      ["أنا لا أوافق", "أنا <b>لا</b> أوافق"],
      ["Buy the PDF guide", 'Buy the <abbr style="font-variant-caps:all-small-caps">PDF</abbr> guide'],
    ]) expect(judged(labelInName, await factsOn(`<main><button aria-label="${name}">${body}</button></main>`)), name).toEqual(["pass"]);
    // And one word alone keeps main's finding.
    for (const [name, body] of [["No", "لا"], ["What", "क्या"], ["Search", '<span style="font-variant-caps:all-small-caps">Go</span>']]) {
      expect(judged(labelInName, await factsOn(`<main><button aria-label="${name}">${body}</button></main>`)), body).toEqual(["confirmed_failure"]);
    }
  });

  it("is inconclusive for hidden or clipped label text, or an image of text", async () => {
    for (const body of [
      `<button aria-label="Go"><span style="${SR_ONLY}">Submit order</span></button>`,
      `<button aria-label="Go" style="width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Submit your order now</button>`,
      `<button aria-label="Go"><img alt="Submit order" width="80" height="20" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=="></button>`,
    ]) expect(judged(labelInName, await factsOn(`<main>${body}</main>`)), body).toEqual(["inconclusive"]);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = fixturePageIds();
const FIXTURE_ORIGIN = "http://fixtures.test";

async function fixtureResults(id: string): Promise<string> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await page.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await page.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  try {
    const { observation } = await observeViewFacts(page, contextFor(id));
    return JSON.stringify(CHECKS_UNDER_TEST.flatMap((check) => check.run([observation], ruleFor(check)).map((entry) => ({ rule: entry.ruleId, verdict: entry.verdict, observed: entry.observed }))));
  } finally {
    await context.close();
  }
}

describe(`the control checks over the ${FIXTURE_IDS.length} fixture pages`, () => {
  it("reads every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it("fails only the 2.5.3 (#201) and 2.5.8 (#202) fixtures, is inconclusive on none, and gives byte-identical results on a second run", { timeout: 180_000 }, async () => {
    const first = new Map<string, string>();
    for (const id of FIXTURE_IDS) first.set(id, await fixtureResults(id));
    const verdicts = (verdict: string) => [...first].flatMap(([id, json]) => (JSON.parse(json) as { rule: string; verdict: string }[]).filter((entry) => entry.verdict === verdict).map((entry) => `${id} ${entry.rule}`));
    // fx-73 seeds 2.5.3 (#201), and fx-80 2.5.8 on its two buttons (#202). Any other failure needs a look (decision 0007: a new fixture, never an edit).
    expect([...verdicts("confirmed_failure"), ...verdicts("suspected_failure")]).toEqual(["fx-73 rule.controls.label-in-name", "fx-80 rule.targets.minimum-size", "fx-80 rule.targets.minimum-size"]);
    expect(verdicts("inconclusive")).toEqual([]);
    for (const [id, json] of first) {
      expect(json, id).toMatch(/rule\.targets\.minimum-size","verdict":"pass"/);
      expect(json, id).toMatch(/rule\.controls\.label-in-name","verdict":"pass"/);
      expect(await fixtureResults(id), id).toBe(json);
    }
  });
});
