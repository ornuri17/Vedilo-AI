import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REPORT_FORMAT, STANDING_LINE, buildReport, readRun, renderHtml, reportSchema, scrubReportText } from "../src/index.ts";
import { RUN_ID, approval, coverage, finding, plan, repoLedger, tempDir, testFailure, writeFile, writeResults } from "./helpers.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function reportFor(dir: string, withLedger = false) {
  return buildReport(readRun(join(dir, "results.json")), withLedger ? { ledger: repoLedger() } : {});
}

describe("a full benchmark run", () => {
  const results = join(ROOT, "benchmarks", "m3", "results-1280x800.json");
  const report = buildReport(readRun(results));
  const raw = JSON.parse(readFileSync(results, "utf8")) as { fixtures: { findings: { verdict: string }[]; testFailures: unknown[]; flows: { status: string }[] }[] };
  const all = raw.fixtures.flatMap((fixture) => fixture.findings);

  it("validates against the schema, also after a round trip through JSON", () => {
    expect(report.format).toBe(REPORT_FORMAT);
    expect(reportSchema.safeParse(JSON.parse(JSON.stringify(report))).success).toBe(true);
    expect(report.warnings).toEqual([]);
  });

  it("counts what the results file holds", () => {
    expect(report.summary.confirmed).toBe(all.filter((f) => f.verdict === "confirmed_failure").length);
    expect(report.summary.suspected).toBe(all.filter((f) => f.verdict === "suspected_failure").length);
    expect(report.summary.inconclusive).toBe(all.filter((f) => f.verdict === "inconclusive").length);
    expect(report.summary.testFailures).toBe(raw.fixtures.reduce((n, f) => n + f.testFailures.length, 0));
    expect(report.summary.flowsTotal).toBe(raw.fixtures.reduce((n, f) => n + f.flows.length, 0));
    expect(report.standingLine).toBe(STANDING_LINE);
  });

  it("gives deterministic findings no suggested fix", () => {
    expect(report.findings.length).toBeGreaterThan(0);
    for (const entry of [...report.findings, ...report.inconclusive]) expect(entry).not.toHaveProperty("suggestedFix");
  });

  it("keeps test failures apart from findings, and inconclusive apart from failures", () => {
    expect(report.findings.every((f) => f.verdict !== "inconclusive")).toBe(true);
    expect(report.inconclusive.every((f) => f.verdict === "inconclusive")).toBe(true);
    expect(report.testFailures.length).toBe(report.summary.testFailures);
  });

  it("is deterministic", () => {
    expect(JSON.stringify(buildReport(readRun(results)))).toBe(JSON.stringify(report));
  });

  it("states what wasn't recorded, and marks the missing evidence files", () => {
    expect(report.summary.cost).toEqual({ status: "not_recorded" });
    expect(report.summary.durationMs).toEqual({ status: "not_recorded" });
    expect(report.run.environment).toEqual({ status: "not_recorded" });
    expect(report.run.escalations).toBe("none in this milestone");
    expect(report.findings[0]?.evidence.every((e) => !e.found && e.note === `Evidence file not found: ${e.ref}`)).toBe(true);
  });

  it("lists every phase 1 criterion in the coverage table", () => {
    expect(new Set(report.coverage.map((row) => row.criterion.id)).size).toBe(16);
  });
});

describe("an empty run", () => {
  it("produces a valid report in the no-results state", () => {
    const dir = tempDir();
    writeResults(dir, []);
    const report = reportFor(dir);
    expect(reportSchema.safeParse(report).success).toBe(true);
    expect(report.state).toBe("no_results");
    expect(report.stateMessage).toBe("This run produced no results. See test failures below.");
    expect(report.summary.flowsTotal).toBe(0);
    expect(report.summary.criteriaNotTested).toBe(16);
  });
});

describe("states", () => {
  it("says a run with no failures is not a pass", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [finding({ id: "i1", verdict: "inconclusive", observed: "no error state appeared" })], coverage: [coverage()] }]);
    const report = reportFor(dir);
    expect(report.state).toBe("no_failures");
    expect(report.stateMessage).toBe("No failures found. This is not a pass: 1 checks were inconclusive and 15 criteria were not tested.");
    expect(report.inconclusive[0]?.observed).toBe("no error state appeared");
  });
});

describe("the criteria ledger", () => {
  const results = join(ROOT, "benchmarks", "m3", "results-1280x800.json");

  it("is built from the list and the run's coverage, validates and is deterministic", () => {
    const report = buildReport(readRun(results), { ledger: repoLedger() });
    expect(reportSchema.safeParse(JSON.parse(JSON.stringify(report))).success).toBe(true);
    expect(report.ledger?.total).toBe(55);
    expect(report.ledger?.criteriaVersion).toBe(repoLedger().version);
    expect(JSON.stringify(buildReport(readRun(results), { ledger: repoLedger() }))).toBe(JSON.stringify(report));
    // Without the list the report is the same as before the ledger, byte for byte apart from the field.
    const { ledger: _ledger, ...rest } = report;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(buildReport(readRun(results))));
  });

  it("leaves the failures-found message as it was", () => {
    const report = buildReport(readRun(results), { ledger: repoLedger() });
    expect(report.state).toBe("failures_found");
    expect(report.stateMessage).toBe(buildReport(readRun(results)).stateMessage);
  });

  it("scrubs a reason the run gave before it is written", () => {
    const dir = tempDir();
    writeResults(dir, [{ coverage: [coverage({ outcome: "not_tested", reason: "the form asked for password: hunter2 first" })] }]);
    const report = reportFor(dir, true);
    const row = report.ledger?.rows.find((entry) => entry.id === "1.3.1");
    expect(row?.reason).toBe("Not tested in this run: the form asked for password: [removed] first.");
    expect(JSON.stringify(report)).not.toContain("hunter2");
  });
});

describe("findings", () => {
  it("orders most severe first, then by criterion as numbers", () => {
    const dir = tempDir();
    writeResults(dir, [
      {
        findings: [
          finding({ id: "a", severity: "moderate", wcag: ["1.3.1"] }),
          finding({ id: "b", severity: "serious", wcag: ["2.4.11"] }),
          finding({ id: "c", severity: "serious", wcag: ["2.4.3"] }),
          finding({ id: "d", severity: "critical", wcag: ["4.1.2"] }),
        ],
      },
    ]);
    expect(reportFor(dir).findings.map((f) => f.id)).toEqual(["d", "c", "b", "a"]);
  });

  it("copies a suggested fix only when the finding has one", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [finding({ id: "a", suggestedFix: "Add a label." }), finding({ id: "b" })] }]);
    const byId = Object.fromEntries(reportFor(dir).findings.map((f) => [f.id, f]));
    expect(byId.a?.suggestedFix).toBe("Add a label.");
    expect(byId.b).not.toHaveProperty("suggestedFix");
  });

  it("names the criterion, level and element", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [finding({ wcag: ["3.3.3"] })] }]);
    const [entry] = reportFor(dir).findings;
    expect(entry?.criteria).toEqual([{ id: "3.3.3", title: "Error Suggestion", level: "AA" }]);
    expect(entry?.element).toMatchObject({ role: "textbox", name: "Full name", treePath: "main/form/textbox[full name]" });
    expect(entry?.title).toBe('Error Suggestion: textbox "Full name"');
  });

  it("leaves out an invalid item and says so", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [finding({ id: "ok" }), { id: "broken" }, finding({ id: "bare", evidence: [] })] }]);
    const report = reportFor(dir);
    expect(report.findings.map((f) => f.id)).toEqual(["ok"]);
    expect(report.warnings).toHaveLength(2);
  });
});

describe("evidence", () => {
  it("marks a reference found when the file exists and not found when it doesn't", () => {
    const dir = tempDir();
    writeResults(dir, [
      {
        fixture: "fx-01",
        findings: [
          finding({
            evidence: [
              { kind: "tree_diff", ref: `${RUN_ID}/tree_diff/here.json` },
              { kind: "tree_diff", ref: `${RUN_ID}/tree_diff/gone.json` },
              { kind: "trace_step", ref: `../../results.json` },
            ],
          }),
        ],
      },
    ]);
    writeFile(dir, `evidence/fx-01/${RUN_ID}/tree_diff/here.json`, "{}");
    const [entry] = reportFor(dir).findings;
    expect(entry?.evidence).toEqual([
      { found: true, kind: "tree_diff", ref: `${RUN_ID}/tree_diff/here.json` },
      { found: false, kind: "tree_diff", ref: `${RUN_ID}/tree_diff/gone.json`, note: `Evidence file not found: ${RUN_ID}/tree_diff/gone.json` },
      // a reference can't reach outside the fixture's evidence folder
      { found: false, kind: "trace_step", ref: "../../results.json", note: "Evidence file not found: ../../results.json" },
    ]);
  });
});

describe("run details", () => {
  it("reads the plan, the traces' deviations and run-meta", () => {
    const dir = tempDir();
    writeResults(dir, [{ fixture: "fx-01", flows: [{ flowId: "initial-state", scenario: "initial-state", status: "parked" }], testFailures: [testFailure()] }]);
    writeFile(dir, "plans/fx-01.json", { plan: plan(), approval: approval() });
    writeFile(dir, `evidence/fx-01/${RUN_ID}/trace_step/initial-state-s1-s1-trace.json`, { flowId: "initial-state", stepId: "s1", deviation: { tier: 0, reason: "the element moved" } });
    writeFile(dir, `evidence/fx-01/${RUN_ID}/trace_step/initial-state-s2-s2-trace.json`, { flowId: "initial-state", stepId: "s2", deviation: null });
    writeFile(dir, "run-meta.json", {
      format: "ally-ai.run-meta/v1",
      durationMs: 61000,
      cost: { usd: 0.42, modelCalls: 3 },
      environment: { browser: "chromium 1", userAgent: "ua", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] },
    });
    const report = reportFor(dir);
    expect(report.warnings).toEqual([]);
    expect(report.summary.flowsParked).toBe(1);
    expect(report.summary.cost).toEqual({ status: "recorded", value: { usd: 0.42, modelCalls: 3 } });
    expect(report.summary.durationMs).toEqual({ status: "recorded", value: 61000 });
    expect(report.run.deviations).toEqual([{ fixture: "fx-01", flowId: "initial-state", stepId: "s1", tier: 0, reason: "the element moved" }]);
    const [entry] = report.run.plans;
    expect(entry?.plan).toMatchObject({ status: "recorded", value: { planId: "plan-fx-01", approval: { kind: "fixture" }, flows: [{ id: "initial-state", steps: 1 }] } });
    expect(report.run.environment.status).toBe("recorded");
  });

  it("says a plan was not recorded when the file is absent", () => {
    const dir = tempDir();
    writeResults(dir, [{ fixture: "fx-01" }]);
    expect(reportFor(dir).run.plans).toEqual([{ fixture: "fx-01", plan: { status: "not_recorded" } }]);
  });

  it("ignores a bad run-meta with a warning", () => {
    const dir = tempDir();
    writeResults(dir, []);
    writeFile(dir, "run-meta.json", { format: "other" });
    const report = reportFor(dir);
    expect(report.summary.cost).toEqual({ status: "not_recorded" });
    expect(report.warnings[0]).toMatch(/run-meta.json ignored/);
  });
});

describe("scrubbing", () => {
  const EMAIL = "jane.doe@example.com";
  const PASSWORD = "Hunter2-Correct-Horse";
  const OTP = "482913";

  it("keeps an email, a password and a one-time code out of the report", () => {
    const dir = tempDir();
    writeResults(dir, [
      {
        fixture: "fx-01",
        findings: [
          finding({
            element: { role: "textbox", name: `Email ${EMAIL}`, semanticKey: "k1", treePath: `main/form/textbox[${EMAIL}]`, text: `code ${OTP}` },
            expected: `the field is labelled, not ${EMAIL}`,
            observed: `typed password: ${PASSWORD} and code ${OTP}`,
            assumptions: [`password="${PASSWORD}"`],
            suggestedFix: `Remove ${EMAIL}`,
          }),
        ],
        testFailures: [testFailure({ detail: `the page asked for ${OTP} sent to ${EMAIL}; Password=${PASSWORD}` })],
      },
    ]);
    writeFile(dir, "plans/fx-01.json", { plan: plan({ target: { url: `http://127.0.0.1:4000/?user=${EMAIL}`, classification: "form", confidence: 0.9 } }), approval: approval({ approvedBy: EMAIL }) });
    writeFile(dir, "run-meta.json", {
      format: "ally-ai.run-meta/v1",
      environment: { browser: "chromium 1", userAgent: `ua ${EMAIL}`, viewport: { width: 1, height: 1 }, locale: "en-US", timezone: "UTC", featureFlags: [] },
    });
    // The same check on both files the command writes.
    const report = reportFor(dir);
    for (const output of [JSON.stringify(report), renderHtml(report)]) {
      for (const secret of [EMAIL, PASSWORD, OTP]) expect(output).not.toContain(secret);
      expect(output).toContain("[email]");
      expect(output).toContain("[code]");
    }
  });

  it("leaves ordinary prose about passwords alone", () => {
    expect(scrubReportText("the password field has no visible label")).toBe("the password field has no visible label");
    expect(scrubReportText("Password: abc123xyz")).toBe("Password: [removed]");
  });

  it("doesn't change an evidence reference that looks like a token", () => {
    const dir = tempDir();
    const ref = `${RUN_ID}/tree_diff/keyboard-traversal-s12-after-the-form-submit-1.json`;
    writeResults(dir, [{ fixture: "fx-01", findings: [finding({ evidence: [{ kind: "tree_diff", ref }] })] }]);
    expect(reportFor(dir).findings[0]?.evidence[0]?.ref).toBe(ref);
  });
});

describe("package boundaries", () => {
  it("never imports the benchmark package", () => {
    const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? sources(join(dir, name)) : name.endsWith(".ts") ? [join(dir, name)] : []));
    const base = join(ROOT, "packages", "reporting");
    expect(JSON.parse(readFileSync(join(base, "package.json"), "utf8")).dependencies).not.toHaveProperty("@ally-ai/benchmark");
    for (const file of sources(join(base, "src"))) expect(readFileSync(file, "utf8")).not.toMatch(/@ally-ai\/benchmark|packages\/benchmark/);
  });
});

describe("npm run report", () => {
  it("writes report.json next to the results file", () => {
    const dir = tempDir();
    const results = writeResults(dir, [{ findings: [finding()] }]);
    execFileSync("npx", ["tsx", join(ROOT, "packages", "reporting", "src", "cli.ts"), results], { cwd: ROOT, stdio: "pipe" });
    expect(existsSync(join(dir, "report.json"))).toBe(true);
    expect(reportSchema.safeParse(JSON.parse(readFileSync(join(dir, "report.json"), "utf8"))).success).toBe(true);
  }, 30_000);

  it("exits 1 on an unreadable results file", () => {
    expect(() => execFileSync("npx", ["tsx", join(ROOT, "packages", "reporting", "src", "cli.ts"), join(tempDir(), "missing.json")], { cwd: ROOT, stdio: "pipe" })).toThrow();
  }, 30_000);
});
