// The report is a page too, and a report about accessibility that fails the repo's own checks would
// be a poor advertisement. Loads report.html in Chromium, reads its tree with captureTree and runs
// the deterministic checks over it.

import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore, captureTree, observeView } from "@ally-ai/capture";
import { CHECKS, NOT_TESTED, judge } from "@ally-ai/judgment";
import { loadRules, loadSeverity } from "@ally-ai/kb";
import { buildReport, buildSiteReport, readRun, renderHtml, renderSiteHtml } from "../src/index.ts";
import { approval, coverage, finding, plan, repoLedger, repoRules, siteResults, tempDir, testFailure, writeFile, writeResults } from "./helpers.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb", "rules")).registry;
const severityLoad = loadSeverity(join(ROOT, "kb", "severity"), rules);
if (!severityLoad.ok) throw new Error(severityLoad.issues.join("; "));
const severity = severityLoad.map;

const ORIGIN = "https://report.test";
let browser: Browser;
beforeAll(async () => (browser = await chromium.launch()));
afterAll(async () => browser?.close());

async function open(html: string, viewport = { width: 1000, height: 700 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const external: string[] = [];
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === `${ORIGIN}/`) return route.fulfill({ status: 200, contentType: "text/html", body: html });
    external.push(url);
    return route.abort();
  });
  await page.goto(`${ORIGIN}/`);
  return { page, external, close: () => context.close() };
}

async function judged(page: Page, viewport: { width: number; height: number }) {
  const evidence = new MemoryEvidenceStore("run_report_test");
  const environment = { browser: "chromium", userAgent: "test", viewport, locale: "en-US", timezone: "UTC", featureFlags: [] };
  const { observation } = await observeView(page, { runId: "run_report_test", flowId: "f-initial-state", scenario: "initial-state", evidence, environment, steps: 0 });
  return judge({ runId: "run_report_test", observations: [observation], checks: CHECKS, rules, severity, notTested: NOT_TESTED });
}

function reportHtml(): string {
  const dir = tempDir();
  writeResults(dir, [
    {
      fixture: "fx-01",
      findings: [
        finding({ id: "a", severity: "minor", wcag: ["2.4.11"], evidence: [{ kind: "screenshot", ref: "run-1/screenshot/s1.png" }] }),
        finding({ id: "b", severity: "critical", wcag: ["2.4.3"], suggestedFix: "Add a label" }),
        finding({ id: "c", verdict: "inconclusive" }),
      ],
      testFailures: [testFailure()],
      coverage: [coverage({ findingIds: ["a", "b"], outcome: "confirmed_failure" })],
    },
  ]);
  writeFile(dir, "evidence/fx-01/run-1/screenshot/s1.png", "png");
  writeFile(dir, "plans/fx-01.json", { plan: plan(), approval: approval() });
  return renderHtml(buildReport(readRun(join(dir, "results.json"))));
}

/** A run with no failures, with the criteria ledger: the page a clean run gives. */
function ledgerHtml(): string {
  const dir = tempDir();
  writeResults(dir, [{ coverage: [coverage(), coverage({ wcag: "2.4.3", ruleId: "rule.focus.order", outcome: "not_tested", reason: "needs keyboard steps the call didn't take" })] }]);
  return renderHtml(buildReport(readRun(join(dir, "results.json")), { ledger: repoLedger() }));
}

const pages: [string, () => string][] = [
  ["a report with findings", reportHtml],
  ["a clean run with the criteria ledger", ledgerHtml],
  ["the milestone 3 benchmark report with the criteria ledger", () => renderHtml(buildReport(readRun(join(ROOT, "benchmarks", "m3", "results-1280x800.json")), { ledger: repoLedger() }))],
  ["the milestone 3 benchmark report", () => renderHtml(buildReport(readRun(join(ROOT, "benchmarks", "m3", "results-1280x800.json"))))],
  ["a site report with the criteria ledger", () => renderSiteHtml(buildSiteReport(JSON.parse(JSON.stringify(siteResults())), { rules: repoRules(), ledger: repoLedger() }))],
];

describe.each(pages)("the report page for %s", (_name, make) => {
  it("reads as a document: the tree has headings, landmarks and tables with names", async () => {
    const { page, close } = await open(make());
    const { snapshot } = await captureTree(page);
    const nodes = Object.values(snapshot.nodes);
    expect(await page.locator("h1").count()).toBe(1);
    expect(nodes.filter((node) => node.role === "heading").length).toBeGreaterThan(3);
    expect(nodes.some((node) => node.role === "banner")).toBe(true);
    expect(nodes.some((node) => node.role === "main")).toBe(true);
    const named = nodes.filter((node) => node.role === "table");
    expect(named.length).toBeGreaterThan(0);
    for (const table of named) expect(table.name).not.toBe("");
    await close();
  });

  it("makes no request beyond the page itself", async () => {
    const { page, external, close } = await open(make());
    await page.waitForLoadState("load");
    // Evidence images are relative paths and may be requested; nothing may leave the origin.
    expect(external.filter((url) => !url.startsWith(`${ORIGIN}/evidence/`))).toEqual([]);
    await close();
  });

  it("has no sideways scroll at 320 px", async () => {
    const { page, close } = await open(make(), { width: 320, height: 640 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await close();
  });

  it("has nothing the repo's own checks confirm", async () => {
    const { page, close } = await open(make());
    const judgment = await judged(page, { width: 1000, height: 700 });
    const confirmed = judgment.findings.filter((entry) => entry.verdict === "confirmed_failure");
    expect(confirmed.map((entry) => `${entry.rule.id}: ${entry.observed}`)).toEqual([]);
    await close();
  });
});

describe("the criteria ledger in the browser", () => {
  const wrapper = 'div[role="region"][aria-label="Criteria ledger table"]';

  it("is a labelled region holding a named table, and the keyboard reaches it", async () => {
    const { page, close } = await open(ledgerHtml());
    const { snapshot } = await captureTree(page);
    const nodes = Object.values(snapshot.nodes);
    expect(nodes.some((node) => node.role === "region" && node.name === "Criteria ledger table")).toBe(true);
    expect(nodes.some((node) => node.role === "table" && node.name.startsWith("Every WCAG 2.2 level A and AA criterion (55)"))).toBe(true);
    // Tab from the top until the region has focus; it is the only stop that isn't a link.
    let reached = false;
    for (let i = 0; i < 40 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await page.evaluate((selector) => document.activeElement === document.querySelector(selector), wrapper);
    }
    expect(reached).toBe(true);
    const outline = await page.locator(wrapper).evaluate((element) => getComputedStyle(element).outlineStyle);
    expect(outline).toBe("solid");
    await close();
  });

  it("scrolls inside its own region at 320 px, so the page itself never scrolls sideways", async () => {
    const { page, close } = await open(ledgerHtml(), { width: 320, height: 640 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const region = await page.locator(wrapper).evaluate((element) => ({ scrollable: element.scrollWidth > element.clientWidth, right: element.getBoundingClientRect().right }));
    expect(region.scrollable).toBe(true);
    expect(region.right).toBeLessThanOrEqual(320);
    // The keyboard scrolls it: focus the region, then the arrow key moves it sideways.
    await page.locator(wrapper).focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => page.locator(wrapper).evaluate((element) => element.scrollLeft), { timeout: 3000 }).toBeGreaterThan(0);
    await close();
  });

  it("stays readable in forced colors: text and borders take the system colours, status stays in words", async () => {
    const { page, close } = await open(ledgerHtml(), { width: 320, height: 640 });
    await page.emulateMedia({ forcedColors: "active" });
    expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
    const cells = await page.locator(`${wrapper} tbody tr`).first().evaluate((row) =>
      Array.from(row.children, (cell) => {
        const style = getComputedStyle(cell);
        return { text: cell.textContent ?? "", color: style.color, background: style.backgroundColor, border: style.borderTopStyle };
      }),
    );
    expect(cells.map((cell) => cell.text)).toEqual(["1.1.1", "Non-text Content", "A", "Not built yet", "Not tested", "No rule tests this criterion yet; a person checks it."]);
    for (const cell of cells) {
      expect(cell.color).not.toBe(cell.background);
      expect(cell.border).toBe("solid");
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await close();
  });

  for (const viewport of [{ width: 1000, height: 700 }, { width: 320, height: 640 }]) {
    it(`has no failure the repo's own checks find, confirmed or suspected, at ${viewport.width} px`, async () => {
      const { page, close } = await open(ledgerHtml(), viewport);
      const judgment = await judged(page, viewport);
      const failures = judgment.findings.filter((entry) => entry.verdict === "confirmed_failure" || entry.verdict === "suspected_failure");
      expect(failures.map((entry) => `${entry.verdict} ${entry.rule.id}: ${entry.observed}`)).toEqual([]);
      await close();
    });
  }
});

describe("the harness itself", () => {
  it("does confirm a failure on a page that has one", async () => {
    const { page, close } = await open(`<!doctype html><html lang="en"><head><title>Bad</title></head><body><main><form><input placeholder="Full name"></form></main></body></html>`);
    const judgment = await judged(page, { width: 1000, height: 700 });
    expect(judgment.findings.some((entry) => entry.verdict === "confirmed_failure")).toBe(true);
    await close();
  });
});

describe("the site report in the browser", () => {
  const siteHtml = () => renderSiteHtml(buildSiteReport(JSON.parse(JSON.stringify(siteResults())), { rules: repoRules(), ledger: repoLedger() }));

  for (const viewport of [{ width: 1000, height: 700 }, { width: 320, height: 640 }]) {
    it(`has no failure the repo's own checks find, confirmed or suspected, at ${viewport.width} px`, async () => {
      const { page, close } = await open(siteHtml(), viewport);
      const judgment = await judged(page, viewport);
      const failures = judgment.findings.filter((entry) => entry.verdict === "confirmed_failure" || entry.verdict === "suspected_failure");
      expect(failures.map((entry) => `${entry.verdict} ${entry.rule.id}: ${entry.observed}`)).toEqual([]);
      await close();
    });
  }

  it("puts the pages table in a labelled region the keyboard reaches", async () => {
    const { page, close } = await open(siteHtml());
    const { snapshot } = await captureTree(page);
    const nodes = Object.values(snapshot.nodes);
    expect(nodes.some((node) => node.role === "region" && node.name === "What each page got table")).toBe(true);
    expect(nodes.some((node) => node.role === "table" && node.name === "Each fetched page, its plan, its flows and the rules that ran")).toBe(true);
    await page.locator('div[role="region"][aria-label="What each page got table"]').focus();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("What each page got table");
    await close();
  });
});
