// The ally-ai.findings/v1 document without a browser, from a report written for these tests: the
// schema round trip, the order and the action of each verdict, the hint copied from the rule file
// (and none for a version the knowledge base doesn't have), the scrub of what reaches stdout, and
// the untrusted marker on every block of page text. The real report folders of every fixture are in
// findings.browser.test.ts.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { reportSchema, scrubReport, STANDING_LINE, type Report, type ReportFinding } from "@vedilo/reporting";
import { EXIT, main, type Output } from "../src/cli.ts";
import { ACTIONS, FINDINGS_FORMAT, findingsDocument, findingsSchema, knowledge, noHintReason, UNTRUSTED, type FindingsDocument } from "../src/index.ts";
import { withoutPaths } from "./document.ts";

const RULES_DIR = resolve(import.meta.dirname, "../../../kb/rules");
const temp = mkdtempSync(join(tmpdir(), "vedilo-findings-unit-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const { rules } = knowledge();

// Values a page could hold that must never reach stdout.
const SECRET = "s3cr3t-value-42";
const EMAIL = "canary.person@example.org";

function reportFinding(id: string, verdict: ReportFinding["verdict"], overrides: Partial<ReportFinding> = {}): ReportFinding {
  return {
    id,
    fixture: "audit-1",
    title: "Info and Relationships and Labels or Instructions",
    verdict,
    evidenceStrength: "dom",
    criteria: [
      { id: "1.3.1", title: "Info and Relationships", level: "A" },
      { id: "3.3.2", title: "Labels or Instructions", level: "A" },
    ],
    rule: { id: "rule.forms.label-present", version: 1 },
    severity: verdict === "confirmed_failure" ? "serious" : "moderate",
    confidence: 0.9,
    flowId: "audit-1",
    stepId: "audit-1/view",
    element: { role: "textbox", name: `Work email`, treePath: "main > form > textbox", text: "Work email" },
    expected: "the input has a programmatic label whose text stays visible next to it while the input holds a value",
    observed: `textbox "Work email" takes its name from its placeholder`,
    evidence: [{ found: true, kind: "tree_diff", ref: "run_1/tree_diff/view.json" }],
    assumptions: [],
    limitations: [],
    ...overrides,
  };
}

/** A valid report: a suspected finding listed before a confirmed one, an inconclusive one, an unknown rule version and a test failure. */
function aReport(): Report {
  const findings = [
    reportFinding("finding-suspected", "suspected_failure", { element: { role: "textbox", name: `token: ${SECRET}`, treePath: "main > form > textbox[2]" } }),
    reportFinding("finding-confirmed", "confirmed_failure", { observed: `textbox "Contact ${EMAIL}" takes its name from its placeholder` }),
    reportFinding("finding-unknown-version", "confirmed_failure", { rule: { id: "rule.forms.label-present", version: 99 }, element: undefined }),
  ];
  const inconclusive = [reportFinding("finding-inconclusive", "inconclusive", { observed: "the source of the input's name can't be determined", evidence: [{ found: false, kind: "screenshot", ref: "run_1/screenshot/view.png", note: "screenshots are off" }] })];
  const notRecorded = { status: "not_recorded" } as const;
  return reportSchema.parse({
    format: "ally-ai.report/v1",
    runId: "run_1",
    standingLine: STANDING_LINE,
    state: "failures_found",
    stateMessage: "failures found: 2 confirmed, 1 suspected",
    summary: {
      confirmed: 2,
      suspected: 1,
      inconclusive: 1,
      testFailures: 1,
      flowsCompleted: 1,
      flowsParked: 0,
      flowsTestFailure: 1,
      flowsTotal: 2,
      criteriaTested: 2,
      criteriaNotTested: 10,
      cost: notRecorded,
      durationMs: notRecorded,
    },
    findings,
    inconclusive,
    testFailures: [{ fixture: "audit-2", flowId: "audit-2", stepId: "audit-2/view", reason: "environment_error", detail: `the page closed; password: ${SECRET}`, evidence: [] }],
    coverage: [],
    run: { plans: [], flows: [], deviations: [], escalations: "none in this milestone", environment: notRecorded },
    warnings: [],
  });
}

function captured(): Output & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
}

/** A report folder holding `report`, as audit would have written it (no report.html yet). */
function folderWith(name: string, report: Report): string {
  const folder = join(temp, name);
  mkdirSync(join(folder, "evidence", "audit-1", "run_1", "tree_diff"), { recursive: true });
  writeFileSync(join(folder, "report.json"), JSON.stringify(report, null, 2));
  return folder;
}

const folder = join(temp, "doc");
const document: FindingsDocument = findingsDocument(aReport(), rules, folder);

describe("findingsDocument", () => {
  it("validates, and survives a JSON round trip unchanged", () => {
    expect(document.format).toBe(FINDINGS_FORMAT);
    expect(document.report).toBe(folder);
    expect(findingsSchema.parse(JSON.parse(JSON.stringify(document)))).toEqual(document);
  });

  it("lists confirmed, then suspected, then inconclusive, with the action of each verdict", () => {
    expect(document.findings.map((finding) => [finding.id, finding.verdict, finding.action])).toEqual([
      ["finding-confirmed", "confirmed_failure", "fix"],
      ["finding-unknown-version", "confirmed_failure", "fix"],
      ["finding-suspected", "suspected_failure", "verify, don't fix blindly"],
      ["finding-inconclusive", "inconclusive", "verify, don't fix blindly"],
    ]);
    expect(ACTIONS).toEqual({ confirmed_failure: "fix", suspected_failure: "verify, don't fix blindly", inconclusive: "verify, don't fix blindly" });
  });

  it("refuses a document whose action doesn't match its verdict or whose order is wrong", () => {
    const wrongAction = structuredClone(document);
    wrongAction.findings[2]!.action = "fix";
    expect(findingsSchema.safeParse(wrongAction).success).toBe(false);
    const wrongOrder = structuredClone(document);
    wrongOrder.findings.reverse();
    expect(findingsSchema.safeParse(wrongOrder).success).toBe(false);
  });

  it("copies the hint word for word from the rule file, and gives none with a reason for a version the knowledge base doesn't have", () => {
    const file = readFileSync(join(RULES_DIR, "forms", "label-present", "v1.yaml"), "utf8");
    const rule = rules.get("rule.forms.label-present", 1)!;
    const confirmed = document.findings.find((finding) => finding.id === "finding-confirmed")!;
    expect(confirmed.hint).toEqual({ requires: rule.requiredEvidence.pass, acceptedImplementations: rule.acceptedImplementations });
    const strings = [...confirmed.hint!.requires, ...confirmed.hint!.acceptedImplementations];
    expect(strings.length).toBeGreaterThan(1);
    for (const line of strings) expect(file).toContain(`  - ${line}\n`);
    expect(confirmed.noHint).toBeUndefined();

    const unknown = document.findings.find((finding) => finding.id === "finding-unknown-version")!;
    expect(unknown.hint).toBeNull();
    expect(unknown.noHint).toBe(noHintReason("rule.forms.label-present", 99));
  });

  it("puts every bit of page text under page, with the untrusted marker, and a whole-page finding's element as null", () => {
    for (const finding of document.findings) {
      expect(finding.page.untrusted).toBe(UNTRUSTED);
      const { page, ...rest } = finding;
      const outside = JSON.stringify(rest);
      for (const value of [page.name, page.text, page.observed]) if (value) expect(outside).not.toContain(value);
    }
    const wholePage = document.findings.find((finding) => finding.id === "finding-unknown-version")!.page;
    expect(wholePage).toMatchObject({ role: null, name: null, text: null, treePath: null });
  });

  it("resolves each stored evidence ref to its file in the folder, and gives a ref that wasn't stored or leaves the folder no path", () => {
    expect(document.findings[0]!.evidence).toEqual([{ kind: "tree_diff", ref: "run_1/tree_diff/view.json", found: true, path: join(folder, "evidence", "audit-1", "run_1", "tree_diff", "view.json") }]);
    expect(document.findings[3]!.evidence).toEqual([{ kind: "screenshot", ref: "run_1/screenshot/view.png", found: false, note: "screenshots are off", path: null }]);
    const escaping = aReport();
    escaping.findings[1]!.evidence = [{ found: true, kind: "tree_diff", ref: "../../../outside.json" }];
    expect(findingsDocument(escaping, rules, folder).findings[0]!.evidence[0]!.path).toBeNull();
    const escapingCall = aReport();
    escapingCall.findings[1]!.fixture = "../..";
    escapingCall.findings[1]!.evidence = [{ found: true, kind: "tree_diff", ref: "outside.json" }];
    expect(findingsDocument(escapingCall, rules, folder).findings[0]!.evidence[0]!.path).toBeNull();
  });

  it("leaves nothing to scrub outside the evidence paths, even when the run id looks like a one-time code", () => {
    const digits = aReport();
    digits.runId = "run_12345678";
    for (const finding of [...digits.findings, ...digits.inconclusive]) finding.evidence = finding.evidence.map((item) => ({ ...item, ref: item.ref.replace("run_1/", "run_12345678/") }));
    const built = findingsDocument(digits, rules, folder);
    // The path is built after the scrub, so it keeps the run id the scrub would mask.
    expect(built.findings[0]!.evidence[0]!.path).toBe(join(folder, "evidence", "audit-1", "run_12345678", "tree_diff", "view.json"));
    expect(scrubReport(built)).not.toEqual(built);
    expect(scrubReport(withoutPaths(built))).toEqual(withoutPaths(built));
  });

  it("keeps the test failures, so a blocked call never reads as clean", () => {
    expect(document.testFailures).toEqual([{ flowId: "audit-2", stepId: "audit-2/view", reason: "environment_error", detail: "the page closed; password: [removed]", evidence: [] }]);
    expect(document.summary.testFailures).toBe(1);
  });
});

describe("check <folder> --json", () => {
  it("prints the document alone on stdout, scrubbed of a secret-looking value and an email the report.json still holds", () => {
    const written = folderWith("canary", aReport());
    const raw = readFileSync(join(written, "report.json"), "utf8");
    expect(raw).toContain(SECRET);
    expect(raw).toContain(EMAIL);

    const output = captured();
    expect(main(["check", written, "--json"], output, temp)).toBe(EXIT.confirmed);
    expect(output.stderr).toEqual([]);
    expect(output.stdout).toHaveLength(1);
    const printed = output.stdout[0]!;
    expect(printed).not.toContain(SECRET);
    expect(printed).not.toContain(EMAIL);
    expect(printed).toContain("token: [removed]");
    expect(printed).toContain("[email]");
    expect(findingsSchema.parse(JSON.parse(printed)).report).toBe(written);
    expect(readFileSync(join(written, "report.html"), "utf8")).toContain("<html");
  });

  it("exits 0 on a report with suspected findings only, as plain check does", () => {
    const report = aReport();
    const suspectedOnly = reportSchema.parse({ ...report, findings: [report.findings[0]], summary: { ...report.summary, confirmed: 0 } });
    const written = folderWith("suspected-only", suspectedOnly);
    const [json, plain] = [captured(), captured()];
    expect(main(["check", written, "--json"], json, temp)).toBe(EXIT.noConfirmed);
    expect(main(["check", written], plain, temp)).toBe(EXIT.noConfirmed);
    expect((JSON.parse(json.stdout[0]!) as FindingsDocument).findings.map((finding) => finding.action)).toEqual(["verify, don't fix blindly", "verify, don't fix blindly"]);
  });
});
