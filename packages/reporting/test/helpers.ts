import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
