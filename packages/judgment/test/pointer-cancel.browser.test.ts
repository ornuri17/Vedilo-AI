// The 2.5.2 pointer-cancel check (decision #196) over the real probe: the card's cases on pages built
// in the test, and a run over every benchmark fixture page (nothing in fixtures/ is edited). The
// rule isn't in kb/rules yet, so the test defines it here.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, MemoryEvidenceStore, observePointerCancel, type ObserveContext } from "@ally-ai/capture";
import type { Environment, Rule } from "@ally-ai/shared";
import { pointerCancellation } from "../src/checks/pointer-cancel.ts";

const RULE: Rule = {
  id: "rule.pointer.cancellation", version: 1, wcag: ["2.5.2"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["the press acts on the down event and moving off doesn't cancel it"], pass: ["the press acts on release, or the release undoes it"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the change can't be tied to the press"], limitations: ["test rule"], minEvidenceStrength: "browser_interaction",
};

const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "pointer-cancel-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });
const ORIGIN = "https://pointer.test";

let browser: Browser;
beforeAll(async () => (browser = await chromium.launch()));
afterAll(async () => browser?.close());

async function open(html: string, url: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  await page.route(`${new URL(url).origin}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await page.goto(url);
  return { page, close: () => context.close() };
}

/** Runs the probe on the page's root, skipping the buttons named in `skip`, and judges it. */
async function judgeOn(page: Page, id: string, skip: (names: Map<string, string>) => string[] = () => []) {
  const tree = await captureTree(page);
  const names = new Map(tree.snapshot.order.filter((key) => tree.snapshot.nodes[key]!.role === "button").map((key) => [tree.snapshot.nodes[key]!.name, key] as const));
  const { observation } = await observePointerCancel(page, contextFor(id), tree.snapshot.rootKey, tree, { skip: skip(names) });
  return pointerCancellation.run([observation], RULE).map((entry) => `${entry.verdict}: ${entry.observed}`);
}

describe("the card's cases", () => {
  it("reports a button that acts on mousedown, passes a click button, and skips a tagged one unpressed", async () => {
    const body = `<main><p id="status" role="status">Ready</p>
      <button type="button" onmousedown="document.getElementById('status').textContent='Sent'">Send</button>
      <button type="button" onclick="document.getElementById('status').textContent='Saved'">Save</button>
      <button type="button" onmousedown="sessionStorage.setItem('paid', '1')">Pay now</button></main>`;
    const { page, close } = await open(`<!doctype html><html lang="en"><head><title>T</title></head><body>${body}</body></html>`, `${ORIGIN}/`);
    try {
      expect(await judgeOn(page, "card", (names) => [names.get("Pay now")!])).toEqual([
        `suspected_failure: pressing the pointer down on button "Send" changed the page's content before release, and the page's content stayed changed once the pointer moved off it and was released there: the action runs on the down event and moving off doesn't cancel it`,
        `inconclusive: not tested: button "Pay now" would pay or delete, so it wasn't pressed`,
        "pass: 1 target(s) did nothing on the pointer's press that stayed once it moved off and was released there",
      ]);
      expect(await page.evaluate(() => [document.getElementById("status")!.textContent, sessionStorage.getItem("paid")])).toEqual(["Ready", null]);
    } finally {
      await close();
    }
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = readdirSync(FIXTURES).filter((name) => /^fx-\d{2}$/.test(name)).sort();
// No exact count, so a page added to fixtures/ is checked, not a failure: every locked page is in the
// list, and there are at least the 43 locked when this check was written.
const LOCKED_IDS = [...new Set(Object.keys((JSON.parse(readFileSync(join(FIXTURES, "fixtures.lock.json"), "utf8")) as { files: Record<string, string> }).files).map((path) => path.split("/")[0]!))].sort();

describe("the check over the fixture pages", () => {
  it("finds every locked page", () => {
    expect(LOCKED_IDS.length).toBeGreaterThanOrEqual(43);
    expect(LOCKED_IDS.filter((id) => !FIXTURE_IDS.includes(id))).toEqual([]);
  });

  it("fails none, and the probe puts each page back", { timeout: 600_000 }, async () => {
    const outcomes: { id: string; verdicts: string[]; error?: string }[] = [];
    const queue = [...FIXTURE_IDS];
    // Four pages at once, as the fixture harness runs them (decision 145).
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const { page, close } = await open(readFileSync(join(FIXTURES, id, "index.html"), "utf8"), `http://fixtures.test/${id}/index.html`);
        try {
          outcomes.push({ id, verdicts: await judgeOn(page, id) });
        } catch (error) {
          outcomes.push({ id, verdicts: [], error: String(error) });
        } finally {
          await close();
        }
      }
    }));
    // A failure here needs a look before the rule lands (decision 0007: a new fixture, never an edit).
    expect(outcomes.filter((outcome) => outcome.error).map((outcome) => `${outcome.id} ${outcome.error}`)).toEqual([]);
    expect(outcomes.flatMap((outcome) => outcome.verdicts.filter((verdict) => verdict.startsWith("suspected")).map((verdict) => `${outcome.id} ${verdict}`))).toEqual([]);
  });
});
