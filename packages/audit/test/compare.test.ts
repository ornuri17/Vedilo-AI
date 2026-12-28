// `ally-ai compare <old> <new>` without a browser, on report folders written for these tests: exit
// codes 0, 1 and 2, the "No baseline yet" output with exit 0, and one report folder compared with a
// root of them. Real report folders of a fixture page are in compare.browser.test.ts.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildReport, readRun, RESULTS_FORMAT, STANDING_LINE } from "@ally-ai/reporting";
import type { Finding } from "@ally-ai/shared";
import { compare, EXIT, main, NO_BASELINE, readReports, type Output } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "ally-compare-unit-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const NAME = "main/form/textbox[full name]";
const EMAIL = "main/form/textbox[email]";

let ids = 0;
function labelFinding(treePath: string, verdict: Finding["verdict"] = "confirmed_failure"): Finding {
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
function folder(root: string, name: string, findings: Finding[], options: { blocked?: boolean } = {}): string {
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

let roots = 0;
const newRoot = () => {
  const root = join(temp, `run-${++roots}`);
  mkdirSync(root);
  return root;
};

function captured(): Output & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
}

describe("exit codes", () => {
  it("exits 0 when nothing new is confirmed, and lists what is fixed and unchanged", () => {
    const old = newRoot();
    folder(old, "sign-up", [labelFinding(NAME), labelFinding(EMAIL)]);
    const changed = newRoot();
    folder(changed, "sign-up", [labelFinding(EMAIL)]);
    const output = captured();
    expect(compare(old, changed, output)).toBe(EXIT.noConfirmed);
    expect(output.stderr).toEqual([]);
    expect(output.stdout[0]).toMatch(/: new 0 \(confirmed 0\), fixed 1, unchanged 1, not checked 0, no longer run 0$/);
    expect(output.stdout).toContain("Fixed:");
    expect(output.stdout).toContain(`- confirmed rule.forms.label-present v1, WCAG 1.3.1, textbox at ${NAME} (sign-up, audit-1)`);
    expect(output.stdout).toContain("Unchanged:");
    expect(output.stdout.at(-1)).toBe(STANDING_LINE);
    expect(output.stdout).not.toContain(NO_BASELINE);
  });

  it("exits 1 for a new confirmed finding, and for suspected that became confirmed", () => {
    const old = newRoot();
    folder(old, "sign-up", [labelFinding(NAME, "suspected_failure")]);
    const changed = newRoot();
    folder(changed, "sign-up", [labelFinding(NAME), labelFinding(EMAIL)]);
    const output = captured();
    expect(compare(old, changed, output)).toBe(EXIT.confirmed);
    expect(output.stdout).toContain("New:");
    expect(output.stdout).toContain(`- confirmed rule.forms.label-present v1, WCAG 1.3.1, textbox at ${NAME} (sign-up, audit-1) (was suspected)`);
    expect(output.stdout).toContain(`- confirmed rule.forms.label-present v1, WCAG 1.3.1, textbox at ${EMAIL} (sign-up, audit-1)`);
  });

  it("exits 0 for confirmed that became suspected, noted as unchanged", () => {
    const old = newRoot();
    folder(old, "sign-up", [labelFinding(NAME)]);
    const changed = newRoot();
    folder(changed, "sign-up", [labelFinding(NAME, "suspected_failure")]);
    const output = captured();
    expect(compare(old, changed, output)).toBe(EXIT.noConfirmed);
    expect(output.stdout).toContain(`- suspected rule.forms.label-present v1, WCAG 1.3.1, textbox at ${NAME} (sign-up, audit-1) (was confirmed, now suspected)`);
  });

  it("never prints a blocked run's finding as fixed", () => {
    const old = newRoot();
    folder(old, "sign-up", [labelFinding(NAME)]);
    const changed = newRoot();
    folder(changed, "sign-up", [], { blocked: true });
    const output = captured();
    expect(compare(old, changed, output)).toBe(EXIT.noConfirmed);
    expect(output.stdout).not.toContain("Fixed:");
    expect(output.stdout).toContain("Not checked, so not counted as fixed:");
    expect(output.stdout.find((line) => line.includes(NAME))).toMatch(/: audit-1 hit a test failure \(captcha\): the page asks for a CAPTCHA$/);
  });

  it("lists a folder gone from the new run as no longer run", () => {
    const old = newRoot();
    folder(old, "sign-up", [labelFinding(NAME)]);
    folder(old, "sign-in", []);
    const changed = newRoot();
    folder(changed, "sign-in", []);
    folder(changed, "settings", []);
    const output = captured();
    expect(compare(old, changed, output)).toBe(EXIT.noConfirmed);
    const at = output.stdout.indexOf("No longer run:");
    expect(output.stdout.slice(at + 1, at + 3)).toEqual(["- sign-up: not in the new run", `- confirmed rule.forms.label-present v1, WCAG 1.3.1, textbox at ${NAME} (sign-up, audit-1)`]);
    expect(output.stdout).toContain("New report folders: settings");
  });

  it("exits 2 for a missing path, a file, a bad report.json, or a new run with no report", () => {
    const good = newRoot();
    folder(good, "sign-up", []);
    const bad = newRoot();
    const broken = folder(bad, "sign-up", []);
    writeFileSync(join(broken, "report.json"), JSON.stringify({ format: "ally-ai.report/v1" }));
    const notJson = newRoot();
    writeFileSync(join(folder(notJson, "sign-up", []), "report.json"), "{");
    const empty = newRoot();
    const file = join(temp, "a-file");
    writeFileSync(file, "x");

    const cases: [string, string, RegExp][] = [
      [join(temp, "missing"), good, /missing doesn't exist/],
      [good, join(temp, "missing"), /missing doesn't exist/],
      [file, good, /isn't a folder/],
      [bad, good, /isn't a valid ally-ai report/],
      [good, broken, /isn't a valid ally-ai report/],
      [good, notJson, /isn't valid JSON/],
      [good, empty, /holds no report/],
    ];
    for (const [old, changed, reason] of cases) {
      const output = captured();
      expect(compare(old, changed, output), `${old} ${changed}`).toBe(EXIT.invalid);
      expect(output.stdout).toEqual([]);
      expect(output.stderr).toHaveLength(1);
      expect(output.stderr[0]).toMatch(reason);
    }
  });
});

describe("no baseline", () => {
  it("prints the no-baseline line, shows every finding as new and exits 0", () => {
    const old = newRoot();
    mkdirSync(join(old, "not-a-report-folder"));
    const changed = newRoot();
    folder(changed, "sign-up", [labelFinding(NAME)]);
    const output = captured();
    expect(compare(old, changed, output)).toBe(EXIT.noConfirmed);
    expect(output.stdout[0]).toBe(NO_BASELINE);
    expect(output.stdout[1]).toMatch(/: new 1 \(confirmed 1\)/);
    expect(output.stdout).toContain(`- confirmed rule.forms.label-present v1, WCAG 1.3.1, textbox at ${NAME} (sign-up, audit-1)`);
    expect(output.stdout.some((line) => line.startsWith("New report folders"))).toBe(false);
  });
});

describe("one report folder or a root", () => {
  it("reads a report folder as one report named by the folder, and a root one level deep, by folder name", () => {
    const root = newRoot();
    const one = folder(root, "sign-up", []);
    folder(root, "checkout", []);
    mkdirSync(join(root, "assets"));
    folder(join(root, "nested"), "deeper", []);
    expect(readReports(one)).toMatchObject({ ok: true, kind: "folder", reports: [{ folder: "sign-up" }] });
    const read = readReports(root);
    expect(read.ok && read.kind).toBe("root");
    expect(read.ok && read.reports.map((entry) => entry.folder)).toEqual(["checkout", "sign-up"]);
  });

  it("compares two report folders with each other whatever their names", () => {
    const old = folder(newRoot(), "before", [labelFinding(NAME)]);
    const changed = folder(newRoot(), "after", [labelFinding(NAME)]);
    const output = captured();
    expect(compare(old, changed, output)).toBe(EXIT.noConfirmed);
    expect(output.stdout[0]).toMatch(/unchanged 1, not checked 0, no longer run 0$/);
  });

  it("matches a report folder with the folder of the same name in a root", () => {
    const old = folder(newRoot(), "sign-up", [labelFinding(NAME)]);
    const changed = newRoot();
    folder(changed, "sign-up", [labelFinding(NAME), labelFinding(EMAIL)]);
    const output = captured();
    expect(compare(old, changed, output)).toBe(EXIT.confirmed);
    expect(output.stdout[0]).toMatch(/: new 1 \(confirmed 1\), fixed 0, unchanged 1/);

    const reverse = captured();
    expect(compare(changed, old, reverse)).toBe(EXIT.noConfirmed);
    expect(reverse.stdout[0]).toMatch(/fixed 1, unchanged 1/);
  });
});

describe("the command line", () => {
  it("runs compare with two paths read from the directory the command was typed in", () => {
    const old = newRoot();
    folder(old, "sign-up", []);
    const changed = newRoot();
    folder(changed, "sign-up", [labelFinding(NAME)]);
    const output = captured();
    expect(main(["compare", old.slice(temp.length + 1), changed.slice(temp.length + 1)], output, temp)).toBe(EXIT.confirmed);
  });
});
