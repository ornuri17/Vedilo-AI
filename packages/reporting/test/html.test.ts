import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RUN_STATES } from "@vedilo/shared";
import { LEDGER_HEADING, NO_MODEL_ANSWER, TEST_FAILURES_HEADING, buildReport, readRun, renderHtml, reportSchema, type Report } from "../src/index.ts";
import { coverage, expectStructure, finding, plan, approval, repoLedger, tempDir, testFailure, writeFile, writeResults } from "./helpers.ts";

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

  it("gives the reason of a not_tested entry that a clean check on a no-pass criterion left to a person (decision 0054)", () => {
    const dir = tempDir();
    const reason = "played 10.0 s; at most 2 flashes in any second";
    writeResults(dir, [{ coverage: [coverage({ wcag: "2.3.1", ruleId: "rule.motion.flash-count", outcome: "not_tested", reason, reasonCode: "needs_person" })] }]);
    const html = htmlFor(dir);
    const section = html.slice(html.indexOf('id="coverage"'), html.indexOf("</section>", html.indexOf('id="coverage"')));
    expect(section).toContain(`Not tested<br>Why not tested: ${reason}`);
    expect(section).not.toContain("Pass");
  });

  it("says a cassette miss is inconclusive for want of a recorded answer", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [finding({ verdict: "inconclusive", observed: "No recorded model answer for rule.x v1 (key abc). Record it with VEDILO_JUDGMENT_MODEL=record" })] }]);
    const html = htmlFor(dir);
    expect(html).toContain(`<dd>${NO_MODEL_ANSWER}</dd>`);
    expect(html).not.toContain("VEDILO_JUDGMENT_MODEL");
  });
});

describe("empty and error states", () => {
  it("says no failures is not a pass", () => {
    const dir = tempDir();
    writeResults(dir, [{ findings: [finding({ verdict: "inconclusive" })], coverage: [coverage()] }]);
    const report = buildReport(readRun(join(dir, "results.json")));
    expect(report.state).toBe("no_failures");
    expect(renderHtml(report)).toContain(`<p class="state">No failures found. This is not a pass: 1 checks were inconclusive and 38 criteria were not tested.</p>`);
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

describe("the criteria ledger", () => {
  /** A run in which every coverage entry passed: "No failures found", with the ledger built from the repo's list. */
  function cleanReport(): Report {
    const dir = tempDir();
    writeResults(dir, [{ coverage: [coverage(), coverage({ wcag: "4.1.2", ruleId: "rule.controls.accessible-name" })] }]);
    return buildReport(readRun(join(dir, "results.json")), { ledger: repoLedger() });
  }
  const section = (html: string) => html.slice(html.indexOf('<section aria-labelledby="ledger">'), html.indexOf('<section aria-labelledby="coverage">'));

  it("shows No failures found, then the ledger numbers, in the summary", () => {
    const report = cleanReport();
    expect(report.state).toBe("no_failures");
    expect(report.stateMessage).toMatch(/^No failures found\. This is not a pass: 0 checks were inconclusive; of the 55 criteria, 2 are settled by Vedilo, 0 need a person, 16 are not built yet and 37 were not tested in this run\.$/);
    const html = renderHtml(report);
    expect(html).toContain(`<p class="state">${report.stateMessage}</p>`);
    expect(html).toContain('<dt>Criteria ledger</dt><dd>2 of 55 settled by Vedilo, 0 flagged only, 0 need a person, 16 not built yet, 37 not tested in this run. <a href="#ledger">See the criteria ledger</a>.</dd>');
    expect(html).toContain("<dt>Criteria tested</dt><dd>2 of 55 tested, 37 not tested in this run</dd>");
  });

  it("is a section after the test failures: heading, summary line, then a captioned table in a labelled, focusable region", () => {
    const html = renderHtml(cleanReport());
    const headings = [...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(headings).toEqual(["Summary", "Findings", "Inconclusive results", TEST_FAILURES_HEADING, LEDGER_HEADING, "Coverage", "Run details"]);
    const ledger = section(html);
    expect(ledger).toMatch(/^<section aria-labelledby="ledger"><h2 id="ledger">Criteria ledger<\/h2>\n<p>2 of 55 settled by Vedilo, 0 flagged only, 0 need a person, 16 not built yet, 37 not tested in this run\.<\/p>/);
    expect(ledger).toContain('<div class="scroll" role="region" aria-label="Criteria ledger table" tabindex="0"><table class="ledger"><caption>Every WCAG 2.2 level A and AA criterion (55) and its status in this run</caption>');
    expect(ledger).toContain('<thead><tr><th scope="col">Criterion</th><th scope="col">Name</th><th scope="col">Level</th><th scope="col">Status</th><th scope="col">Tested in</th><th scope="col">Reason</th></tr></thead>');
    expect(ledger.match(/<tr><th scope="row">/g)).toHaveLength(55);
    expectStructure(html);
  });

  it("gives every status in words, never pass, and a clean criterion reads nothing found in what was tested", () => {
    const ledger = section(renderHtml(cleanReport()));
    const statuses = [...ledger.matchAll(/<tr><th scope="row">[^<]+<\/th><td>[^<]*<\/td><td>[^<]*<\/td><td>([^<]+)<\/td>/g)].map((m) => m[1]);
    expect(statuses).toHaveLength(55);
    expect(new Set(statuses)).toEqual(new Set(["Settled", "Not built yet", "Not tested in this run"]));
    // No row says pass, in its status or its reason; the only "pass" in the section is the note's "never a pass".
    expect(ledger.slice(ledger.indexOf("<tbody>"))).not.toMatch(/\bpass/i);
    expect(ledger.match(/\bpass/gi)).toEqual(["pass"]);
    expect(ledger).toContain("it is never a pass");
    expect(ledger).toContain('<tr><th scope="row">1.3.1</th><td>Info and Relationships</td><td>A</td><td>Settled</td><td>Tested in a window size not recorded</td><td>Nothing found in what was tested; a person checks the rest.</td></tr>');
    // A criterion with no rule, or that a person decides, never reads as settled.
    expect(ledger).toMatch(/<tr><th scope="row">1\.4\.1<\/th><td>Use of Color<\/td><td>A<\/td><td>Not built yet<\/td><td>Not tested<\/td><td>No rule tests this criterion yet; a person checks it\.<\/td><\/tr>/);
    // A flagged-only criterion whose rule didn't run says so, with what to look at (1.2.2 since issue #179, 2.2.1 since #180,
    // 3.3.4 since #181, the last of feature L's criteria that needed a person with no rule).
    expect(ledger).toMatch(/<tr><th scope="row">3\.3\.4<\/th><td>Error Prevention \(Legal, Financial, Data\)<\/td><td>AA<\/td><td>Not tested in this run<\/td><td>Not tested<\/td><td>Not tested in this run: no rule for it ran\.<br>What to look at: Steps that pay/);
    expect(ledger).toMatch(/<tr><th scope="row">2\.2\.1<\/th><td>Timing Adjustable<\/td><td>A<\/td><td>Not tested in this run<\/td><td>Not tested<\/td><td>Not tested in this run: no rule for it ran\.<br>What to look at: Timers/);
    expect(ledger).toMatch(/<tr><th scope="row">1\.2\.2<\/th><td>Captions \(Prerecorded\)<\/td><td>A<\/td><td>Not tested in this run<\/td><td>Not tested<\/td><td>Not tested in this run: no rule for it ran\.<br>What to look at: Each prerecorded video with sound/);
    expect(ledger).toMatch(/<tr><th scope="row">2\.4\.3<\/th><td>Focus Order<\/td><td>A<\/td><td>Not tested in this run<\/td><td>Not tested<\/td><td>Not tested in this run: no rule for it ran\.<\/td><\/tr>/);
  });

  it("says a capped criterion's strongest verdict is suspected", () => {
    const dir = tempDir();
    writeResults(dir, [{ coverage: [coverage({ wcag: "1.3.2", ruleId: "rule.reading.meaningful-sequence" })] }]);
    const html = renderHtml(buildReport(readRun(join(dir, "results.json")), { ledger: repoLedger() }));
    expect(html).toContain('<tr><th scope="row">1.3.2</th><td>Meaningful Sequence</td><td>A</td><td>Settled</td><td>Tested in a window size not recorded</td><td>Nothing found in what was tested; a person checks the rest.<br>Strongest verdict: suspected</td></tr>');
  });

  it("says 3.2.1 and 3.2.2, capped at suspected, are settled with suspected as their strongest verdict (#203)", () => {
    const dir = tempDir();
    writeResults(dir, [{ coverage: [coverage({ wcag: "3.2.1", ruleId: "rule.context.on-focus", scenario: "keyboard-traversal" }), coverage({ wcag: "3.2.2", ruleId: "rule.context.on-input", scenario: "fill-form" })] }]);
    const html = renderHtml(buildReport(readRun(join(dir, "results.json")), { ledger: repoLedger() }));
    for (const [id, title] of [["3.2.1", "On Focus"], ["3.2.2", "On Input"]]) {
      expect(html).toContain(`<tr><th scope="row">${id}</th><td>${title}</td><td>A</td><td>Settled</td><td>Tested in a window size not recorded</td><td>Nothing found in what was tested; a person checks the rest.<br>Strongest verdict: suspected</td></tr>`);
    }
  });

  it("leaves the section out of a report built without the list, and an old report file without a ledger still reads and renders", () => {
    const dir = tempDir();
    writeResults(dir, [{ coverage: [coverage()] }]);
    const old = buildReport(readRun(join(dir, "results.json")));
    expect(old).not.toHaveProperty("ledger");
    expect(old.stateMessage).toBe("No failures found. This is not a pass: 0 checks were inconclusive and 38 criteria were not tested.");
    const reread = reportSchema.parse(JSON.parse(JSON.stringify(old)));
    const html = renderHtml(reread);
    expect(html).not.toContain(LEDGER_HEADING);
    expect(html).not.toContain('role="region"');
  });

  it("refuses a ledger whose counts don't match its rows", () => {
    const report = cleanReport();
    const broken = { ...report, ledger: { ...report.ledger!, counts: { ...report.ledger!.counts, settled: 55 } } };
    expect(reportSchema.safeParse(broken).success).toBe(false);
  });

  it("shows where each tested criterion was tested: desktop only, small-320, mixed, and a legacy entry by the run's window", () => {
    const dir = tempDir();
    writeResults(dir, [
      {
        coverage: [
          coverage({ state: "desktop-1280" }),
          coverage({ state: "desktop-1440" }),
          coverage({ wcag: "4.1.2", ruleId: "rule.controls.accessible-name", state: "desktop-1280" }),
          coverage({ wcag: "4.1.2", ruleId: "rule.controls.accessible-name", state: "small-320" }),
          coverage({ wcag: "1.3.2", ruleId: "rule.reading.meaningful-sequence" }),
        ],
      },
    ]);
    writeFile(dir, "run-meta.json", { format: "ally-ai.run-meta/v1", environment: { browser: "chromium 1", userAgent: "ua", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] } });
    const report = buildReport(readRun(join(dir, "results.json")), { ledger: repoLedger() });
    const rowOf = (id: string) => report.ledger!.rows.find((row) => row.id === id)!;
    expect(rowOf("1.3.1").testedIn).toEqual({ states: ["desktop-1280", "desktop-1440"], text: "tested on desktop only" });
    expect(rowOf("4.1.2").testedIn).toEqual({ states: ["desktop-1280", "small-320"], text: "tested in desktop-1280 and small-320" });
    expect(rowOf("1.3.2").testedIn).toEqual({ states: ["desktop-1280"], text: "tested on desktop only" });
    expect(rowOf("2.4.3").testedIn).toBeUndefined();
    const ledger = section(renderHtml(reportSchema.parse(JSON.parse(JSON.stringify(report)))));
    expect(ledger).toContain('<td>Settled</td><td>Tested on desktop only</td><td>Nothing found in what was tested; a person checks the rest.</td>');
    expect(ledger).toMatch(/<tr><th scope="row">4\.1\.2<\/th><td>Name, Role, Value<\/td><td>A<\/td><td>Settled<\/td><td>Tested in desktop-1280 and small-320<\/td>/);
    expect(ledger).toMatch(/<tr><th scope="row">2\.4\.3<\/th><td>Focus Order<\/td><td>A<\/td><td>Not tested in this run<\/td><td>Not tested<\/td>/);
    expect(ledger).toContain("tested on desktop only means no small screen, zoom or text spacing was tried");
  });

  it("still reads and renders an old report whose ledger rows have no Tested in: a tested criterion reads Not recorded, never Not tested", () => {
    const report = cleanReport();
    const old = { ...report, ledger: { ...report.ledger!, rows: report.ledger!.rows.map(({ testedIn: _, ...row }) => row) } };
    const ledger = section(renderHtml(reportSchema.parse(JSON.parse(JSON.stringify(old)))));
    expect(ledger).toContain('<tr><th scope="row">1.3.1</th><td>Info and Relationships</td><td>A</td><td>Settled</td><td>Not recorded</td>');
    expect(ledger).toMatch(/<tr><th scope="row">1\.4\.1<\/th><td>Use of Color<\/td><td>A<\/td><td>Not built yet<\/td><td>Not tested<\/td>/);
  });

  it("escapes a reason the run supplied", () => {
    const dir = tempDir();
    writeResults(dir, [{ coverage: [coverage({ outcome: "not_tested", reason: "<img src=x onerror=alert(1)>" })] }]);
    const html = renderHtml(buildReport(readRun(join(dir, "results.json")), { ledger: repoLedger() }));
    expect(section(html)).toContain("Not tested in this run: &lt;img src=x onerror=alert(1)&gt;.");
    expect(section(html)).not.toContain("<img");
  });
});

describe("the run state", () => {
  const environment = { browser: "chromium 1", userAgent: "ua", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
  const runWith = (env: object) => {
    const dir = tempDir();
    writeResults(dir, [{ coverage: [coverage()] }]);
    writeFile(dir, "run-meta.json", { format: "ally-ai.run-meta/v1", environment: env });
    return buildReport(readRun(join(dir, "results.json")));
  };

  it("shows the state under Environment, in words", () => {
    const report = runWith({ ...environment, state: RUN_STATES["zoom-200"] });
    expect(report.warnings).toEqual([]);
    const html = renderHtml(reportSchema.parse(JSON.parse(JSON.stringify(report))));
    expect(html).toContain("<dt>State</dt><dd>zoom-200: 1280 by 800 pixels at 200% zoom</dd>");
  });

  it("leaves State out of a run that set none, and an old report file without one still reads and renders", () => {
    const old = runWith(environment);
    expect(old.run.environment).toEqual({ status: "recorded", value: environment });
    const html = renderHtml(reportSchema.parse(JSON.parse(JSON.stringify(old))));
    expect(html).toContain("<dt>Feature flags</dt>");
    expect(html).not.toContain("<dt>State</dt>");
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
    const stdout = execFileSync("npx", ["tsx", join(ROOT, "packages", "reporting", "src", "cli.ts"), join(dir, "results.json")], { cwd: ROOT, stdio: "pipe" }).toString();
    expect(existsSync(join(dir, "report.html"))).toBe(true);
    const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as Report;
    expect(readFileSync(join(dir, "report.html"), "utf8")).toBe(renderHtml(report));
    // The ledger comes from the repo's own criteria list and rules.
    expect(report.ledger).toEqual(buildReport(readRun(join(dir, "results.json")), { ledger: repoLedger() }).ledger);
    expect(report.ledger?.total).toBe(55);
    expect(stdout).toMatch(/^criteria ledger: \d+ of 55 settled by Vedilo, /m);
  }, 30_000);

  it("keeps evidence links valid when --out is in another folder", () => {
    const dir = richRun();
    const out = join(dir, "out", "report.json");
    writeFile(dir, "out/.keep", "");
    execFileSync("npx", ["tsx", join(ROOT, "packages", "reporting", "src", "cli.ts"), join(dir, "results.json"), "--out", out], { cwd: ROOT, stdio: "pipe" });
    expect(readFileSync(join(dir, "out", "report.html"), "utf8")).toContain('href="../evidence/fx-01/');
  }, 30_000);
});
