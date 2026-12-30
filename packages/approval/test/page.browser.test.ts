// The approval page (approve.html, #200) in Chromium. A person with a keyboard or a screen reader
// must be able to approve a plan, so the page is held to the product's own checks, as the blind
// review page is (packages/adjudication/test/page.browser.test.ts): its tree with observeView, a
// keyboard traversal, and the deterministic checks over both. They run on the states of the
// designer's States table (fresh, export blocked, exported, answered No, question and reason) in
// light, dark and forced colours, at 1280 and 320 px. Then each state's acceptance test, and a
// keyboard-only run whose answers.json `approve` takes.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore, observeTraversal, observeView, type Candidate } from "@ally-ai/capture";
import { CHECKS, NOT_TESTED, judge } from "@ally-ai/judgment";
import { loadSeverity } from "@ally-ai/kb";
import type { PlanFlow } from "@ally-ai/shared";
import { approve, APPROVAL_FILE, parseAnswers } from "../src/approve.ts";
import { NOSCRIPT_TEXT, NO_CANDIDATES, renderApprovalPage, TITLES } from "../src/page.ts";
import { MESSAGES } from "../src/page-script.ts";
import { proposalFor, PROPOSAL_FILE, type Proposal } from "../src/plan.ts";
import { NOT_A_FORM_VIEW, PATTERNS, ROOT, RULES, SIGN_UP_VIEW, tempDir } from "./helpers.ts";

const severityLoad = loadSeverity(join(ROOT, "kb", "severity"), RULES);
if (!severityLoad.ok) throw new Error(severityLoad.issues.join("; "));
const severity = severityLoad.map;

const ORIGIN = "https://approve.test";
const RUN = "run_approval_page_test";

let browser: Browser;
let screenshot: Buffer;
// The pages, built once the screenshot is taken.
let PLAN: ReturnType<typeof planFolder>;
let FLOWS: PlanFlow[];
let N: number;
let QUESTION_HTML: string;
let REASON_HTML: string;
beforeAll(async () => {
  browser = await chromium.launch();
  // A synthetic sign-up view to stand in for the captured screenshot.
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.setContent(`<body style="font:16px sans-serif;padding:40px"><h1>Create your account</h1><p>Email</p><p>Password</p><div style="background:#eee;width:220px;padding:8px">Continue with a code</div></body>`);
  screenshot = await page.screenshot();
  await page.close();
  PLAN = planFolder();
  FLOWS = PLAN.proposal.discovery.kind === "plan" ? PLAN.proposal.discovery.plan.flows : [];
  N = FLOWS.length;
  QUESTION_HTML = renderApprovalPage({ proposal: proposalFor(NOT_A_FORM_VIEW, [], { patterns: PATTERNS, rules: RULES }), screenshot, dir: "/tmp/runs/question" });
  REASON_HTML = renderApprovalPage({
    proposal: { ...proposalFor(NOT_A_FORM_VIEW, [], { patterns: PATTERNS, rules: RULES }), discovery: { kind: "reason", code: "no-flows", reason: "No intent can be planned.", issues: ["pattern.forms.signup: fill-form: missing has-fields", "pattern.forms.signup: valid-submit: no targets on the view"] } },
    screenshot,
    dir: "/tmp/runs/reason",
  });
});
afterAll(async () => browser?.close());

const CANDIDATES: Candidate[] = [
  { id: "c1", tag: "div", text: "Continue with a code", bounds: { x: 40, y: 200, width: 236, height: 40 }, cues: ["pointer-cursor"] },
  { id: "c2", tag: "span", text: "", bounds: { x: 300, y: 900, width: 20, height: 20 }, cues: ["styled-box"] },
];

/** A run folder with a real sign-up proposal, so `approve` can take the exported answers. */
function planFolder(candidates: Candidate[] = CANDIDATES): { dir: string; proposal: Proposal; html: string } {
  const dir = join(tempDir(), "run");
  mkdirSync(dir);
  const proposal = proposalFor(SIGN_UP_VIEW, candidates, { patterns: PATTERNS, rules: RULES });
  writeFileSync(join(dir, PROPOSAL_FILE), JSON.stringify(proposal, null, 2));
  return { dir, proposal, html: renderApprovalPage({ proposal, screenshot, dir }) };
}

interface OpenOptions {
  width?: number;
  colorScheme?: "light" | "dark";
  forcedColors?: "active" | "none";
  javaScriptEnabled?: boolean;
  html?: string;
}

async function open(options: OpenOptions = {}) {
  const viewport = { width: options.width ?? 1280, height: 800 };
  const context = await browser.newContext({ viewport, colorScheme: options.colorScheme ?? "light", forcedColors: options.forcedColors ?? "none", javaScriptEnabled: options.javaScriptEnabled ?? true });
  const page = await context.newPage();
  const external: string[] = [];
  const html = options.html ?? PLAN.html;
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === `${ORIGIN}/`) return route.fulfill({ status: 200, contentType: "text/html", body: html });
    external.push(url);
    return route.abort();
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(`${ORIGIN}/`);
  await page.waitForLoadState("load");
  return { page, viewport, external, errors, close: () => context.close() };
}

/** Opens every disclosure, so the checks see their contents too. */
async function openDisclosures(page: Page): Promise<void> {
  await page.evaluate(() => document.querySelectorAll("details").forEach((element) => ((element as HTMLDetailsElement).open = true)));
}

/** Every confirmed or suspected failure the product's own checks find on the page, as "rule: observed". */
async function failures(page: Page, viewport: { width: number; height: number }): Promise<string[]> {
  const evidence = new MemoryEvidenceStore(RUN);
  const environment = { browser: "chromium", userAgent: "test", viewport, locale: "en-US", timezone: "UTC", featureFlags: [] };
  const context = (flowId: string, scenario: string) => ({ runId: RUN, flowId, scenario, evidence, environment, steps: 0 });
  await openDisclosures(page);
  const view = await observeView(page, context("f-initial-state", "initial-state"));
  const traversal = await observeTraversal(page, context("f-keyboard-traversal", "keyboard-traversal"));
  const judgment = await judge({ runId: RUN, observations: [view.observation, traversal.observation], checks: CHECKS, rules: RULES, severity, notTested: NOT_TESTED });
  return judgment.findings.filter((entry) => entry.verdict === "confirmed_failure" || entry.verdict === "suspected_failure").map((entry) => `${entry.rule.id}: ${entry.observed}`);
}

/** The answers.json the page downloads when Export my answers is activated by `press`. */
async function exportWith(page: Page, press: () => Promise<void>): Promise<unknown> {
  const [download] = await Promise.all([page.waitForEvent("download"), press()]);
  expect(download.suggestedFilename()).toBe("answers.json");
  return JSON.parse(readFileSync(await download.path(), "utf8"));
}
const clickExport = (page: Page) => exportWith(page, () => page.locator("#export-button").click());

/** Every download the page starts, counted from now. */
function downloads(page: Page): string[] {
  const seen: string[] = [];
  page.on("download", (download) => seen.push(download.suggestedFilename()));
  return seen;
}

const activeId = (page: Page) => page.evaluate(() => document.activeElement?.id ?? "");
const countLine = (page: Page) => page.locator("#flow-count").innerText();

/** Puts the page in one of the States table's states. */
const STATES: Record<string, { html: () => string; enter?: (page: Page) => Promise<void> }> = {
  fresh: { html: () => PLAN.html },
  blocked: { html: () => PLAN.html, enter: (page) => page.locator("#export-button").click() },
  exported: {
    html: () => PLAN.html,
    enter: async (page) => {
      await page.locator("#match-yes").check();
      await page.locator("#approver-name").fill("Dana Levi");
      await clickExport(page);
    },
  },
  "answered No": {
    html: () => PLAN.html,
    enter: async (page) => {
      await page.locator("#match-no").check();
      await page.locator("#goal").fill("A login form: sign in with a wrong password");
    },
  },
  question: { html: () => QUESTION_HTML },
  reason: { html: () => REASON_HTML },
};

describe.each(Object.keys(STATES))("the %s page", (state) => {
  it.each([
    ["light", "none", 1280],
    ["dark", "none", 1280],
    ["light", "active", 1280],
    ["light", "none", 320],
    ["dark", "none", 320],
    ["light", "active", 320],
  ] as const)("has nothing the product's own checks call a failure in %s, forced colours %s, at %i px", async (colorScheme, forcedColors, width) => {
    const { html, enter } = STATES[state]!;
    const { page, viewport, errors, close } = await open({ colorScheme, forcedColors, width, html: html() });
    await enter?.(page);
    expect(await failures(page, viewport)).toEqual([]);
    expect(errors).toEqual([]);
    await close();
  });
});

describe("the harness itself", () => {
  it("does find a failure on the same page with its focus rings taken away", async () => {
    const { page, viewport, close } = await open();
    await page.addStyleTag({ content: "*:focus-visible { outline: none !important; } .row:has(:focus-visible) { border-color: var(--border) !important; }" });
    expect((await failures(page, viewport)).some((line) => line.startsWith("rule.focus.visible:"))).toBe(true);
    await close();
  });
});

describe("the States table", () => {
  it("fresh: every flow is ticked, no match radio is checked, n of n chosen, and no request leaves the page", async () => {
    const { page, external, errors, close } = await open();
    expect(await page.locator('input[name="flow"]').count()).toBe(N);
    expect(await page.locator('input[name="flow"]:checked').count()).toBe(N);
    expect(await page.locator('input[type="radio"]:checked').count()).toBe(0);
    expect(await countLine(page)).toBe(`${N} of ${N} flows chosen`);
    expect(await page.title()).toBe(TITLES.plan);
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
    await close();
  });

  it("flow unticked: the count goes down, the row is dashed and struck, and nothing is announced", async () => {
    const { page, close } = await open();
    const first = page.locator('input[name="flow"]').first();
    await first.uncheck();
    expect(await countLine(page)).toBe(`${N - 1} of ${N} flows chosen`);
    const row = page.locator(".flow").first();
    expect(await row.evaluate((element) => getComputedStyle(element).borderTopStyle)).toBe("dashed");
    expect(await row.locator("label").evaluate((element) => getComputedStyle(element).textDecorationLine)).toBe("line-through");
    expect(await page.locator("#announcer").textContent()).toBe("");
    await close();
  });

  it("answered No: the flows are hidden, and the export is match no, no flows, no missing, and the typed goal", async () => {
    const { page, close } = await open();
    await page.locator("#missing").fill("Something left over from before");
    await page.locator("#match-no").check();
    expect(await page.locator("#flows-section").isHidden()).toBe(true);
    expect(await page.locator("#no-section").isVisible()).toBe(true);
    await page.locator("#goal").fill("  A login form:\n sign in with a wrong password ");
    await page.locator("#approver-name").fill("Dana");
    const file = await clickExport(page);
    expect(file).toEqual({ match: "no", flows: [], missing: [], goal: "A login form: sign in with a wrong password" });
    expect(parseAnswers(file).ok).toBe(true);
    expect(await page.locator("#run-command").count()).toBe(0);
    expect(await page.locator("#export-done").innerText()).toContain(MESSAGES.declined);
    await close();
  });

  it("export blocked: the box lists only the faults in page order, its heading has focus, and nothing downloads", async () => {
    const { page, close } = await open();
    const started = downloads(page);
    await page.locator("#export-button").click();
    expect(await page.locator(".error-box h3").innerText()).toBe(MESSAGES.blockedTitle);
    expect(await activeId(page)).toBe("export-errors-title");
    expect(await page.locator(".error-box li").allInnerTexts()).toEqual([`Answer "Is this a sign-up form?"`, MESSAGES.enterName]);
    expect(await page.locator("#approver-name").getAttribute("aria-invalid")).toBe("true");
    expect(await page.locator("#approver-name-error").innerText()).toContain(MESSAGES.enterName);

    // Yes with every flow unticked, 21 missing flows and one over 1,000 characters: those faults, in page order.
    await page.locator("#match-yes").check();
    for (const box of await page.locator('input[name="flow"]').all()) await box.uncheck();
    await page.locator("#missing").fill([...Array.from({ length: 20 }, (_, index) => `Flow ${index + 1}`), "y".repeat(1001)].join("\n"));
    await page.locator("#approver-name").fill("Dana");
    await page.locator("#export-button").click();
    expect(await page.locator(".error-box li").allInnerTexts()).toEqual([MESSAGES.noFlow, MESSAGES.tooManyMissing, "Line 21 of the missing flows is longer than 1,000 characters."]);
    expect(await page.locator("#approver-name").getAttribute("aria-invalid")).toBeNull();
    expect(await page.locator("#missing").getAttribute("aria-invalid")).toBe("true");

    // A link in the box focuses its control.
    await page.locator(".error-box a").first().click();
    expect(await activeId(page)).toBe("flow-1");
    await page.waitForTimeout(200);
    expect(started).toEqual([]);
    await close();
  });

  it("exported (Yes): one file, exactly one sentence announced, focus on the button, and the command carries the name", async () => {
    const { page, close } = await open();
    const started = downloads(page);
    await page.locator("#match-yes").check();
    await page.locator("#approver-name").fill("Zoë O'Brien");
    await page.locator("#export-button").focus();
    const file = await exportWith(page, () => page.keyboard.press("Enter"));
    expect(file).toEqual({ match: "yes", flows: FLOWS.map((flow) => flow.id), missing: [], goal: "" });
    expect(started).toEqual(["answers.json"]);
    await expect.poll(() => page.locator("#announcer").textContent()).toBe(MESSAGES.announced);
    expect(await activeId(page)).toBe("export-button");
    const dir = PLAN.dir;
    expect(await page.locator("#approve-command").innerText()).toBe(`npm run discover -- approve --dir ${dir} --answers ${dir}/answers.json --by 'Zoë O'\\''Brien'`);
    expect(await page.locator("#run-command").innerText()).toBe(`npm run discover -- run --dir ${dir}`);
    expect(await page.locator("#export-done").innerText()).toContain(MESSAGES.nothingRuns);
    // Pressing it again downloads again.
    await clickExport(page);
    expect(started).toEqual(["answers.json", "answers.json"]);
    await close();
  });

  it("question: no checkbox, no radio and no Export button, the heading and title say so, and the run command shows", async () => {
    const { page, close } = await open({ html: QUESTION_HTML });
    expect(await page.locator('input[type="checkbox"], input[type="radio"], button').count()).toBe(0);
    expect(await page.locator("h1").innerText()).toBe(TITLES.none);
    expect(await page.title()).toBe(TITLES.none);
    expect(await page.locator("#run-command").innerText()).toBe("npm run discover -- run --dir /tmp/runs/question");
    await close();
  });

  it("reason: no form control but the disclosure, which lists the issues", async () => {
    const { page, close } = await open({ html: REASON_HTML });
    expect(await page.locator("input, textarea, button, select").count()).toBe(0);
    await page.locator("summary").click();
    expect(await page.locator(".issues li").allInnerTexts()).toEqual(["pattern.forms.signup: fill-form: missing has-fields", "pattern.forms.signup: valid-submit: no targets on the view"]);
    await close();
  });

  it("no JavaScript: the message and every flow's text are there", async () => {
    const { page, close } = await open({ javaScriptEnabled: false });
    const text = await page.locator("body").innerText();
    expect(text).toContain(NOSCRIPT_TEXT);
    for (const label of await page.locator(".flow label").allInnerTexts()) expect(text).toContain(label);
    expect(await page.locator(".flow").count()).toBe(N);
    await close();
  });

  it("no candidates: the sentence and the short alt text, and no box", async () => {
    const { html } = planFolder([]);
    const { page, close } = await open({ html });
    expect(await page.locator("#candidates-title + p").innerText()).toBe(NO_CANDIDATES);
    expect(await page.locator("figure img").getAttribute("alt")).toBe("Screenshot of the view as Ally captured it at 1280 by 800.");
    expect(await page.locator(".box").count()).toBe(0);
    await close();
  });

  it("long content: at 320 px with 22 single-element flows and a 300-character URL, only the table scrolls sideways", async () => {
    const pointer = FLOWS.find((flow) => flow.id === "initial-state-pointer-1")!;
    const named = (flow: PlanFlow, id: string, name: string, scenario: PlanFlow["scenario"], probe: "pointer-activation" | "trap"): PlanFlow => ({
      ...flow,
      id,
      scenario,
      steps: flow.steps.map((step) => ({ ...step, target: { role: "button", name }, action: { type: "probe", probe } })),
    });
    const extra = [
      ...Array.from({ length: 10 }, (_, index) => named(pointer, `initial-state-pointer-${index + 1}`, `${"Long name with no end ".repeat(8)}${index}`, "initial-state", "pointer-activation")),
      ...Array.from({ length: 12 }, (_, index) => named(pointer, `open-dialog-${index + 1}`, `${"z".repeat(150)}${index}`, "open-dialog", "trap")),
    ];
    const base = PLAN.proposal;
    if (base.discovery.kind !== "plan") throw new Error("the sign-up view should get a plan");
    const flows = [...base.discovery.plan.flows.filter((flow) => flow.id !== pointer.id), ...extra];
    const proposal: Proposal = { ...base, url: `http://127.0.0.1:4100/${"a".repeat(280)}`, discovery: { ...base.discovery, plan: { ...base.discovery.plan, flows } } };
    const html = renderApprovalPage({ proposal, screenshot, dir: `/tmp/${"d".repeat(200)}` });
    const { page, close } = await open({ html, width: 320 });
    await openDisclosures(page);
    expect(await page.locator("fieldset.flows").last().locator("legend").innerText()).toBe("Try single elements (22)");
    const sideways = () =>
      page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const over = Array.from(document.querySelectorAll("body *")).filter((element) => !element.closest(".table-scroll") && element.getBoundingClientRect().right > width + 0.5);
        return { scrolls: document.documentElement.scrollWidth > width, over: over.map((element) => element.tagName + "." + element.className) };
      });
    expect(await sideways()).toEqual({ scrolls: false, over: [] });
    expect(await page.locator(".table-scroll").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(await page.locator(".flow label").allInnerTexts()).toContain(`Open "${"z".repeat(80)}…" and leave by keyboard`);
    // The commands after an export wrap too, with a 200-character run folder.
    await page.locator("#match-yes").check();
    await page.locator("#approver-name").fill("Dana");
    await clickExport(page);
    expect(await sideways()).toEqual({ scrolls: false, over: [] });
    await close();
  });
});

describe("a keyboard-only approval", () => {
  it("answers Yes, unticks one flow, types a name and exports answers that approve takes", async () => {
    const folder = planFolder();
    const { page, close } = await open({ html: folder.html });
    const tabTo = async (id: string) => {
      for (let press = 0; press < 80; press++) {
        if ((await activeId(page)) === id) return;
        await page.keyboard.press("Tab");
      }
      throw new Error(`Tab never reached #${id}`);
    };
    // The first Tab lands on the radio group; Space checks the focused radio.
    await tabTo("match-yes");
    await page.keyboard.press("Space");
    expect(await page.locator("#match-yes").isChecked()).toBe(true);
    // The flows come next, in page order: Tab past the first one and untick the second.
    const boxes = await page.locator('input[name="flow"]').evaluateAll((elements) => elements.map((element) => ({ id: element.id, value: (element as HTMLInputElement).value })));
    await page.keyboard.press("Tab");
    expect(await activeId(page)).toBe(boxes[0]!.id);
    await page.keyboard.press("Tab");
    expect(await activeId(page)).toBe(boxes[1]!.id);
    await page.keyboard.press("Space");
    expect(await countLine(page)).toBe(`${N - 1} of ${N} flows chosen`);
    await tabTo("approver-name");
    await page.keyboard.type("Dana Levi");
    await page.keyboard.press("Tab");
    expect(await activeId(page)).toBe("export-button");
    const file = await exportWith(page, () => page.keyboard.press("Enter"));
    await close();

    const parsed = parseAnswers(file);
    expect(parsed.ok).toBe(true);
    const dropped = boxes[1]!.value;
    expect(parsed.ok && parsed.answers.flows).toEqual(FLOWS.map((flow) => flow.id).filter((id) => id !== dropped));
    const answers = join(folder.dir, "answers.json");
    writeFileSync(answers, JSON.stringify(file));
    const result = approve({ dir: folder.dir, answers, rules: RULES, approvedBy: "Dana Levi" });
    expect(result.kind).toBe("approved");
    expect(JSON.parse(readFileSync(join(folder.dir, APPROVAL_FILE), "utf8"))).toMatchObject({ kind: "customer", approvedBy: "Dana Levi" });
  });
});
