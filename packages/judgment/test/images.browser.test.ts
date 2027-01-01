// The 1.1.1 check (decision #191) end to end: pages built in the test from card #191's conditions,
// read by the real view-facts probe. Then every benchmark fixture page, read only (nothing in
// fixtures/ is edited): the check gives no failure on any, and two runs give byte-identical facts
// and results. The rule isn't in kb/rules yet, so it is defined here.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore, observeViewFacts, type ObserveContext } from "@vedilo/capture";
import type { Environment, Observation, Rule } from "@vedilo/shared";
import { imagesOfTextCandidates, textAlternative } from "../src/checks/images.ts";
import { launch } from "./pages.ts";

const ORIGIN = "https://image-checks.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "image-checks-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });
const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const RULE: Rule = {
  id: textAlternative.ruleId, version: 1, wcag: ["1.1.1"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["the facts show no text alternative"], pass: ["a text alternative is present"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["untested"], limitations: ["test rule"], minEvidenceStrength: "dom",
};

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => browser?.close());

async function observe(html: string, url = `${ORIGIN}/`): Promise<Observation> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  await page.route(`${new URL(url).origin}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await page.goto(url);
  try {
    return (await observeViewFacts(page, contextFor("images"), { resampleMs: 100 })).observation;
  } finally {
    await context.close();
  }
}
const doc = (body: string) => `<!doctype html><html lang="en"><head><title>Images</title></head><body><main>${body}</main></body></html>`;
const verdicts = (observation: Observation) => textAlternative.run([observation], RULE).map((entry) => entry.verdict);

describe("1.1.1 on built pages", () => {
  it.each([
    ["a missing alt", `<img src="${GIF}" width="40" height="30">`],
    ["an alt that is a file name", `<img src="${GIF}" alt="IMG_0042.png" width="40" height="30">`],
    ["a role=img with no name", `<div role="img" style="width: 40px; height: 30px; background: rgb(200, 0, 0)"></div>`],
    ["an image input with no name", `<form><input type="image" src="${GIF}" width="40" height="30"></form>`],
    ["a file-name alt beside a title", `<img src="${GIF}" alt="IMG_0042.png" title="Sunset over the bay" width="40" height="30">`],
    ["an image input's file-name alt beside a title", `<form><input type="image" src="${GIF}" alt="go.png" title="Search" width="40" height="30"></form>`],
    ["a 0 px image with no alt", `<img src="/img/a.png" width="0" height="0">`],
  ])("reports %s", async (_, body) => {
    const observation = await observe(doc(body));
    const results = textAlternative.run([observation], RULE);
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure"]);
    expect(results[0]!.element?.key).toBeDefined();
  });

  it.each([
    ["a decorative image (alt=\"\")", `<img src="${GIF}" alt="" width="40" height="30">`, []],
    ["an image with a real alt", `<img src="${GIF}" alt="A red bicycle" width="40" height="30">`, ["pass"]],
    ["a file-name alt overridden by aria-label", `<img src="${GIF}" alt="IMG_0042.png" aria-label="Sunset over the bay" width="40" height="30">`, ["pass"]],
    ["an alt that is an extensionless source's last part", `<img src="/team/Jane%20Doe" alt="Jane Doe" width="40" height="30">`, ["pass"]],
    ["a hidden image (display: none, visibility: hidden)", `<img src="${GIF}" style="display: none"><img src="${GIF}" width="40" height="30" style="visibility: hidden">`, []],
    ["a hidden image", `<img src="${GIF}" width="40" height="30" hidden><span aria-hidden="true"><img src="${GIF}" width="40" height="30"></span>`, []],
    ["an image alone in an unnamed link", `<a href="/home"><img src="${GIF}" width="40" height="30"></a>`, []],
  ])("leaves %s clean", async (_, body, expected) => {
    expect(verdicts(await observe(doc(body)))).toEqual(expected);
  });

  it("is inconclusive for an svg with no role or name, and passes one with a <title>", async () => {
    expect(verdicts(await observe(doc(`<svg width="40" height="30"><circle cx="5" cy="5" r="4"/></svg>`)))).toEqual(["inconclusive"]);
    expect(verdicts(await observe(doc(`<svg width="40" height="30"><title>Sales chart</title><circle cx="5" cy="5" r="4"/></svg>`)))).toEqual(["pass"]);
  });

  it("picks a wide image with words in its alt as a 1.4.5 candidate", async () => {
    const observation = await observe(doc(`<img src="${GIF}" alt="Sign up today" width="300" height="60"><img src="${GIF}" alt="" width="20" height="20">`));
    expect(imagesOfTextCandidates(observation.browser.facts!.images!).map((entry) => entry.reasons)).toEqual([["alt-words", "text-shaped"]]);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = readdirSync(FIXTURES).filter((name) => /^fx-\d{2}$/.test(name)).sort();
const FIXTURE_ORIGIN = "http://fixtures.test";

/** The image facts, every result of the check and the candidates on one fixture, as JSON. */
async function fixtureResults(id: string): Promise<string> {
  const observation = await observe(readFileSync(join(FIXTURES, id, "index.html"), "utf8"), `${FIXTURE_ORIGIN}/${id}/index.html`);
  const images = observation.browser.facts!.images!;
  const results = textAlternative.run([observation], RULE).map((entry) => ({ verdict: entry.verdict, observed: entry.observed }));
  return JSON.stringify({ images, results, candidates: imagesOfTextCandidates(images) });
}

describe("1.1.1 over every fixture page, read only", () => {
  it("finds the fixtures", () => expect(FIXTURE_IDS.length).toBeGreaterThanOrEqual(43));

  it("gives no failure on any, and reads the same on a second run", { timeout: 300_000 }, async () => {
    const first = new Map<string, string>();
    for (const id of FIXTURE_IDS) first.set(id, await fixtureResults(id));
    // Anything here needs a look before the rule lands (decision 0007 if a frozen fixture fails it).
    for (const [id, json] of first) {
      const { images, results } = JSON.parse(json) as { images: { images: { kind: string; hidden: string | null }[] }; results: { verdict: string }[] };
      expect(results.filter((entry) => entry.verdict === "suspected_failure" || entry.verdict === "inconclusive"), id).toEqual([]);
      // fx-16's icons and the feedback button icons of fx-80 and fx-82 are the only images, all aria-hidden svgs.
      expect(images.images.every((image) => image.kind === "svg" && image.hidden === "aria-hidden"), id).toBe(true);
    }
    expect([...first].filter(([, json]) => JSON.parse(json).images.images.length > 0).map(([id]) => id)).toEqual(["fx-16", "fx-80", "fx-82"]);
    for (const [id, json] of first) expect(await fixtureResults(id), id).toBe(json);
  });
});
