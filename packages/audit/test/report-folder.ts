// Report folders written for unit tests from findings, the way audit() writes them: results.json,
// then report.json built from it. Shared by compare.test.ts and action.test.ts.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildReport, readRun, RESULTS_FORMAT } from "@ally-ai/reporting";
import type { Finding } from "@ally-ai/shared";

let ids = 0;
export function labelFinding(treePath: string, verdict: Finding["verdict"] = "confirmed_failure"): Finding {
  return {
    id: `f-${++ids}`,
    runId: "run-1",
    flowId: "audit-1",
    stepId: "audit-1/view",
    rule: { id: "rule.forms.label-present", version: 1 },
    wcag: ["1.3.1"],
    verdict,
    evidenceStrength: "dom",
    ruleApplicationConfidence: 1,
    element: { role: "textbox", name: "x", semanticKey: treePath, treePath },
    expected: "the input has a programmatic label",
    observed: "the input has no programmatic label",
    evidence: [{ kind: "tree_diff", ref: "run-1/tree_diff/view.json" }],
    assumptions: [],
    limitations: [],
    severity: "serious",
  };
}

/** A report folder `<root>/<name>` holding the report.json of one completed call that tested the label rule. */
export function folder(root: string, name: string, findings: Finding[], options: { blocked?: boolean } = {}): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const fixture = {
    fixture: "audit-1",
    flows: [{ flowId: "audit-1", scenario: "initial-state", status: options.blocked ? "test_failure" : "completed" }],
    findings,
    testFailures: options.blocked ? [{ runId: "run-1", flowId: "audit-1", stepId: "audit-1/view", reason: "captcha", detail: "the page asks for a CAPTCHA", evidence: [] }] : [],
    coverage: options.blocked ? [] : [{ wcag: "1.3.1", ruleId: "rule.forms.label-present", scenario: "initial-state", outcome: findings.length > 0 ? "confirmed_failure" : "pass", findingIds: findings.map((entry) => entry.id) }],
  };
  writeFileSync(join(dir, "results.json"), JSON.stringify({ format: RESULTS_FORMAT, runId: "run-1", fixtures: [fixture] }));
  writeFileSync(join(dir, "report.json"), JSON.stringify(buildReport(readRun(join(dir, "results.json")))));
  return dir;
}
