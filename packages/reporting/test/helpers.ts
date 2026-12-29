import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { expect } from "vitest";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { criterionStatuses, loadCriteria, loadRules } from "@ally-ai/kb";
import type { CoverageEntry, Finding, Plan, PlanApproval, TestFailure } from "@ally-ai/shared";
import type { LedgerInput } from "../src/index.ts";

export const RUN_ID = "run-1";

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "ally-report-"));
}

export function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "f-1",
    runId: RUN_ID,
    flowId: "initial-state",
    stepId: "s1",
    rule: { id: "rule.forms.label-present", version: 1 },
    wcag: ["1.3.1"],
    verdict: "confirmed_failure",
    evidenceStrength: "dom",
    ruleApplicationConfidence: 1,
    element: { role: "textbox", name: "Full name", semanticKey: "k1", treePath: "main/form/textbox[full name]" },
    expected: "the input has a programmatic label",
    observed: 'textbox "Full name" has no programmatic label',
    evidence: [{ kind: "tree_diff", ref: `${RUN_ID}/tree_diff/initial-state-s1-after.json` }],
    assumptions: [],
    limitations: ["does not show what NVDA announced"],
    severity: "serious",
    ...overrides,
  };
}

export function testFailure(overrides: Partial<TestFailure> = {}): TestFailure {
  return { runId: RUN_ID, flowId: "fill-form", stepId: "s1", reason: "captcha", detail: "visible text asks for a CAPTCHA's test", evidence: [{ kind: "trace_step", ref: `${RUN_ID}/trace_step/fill-form-s1-s1-trace.json` }], ...overrides };
}

export function coverage(overrides: Partial<CoverageEntry> = {}): CoverageEntry {
  return { wcag: "1.3.1", ruleId: "rule.forms.label-present", scenario: "initial-state", outcome: "pass", findingIds: [], ...overrides };
}

export interface FixtureSpec {
  fixture?: string;
  flows?: { flowId: string; scenario: string; status: "completed" | "test_failure" | "parked" }[];
  findings?: unknown[];
  testFailures?: unknown[];
  coverage?: unknown[];
}

/** Writes a results file into `dir` and returns its path. */
export function writeResults(dir: string, fixtures: FixtureSpec[], runId = RUN_ID): string {
  const file = join(dir, "results.json");
  const body = {
    format: "ally-ai.benchmark-results/v1",
    runId,
    fixtures: fixtures.map((entry, index) => ({
      fixture: entry.fixture ?? `fx-0${index + 1}`,
      flows: entry.flows ?? [{ flowId: "initial-state", scenario: "initial-state", status: "completed" }],
      findings: entry.findings ?? [],
      testFailures: entry.testFailures ?? [],
      coverage: entry.coverage ?? [],
    })),
  };
  writeFileSync(file, JSON.stringify(body));
  return file;
}

export function writeFile(dir: string, relative: string, content: unknown): void {
  const file = join(dir, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

export function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    format: "ally-ai.plan/v1",
    planId: "plan-fx-01",
    target: { url: "http://127.0.0.1:4000/fx-01/", classification: "form", confidence: 0.9 },
    source: "reference-planner",
    createdAt: "2026-12-20T10:00:00Z",
    flows: [
      {
        id: "initial-state",
        scenario: "initial-state",
        goal: "observe the page",
        dependsOn: [],
        allowedSensitiveActions: [],
        steps: [{ id: "s1", intent: "observe", action: { type: "probe", probe: "tab-sequence" }, risk: "read", pre: [], post: [], settleBudgetMs: 500, expect: [] }],
      },
    ],
    ...overrides,
  } as Plan;
}

export function approval(overrides: Partial<PlanApproval> = {}): PlanApproval {
  return { planHash: "a".repeat(64), kind: "fixture", approvedBy: "fixture-harness", approvedAt: "2026-12-20T10:00:01Z", fingerprint: [], ...overrides };
}

const KB_DIR = fileURLToPath(new URL("../../../kb/", import.meta.url));

/** The ledger input of the repo's own kb/criteria and kb/rules, as `npm run report` loads it. */
export function repoLedger(): LedgerInput {
  const rules = loadRules(join(KB_DIR, "rules"));
  if (rules.issues.length > 0) throw new Error(JSON.stringify(rules.issues));
  const criteria = loadCriteria(join(KB_DIR, "criteria"));
  if (!criteria.ok) throw new Error(JSON.stringify(criteria.issues));
  return { version: criteria.list.version, statuses: criterionStatuses(criteria.list, rules.registry) };
}

// ----- the report page structure, for every HTML page the package renders ----------------

const headingLevels = (html: string) => [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
const tables = (html: string) => [...html.matchAll(/<table[\s>][\s\S]*?<\/table>/g)].map((m) => m[0]);

export function expectStructure(html: string) {
  expect(html).toMatch(/^<!doctype html>\n<html lang="en">/);
  expect(html).toMatch(/<title>[^<]{10,}<\/title>/);
  expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
  const levels = headingLevels(html);
  expect(levels[0]).toBe(1);
  levels.forEach((level, index) => index > 0 && expect(level - levels[index - 1]!).toBeLessThanOrEqual(1));
  expect(html).toMatch(/<header>[\s\S]*<\/header>\s*<main>[\s\S]*<\/main>/);
  for (const table of tables(html)) {
    expect(table).toMatch(/<caption>[^<]+<\/caption>/);
    expect(table.match(/<th(?![a-z]| scope="(col|row)">)/g)).toBeNull(); // every th names its scope
    expect(table.match(/<th scope="(col|row)">/g)?.length).toBeGreaterThan(0);
  }
  for (const img of html.match(/<img\b[^>]*>/g) ?? []) expect(img).toMatch(/alt="[^"]{10,}"/);
  // self-contained: no script, no external request, no link or import
  expect(html).not.toMatch(/<script|<link|<iframe|<object|<embed|@import|javascript:|<[^>]*\son[a-z]+=/i);
  expect(html).not.toMatch(/(?:src|href|action|poster)="(?:[a-z][a-z0-9+.-]*:|\/\/)/i);
  expect(html).not.toMatch(/url\(/i);
}

// ----- a site run's results (decision 0061) -----------------------------------------------

/** The rules of the repo's own kb/rules, as `npm run report -- --site` loads them. */
export function repoRules() {
  const rules = loadRules(join(KB_DIR, "rules"));
  if (rules.issues.length > 0) throw new Error(JSON.stringify(rules.issues));
  return rules.registry;
}

/** The limitations a finding of the rule must copy, as validateFinding checks. */
export const ruleLimitations = (id: string) => [...repoRules().get(id, 1)!.limitations];

/** The rules a view-only page runs: the initial-state rules of the any-view entry. */
export const VIEW_RULES = [
  { id: "rule.forms.label-present", version: 1 },
  { id: "rule.controls.accessible-name", version: 1 },
  { id: "rule.controls.role-exposed", version: 1 },
  { id: "rule.reading.meaningful-sequence", version: 1 },
  { id: "rule.labels.descriptive", version: 1 },
];
const FULL_RULES = [...VIEW_RULES, { id: "rule.keyboard.operable", version: 1 }];

/** The pages of template t1 with the shared defect: "/" and "/p/1" to "/p/49". */
export const T1_DEFECT_PAGES = ["/", ...Array.from({ length: 49 }, (_, i) => `/p/${i + 1}`)];

/**
 * Site results as a site run writes them: template t1 has 51 fetched pages ("/" first, with the full
 * plan, then "/p/1" to "/p/50" with the view-only rules), and "/p/50" completed no flow (a test
 * failure). Template t2 is "/about" alone, an any-view plan. A shared logo link has no name on the 50
 * pages of t1 with a defect and on "/about": two folded findings. "/p/51" and "/p/52" weren't fetched
 * (cap), "/private" not either (robots), "/old" redirected, and one site-level 3.2.4 finding compares
 * "/" and "/about".
 */
export function siteResults() {
  const completed = (id: string, scenario = "initial-state") => ({ id, scenario, status: "completed" as const });
  const t1 = [
    { id: "/", template: "t1", fetched: true, test: { plan: "discovery", pattern: "views/any-view", flows: [completed("initial-state"), completed("keyboard-traversal", "keyboard-traversal")], rules: FULL_RULES, testFailures: [] } },
    ...Array.from({ length: 49 }, (_, i) => ({ id: `/p/${i + 1}`, template: "t1", fetched: true, test: { plan: "initial-state", pattern: "views/any-view", flows: [completed("initial-state")], rules: VIEW_RULES, testFailures: [] } })),
    {
      id: "/p/50",
      template: "t1",
      fetched: true,
      test: {
        plan: "initial-state",
        pattern: "views/any-view",
        flows: [{ id: "initial-state", scenario: "initial-state", status: "test_failure" }],
        rules: VIEW_RULES,
        testFailures: [testFailure({ runId: "site", flowId: "initial-state", stepId: "s0", reason: "environment_error", detail: "the page didn't settle in time", evidence: [{ kind: "trace_step", ref: "page-051/trace_step/initial-state-s0-trace.json" }] })],
      },
    },
  ];
  const about = {
    id: "/about",
    template: "t2",
    fetched: true,
    test: { plan: "any-view", pattern: "views/any-view", noDiscoveryPlan: { kind: "reason", code: "no_match", text: "no pattern entry matched the view" }, flows: [completed("initial-state")], rules: VIEW_RULES, testFailures: [] },
  };
  const logo = (pages: string[], id: string) =>
    finding({
      id,
      runId: "site",
      rule: { id: "rule.controls.accessible-name", version: 1 },
      wcag: ["4.1.2"],
      element: { role: "link", name: "", semanticKey: "k-logo", treePath: "banner/link", text: "" },
      expected: "the link has an accessible name",
      observed: "link has no accessible name",
      evidence: [{ kind: "tree_diff", ref: "page-001/tree_diff/initial-state-s1-after.json" }],
      limitations: ruleLimitations("rule.controls.accessible-name"),
      pages,
    });
  return {
    pages: [
      ...t1,
      about,
      { id: "/p/51", fetched: false, notFetchedReason: "cap" },
      { id: "/p/52", fetched: false, notFetchedReason: "cap" },
      { id: "/private", fetched: false, notFetchedReason: "robots" },
    ],
    templates: [
      { id: "t1", representative: "/" },
      { id: "t2", representative: "/about" },
    ],
    findings: [logo(T1_DEFECT_PAGES, "site-t1-logo"), logo(["/about"], "site-t2-logo")],
    coverage: { pagesFound: 55, pagesTested: 51, templates: 2 },
    siteFindings: [
      finding({
        id: "site-324",
        runId: "site",
        rule: { id: "rule.site.consistent-identification", version: 1 },
        wcag: ["3.2.4"],
        verdict: "suspected_failure",
        ruleApplicationConfidence: 0.6,
        element: undefined,
        expected: "a target has one name on every page",
        observed: "the link to /contact is named differently on 2 pages",
        evidence: [{ kind: "tree_diff", ref: "page-001/tree_diff/links.json" }],
        severity: "moderate",
        pages: ["/", "/about"],
      }),
    ],
    skipped: [{ page: "/old", reason: "redirect", to: { kind: "page", page: "/" } }],
    ambiguous: ["/reset/[token]"],
  };
}
