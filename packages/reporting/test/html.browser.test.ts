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
import { buildReport, readRun, renderHtml } from "../src/index.ts";
import { approval, coverage, finding, plan, tempDir, testFailure, writeFile, writeResults } from "./helpers.ts";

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

const pages: [string, () => string][] = [
  ["a report with findings", reportHtml],
  ["the milestone 3 benchmark report", () => renderHtml(buildReport(readRun(join(ROOT, "benchmarks", "m3", "results-1280x800.json"))))],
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

describe("the harness itself", () => {
  it("does confirm a failure on a page that has one", async () => {
    const { page, close } = await open(`<!doctype html><html lang="en"><head><title>Bad</title></head><body><main><form><input placeholder="Full name"></form></main></body></html>`);
    const judgment = await judged(page, { width: 1000, height: 700 });
    expect(judgment.findings.some((entry) => entry.verdict === "confirmed_failure")).toBe(true);
    await close();
  });
});
