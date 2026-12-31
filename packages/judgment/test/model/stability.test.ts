import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CassetteStore, createModelPort, StabilityStore } from "../../src/index.ts";
import { runRecord } from "../../src/model/recorder.ts";
import { stabilityMarkdown, stabilityTable } from "../../src/model/stability.ts";
import { fakeProvider, LIMITS, request } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-stability-"));
  dirs.push(dir);
  return dir;
};

const answer = (q1: string, q2: string) => ({ answers: [{ id: "q1", verdict: q1, reason: "r" }, { id: "q2", verdict: q2, reason: "r" }] });

describe("judge:stability", () => {
  it("compares each extra answer with the cassette's, per question, from what judge:record --repeat wrote", () => {
    const cassettes = new CassetteStore(folder());
    const stability = new StabilityStore(folder());
    const steady = { label: "steady", request: request() };
    const shaky = { label: "shaky", request: request({ input: { items: [{ role: "button", name: "Other" }] } }) };
    // The first answer of each job goes in the cassette, the next two in the stability record.
    const provider = fakeProvider([answer("meets", "meets"), answer("meets", "meets"), answer("meets", "meets"), answer("meets", "does_not_meet"), answer("meets", "cannot_tell"), answer("meets", "does_not_meet")]);
    const report = runRecord({ makePort: () => createModelPort({ mode: "record", limits: LIMITS, provider, cassettes }), jobs: [steady, shaky], repeat: 2, check: false, stability });
    expect(report.ok).toBe(true);

    const table = stabilityTable({ jobs: [steady, shaky], modelId: "claude-opus-5-5", cassettes, stabilityDir: stability.dir, minSamples: 2 });
    expect(table.complete).toBe(true);
    expect(table.rows.map(({ samples, checks, same, steadyQuestions, changes }) => ({ samples, checks, same, steadyQuestions, changes }))).toEqual([
      { samples: 2, checks: 4, same: 4, steadyQuestions: 2, changes: [] },
      { samples: 2, checks: 4, same: 3, steadyQuestions: 1, changes: ["q2: does_not_meet -> cannot_tell, does_not_meet"] },
    ]);
    const markdown = stabilityMarkdown(table, 2);
    expect(markdown).toContain("| `rule.test.demo` | 2 | 4 | 7/8 87.5% | 3/4 |");
    expect(markdown).toContain("| All | 2 | 4 | 7/8 87.5% | 3/4 |");
    expect(markdown).toContain("q2: does_not_meet -> cannot_tell, does_not_meet");
    expect(markdown).not.toContain("Not measured");
    expect(markdown).not.toContain("No verdict changed");
  });

  it("lists a request with no cassette or too few samples instead of leaving it out", () => {
    const cassettes = new CassetteStore(folder());
    const stability = new StabilityStore(folder());
    const recorded = { label: "recorded", request: request() };
    runRecord({ makePort: () => createModelPort({ mode: "record", limits: LIMITS, provider: fakeProvider([answer("meets", "meets")]), cassettes }), jobs: [recorded], repeat: 1, check: false, stability });
    const unrecorded = { label: "unrecorded", request: request({ input: { items: [] } }) };

    const table = stabilityTable({ jobs: [recorded, unrecorded], modelId: "claude-opus-5-5", cassettes, stabilityDir: stability.dir, minSamples: 5 });
    expect(table.complete).toBe(false);
    expect(table.rows.map((row) => row.problem)).toEqual(["1 of 5 samples", "no cassette"]);
    expect(stabilityMarkdown(table, 5)).toMatch(/\| All \| 2 \| 4 \| 2\/2 100\.0% \| 2\/4 \|\n\nNo verdict changed\.\n\nNot measured:\n\n- `rule\.test\.demo` [0-9a-f]{12}: 1 of 5 samples\n- `rule\.test\.demo` [0-9a-f]{12}: no cassette\n$/);
  });

  it("doesn't claim that no verdict changed when nothing was measured", () => {
    const cassettes = new CassetteStore(folder());
    const job = { label: "recorded", request: request() };
    runRecord({ makePort: () => createModelPort({ mode: "record", limits: LIMITS, provider: fakeProvider([answer("meets", "meets")]), cassettes }), jobs: [job], repeat: 0, check: false, stability: new StabilityStore(folder()) });
    const table = stabilityTable({ jobs: [job], modelId: "claude-opus-5-5", cassettes, stabilityDir: folder(), minSamples: 5 });
    const markdown = stabilityMarkdown(table, 5);
    expect(markdown).toContain("| All | 1 | 2 | 0/0 – | 0/2 |");
    expect(markdown).not.toContain("No verdict changed");
    expect(markdown).toContain("0 of 5 samples");
  });
});
