// The review page is a page a person with a screen reader must be able to use, so it is held to the
// product's own checks, as the report page is (packages/reporting/test/html.browser.test.ts): its tree
// with captureTree, a keyboard traversal, and the deterministic checks over both, in light and dark,
// at desktop width and at 320 px. Then the static states: the fresh page and the page with JavaScript off.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore, captureTree, observeTraversal, observeView } from "@ally-ai/capture";
import { CHECKS, NOT_TESTED, judge } from "@ally-ai/judgment";
import { loadRules, loadSeverity } from "@ally-ai/kb";
import { collect, loadSources } from "../src/collect.ts";
import { NOSCRIPT_TEXT, renderPage } from "../src/page.ts";
import type { Issue } from "../src/schema.ts";
import { LONG_TEXT, SEED, writeSources } from "./helpers.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb", "rules")).registry;
const severityLoad = loadSeverity(join(ROOT, "kb", "severity"), rules);
if (!severityLoad.ok) throw new Error(severityLoad.issues.join("; "));
const severity = severityLoad.map;

const ORIGIN = "https://review.test";
const RUN = "run_adjudication_page_test";

let browser: Browser;
beforeAll(async () => (browser = await chromium.launch()));
afterAll(async () => browser?.close());

function reviewSet(): { setId: string; issues: Issue[] } {
  const set = collect({ ...loadSources(writeSources()), seed: SEED });
  // A title longer than any phone screen, with no space to break at.
  set.issues[0] = { ...set.issues[0]!, title: `${set.issues[0]!.title} ${"y".repeat(120)}` };
  return set;
}

const SET = reviewSet();
const HTML = renderPage({ ...SET, builtAt: new Date("2026-12-28T10:00:00Z") });

interface OpenOptions {
  width?: number;
  colorScheme?: "light" | "dark";
  javaScriptEnabled?: boolean;
  forcedColors?: "active" | "none";
}

async function open(options: OpenOptions = {}) {
  const viewport = { width: options.width ?? 1280, height: 800 };
  const context = await browser.newContext({ viewport, colorScheme: options.colorScheme ?? "light", javaScriptEnabled: options.javaScriptEnabled ?? true, forcedColors: options.forcedColors ?? "none" });
  const page = await context.newPage();
  const external: string[] = [];
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === `${ORIGIN}/`) return route.fulfill({ status: 200, contentType: "text/html", body: HTML });
    external.push(url);
    return route.abort();
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForLoadState("load");
  return { page, viewport, external, close: () => context.close() };
}

/** Every confirmed or suspected failure the product's own checks find on the page, as "rule: observed". */
async function failures(page: Page, viewport: { width: number; height: number }): Promise<string[]> {
  const evidence = new MemoryEvidenceStore(RUN);
  const environment = { browser: "chromium", userAgent: "test", viewport, locale: "en-US", timezone: "UTC", featureFlags: [] };
  const context = (flowId: string, scenario: string) => ({ runId: RUN, flowId, scenario, evidence, environment, steps: 0 });
  // The issue list is closed on first load; open it so its links are checked too.
  await page.locator("#issue-list > summary").click();
  const view = await observeView(page, context("f-initial-state", "initial-state"));
  const traversal = await observeTraversal(page, context("f-keyboard-traversal", "keyboard-traversal"));
  const judgment = await judge({ runId: RUN, observations: [view.observation, traversal.observation], checks: CHECKS, rules, severity, notTested: NOT_TESTED });
  return judgment.findings.filter((entry) => entry.verdict === "confirmed_failure" || entry.verdict === "suspected_failure").map((entry) => `${entry.rule.id}: ${entry.observed}`);
}

describe.each([
  ["light", 1280],
  ["dark", 1280],
  ["light", 320],
  ["dark", 320],
] as const)("the review page in %s at %i px", (colorScheme, width) => {
  it("has nothing the product's own checks call a failure", async () => {
    const { page, viewport, close } = await open({ colorScheme, width });
    expect(await failures(page, viewport)).toEqual([]);
    await close();
  });
});

describe("the review page", () => {
  it("reads as a document: one h1, an h2 per issue, the landmarks, and named controls", async () => {
    const { page, close } = await open();
    await page.locator("#issue-list > summary").click();
    const { snapshot } = await captureTree(page);
    const nodes = Object.values(snapshot.nodes);
    expect(await page.locator("h1").count()).toBe(1);
    const headings = nodes.filter((node) => node.role === "heading").map((node) => node.name);
    SET.issues.forEach((issue, index) => expect(headings).toContain(`Issue ${index + 1} of ${SET.issues.length}: ${issue.title}`));
    for (const role of ["banner", "complementary", "navigation", "main"]) expect(nodes.some((node) => node.role === role), role).toBe(true);
    const radios = nodes.filter((node) => node.role === "radio");
    expect(radios).toHaveLength(3 * SET.issues.length);
    for (const node of nodes.filter((item) => ["radio", "button", "textbox", "link"].includes(item.role))) expect(node.name, node.role).not.toBe("");
    expect(await page.getByRole("radio", { name: "Real issue" }).first().getAttribute("aria-describedby")).toMatch(/-real-hint$/);
    await close();
  });

  it("makes no request beyond the page itself", async () => {
    const { external, close } = await open();
    expect(external).toEqual([]);
    await close();
  });

  it("opens fresh: 0 of n judged, every status Not judged and no radio checked", async () => {
    const { page, close } = await open();
    const n = SET.issues.length;
    await expect.poll(() => page.locator(".count").innerText()).toBe(`0 of ${n} judged`);
    expect(await page.locator(".pill").allInnerTexts()).toEqual(Array(n).fill("○ Not judged"));
    expect(await page.locator(".row-status").allTextContents()).toEqual(Array(n).fill("Not judged"));
    expect(await page.locator("input[type=radio]:checked").count()).toBe(0);
    expect(await page.title()).toBe(`Blind review: ${n} accessibility issues, 0 judged`);
    await close();
  });

  it("moves focus to an issue's heading when a link goes there, and the skip link comes first", async () => {
    const { page, close } = await open();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Skip to the next issue not judged");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe(SET.issues[0]!.id);
    await close();
  });

  it("scrolls nothing sideways at 320 px except a text evidence region", async () => {
    const { page, close } = await open({ width: 320 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const wide = await page.evaluate(() =>
      Array.from(document.querySelectorAll("body *")).filter((element) => !element.closest(".visually-hidden") && element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).overflowX !== "visible").map((element) => element.tagName.toLowerCase()),
    );
    expect(wide.length).toBeGreaterThan(0);
    expect(new Set(wide)).toEqual(new Set(["pre"]));
    await close();
  });

  it("keeps every issue's text readable with JavaScript off, and shows the noscript message", async () => {
    const { page, close } = await open({ javaScriptEnabled: false });
    const text = await page.locator("body").innerText();
    expect(text).toContain(NOSCRIPT_TEXT);
    expect(await page.locator(".noscript").isVisible()).toBe(true);
    for (const issue of SET.issues) {
      for (const value of [issue.title, issue.where.page, issue.expected, issue.observed, ...(issue.where.element ? [issue.where.element] : []), ...(issue.steps ?? [])]) expect(text).toContain(value);
    }
    expect(await page.locator("pre").first().textContent()).toBe(LONG_TEXT);
    expect(await page.locator("img").count()).toBe(SET.issues.reduce((sum, issue) => sum + issue.evidence.images.length, 0));
    expect(await page.locator("img").evaluateAll((images) => images.every((image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
    await close();
  });

  it("hides the noscript message when JavaScript is on", async () => {
    const { page, close } = await open();
    expect(await page.locator("body").innerText()).not.toContain(NOSCRIPT_TEXT);
    expect(await page.locator(".noscript").count()).toBe(0);
    await close();
  });

  it("keeps the radios and the bar visible in forced colours", async () => {
    const { page, viewport, close } = await open({ forcedColors: "active" });
    expect(await page.locator(".choice").first().evaluate((element) => getComputedStyle(element).borderTopStyle)).toBe("solid");
    expect(await failures(page, viewport)).toEqual([]);
    await close();
  });
});

describe("the harness itself", () => {
  it("does find a failure on the same page with its focus rings taken away", async () => {
    const { page, viewport, close } = await open();
    await page.addStyleTag({ content: "*:focus-visible { outline: none !important; } .choice:has(:focus-visible) { border-color: var(--border) !important; }" });
    expect((await failures(page, viewport)).some((line) => line.startsWith("rule.focus.visible:"))).toBe(true);
    await close();
  });
});
