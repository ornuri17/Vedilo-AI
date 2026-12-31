// The report folder audit writes: one report per test that every call adds to, nothing secret in
// any file of it, an empty page that reads "Nothing to audit", and assertNoConfirmed. The pages are
// written for these tests, not copied from fixtures.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reportSchema, type Report } from "@vedilo/reporting";
import { audit, createSession, folderName, NO_REPORT, NOTHING_TO_AUDIT, type AuditResult } from "../src/index.ts";
import { buildResult } from "../src/result.ts";
import { CODE, EMAIL, LONG_TOKEN, PASSWORD, SECRETS, TYPED_CODE, TYPED_EMAIL, URL_TOKEN } from "./secrets.ts";

const ORIGIN = "https://audit.test";

let browser: Browser;
let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "vedilo-folder-"));
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;

async function openPage(body: string, path = "/"): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: wrap(body) }));
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

const UNLABELED = `<main><h1>Create your account</h1><form><label for="name">Full name</label><input id="name" autocomplete="name"><input id="email" type="email"><button>Create account</button></form></main>`;
const CLEAN = `<main><h1>Sign in</h1><form><label for="e">Email</label><input id="e" type="email" autocomplete="email"><button>Continue</button></form></main>`;

const filesIn = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? filesIn(join(dir, name)) : [join(dir, name)]));
const readReport = (folder: string) => JSON.parse(readFileSync(join(folder, "report.json"), "utf8")) as Report;
const readResults = (folder: string) => JSON.parse(readFileSync(join(folder, "results.json"), "utf8")) as { runId: string; fixtures: { fixture: string; coverage: { reason?: string; outcome: string }[] }[] };

describe("the report folder", () => {
  it("writes results.json, report.json, report.html and each call's evidence; the report validates and says Audit call", async () => {
    const page = await openPage(UNLABELED);
    const result = await audit(page, { name: "writes the folder", dir: root });
    await page.context().close();
    const folder = join(root, folderName({ name: "writes the folder" }));
    expect(result.reportPath).toBe(join(folder, "report.html"));
    expect(readdirSync(folder).sort()).toEqual(["evidence", "report.html", "report.json", "results.json", "run-meta.json"]);

    const report = readReport(folder);
    expect(reportSchema.safeParse(report).success).toBe(true);
    expect(report.runId).toBe(result.runId);
    expect(report.warnings).toEqual([]);
    expect(report.summary.confirmed).toBe(result.confirmed.length);
    expect(report.summary.confirmed).toBeGreaterThan(0);
    expect(report.run.environment.status).toBe("recorded");
    // Every cited evidence file is in the folder, under evidence/<call>/.
    for (const finding of report.findings) for (const evidence of finding.evidence) expect(evidence.found, evidence.ref).toBe(true);
    expect(readdirSync(join(folder, "evidence"))).toEqual(["audit-1"]);
    expect(filesIn(join(folder, "evidence")).length).toBeGreaterThan(0);

    // Each not_tested row says why; a row that ran gives no reason.
    const notTested = report.coverage.filter((row) => row.notTested && row.ruleId !== null);
    expect(notTested.length).toBeGreaterThan(0);
    for (const row of notTested) expect(row.reasons?.length, `${row.criterion.id} ${row.ruleId}`).toBeGreaterThan(0);
    expect(report.coverage.find((row) => row.ruleId === "rule.controls.role-exposed")?.reasons?.[0]).toMatch(/^needs a pointer click/);
    for (const row of report.coverage.filter((entry) => !entry.notTested)) expect(row.reasons).toBeUndefined();

    const html = readFileSync(join(folder, "report.html"), "utf8");
    expect(html).toContain("<dt>Audit call</dt><dd>audit-1</dd>");
    expect(html).not.toContain("<dt>Fixture</dt>");
    expect(html).toMatch(/Not tested<br>Why not tested: needs a pointer click/);

    // The report carries the criteria ledger, with the same counts as the call's result.
    expect(report.ledger?.total).toBe(55);
    expect(report.ledger?.counts).toEqual(result.ledger.counts);
    expect(html).toContain('<h2 id="ledger">Criteria ledger</h2>');
    expect(report.ledger?.rows.find((row) => row.id === "4.1.2")?.status).toBe("settled");
    // A criterion whose rules didn't run reads "not tested in this run", with the rules' reasons.
    const untested = report.ledger?.rows.filter((row) => row.status === "not tested in this run") ?? [];
    expect(untested.length).toBe(result.ledger.counts["not tested in this run"]);
    expect(untested.length).toBeGreaterThan(0);
    for (const row of untested) expect(row.reason, row.id).toMatch(/^Not tested in this run: \S/);
    // Nothing half-written is left behind.
    expect(filesIn(folder).filter((file) => file.endsWith(".tmp"))).toEqual([]);
  });

  it("adds every call of one test to one report, from any page, rewriting it after each call", async () => {
    const name = "several calls";
    const folder = join(root, folderName({ name }));
    const first = await openPage(UNLABELED);
    await audit(first, { name, dir: root });
    expect(readReport(folder).run.flows.map((flow) => flow.fixture)).toEqual(["audit-1"]);
    await audit(first, { name, dir: root });
    const second = await openPage(CLEAN);
    // Two calls at once still each land in the report.
    const [third, fourth] = await Promise.all([audit(second, { name, dir: root }), audit(first, { name, dir: root })]);
    await first.context().close();
    await second.context().close();

    const report = readReport(folder);
    expect(report.run.flows.map((flow) => flow.fixture)).toEqual(["audit-1", "audit-2", "audit-3", "audit-4"]);
    expect(readResults(folder).fixtures.map((entry) => entry.fixture)).toEqual(["audit-1", "audit-2", "audit-3", "audit-4"]);
    expect(new Set([third.runId, fourth.runId, report.runId]).size).toBe(1);
    expect(readdirSync(join(folder, "evidence")).sort()).toEqual(["audit-1", "audit-2", "audit-3", "audit-4"]);
    // The same defect seen by three calls is listed once per call.
    expect(report.findings.filter((finding) => finding.rule.id === "rule.forms.label-present").map((finding) => finding.fixture).sort()).toEqual(["audit-1", "audit-2", "audit-4"]);
  });

  it("keeps two tests, and one test in two projects, in separate folders", async () => {
    const page = await openPage(UNLABELED);
    const a = await audit(page, { name: "test a", dir: root });
    const b = await audit(page, { name: "test b", dir: root });
    const chromiumProject = await audit(page, { session: createSession({ folder: join(root, folderName({ name: "test a", project: "chromium" })) }) });
    const mobileProject = await audit(page, { session: createSession({ folder: join(root, folderName({ name: "test a", project: "mobile" })) }) });
    await page.context().close();
    const paths = [a, b, chromiumProject, mobileProject].map((result) => result.reportPath);
    expect(new Set(paths).size).toBe(4);
    for (const path of paths) {
      expect(existsSync(path!)).toBe(true);
      expect(readReport(join(path!, "..")).run.flows).toHaveLength(1);
    }
  });

  it("an empty page reads Nothing to audit in report.json and report.html, never no failures found", async () => {
    const page = await openPage("<div>   </div>");
    const result = await audit(page, { name: "empty page", dir: root });
    await page.context().close();
    expect(result.state).toBe("no_results");
    const folder = join(root, folderName({ name: "empty page" }));
    const report = readReport(folder);
    expect(report.state).toBe("no_results");
    expect(report.stateMessage).toBe(NOTHING_TO_AUDIT);
    expect(reportSchema.safeParse(report).success).toBe(true);
    const html = readFileSync(join(folder, "report.html"), "utf8");
    expect(html).toContain(NOTHING_TO_AUDIT);
    expect(html).not.toContain("No failures found");
    for (const row of report.coverage.filter((entry) => entry.ruleId !== null)) expect(row.reasons).toEqual(["nothing to audit: the page had no content"]);
  });
});

describe("nothing secret reaches the folder", () => {
  it("a typed password, a token in the URL, an email and a one-time code appear in no file, evidence included", async () => {
    const body = `<main><h1>Check your inbox</h1><p>We sent a code to ${EMAIL}. Your code is ${CODE}.</p>
      <form><label for="pw">Password</label><input id="pw" type="password">
      <label for="otp">Code</label><input id="otp" autocomplete="one-time-code">
      <input id="em" type="email" aria-label="Email">
      <a href="${ORIGIN}/next?token=${URL_TOKEN}">Continue</a></form></main>`;
    const page = await openPage(body, `/verify?token=${URL_TOKEN}&session=${LONG_TOKEN}`);
    await page.fill("#pw", PASSWORD);
    await page.fill("#otp", TYPED_CODE);
    await page.fill("#em", TYPED_EMAIL);
    // The secrets are on the page, so the test can't pass by capturing nothing.
    expect(await page.content()).toContain(URL_TOKEN);
    expect(await page.inputValue("#pw")).toBe(PASSWORD);
    const result = await audit(page, { name: "scrubbing", dir: root });
    await page.context().close();
    expect(result.state).not.toBe("test_failure");

    const folder = join(root, folderName({ name: "scrubbing" }));
    const files = filesIn(folder);
    const evidence = files.filter((file) => file.includes(`${join(folder, "evidence")}/`));
    expect(evidence.length).toBeGreaterThan(0);
    expect(files.map((file) => relative(folder, file).split("/")[0])).toEqual(expect.arrayContaining(["report.json", "report.html", "results.json", "run-meta.json", "evidence"]));
    // The evidence did record the link, so its scrub is what kept the token out.
    expect(evidence.some((file) => readFileSync(file, "utf8").includes("token=[removed]"))).toBe(true);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const secret of SECRETS) expect(text.includes(secret), `${secret} in ${relative(folder, file)}`).toBe(false);
    }
  });
});

describe("assertNoConfirmed", () => {
  it("passes when no finding is confirmed", async () => {
    const page = await openPage(CLEAN);
    const result = await audit(page, { name: "assert clean", dir: root });
    await page.context().close();
    expect(result.confirmed).toEqual([]);
    expect(() => result.assertNoConfirmed()).not.toThrow();
  });

  it("throws with one line per confirmed finding, then the report path", async () => {
    const page = await openPage(UNLABELED);
    const result = await audit(page, { name: "assert fails", dir: root });
    await page.context().close();
    expect(result.confirmed.length).toBeGreaterThan(0);
    let error: Error | undefined;
    try {
      result.assertNoConfirmed();
    } catch (thrown) {
      error = thrown as Error;
    }
    expect(error).toBeInstanceOf(Error);
    const lines = error!.message.split("\n");
    expect(lines[0]).toBe(`${result.confirmed.length} confirmed accessibility failure${result.confirmed.length === 1 ? "" : "s"}:`);
    const findingLines = lines.slice(1, -1);
    expect(findingLines).toHaveLength(result.confirmed.length);
    result.confirmed.forEach((finding, index) => {
      expect(findingLines[index]).toBe(`- ${finding.rule.id} v${finding.rule.version}, WCAG ${finding.wcag.join(" and ")}, ${finding.element!.role} at ${finding.element!.treePath} (audit-1)`);
    });
    expect(findingLines.some((line) => /^- rule\.forms\.label-present v\d+, WCAG 1\.3\.1/.test(line))).toBe(true);
    // The path is absolute here, as the temporary folder is outside the current directory.
    expect(lines.at(-1)).toBe(`Report: ${result.reportPath}`);
    expect(existsSync(result.reportPath!)).toBe(true);
    // A destructured call works too.
    const { assertNoConfirmed } = result as AuditResult;
    expect(() => assertNoConfirmed()).toThrow(/confirmed accessibility failure/);
  });

  it("suspected and inconclusive results never throw; a session with no folder says no report was written", async () => {
    const page = await openPage(UNLABELED);
    const result = await audit(page, { session: createSession() });
    await page.context().close();
    expect(result.reportPath).toBeUndefined();
    expect(() => result.assertNoConfirmed()).toThrow(NO_REPORT);
    // The same findings, but none confirmed: the call found failures, and the assertion still passes.
    const findings = result.findings.map((finding) => ({ ...finding, verdict: finding.verdict === "confirmed_failure" ? ("suspected_failure" as const) : finding.verdict }));
    const unconfirmed = buildResult({ runId: result.runId, flowId: result.flow.flowId, stepId: result.stepId, findings, coverage: [], notTested: [] });
    expect(unconfirmed.state).toBe("failures_found");
    expect(unconfirmed.suspected.length).toBeGreaterThan(0);
    expect(() => unconfirmed.assertNoConfirmed()).not.toThrow();
  });
});
