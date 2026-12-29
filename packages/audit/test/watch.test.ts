// `ally-ai watch <runs-folder>` without a browser, on runs of report folders written for these
// tests: exit codes 0, 1 and 2, the one-line quiet output, the first run with no baseline, flaky
// findings that never fail, the --last window, and an older bad or empty run shown as a gap. Real
// report folders of a fixture page are in watch.browser.test.ts; the text itself in watch-text.test.ts.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { STANDING_LINE } from "@ally-ai/reporting";
import type { Finding } from "@ally-ai/shared";
import { folder, labelFinding } from "./report-folder.ts";
import { EXIT, main, NO_BASELINE, watch, type Output } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "ally-watch-unit-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const NAME = "main/form/textbox[full name]";
const EMAIL = "main/form/textbox[email]";

let roots = 0;
/** A runs folder with one run per entry: the findings of its one report folder, or a way to spoil it. */
function runsFolder(nights: (Finding[] | "blocked" | "empty" | "invalid" | "not json" | "lone report")[]): string {
  const root = join(temp, `runs-${++roots}`);
  nights.forEach((night, index) => {
    const run = join(root, `run-${index + 1}`);
    mkdirSync(run, { recursive: true });
    if (night === "empty") return;
    if (night === "lone report") {
      // The report folder itself instead of the ally-ai-report folder that holds it.
      rmSync(run, { recursive: true });
      folder(root, `run-${index + 1}`, []);
      return;
    }
    const dir = folder(run, "sign-up", Array.isArray(night) ? night : [], { blocked: night === "blocked" });
    if (night === "invalid") writeFileSync(join(dir, "report.json"), JSON.stringify({ format: "ally-ai.report/v1" }));
    if (night === "not json") writeFileSync(join(dir, "report.json"), "{");
  });
  return root;
}

function captured(): Output & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
}

const label = (treePath: string) => `textbox\` \`x\` at \`${treePath}\``;

describe("exit codes", () => {
  it("exits 1 for a new confirmed finding when there is a baseline, and lists it as new", () => {
    const output = captured();
    expect(watch(runsFolder([[labelFinding(NAME)], [labelFinding(NAME), labelFinding(EMAIL)]]), output)).toBe(EXIT.confirmed);
    expect(output.stderr).toEqual([]);
    expect(output.stdout[0]).toBe("### Ally AI watch: 1 new confirmed finding in `run-2`");
    expect(output.stdout).toContain("Since `run-1`, over the last 2 runs.");
    expect(output.stdout).toContain("New 1, fixed 0, still open 1, flaky 0, not checked 0.");
    const at = output.stdout.indexOf("**New (1)**");
    expect(at).toBeGreaterThan(0);
    expect(output.stdout[at + 2]).toContain(label(EMAIL));
    expect(output.stdout[at + 2]).toMatch(/^- \*\*confirmed\*\* `rule\.forms\.label-present` v1, WCAG `1\.3\.1`, /);
    expect(output.stdout.at(-1)).toBe(STANDING_LINE);
  });

  it("exits 1 for suspected that became confirmed", () => {
    const output = captured();
    expect(watch(runsFolder([[labelFinding(NAME, "suspected_failure")], [labelFinding(NAME)]]), output)).toBe(EXIT.confirmed);
    expect(output.stdout.find((line) => line.includes(label(NAME)))).toMatch(/^- \*\*confirmed\*\* \(was suspected\) /);
  });

  it("exits 0 when something is fixed and nothing new is confirmed, and lists the fix", () => {
    const output = captured();
    expect(watch(runsFolder([[labelFinding(NAME), labelFinding(EMAIL)], [labelFinding(EMAIL)]]), output)).toBe(EXIT.noConfirmed);
    expect(output.stdout[0]).toBe("### Ally AI watch: no new confirmed finding in `run-2`");
    const at = output.stdout.indexOf("**Fixed (1)**");
    expect(output.stdout[at + 2]).toContain(label(NAME));
    expect(output.stdout).not.toContain("**New (1)**");
  });

  it("exits 0 for a finding that flickers: flaky never counts", () => {
    const output = captured();
    const code = watch(runsFolder([[], [labelFinding(EMAIL)], [], [labelFinding(EMAIL)]]), output);
    expect(code).toBe(EXIT.noConfirmed);
    // Present tonight, but flaky: not new, so the night isn't quiet only because nothing was fixed or new.
    expect(output.stdout).toEqual(["Nothing new or fixed since `run-3`: 0 still open, 1 flaky, 0 not checked."]);
  });

  it("exits 0 on the first run, with no baseline, whatever it finds", () => {
    const output = captured();
    expect(watch(runsFolder([[labelFinding(NAME)]]), output)).toBe(EXIT.noConfirmed);
    expect(output.stdout).toContain(`${NO_BASELINE}.`);
    expect(output.stdout).toContain("**New (1)**");
  });

  it("says there is no baseline on a first run that found nothing, instead of the quiet line", () => {
    const output = captured();
    expect(watch(runsFolder([[]]), output)).toBe(EXIT.noConfirmed);
    expect(output.stdout[0]).toBe("### Ally AI watch: no new confirmed finding in `run-1`");
    expect(output.stdout).toContain(`${NO_BASELINE}.`);
    expect(output.stdout.join("\n")).not.toContain("Nothing new or fixed");
  });

  it("exits 2 for a missing folder, a file, a folder with no run, and a latest run that is bad, empty or one report folder", () => {
    const file = join(temp, "a-file");
    writeFileSync(file, "x");
    const noRun = join(temp, "no-run");
    mkdirSync(noRun);
    writeFileSync(join(noRun, "summary.md"), "a file, not a run");
    const cases: [string, RegExp][] = [
      [join(temp, "missing"), /missing doesn't exist/],
      [file, /isn't a folder/],
      [noRun, /holds no run/],
      [runsFolder([[], "invalid"]), /the latest run run-2 can't be read: .*isn't a valid ally-ai report/],
      [runsFolder([[], "not json"]), /the latest run run-2 can't be read: .*isn't valid JSON/],
      [runsFolder([[], "empty"]), /the latest run run-2 holds no report/],
      [runsFolder([[], "lone report"]), /the latest run run-2 can't be read: .*is one report folder, not a run/],
    ];
    for (const [path, reason] of cases) {
      const output = captured();
      expect(watch(path, output), path).toBe(EXIT.invalid);
      expect(output.stdout, path).toEqual([]);
      expect(output.stderr, path).toHaveLength(1);
      expect(output.stderr[0], path).toMatch(reason);
    }
  });
});

describe("the quiet night", () => {
  it("is exactly one line when nothing is new or fixed", () => {
    const output = captured();
    expect(watch(runsFolder([[labelFinding(NAME)], [labelFinding(NAME)]]), output)).toBe(EXIT.noConfirmed);
    expect(output.stdout).toEqual(["Nothing new or fixed since `run-1`: 1 still open, 0 flaky, 0 not checked."]);
    expect(output.stderr).toEqual([]);
  });

  it("counts a finding the latest run couldn't check as not checked, never fixed", () => {
    const output = captured();
    expect(watch(runsFolder([[labelFinding(NAME)], "blocked"]), output)).toBe(EXIT.noConfirmed);
    expect(output.stdout).toEqual(["Nothing new or fixed since `run-1`: 0 still open, 0 flaky, 1 not checked."]);
  });
});

describe("an older bad run", () => {
  it("is a gap named with its reason, and the nights after it still count", () => {
    const output = captured();
    const code = watch(runsFolder([[labelFinding(NAME)], "invalid", "empty", [labelFinding(NAME), labelFinding(EMAIL)]]), output);
    expect(code).toBe(EXIT.confirmed);
    expect(output.stdout).toContain("Since `run-1`, over the last 4 runs.");
    const at = output.stdout.indexOf("**Runs that couldn't be read, so not counted (2)**");
    expect(at).toBeGreaterThan(0);
    expect(output.stdout[at + 2]).toMatch(/^- `run-2`: `.*report\.json isn't a valid ally-ai report: .*`$/);
    expect(output.stdout[at + 3]).toBe("- `run-3`: `the run holds no report`");
    expect(output.stderr).toHaveLength(2);
    expect(output.stderr[0]).toMatch(/^warning: the run run-2 is not counted: .*isn't a valid ally-ai report/);
    expect(output.stderr[1]).toBe("warning: the run run-3 is not counted: the run holds no report");
    // The trend shows the gap runs as gaps, never as 0.
    expect(output.stdout).toContain("| `1.3.1` | 1 | – | – | 2 |");
  });

  it("is named on stderr when the night is otherwise quiet, and the quiet line measures from the last run read", () => {
    const output = captured();
    expect(watch(runsFolder([[labelFinding(NAME)], "not json", [labelFinding(NAME)]]), output)).toBe(EXIT.noConfirmed);
    expect(output.stdout).toEqual(["Nothing new or fixed since `run-1`: 1 still open, 0 flaky, 0 not checked."]);
    expect(output.stderr).toHaveLength(1);
    expect(output.stderr[0]).toMatch(/^warning: the run run-2 is not counted: .*isn't valid JSON/);
  });

  it("outside the --last window isn't read at all", () => {
    const runs = runsFolder(["invalid", [labelFinding(NAME)], [labelFinding(NAME)]]);
    const output = captured();
    expect(watch(runs, output, { last: 2 })).toBe(EXIT.noConfirmed);
    expect(output.stderr).toEqual([]);
    expect(output.stdout).toEqual(["Nothing new or fixed since `run-2`: 1 still open, 0 flaky, 0 not checked."]);
  });
});

describe("the runs folder", () => {
  it("orders runs by name with numeric collation and reads only the last 7 by default", () => {
    // Ten runs: the email field appears in run-10, which sorts after run-9, not after run-1.
    const nights: Finding[][] = Array.from({ length: 10 }, (_night, index) => (index === 9 ? [labelFinding(NAME), labelFinding(EMAIL)] : [labelFinding(NAME)]));
    const output = captured();
    expect(watch(runsFolder(nights), output)).toBe(EXIT.confirmed);
    expect(output.stdout[0]).toBe("### Ally AI watch: 1 new confirmed finding in `run-10`");
    expect(output.stdout).toContain("Since `run-9`, over the last 7 runs.");
    expect(output.stdout).toContain("| Criterion | `run-4` | `run-5` | `run-6` | `run-7` | `run-8` | `run-9` | `run-10` |");
  });

  it("ignores files beside the runs", () => {
    const runs = runsFolder([[labelFinding(NAME)], [labelFinding(NAME)]]);
    writeFileSync(join(runs, "zz-summary.md"), "last night's text");
    const output = captured();
    expect(watch(runs, output)).toBe(EXIT.noConfirmed);
    expect(output.stdout).toEqual(["Nothing new or fixed since `run-1`: 1 still open, 0 flaky, 0 not checked."]);
  });

  it("reads --last and a relative folder through main", () => {
    const runs = runsFolder([[], [labelFinding(NAME)], [labelFinding(NAME)]]);
    const output = captured();
    // With the last 1 run there is no baseline: the finding is new and nothing fails.
    expect(main(["watch", runs.slice(temp.length + 1), "--last", "1"], output, temp)).toBe(EXIT.noConfirmed);
    expect(output.stdout).toContain(`${NO_BASELINE}.`);
    const all = captured();
    expect(main(["watch", runs], all, temp)).toBe(EXIT.noConfirmed);
    expect(all.stdout).toEqual(["Nothing new or fixed since `run-2`: 1 still open, 0 flaky, 0 not checked."]);
  });
});
