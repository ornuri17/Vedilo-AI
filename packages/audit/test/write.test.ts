// The report folder without a browser: how it is named, what an old file still reads as, and the
// scrub passes the folder adds on top of capture's.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildReport, readRun, renderHtml, reportSchema } from "@ally-ai/reporting";
import { coverageEntrySchema, validateCoverageEntry } from "@ally-ai/shared";
import { createSession, folderName, folderSegment, NO_TEST_NAME, reportFolder } from "../src/index.ts";
import { maskParameterValues, scrubDocument } from "../src/scrub.ts";
import { knowledge } from "../src/knowledge.ts";

const temp = mkdtempSync(join(tmpdir(), "ally-write-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const BENCHMARK_RESULTS = resolve(import.meta.dirname, "../../../benchmarks/m3/results-1280x800.json");

describe("the folder name", () => {
  it("keeps a safe name as it is and gives a changed one a hash, so two names never share a folder", () => {
    expect(folderSegment("sign-up_form.v2")).toBe("sign-up_form.v2");
    expect(folderSegment("Sign up > shows errors")).toMatch(/^sign-up-shows-errors-[0-9a-f]{8}$/);
    // These slug alike but are different names.
    expect(folderSegment("a/b")).not.toBe(folderSegment("a b"));
    expect(folderSegment("Login")).not.toBe(folderSegment("login"));
    for (const name of ["..", "../../etc", "/", "   ", ".hidden"]) {
      const segment = folderSegment(name);
      expect(segment).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
      expect(segment).not.toContain("..");
    }
    expect(folderSegment("x".repeat(300)).length).toBeLessThanOrEqual(89);
  });

  it("adds the project and the repeat, so a browser or viewport matrix writes one folder each", () => {
    expect(folderName({ name: "checkout" })).toBe("checkout");
    expect(folderName({ name: "checkout", project: "chromium" })).toBe("checkout--chromium");
    expect(folderName({ name: "checkout", project: "Mobile Chrome" })).not.toBe(folderName({ name: "checkout", project: "Desktop Chrome" }));
    expect(folderName({ name: "checkout", project: "chromium", repeatEachIndex: 2 })).toBe("checkout--chromium--repeat-2");
    expect(folderName({ name: "checkout", repeatEachIndex: 0 })).toBe("checkout");
  });

  it("uses options.name, else the Playwright Test title path and project", async () => {
    const info = { titlePath: ["signup.spec.ts", "sign up", "shows errors"], project: { name: "mobile" }, repeatEachIndex: 0 };
    expect(await reportFolder({ dir: temp }, info)).toBe(join(temp, `${folderSegment("signup.spec.ts > sign up > shows errors")}--mobile`));
    expect(await reportFolder({ name: "mine", dir: temp }, info)).toBe(join(temp, "mine--mobile"));
    expect(await reportFolder({ name: "mine" }, { titlePath: [], project: { name: "" } })).toBe(resolve("ally-ai-report", "mine"));
  });

  it("without a name, and with no Playwright Test test running, throws a clear error", async () => {
    // @playwright/test isn't installed in this repo, so the lookup finds no test.
    await expect(reportFolder({ dir: temp })).rejects.toThrow(NO_TEST_NAME);
    await expect(reportFolder({ name: "  ", dir: temp })).rejects.toThrow(NO_TEST_NAME);
    expect(NO_TEST_NAME).toMatch(/name/);
    expect(NO_TEST_NAME).toMatch(/@playwright\/test/);
  });
});

describe("a session owns its folder", () => {
  it("removes what an earlier run of the same test left, and nothing else", () => {
    const folder = join(temp, "rerun");
    mkdirSync(join(folder, "evidence", "audit-9"), { recursive: true });
    mkdirSync(join(folder, "evidence", "team-notes"), { recursive: true });
    for (const file of ["results.json", "report.json", "report.html", "run-meta.json", "team.txt"]) writeFileSync(join(folder, file), "old");
    const session = createSession({ folder });
    expect(session.folder).toBe(folder);
    expect(readdirSync(folder).sort()).toEqual(["evidence", "team.txt"]);
    expect(readdirSync(join(folder, "evidence"))).toEqual(["team-notes"]);
  });

  it("takes a folder or an evidence store, not both", () => {
    expect(() => createSession({ folder: join(temp, "both"), evidence: createSession().evidenceFor("audit-1") })).toThrow(/not both/);
    expect(existsSync(join(temp, "both"))).toBe(false);
  });
});

describe("old files still read", () => {
  it("a coverage entry with or without a reason validates; a reason belongs to not_tested only", () => {
    const { rules } = knowledge();
    const entry = { wcag: "1.3.1", ruleId: "rule.forms.label-present", scenario: "initial-state", outcome: "not_tested", findingIds: [] };
    expect(coverageEntrySchema.safeParse(entry).success).toBe(true);
    expect(coverageEntrySchema.safeParse({ ...entry, reason: "needs a step" }).success).toBe(true);
    expect(coverageEntrySchema.safeParse({ ...entry, reason: " " }).success).toBe(false);
    expect(validateCoverageEntry({ ...entry, reason: "needs a step" }, rules).ok).toBe(true);
    const pass = validateCoverageEntry({ ...entry, outcome: "pass", reason: "needs a step" }, rules);
    expect(pass.ok).toBe(false);
    expect(pass.ok ? [] : pass.issues.map((issue) => issue.code)).toEqual(["COVERAGE_REASON_MISMATCH"]);
  });

  it("a benchmark results file without reasons gives a v1 report with no reasons and the Fixture label", () => {
    const report = buildReport(readRun(BENCHMARK_RESULTS));
    expect(report.format).toBe("ally-ai.report/v1");
    expect(report.coverage.some((row) => "reasons" in row)).toBe(false);
    expect(report.warnings).toEqual([]);
    const reread = reportSchema.parse(JSON.parse(JSON.stringify(report)));
    expect(reread).toEqual(report);
    const html = renderHtml(report);
    expect(html).toContain("<dt>Fixture</dt>");
    expect(html).not.toContain("Audit call");
    expect(html).not.toContain("Why not tested");
    expect(renderHtml(report, "", {})).toBe(html);
  });

  it("a report row with reasons validates, and an empty reason doesn't", () => {
    const report = buildReport(readRun(BENCHMARK_RESULTS));
    const [first, ...rest] = report.coverage;
    expect(reportSchema.safeParse({ ...report, coverage: [{ ...first!, reasons: ["needs a step"] }, ...rest] }).success).toBe(true);
    expect(reportSchema.safeParse({ ...report, coverage: [{ ...first!, reasons: [""] }, ...rest] }).success).toBe(false);
  });
});

describe("the folder's scrub", () => {
  it("masks the value of every URL parameter and keeps its name", () => {
    expect(maskParameterValues("https://shop.test/reset?token=abc123&lang=en#code=99")).toBe("https://shop.test/reset?token=[removed]&lang=[removed]#code=[removed]");
    expect(maskParameterValues("/next?session=s3")).toBe("/next?session=[removed]");
    expect(maskParameterValues("Is this right? Yes = no")).toBe("Is this right? Yes = no");
  });

  it("leaves our own ids and refs alone and scrubs the page's text", () => {
    const ref = "audit_20261228_abcd1234/tree_diff/audit-1-s1-after.json";
    // A judge-style id: long enough that the page-text scrub would mask it.
    const id = `f-${"0a".repeat(16)}`;
    const doc = scrubDocument({ id, ref, observed: "link to https://x.test/?token=short, password: hunter2, sam@example.net" });
    expect(doc.id).toBe(id);
    expect(doc.ref).toBe(ref);
    expect(doc.observed).not.toMatch(/short|hunter2|sam@example/);
  });
});
