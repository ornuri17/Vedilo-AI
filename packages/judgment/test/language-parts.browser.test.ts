// The 3.1.2 check (decision #194) end to end: pages built in the test from card #194's conditions,
// read by the real view-facts probe. Then every benchmark fixture page, read only (nothing in
// fixtures/ is edited): the check gives no failure on any, and two runs give byte-identical facts
// and results. The rule isn't in kb/rules yet, so it is defined here.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore, observeViewFacts, type ObserveContext } from "@ally-ai/capture";
import type { Environment, Observation, Rule } from "@ally-ai/shared";
import { languageParts } from "../src/checks/language-parts.ts";
import { launch } from "./pages.ts";

const ORIGIN = "https://language-checks.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "language-checks-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

const RULE: Rule = {
  id: languageParts.ruleId, version: 1, wcag: ["3.1.2"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["a language attribute holds no valid tag"], pass: ["every language attribute holds a valid tag"] },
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
    return (await observeViewFacts(page, contextFor("languages"), { resampleMs: 100 })).observation;
  } finally {
    await context.close();
  }
}
const doc = (body: string) => `<!doctype html><html lang="en"><head><title>Languages</title></head><body><main>${body}</main></body></html>`;
const verdicts = (observation: Observation) => languageParts.run([observation], RULE).map((entry) => entry.verdict);

describe("3.1.2 on built pages", () => {
  it("reports lang=\"xx-invalid-tag\" on a paragraph, keyed to it", async () => {
    const observation = await observe(doc(`<p lang="xx-invalid-tag">Ceci est une phrase.</p>`));
    const results = languageParts.run([observation], RULE);
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure"]);
    expect(observation.browser.after.nodes[results[0]!.element!.key]!.role).toBe("paragraph");
  });

  it("reports an invalid xml:lang on an svg's text, where xml:lang sets the language", async () => {
    expect(verdicts(await observe(doc(`<svg width="60" height="20"><text x="0" y="15" xml:lang="xx">ciao</text></svg>`))))
      .toEqual(["suspected_failure"]);
  });

  it("reports an invalid tag on an option of a collapsed language picker, keyed to the option", async () => {
    // The options have no box, but a screen reader reads each one as you arrow through the select.
    const observation = await observe(doc(`<label>Language <select><option lang="fr">Français</option><option lang="xx-invalid-tag">Deutsch</option><option lang="ja">日本語</option></select></label>`));
    const results = languageParts.run([observation], RULE);
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure", "pass"]);
    expect(observation.browser.after.nodes[results[0]!.element!.key]!).toMatchObject({ role: "option", name: "Deutsch" });
  });

  it("reports a valid tag with whitespace around it, which the browser doesn't take as that language", async () => {
    expect(verdicts(await observe(doc(`<p>Our motto is <span lang=" fr ">joie de vivre</span>.</p>`)))).toEqual(["suspected_failure"]);
  });

  it.each([
    ["lang=\"fr\"", `<p>Our motto is <span lang="fr">joie de vivre</span>.</p>`, ["pass"]],
    ["lang=\"\"", `<p>Our motto is <span lang="">joie de vivre</span>.</p>`, []],
    ["no lang below <html>", `<p>Our motto is joie de vivre.</p>`, []],
    ["an invalid lang on a hidden paragraph", `<p lang="xx-invalid-tag" hidden>Caché</p>`, []],
  ])("doesn't report %s", async (_, body, expected) => {
    expect(verdicts(await observe(doc(body)))).toEqual(expected);
  });

  it("reads xml:lang on an HTML element, which sets nothing, as needing a person", async () => {
    expect(verdicts(await observe(doc(`<p>Say <b xml:lang="es">hola</b>.</p>`)))).toEqual(["inconclusive"]);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = readdirSync(FIXTURES).filter((name) => /^fx-\d{2}$/.test(name)).sort();
const FIXTURE_ORIGIN = "http://fixtures.test";

/** The language facts and every result of the check on one fixture, as JSON. */
async function fixtureResults(id: string): Promise<string> {
  const observation = await observe(readFileSync(join(FIXTURES, id, "index.html"), "utf8"), `${FIXTURE_ORIGIN}/${id}/index.html`);
  const languages = observation.browser.facts!.languages!;
  const results = languageParts.run([observation], RULE).map((entry) => ({ verdict: entry.verdict, observed: entry.observed }));
  return JSON.stringify({ languages, results });
}

describe("3.1.2 over every fixture page, read only", () => {
  it("finds the fixtures", () => expect(FIXTURE_IDS.length).toBeGreaterThanOrEqual(43));

  it("gives no failure on any, and reads the same on a second run", { timeout: 300_000 }, async () => {
    const first = new Map<string, string>();
    for (const id of FIXTURE_IDS) first.set(id, await fixtureResults(id));
    // Anything here needs a look before the rule lands (decision 0007 if a frozen fixture fails it).
    // No fixture page has a language attribute below <html>, so the check has nothing to judge.
    for (const [id, json] of first) expect(JSON.parse(json), id).toEqual({ languages: { languages: [], languagesNotRead: 0 }, results: [] });
    for (const [id, json] of first) expect(await fixtureResults(id), id).toBe(json);
  });
});
