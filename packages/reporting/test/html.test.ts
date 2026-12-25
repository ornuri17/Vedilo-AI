import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NO_MODEL_ANSWER, TEST_FAILURES_HEADING, buildReport, readRun, renderHtml, type Report } from "../src/index.ts";
import { coverage, finding, plan, approval, tempDir, testFailure, writeFile, writeResults } from "./helpers.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export function htmlFor(dir: string): string {
  return renderHtml(buildReport(readRun(join(dir, "results.json"))));
}

/** A run with every section filled: findings of two severities, an inconclusive result, a test failure, a screenshot. */
function richRun() {
  const dir = tempDir();
  writeResults(dir, [
    {
      fixture: "fx-01",
      findings: [
        finding({ id: "a", severity: "minor", wcag: ["2.4.11"], evidence: [{ kind: "screenshot", ref: "run-1/screenshot/initial-state-s1.png" }, { kind: "tree_diff", ref: "run-1/tree_diff/gone.json" }] }),
        finding({ id: "b", severity: "critical", wcag: ["2.4.3"], suggestedFix: "Add a label" }),
        finding({ id: "c", verdict: "inconclusive", observed: "the name comes from aria-label; visible text not checked" }),
      ],
      testFailures: [testFailure()],
      coverage: [coverage({ findingIds: ["a", "b"], outcome: "confirmed_failure" }), coverage({ wcag: "2.4.3", ruleId: "rule.focus.order", outcome: "not_tested" })],
    },
  ]);
  writeFile(dir, "evidence/fx-01/run-1/screenshot/initial-state-s1.png", "png");
  writeFile(dir, "plans/fx-01.json", { plan: plan(), approval: approval() });
  writeFile(dir, "run-meta.json", {
    format: "ally-ai.run-meta/v1",
    durationMs: 12000,
    cost: { usd: 0.5, modelCalls: 3 },
    environment: { browser: "chromium 1", userAgent: "ua", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] },
  });
  return dir;
}

const headingLevels = (html: string) => [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
const tables = (html: string) => [...html.matchAll(/<table>[\s\S]*?<\/table>/g)].map((m) => m[0]);

function expectStructure(html: string) {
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

describe("structure", () => {
  it("is one document with one h1, ordered headings, captions, th scopes and alt text", () => {
    expectStructure(htmlFor(richRun()));
  });

  it("holds for the full benchmark run too", () => {
    const html = renderHtml(buildReport(readRun(join(ROOT, "benchmarks", "m3", "results-1280x800.json"))));
    expectStructure(html);
    expect(html.match(/<article/g)!.length).toBeGreaterThan(10);
  });

  it("orders the sections: summary, findings, inconclusive, test failures, coverage, run details", () => {
    const html = htmlFor(richRun());
    const headings = [...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(headings).toEqual(["Summary", "Findings", "Inconclusive results", TEST_FAILURES_HEADING, "Coverage", "Run details"]);
  });

  it("lists the most severe finding first", () => {
    const html = htmlFor(richRun());
    expect(html.indexOf("Critical")).toBeLessThan(html.indexOf("Minor"));
  });
});

describe("a finding", () => {
  const html = htmlFor(richRun());

  it("shows every field of the report, with verdict and severity as words", () => {
    for (const label of ["Verdict", "Severity", "Evidence strength", "Confidence the rule applies", "WCAG criteria", "Rule", "Fixture", "Flow and step", "Element", "Expected", "Observed", "Suggested fix", "Assumptions", "Limitations", "Evidence"]) {
      expect(html).toContain(`<dt>${label}</dt>`);
    }
    expect(html).toContain("Confirmed failure");
    expect(html).toContain("2.4.11");
    expect(html).toContain("main/form/textbox[full name]");
  });

  it("builds screenshot alt text from the finding and links the file by relative path", () => {
    expect(html).toContain('<img src="evidence/fx-01/run-1/screenshot/initial-state-s1.png" alt="Screenshot for confirmed failure of ');
    expect(html).toContain('<a href="evidence/fx-01/run-1/screenshot/initial-state-s1.png">Screenshot file run-1/screenshot/initial-state-s1.png</a>');
  });

  it("names missing evidence and never links it", () => {
    expect(html).toContain("Evidence file not found: run-1/tree_diff/gone.json");
    expect(html).not.toContain('href="evidence/fx-01/run-1/tree_diff/gone.json"');
  });

  it("gives a suggested fix only to a finding that has one", () => {
    expect(html.match(/<dt>Suggested fix<\/dt>/g)).toHaveLength(1);
  });

  it("links a coverage row to its findings", () => {
    expect(html).toMatch(/<a href="#finding-1-title">Finding 1<\/a>/);
    expect(html).toContain('id="finding-1-title"');
  });

  it("escapes what the page under test supplied", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [finding({ element: { role: "button", name: '<img src=x onerror="alert(1)">', semanticKey: "k", treePath: "main/button[x]" }, observed: "<script>alert(1)</script>" })] }]);
    const out = htmlFor(dir);
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;script&gt;");
    expectStructure(out);
  });

  it("links evidence relative to the run folder when the html sits elsewhere", () => {
    const report = buildReport(readRun(join(richRun(), "results.json")));
    expect(renderHtml(report, "..")).toContain('href="../evidence/fx-01/run-1/screenshot/initial-state-s1.png"');
  });
});

describe("test failures and inconclusive results", () => {
  it("puts a test failure under its own heading, apart from the findings", () => {
    const html = htmlFor(richRun());
    const section = html.slice(html.indexOf('id="test-failures"'), html.indexOf('id="coverage"'));
    expect(section).toContain("Captcha");
    expect(section).toContain("visible text asks for a CAPTCHA");
    expect(html.slice(html.indexOf('id="findings"'), html.indexOf('id="inconclusive"'))).not.toContain("Captcha");
  });

  it("gives the reason an inconclusive result has", () => {
    const html = htmlFor(richRun());
    expect(html).toContain("<dt>Why it is inconclusive</dt><dd>the name comes from aria-label; visible text not checked</dd>");
  });

  it("says a cassette miss is inconclusive for want of a recorded answer", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [finding({ verdict: "inconclusive", observed: "No recorded model answer for rule.x v1 (key abc). Record it with ALLY_JUDGMENT_MODEL=record" })] }]);
    const html = htmlFor(dir);
    expect(html).toContain(`<dd>${NO_MODEL_ANSWER}</dd>`);
    expect(html).not.toContain("ALLY_JUDGMENT_MODEL");
  });
});

describe("empty and error states", () => {
  it("says no failures is not a pass", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [finding({ verdict: "inconclusive" })], coverage: [coverage()] }]);
    const report = buildReport(readRun(join(dir, "results.json")));
    expect(report.state).toBe("no_failures");
    expect(renderHtml(report)).toContain(`<p class="state">No failures found. This is not a pass: 1 checks were inconclusive and 15 criteria were not tested.</p>`);
    expect(renderHtml(report)).toContain("No confirmed or suspected failures.");
  });

  it("says nothing ran and points to the test failures", () => {
    const dir = tempDir();
    writeResults(dir, [{ flows: [], testFailures: [testFailure({ reason: "target_not_found", detail: "the page never loaded" })] }]);
    const html = htmlFor(dir);
    expect(html).toContain('<p class="state">This run produced no results. See test failures below.</p>');
    expect(html).toContain("the page never loaded");
    expectStructure(html);
  });

  it("is valid for an empty run", () => {
    const dir = tempDir();
    writeResults(dir, []);
    const html = htmlFor(dir);
    expectStructure(html);
    expect(html).toContain("No test failures.");
    expect(html).toContain("No flows ran.");
  });

  it("states what wasn't recorded", () => {
    const html = htmlFor((() => { const dir = tempDir(); writeResults(dir, [{}]); return dir; })());
    expect(html).toContain("<dt>Cost</dt><dd>Not recorded</dd>");
    expect(html).toContain("<dt>Duration</dt><dd>Not recorded</dd>");
  });

  it("tells the reader about input left out", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [{ bogus: true }] }]);
    const html = htmlFor(dir);
    expect(html).toContain('<a href="#warnings">the warnings under run details</a>');
    expect(html).toContain("findings[0] left out");
  });
});

describe("the evidence note and determinism", () => {
  it("tells the reader to open the file with the evidence folder beside it", () => {
    expect(htmlFor(richRun())).toContain("open this file with the evidence folder beside it");
  });

  it("gives the same bytes for the same report", () => {
    const dir = richRun();
    expect(htmlFor(dir)).toBe(htmlFor(dir));
  });
});

describe("npm run report", () => {
  it("writes report.html beside report.json", () => {
    const dir = richRun();
    execFileSync("npx", ["tsx", join(ROOT, "packages", "reporting", "src", "cli.ts"), join(dir, "results.json")], { cwd: ROOT, stdio: "pipe" });
    expect(existsSync(join(dir, "report.html"))).toBe(true);
    const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as Report;
    expect(readFileSync(join(dir, "report.html"), "utf8")).toBe(renderHtml(report));
  }, 30_000);

  it("keeps evidence links valid when --out is in another folder", () => {
    const dir = richRun();
    const out = join(dir, "out", "report.json");
    writeFile(dir, "out/.keep", "");
    execFileSync("npx", ["tsx", join(ROOT, "packages", "reporting", "src", "cli.ts"), join(dir, "results.json"), "--out", out], { cwd: ROOT, stdio: "pipe" });
    expect(readFileSync(join(dir, "out", "report.html"), "utf8")).toContain('href="../evidence/fx-01/');
  }, 30_000);
});
