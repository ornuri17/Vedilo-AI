// `check <folder> --json` on the report folder audit(page) writes for every benchmark fixture, served
// page-only with one browser, as parity.browser.test.ts does. The fixtures are never edited. For each
// folder: the document validates, carries only scrubbed text, exits with the code plain `check` gives,
// and holds nothing made up. Every field outside `hint` equals a value in report.json (or is the
// folder, the action of the verdict, or the file of an evidence ref), and every `hint` string is a
// line of the cited rule file.

import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixtureIds, startFixtureServer, type FixtureServer } from "@ally-ai/benchmark";
import { reportSchema, scrubReport, type Report, type ReportFinding } from "@ally-ai/reporting";
import { check, EXIT, main, type Output } from "../src/cli.ts";
import { ACTIONS, audit, findingsSchema, folderName, knowledge, UNTRUSTED, type FindingsDocument } from "../src/index.ts";
import { withoutPaths } from "./document.ts";

const REPO = resolve(import.meta.dirname, "../../..");
const FIXTURES_DIR = join(REPO, "fixtures");
const RULES_DIR = join(REPO, "kb", "rules");
const VIEWPORT = { width: 1280, height: 800 };

let browser: Browser;
let server: FixtureServer;
let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ally-findings-"));
  browser = await chromium.launch();
  server = await startFixtureServer(FIXTURES_DIR);
});
afterAll(async () => {
  await browser?.close();
  await server?.close();
  rmSync(root, { recursive: true, force: true });
});

function captured(): Output & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
}

/** The report folder audit writes for one fixture's initial view. */
async function auditFolder(id: string): Promise<string> {
  const context = await browser.newContext({ viewport: VIEWPORT, locale: "en-US", timezoneId: "UTC" });
  const page = await context.newPage();
  await page.goto(server.pageUrl(id));
  await audit(page, { name: id, dir: root });
  await context.close();
  return join(root, folderName({ name: id }));
}

/** The rule file a finding cites: kb/rules/<area>/<name>/v<version>.yaml for rule.<area>.<name>. */
function ruleFile(rule: { id: string; version: number }): string {
  const [, area, name] = rule.id.split(".");
  return readFileSync(join(RULES_DIR, area!, name!, `v${rule.version}.yaml`), "utf8");
}

/** Fails unless every value in `document` outside `hint` comes from `report` (or is derived from the folder or the verdict), and every hint string from the rule file. */
function expectNothingMadeUp(document: FindingsDocument, report: Report, folder: string): void {
  expect(document.report).toBe(folder);
  expect({ runId: document.runId, standingLine: document.standingLine, state: document.state, stateMessage: document.stateMessage }).toEqual({ runId: report.runId, standingLine: report.standingLine, state: report.state, stateMessage: report.stateMessage });
  const { cost: _cost, durationMs: _durationMs, ...counts } = report.summary;
  expect(document.summary).toEqual(counts);

  const pathOf = (call: string, item: { ref: string; found: boolean }) => (item.found ? join(folder, "evidence", call, ...item.ref.split("/")) : null);
  const evidenceOf = (call: string, items: ReportFinding["evidence"]) => items.map((item) => ({ ...item, path: pathOf(call, item) }));

  const byId = new Map([...report.findings, ...report.inconclusive].map((finding) => [finding.id, finding]));
  expect(document.findings.map((finding) => finding.id).sort()).toEqual([...byId.keys()].sort());
  for (const finding of document.findings) {
    const source = byId.get(finding.id)!;
    expect(finding.action).toBe(ACTIONS[source.verdict]);
    expect({ verdict: finding.verdict, evidenceStrength: finding.evidenceStrength, criteria: finding.criteria, rule: finding.rule, severity: finding.severity, expected: finding.expected }).toEqual({
      verdict: source.verdict,
      evidenceStrength: source.evidenceStrength,
      criteria: source.criteria,
      rule: source.rule,
      severity: source.severity,
      expected: source.expected,
    });
    expect(finding.evidence).toEqual(evidenceOf(source.fixture, source.evidence));
    for (const item of finding.evidence) if (item.path !== null) expect(existsSync(item.path), item.path).toBe(true);
    expect(finding.page).toEqual({
      untrusted: UNTRUSTED,
      role: source.element?.role ?? null,
      name: source.element?.name ?? null,
      text: source.element?.text ?? null,
      treePath: source.element?.treePath ?? null,
      observed: source.observed,
    });
    // The hint: the rule file's own lines, all of them, in order.
    expect(finding.hint, `${finding.rule.id} v${finding.rule.version} is in kb/rules`).not.toBeNull();
    const rule = knowledge().rules.get(finding.rule.id, finding.rule.version)!;
    expect(finding.hint).toEqual({ requires: rule.requiredEvidence.pass ?? [], acceptedImplementations: rule.acceptedImplementations });
    const file = ruleFile(finding.rule);
    for (const line of [...finding.hint!.requires, ...finding.hint!.acceptedImplementations]) expect(file).toContain(`  - ${line}\n`);
  }

  expect(document.testFailures).toEqual(report.testFailures.map((failure) => ({ flowId: failure.flowId, stepId: failure.stepId, reason: failure.reason, detail: failure.detail, evidence: evidenceOf(failure.fixture, failure.evidence) })));
}

/** A folder with a confirmed finding, for the npm run case. */
let failing: string | undefined;
const totals = { confirmed: 0, verify: 0, hints: 0 };

describe("check <folder> --json on every fixture's audit folder", () => {
  for (const id of fixtureIds(FIXTURES_DIR)) {
    it(`${id}: a valid, scrubbed document with nothing made up, and the exit code of plain check`, async () => {
      const folder = await auditFolder(id);
      const report = reportSchema.parse(JSON.parse(readFileSync(join(folder, "report.json"), "utf8")));

      const plain = captured();
      const plainCode = check(folder, plain);
      const json = captured();
      const jsonCode = main(["check", folder, "--json"], json, root);
      expect(jsonCode).toBe(plainCode);
      expect(jsonCode).toBe(report.findings.some((finding) => finding.verdict === "confirmed_failure") ? EXIT.confirmed : EXIT.noConfirmed);
      expect(json.stderr).toEqual(plain.stderr.filter((line) => line.startsWith("warning: ")));
      expect(json.stdout).toHaveLength(1);
      if (jsonCode === EXIT.confirmed) failing ??= folder;

      const document = findingsSchema.parse(JSON.parse(json.stdout[0]!));
      // Nothing left to scrub, outside the paths built after the scrub; expectNothingMadeUp checks those.
      expect(scrubReport(withoutPaths(document))).toEqual(withoutPaths(document));
      expectNothingMadeUp(document, report, folder);

      const ranks = document.findings.map((finding) => ["confirmed_failure", "suspected_failure", "inconclusive"].indexOf(finding.verdict));
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
      totals.confirmed += document.findings.filter((finding) => finding.action === "fix").length;
      totals.verify += document.findings.filter((finding) => finding.action !== "fix").length;
      totals.hints += document.findings.filter((finding) => finding.hint !== null && finding.hint.acceptedImplementations.length > 0).length;
    });
  }

  it("checked real findings of both actions, not only empty lists", () => {
    expect(totals.confirmed).toBeGreaterThan(0);
    expect(totals.verify).toBeGreaterThan(0);
    expect(totals.hints).toBeGreaterThan(0);
  });
});

/** The root script as a team types it. */
function npmCheck(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile("npm", ["run", "--silent", "ally-ai", "--", ...args], { cwd: REPO }, (error, stdout, stderr) => {
      done({ code: error ? Number((error as { code?: number }).code) : 0, stdout, stderr });
    });
  });
}

describe("npm run ally-ai -- check <folder> --json", () => {
  it("prints only the document on stdout, and on exit 2 nothing on stdout and one line on stderr", async () => {
    expect(failing, "a fixture with a confirmed finding").toBeDefined();
    const edited = join(root, "edited");
    cpSync(failing!, edited, { recursive: true });
    const report = JSON.parse(readFileSync(join(edited, "report.json"), "utf8")) as { summary: Record<string, unknown> };
    report.summary.confirmed = "two";
    writeFileSync(join(edited, "report.json"), JSON.stringify(report));
    const html = readFileSync(join(edited, "report.html"), "utf8");

    const [one, two] = await Promise.all([npmCheck("check", failing!, "--json"), npmCheck("check", "--json", edited)]);
    expect(one.code, one.stderr).toBe(1);
    expect(findingsSchema.parse(JSON.parse(one.stdout)).findings[0]!.action).toBe("fix");
    expect(two.code).toBe(2);
    expect(two.stdout).toBe("");
    expect(two.stderr.trim().split("\n")).toHaveLength(1);
    expect(two.stderr).toMatch(/summary\.confirmed/);
    expect(readFileSync(join(edited, "report.html"), "utf8")).toBe(html);
  });
});
