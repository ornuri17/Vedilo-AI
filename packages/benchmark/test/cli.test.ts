import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.ts";
import { RESULTS_DIR, ROOT, RULES_DIR } from "./helpers.ts";

let output = "";
let scratch: string;

beforeEach(() => {
  output = "";
  const capture = (...parts: unknown[]) => {
    output += `${parts.join(" ")}\n`;
    return true;
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => capture(String(chunk)));
  scratch = mkdtempSync(join(tmpdir(), "vedilo-cli-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

const results = (name: string) => join(RESULTS_DIR, name);

describe("npm run bench", () => {
  it("validate succeeds on the repository's rules and fixtures", () => {
    expect(main(["validate"])).toBe(0);
    expect(output).toContain("Valid: 32 rules, 58 fixtures (17 correct), 46 seeded defects");
    expect(output).toContain("Criteria list: 55 criteria, 17 settled, 7 flagged only, 1 needs a person, 30 not built yet.");
  });

  it("states-for prints the fixtures a state scores, and refuses an unknown state", () => {
    expect(main(["states-for", "small-320"])).toBe(0);
    expect(output).toBe("fx-33\n");
    output = "";
    expect(main(["states-for", "phone"])).toBe(2);
    expect(output).toContain("states-for needs one state");
  });

  it("validate fails when a rule the criteria list names is removed", () => {
    const rules = join(scratch, "rules");
    cpSync(RULES_DIR, rules, { recursive: true });
    rmSync(join(rules, "auth"), { recursive: true });
    expect(main(["validate", "--rules", rules])).toBe(1);
    expect(output).toContain("kb/criteria/wcag-2.2-a-aa.yaml: 3.3.8: lists rule.auth.paste-allowed, but no loaded rule has that id");
  });

  it("validate fails when a criterion is listed twice", () => {
    const criteria = join(scratch, "criteria");
    cpSync(join(ROOT, "kb/criteria"), criteria, { recursive: true });
    appendFileSync(
      join(criteria, "wcag-2.2-a-aa.yaml"),
      [
        '  - id: "1.1.1"',
        "    title: Non-text Content",
        "    level: A",
        "    url: https://www.w3.org/WAI/WCAG22/Understanding/non-text-content",
        "    vediloCan: settle",
        "    rules: []",
        "",
      ].join("\n"),
    );
    expect(main(["validate", "--criteria", criteria])).toBe(1);
    expect(output).toContain("Found 1 problem:");
    expect(output).toContain("kb/criteria/wcag-2.2-a-aa.yaml: 1.1.1: listed twice");
  });

  it("score refuses to run when the criteria list is invalid", () => {
    const criteria = join(scratch, "criteria");
    cpSync(join(ROOT, "kb/criteria"), criteria, { recursive: true });
    rmSync(join(criteria, "wcag-2.2-a-aa.yaml"));
    expect(main(["score", results("perfect.json"), "--criteria", criteria])).toBe(2);
    expect(output).toContain("The rules, the criteria list or the fixtures are invalid");
  });

  it("score prints the ledger, and says so when the baseline has none (benchmarks/m4)", () => {
    expect(main(["score", results("perfect.json"), "--baseline", join(ROOT, "benchmarks/m4/scorecard.json")])).toBe(0);
    expect(output).toContain("Criteria ledger (kb/criteria, WCAG 2.2 A and AA)\n  17 settled, 7 flagged only, 1 needs a person, 30 not built yet (55 criteria)\n  baseline has no ledger\n");
  });

  it("score compares the settled count with a baseline that recorded a ledger", () => {
    const baseline = join(scratch, "baseline.json");
    expect(main(["score", results("perfect.json"), "--out", baseline])).toBe(0);
    expect(JSON.parse(readFileSync(baseline, "utf8")).ledger).toEqual({ settled: 17, "flagged only": 7, "needs a person": 1, "not built yet": 30 });
    output = "";
    expect(main(["score", results("perfect.json"), "--baseline", baseline])).toBe(0);
    expect(output).toContain("  settled criteria: 17 to 17\n");
    expect(output).not.toContain("baseline has no ledger");
  });

  it("score exits 0 when every measurable target passes, and writes a scorecard", () => {
    const out = join(scratch, "scorecard.json");
    expect(main(["score", results("perfect.json"), "--out", out])).toBe(0);
    expect(output).toContain("Per criterion");
    expect(output).toMatch(/Recall of seeded defects +45\/45 100\.0% +≥ 90\.0% +PASS/);
    expect(JSON.parse(readFileSync(out, "utf8")).format).toBe("ally-ai.benchmark-scorecard/v1");
  });

  it("score exits 1 when a model-judged rule reports a finding on a fixture that seeds no defect under it, with every target passing", () => {
    const perfect = JSON.parse(readFileSync(results("perfect.json"), "utf8"));
    const fx17 = perfect.fixtures.find((fixture: { fixture: string }) => fixture.fixture === "fx-17");
    const fx01 = perfect.fixtures.find((fixture: { fixture: string }) => fixture.fixture === "fx-01");
    const extra = fx17.findings.find((finding: { rule: { id: string } }) => finding.rule.id === "rule.labels.descriptive");
    fx01.findings.push({ ...extra, id: "fx-01-extra", flowId: fx01.flows[0].flowId, element: { ...extra.element, name: "Next", semanticKey: "fx-01:button:Next" } });
    const file = join(scratch, "extra.json");
    writeFileSync(file, JSON.stringify(perfect));
    // Its own scorecard as the baseline, so the finding is a known false positive and no regression.
    const baseline = join(scratch, "baseline.json");
    expect(main(["score", file, "--out", baseline])).toBe(1);
    output = "";
    expect(main(["score", file, "--baseline", baseline])).toBe(1);
    expect(output).toMatch(/Regressions against the baseline +0 +≤ 0 +PASS/);
    expect(output).not.toContain("FAIL");
    expect(output).toContain("Model-judged rules off their seeded defects, fails the score (1)\n  run_perfect fx-01: rule.labels.descriptive finding fx-01-extra on a fixture that seeds no rule.labels.descriptive defect");
  });

  it("score exits 1 when a target fails or a regression appears", () => {
    const baseline = join(scratch, "baseline.json");
    expect(main(["score", results("perfect.json"), "--out", baseline])).toBe(0);
    expect(main(["score", results("imperfect.json"), "--baseline", baseline])).toBe(1);
    expect(output).toContain("Regressions against the baseline (5)");
    expect(main(["score", results("empty.json")])).toBe(1);
  });

  it("score exits 2 on invalid findings or a missing file", () => {
    expect(main(["score", results("invalid.json")])).toBe(2);
    expect(output).toContain("UNKNOWN_RULE_VERSION");
    expect(main(["score", join(scratch, "nope.json")])).toBe(2);
    expect(main(["score"])).toBe(2);
  });

  it("rejects an unknown command", () => {
    expect(main(["frobnicate"])).toBe(2);
  });
});
