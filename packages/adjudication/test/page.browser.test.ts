// The review page is a page a person with a screen reader must be able to use, so it is held to the
// product's own checks, as the report page is (packages/reporting/test/html.browser.test.ts): its tree
// with captureTree, a keyboard traversal, and the deterministic checks over both, in light and dark,
// at desktop width and at 320 px. Then the states of the page script (src/page-script.ts, #65): saving,
// restoring, the storage warning, a blocked and a done export, and loading a file. The script's states
// are held to the same checks.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore, captureTree, observeTraversal, observeView } from "@ally-ai/capture";
import { CHECKS, NOT_TESTED, judge } from "@ally-ai/judgment";
import { loadRules, loadSeverity } from "@ally-ai/kb";
import { collect, loadSources } from "../src/collect.ts";
import { CHOICE_TEXT, NOSCRIPT_TEXT, renderPage } from "../src/page.ts";
import { MESSAGES, STORAGE_PREFIX } from "../src/page-script.ts";
import { ADJUDICATION_FORMAT, adjudicationSchema, type Choice, type Issue } from "../src/schema.ts";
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
  /** The page to serve; the full set's page by default. */
  html?: string;
  /** Run in the page before its own script, such as a localStorage that throws. */
  init?: () => void;
}

async function open(options: OpenOptions = {}) {
  const viewport = { width: options.width ?? 1280, height: 800 };
  const context = await browser.newContext({ viewport, colorScheme: options.colorScheme ?? "light", javaScriptEnabled: options.javaScriptEnabled ?? true, forcedColors: options.forcedColors ?? "none" });
  if (options.init) await context.addInitScript(options.init);
  const html = options.html ?? HTML;
  const page = await context.newPage();
  const external: string[] = [];
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === `${ORIGIN}/`) return route.fulfill({ status: 200, contentType: "text/html", body: html });
    external.push(url);
    return route.abort();
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForLoadState("load");
  return { page, viewport, external, close: () => context.close() };
}

/** Opens the issue list, which is closed at phone width and opened by the page script at desktop width. */
async function openIssueList(page: Page): Promise<void> {
  await page.locator("#issue-list").evaluate((element) => ((element as HTMLDetailsElement).open = true));
}

/** Every confirmed or suspected failure the product's own checks find on the page, as "rule: observed". */
async function failures(page: Page, viewport: { width: number; height: number }): Promise<string[]> {
  const evidence = new MemoryEvidenceStore(RUN);
  const environment = { browser: "chromium", userAgent: "test", viewport, locale: "en-US", timezone: "UTC", featureFlags: [] };
  const context = (flowId: string, scenario: string) => ({ runId: RUN, flowId, scenario, evidence, environment, steps: 0 });
  // The issue list is closed on a phone; open it so its links are checked too.
  await openIssueList(page);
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
    await openIssueList(page);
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

// ----- the page script (#65) ----------------------------------------------------------------

/** A 3-issue set from the same build, for the keyboard-only run and the file round trips. */
const SMALL = { setId: SET.setId, issues: SET.issues.slice(0, 3) };
const SMALL_HTML = renderPage({ ...SMALL, builtAt: new Date("2026-12-28T10:00:00Z") });
const SMALL_IDS = SMALL.issues.map((issue) => issue.id);

const activeId = (page: Page) => page.evaluate(() => document.activeElement?.id ?? "");
const announced = (page: Page) => page.locator("#announcer").textContent();

/** Presses Tab until focus is on `selector`; fails if it isn't reached within `limit` presses. */
async function tabTo(page: Page, selector: string, limit = 120): Promise<void> {
  for (let press = 0; press < limit; press++) {
    if (await page.evaluate((wanted) => document.activeElement?.matches(wanted) ?? false, selector)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${selector}`);
}

/** Saves issue `index` (0-based) as `choice` with a pointer, for the tests that aren't about the keyboard. */
async function saveIssue(page: Page, index: number, choice: Choice, note = ""): Promise<void> {
  const id = SET.issues[index]!.id;
  await page.locator(`#${id}-${choice}`).check();
  await page.locator(`#${id}-note`).fill(note);
  await page.locator(`button.save[data-issue="${id}"]`).click();
}

/** Every download the page starts, counted from now. */
function downloads(page: Page) {
  const seen: string[] = [];
  page.on("download", (download) => seen.push(download.suggestedFilename()));
  return seen;
}

/** The judgments file the page downloads when Export my judgments is pressed, with its file name. */
async function exportFile(page: Page): Promise<{ name: string; file: unknown }> {
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#export-button").click()]);
  const path = await download.path();
  return { name: download.suggestedFilename(), file: JSON.parse(readFileSync(path, "utf8")) };
}

const storedJudgments = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.judgments ?? null, `${STORAGE_PREFIX}${SET.setId}`);

/** What a load must not change: the radios, the notes, the progress and what is stored. */
async function pageState(page: Page) {
  return {
    checked: await page.locator("input[type=radio]:checked").evaluateAll((radios) => radios.map((radio) => radio.id)),
    notes: await page.locator("textarea").evaluateAll((notes) => notes.map((note) => (note as HTMLTextAreaElement).value)),
    count: await page.locator(".count").innerText(),
    stored: await storedJudgments(page),
  };
}

async function loadFile(page: Page, name: string, content: string): Promise<string> {
  await page.locator("#load-file").evaluate((input) => ((input.closest("details") as HTMLDetailsElement).open = true));
  await page.locator("#load-file").setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(content) });
  await page.locator("#load-button").click();
  await expect.poll(() => page.locator("#load-message").innerText()).not.toBe("");
  return page.locator("#load-message").innerText();
}

/** localStorage as a private window or a file:// page may have it: every use throws. */
function storageThrows(): void {
  const deny = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  Object.defineProperty(window, "localStorage", { configurable: true, get: deny });
}

describe("the page script", () => {
  it("judges, saves and exports a 3-issue set with the keyboard alone", async () => {
    const { page, close } = await open({ html: SMALL_HTML });
    const choices: Choice[] = ["real", "not_real", "out_of_scope"];
    const notes = ["Checked with NVDA.", "", "Outside the tested flow."];
    await page.keyboard.press("Tab");
    expect(await activeId(page)).toBe("skip-link");
    await page.keyboard.press("Enter");
    for (const [index, id] of SMALL_IDS.entries()) {
      // Each round starts on the issue's heading, reached through a link.
      await expect.poll(() => activeId(page)).toBe(id);
      await tabTo(page, `input[name="choice-${id}"]`);
      expect(await activeId(page)).toBe(`${id}-real`);
      await page.keyboard.press("Space");
      for (let step = 0; step < index; step++) await page.keyboard.press("ArrowDown");
      expect(await page.locator(`input[name="choice-${id}"]:checked`).getAttribute("value")).toBe(choices[index]);
      await page.keyboard.press("Tab");
      expect(await activeId(page)).toBe(`${id}-note`);
      await page.keyboard.type(notes[index]!);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      const sentence = `Issue ${index + 1} saved as ${CHOICE_TEXT[choices[index]!].label}. ${index + 1} of 3 judged.`;
      await expect.poll(() => announced(page)).toBe(sentence);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Save judgment");
      expect(await page.locator(`#${id}-saved`).innerText()).toContain(sentence);
      // The link after the saved message goes on: to the next issue, then to export.
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(index < 2 ? `Next issue not judged: issue ${index + 2}` : "Go to export");
      await page.keyboard.press("Enter");
    }
    await expect.poll(() => activeId(page)).toBe("export-title");
    await page.keyboard.press("Tab");
    expect(await activeId(page)).toBe("reviewer-name");
    await page.keyboard.type("Zoë O'Brien-Smith");
    await page.keyboard.press("Tab");
    expect(await activeId(page)).toBe("export-button");
    const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
    const name = `adjudication-${SET.setId}-zoe-o-brien-smith.json`;
    expect(download.suggestedFilename()).toBe(name);
    const file = adjudicationSchema.parse(JSON.parse(readFileSync(await download.path(), "utf8")));
    expect(file).toMatchObject({ format: ADJUDICATION_FORMAT, setId: SET.setId, reviewer: "Zoë O'Brien-Smith" });
    expect(file.judgments).toEqual([
      { id: SMALL_IDS[0], choice: "real", note: "Checked with NVDA." },
      { id: SMALL_IDS[1], choice: "not_real" },
      { id: SMALL_IDS[2], choice: "out_of_scope", note: "Outside the tested flow." },
    ]);
    const done = `Downloaded ${name}. Send this file back to the person who sent you this page.`;
    await expect.poll(() => announced(page)).toBe(done);
    expect(await page.locator("#export-done").innerText()).toContain(done);
    expect(await page.title()).toBe("Blind review: 3 accessibility issues, 3 judged");
    await close();
  });

  it("exports exactly the page's ids, in page order, and only the three page choices", async () => {
    const { page, close } = await open();
    const ids = await page.locator("article.issue h2").evaluateAll((headings) => headings.map((heading) => heading.id));
    expect(ids).toEqual(SET.issues.map((issue) => issue.id));
    const choices: Choice[] = ["real", "not_real", "out_of_scope"];
    for (const index of ids.keys()) await saveIssue(page, index, choices[index % 3]!);
    await page.locator("#reviewer-name").fill("Reviewer A");
    const { file } = await exportFile(page);
    const parsed = adjudicationSchema.parse(file);
    expect(Object.keys(file as object).sort()).toEqual(["exportedAt", "format", "judgments", "reviewer", "setId"]);
    expect(parsed.judgments.map((item) => item.id)).toEqual(ids);
    expect(new Set(parsed.judgments.map((item) => item.choice))).toEqual(new Set(["real", "not_real", "out_of_scope"]));
    await close();
  });

  it("refuses an empty save: the alert under the legend, focus on the first radio, nothing saved", async () => {
    const { page, close } = await open();
    const id = SET.issues[0]!.id;
    await tabTo(page, `button.save[data-issue="${id}"]`);
    await page.keyboard.press("Enter");
    const error = page.locator(`#${id}-choice-error`);
    expect(await error.getAttribute("role")).toBe("alert");
    expect(await error.innerText()).toContain(MESSAGES.emptySave);
    expect(await activeId(page)).toBe(`${id}-real`);
    expect(await page.locator(".count").innerText()).toBe(`0 of ${SET.issues.length} judged`);
    expect(await page.locator(`#${id}-status`).innerText()).toBe("○ Not judged");
    expect(await storedJudgments(page)).toBeNull();
    await close();
  });

  it("updates the pill, the progress, the list row and the title on save, and keeps it after a reload", async () => {
    const { page, close } = await open();
    const n = SET.issues.length;
    const [first, second, third] = SET.issues;
    await saveIssue(page, 0, "real");
    await saveIssue(page, 1, "not_real");
    await saveIssue(page, 2, "out_of_scope", "A note");
    for (const loaded of ["saved", "reloaded"]) {
      expect(await page.locator(".count").innerText(), loaded).toBe(`3 of ${n} judged`);
      expect(await page.locator("#open-count").innerText()).toBe(`${n - 3} not judged`);
      expect(await page.locator(`#${first!.id}-status`).innerText()).toBe("✓ Judged: Real issue");
      expect(await page.locator(`#${second!.id}-row-status`).innerText()).toBe("✓ False positive");
      expect(await page.locator(`#${third!.id}-row-status`).innerText()).toBe("✓ Out of scope");
      expect(await page.title()).toBe(`Blind review: ${n} accessibility issues, 3 judged`);
      expect(await page.locator("#next-open").getAttribute("href")).toBe(`#${SET.issues[3]!.id}`);
      expect(await page.locator(`#${third!.id}-note`).inputValue()).toBe("A note");
      expect(await page.locator("input[type=radio]:checked").evaluateAll((radios) => radios.map((radio) => radio.id))).toEqual([`${first!.id}-real`, `${second!.id}-not_real`, `${third!.id}-out_of_scope`]);
      await page.reload();
    }
    await close();
  });

  it("shows a moved radio as a change not saved yet, and the export keeps the saved value", async () => {
    const { page, close } = await open({ html: SMALL_HTML });
    const id = SMALL_IDS[0]!;
    for (const index of [0, 1, 2]) await saveIssue(page, index, "real");
    await page.locator(`#${id}-not_real`).check();
    expect(await page.locator(`#${id}-status`).innerText()).toBe(MESSAGES.changed);
    expect(await page.locator(`#${id}-row-status`).innerText()).toBe("✓ Real");
    expect(await page.locator(".count").innerText()).toBe("3 of 3 judged");
    expect(await storedJudgments(page)).toContainEqual({ id, choice: "real" });
    // Export refuses while the change is open, and names it.
    await page.locator("#reviewer-name").fill("Reviewer A");
    const started = downloads(page);
    await page.locator("#export-button").click();
    expect(await page.locator("#export-errors").innerText()).toContain("Issue 1 has a change you haven't saved");
    // Leaving the page drops the change; the export holds the saved value.
    await page.reload();
    await page.locator("#reviewer-name").fill("Reviewer A");
    expect(started).toEqual([]);
    const { file } = await exportFile(page);
    expect(adjudicationSchema.parse(file).judgments[0]).toEqual({ id, choice: "real" });
    await close();
  });

  it("blocks an export with an issue open and no name: the box, its focused heading, its links, no file", async () => {
    const { page, close } = await open({ html: SMALL_HTML });
    await saveIssue(page, 0, "real");
    await saveIssue(page, 1, "real");
    const started = downloads(page);
    await tabTo(page, "#export-button");
    await page.keyboard.press("Enter");
    expect(await activeId(page)).toBe("export-errors-title");
    expect(await page.locator("#export-errors-title").evaluate((heading) => [heading.tagName, heading.getAttribute("tabindex"), heading.textContent])).toEqual(["H3", "-1", MESSAGES.exportBlocked]);
    expect(await page.locator("#export-errors p").innerText()).toBe("1 of 3 issues is not judged. Your name is missing. Fix these, then press Export my judgments again.");
    const links = page.locator("#export-errors a");
    expect(await links.allInnerTexts()).toEqual([MESSAGES.enterName, `Issue 3 is not judged: ${SMALL.issues[2]!.title}`]);
    expect(await links.nth(1).getAttribute("href")).toBe(`#${SMALL_IDS[2]}`);
    expect(await page.locator("#reviewer-name").getAttribute("aria-invalid")).toBe("true");
    expect(await page.locator("#reviewer-name-error").innerText()).toContain(MESSAGES.enterName);
    // The box's links go where they say, with focus.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(() => activeId(page)).toBe("reviewer-name");
    await tabTo(page, `#export-errors a[href="#${SMALL_IDS[2]}"]`);
    await page.keyboard.press("Enter");
    await expect.poll(() => activeId(page)).toBe(SMALL_IDS[2]);
    await page.waitForTimeout(300);
    expect(started).toEqual([]);
    await close();
  });

  it("moves the skip link and the next-issue link to the first issue not judged, and focus to its heading", async () => {
    const { page, close } = await open({ html: SMALL_HTML });
    await saveIssue(page, 0, "real");
    await page.reload();
    await page.keyboard.press("Tab");
    expect(await activeId(page)).toBe("skip-link");
    await page.keyboard.press("Enter");
    await expect.poll(() => activeId(page)).toBe(SMALL_IDS[1]);
    // The same link a second time, with the address already at that issue, moves focus again.
    await tabTo(page, "#next-open");
    await page.keyboard.press("Enter");
    await expect.poll(() => activeId(page)).toBe(SMALL_IDS[1]);
    await close();
  });

  it("warns when the browser can't keep judgments, and saving still works for the session", async () => {
    const { page, close } = await open({ init: storageThrows });
    const line = page.locator("#storage-line");
    expect(await line.innerText()).toContain(MESSAGES.storageWarning);
    expect(await line.getAttribute("class")).toBe("storage warning");
    await saveIssue(page, 0, "out_of_scope");
    await expect.poll(() => announced(page)).toBe(`Issue 1 saved as Out of scope. 1 of ${SET.issues.length} judged.`);
    expect(await page.locator(`#${SET.issues[0]!.id}-status`).innerText()).toBe("✓ Judged: Out of scope");
    await close();
  });

  it("loads nothing from a file for a different set, invalid JSON or another format", async () => {
    const { page, close } = await open({ html: SMALL_HTML });
    await saveIssue(page, 0, "real", "Kept");
    const before = await pageState(page);
    const judgments = SMALL_IDS.map((id) => ({ id, choice: "not_real" }));
    const file = (overrides: object) => JSON.stringify({ format: ADJUDICATION_FORMAT, setId: SET.setId, reviewer: "B", exportedAt: "2026-12-28T12:00:00.000Z", judgments, ...overrides });
    const cases: [string, string, string][] = [
      ["other-set.json", file({ setId: "s-00000000" }), MESSAGES.differentSet],
      ["broken.json", "{ not json", MESSAGES.notJudgments],
      ["vendor.json", file({ format: "ally-ai.vendor-issues/v1" }), MESSAGES.notJudgments],
      ["key.json", JSON.stringify({ format: "ally-ai.adjudication-key/v1", setId: SET.setId, entries: [] }), MESSAGES.notJudgments],
      ["unknown-id.json", file({ judgments: [{ id: "i-zzzzzz", choice: "real" }] }), MESSAGES.notJudgments],
      ["missed.json", file({ judgments: [{ id: SMALL_IDS[0], choice: "missed" }] }), MESSAGES.notJudgments],
    ];
    for (const [name, content, message] of cases) {
      expect(await loadFile(page, name, content), name).toContain(message);
      await expect.poll(() => announced(page)).toBe(message);
      expect(await pageState(page), name).toEqual(before);
    }
    await close();
  });

  it("restores every radio and note from the reviewer's own export, in a browser that has none", async () => {
    const first = await open({ html: SMALL_HTML });
    await saveIssue(first.page, 0, "real", "First note");
    await saveIssue(first.page, 1, "out_of_scope");
    await saveIssue(first.page, 2, "not_real", "Third\nnote, two lines");
    await first.page.locator("#reviewer-name").fill("Reviewer A");
    const exported = await exportFile(first.page);
    const want = await pageState(first.page);
    await first.close();

    const second = await open({ html: SMALL_HTML });
    expect((await pageState(second.page)).checked).toEqual([]);
    expect(await loadFile(second.page, exported.name, JSON.stringify(exported.file))).toContain(`Loaded 3 judgments from ${exported.name}.`);
    expect(await pageState(second.page)).toEqual(want);
    expect(await second.page.locator("#reviewer-name").inputValue()).toBe("Reviewer A");
    expect(await second.page.title()).toBe("Blind review: 3 accessibility issues, 3 judged");
    await second.close();
  });
});

describe.each([
  ["light", 1280],
  ["dark", 320],
] as const)("the page script's states in %s at %i px", (colorScheme, width) => {
  it("saved: nothing the product's own checks call a failure", async () => {
    const { page, viewport, close } = await open({ colorScheme, width });
    await saveIssue(page, 0, "real", "A note");
    await saveIssue(page, 1, "not_real");
    await page.locator(`#${SET.issues[2]!.id}-out_of_scope`).check();
    await page.locator(`button.save[data-issue="${SET.issues[2]!.id}"]`).click();
    await page.locator(`#${SET.issues[0]!.id}-out_of_scope`).check(); // a change not saved yet
    await page.locator(`button.save[data-issue="${SET.issues[3]!.id}"]`).click(); // the empty-save alert
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await failures(page, viewport)).toEqual([]);
    await close();
  });

  it("export blocked: nothing the product's own checks call a failure", async () => {
    const { page, viewport, close } = await open({ colorScheme, width });
    await saveIssue(page, 0, "real");
    await page.locator("#export-button").click();
    expect(await activeId(page)).toBe("export-errors-title");
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await failures(page, viewport)).toEqual([]);
    await close();
  });

  it("storage warning: nothing the product's own checks call a failure", async () => {
    const { page, viewport, close } = await open({ colorScheme, width, init: storageThrows });
    await saveIssue(page, 0, "real");
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await failures(page, viewport)).toEqual([]);
    await close();
  });
});

describe("the tie-break page", () => {
  const TIES = [SET.issues[1]!, SET.issues[2]!];
  const TIE_HTML = renderPage({ setId: SET.setId, issues: TIES, builtAt: new Date("2026-12-28T10:00:00Z"), mode: "tie-break" });
  const stored = (page: Page, key: string) => page.evaluate((name) => JSON.parse(localStorage.getItem(name) ?? "null")?.judgments ?? null, key);

  it("passes the same checks, and neither shows nor replaces the first page's judgments saved in the same browser", async () => {
    const { page, viewport, close } = await open({ html: SMALL_HTML });
    await saveIssue(page, 1, "not_real", "First-round note");
    await saveIssue(page, 2, "real");
    const firstRound = await storedJudgments(page);
    expect(firstRound).toHaveLength(2);

    // The same origin, so the same localStorage, as when one browser opens both files.
    await page.route(`${ORIGIN}/tie-break`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: TIE_HTML }));
    await page.goto(`${ORIGIN}/tie-break`);
    await page.waitForLoadState("load");
    expect(await page.locator("h1").innerText()).toBe("Break 2 ties");
    expect(await page.locator(".count").innerText()).toBe("0 of 2 judged");
    expect(await page.locator("input[type=radio]:checked").count()).toBe(0);
    expect(await page.locator(`#${TIES[0]!.id}-note`).inputValue()).toBe("");
    expect(await failures(page, viewport)).toEqual([]);

    await saveIssue(page, 1, "out_of_scope");
    expect(await stored(page, `${STORAGE_PREFIX}${SET.setId}/tie-break`)).toEqual([{ id: TIES[0]!.id, choice: "out_of_scope" }]);
    expect(await storedJudgments(page)).toEqual(firstRound);
    await close();
  });
});
