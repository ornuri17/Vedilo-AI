import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { askStep, CassetteStore, createModelPort, judge, MODEL_CONFIDENCE, type Check, type ModelItem, type ModelPort, type ModelStep } from "../../src/index.ts";
import { fakeObservation, fakeSnapshot, rules, severity } from "../fakes.ts";
import { fakeProvider, LIMITS } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const store = () => {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-check-"));
  dirs.push(dir);
  return new CassetteStore(dir);
};

const snapshot = fakeSnapshot([
  { key: "name", role: "textbox", name: "Full name" },
  { key: "mail", role: "textbox", name: "Work email" },
]);
const observation = fakeObservation({ scenario: "empty-submit", after: snapshot });
const STEP: ModelStep = { promptVersion: "test-1", instructions: "Judge each item.", strength: "browser_interaction" };
const item = (id: string, key: string, text: string): ModelItem => ({ id, question: "Does the text say how to fix it?", data: { errorText: [text] }, element: { key }, observed: `${key} shows ${text}` });
const ITEMS = [item("field-1", "name", "Invalid input"), item("field-2", "mail", "Enter an email address like name@example.com")];

const check = (items: ModelItem[] = ITEMS): Check => ({
  ruleId: "rule.forms.error-suggestion",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  usesModel: true,
  run(observations, rule, context) {
    return askStep(this, rule, context!.model(), STEP, observations[0]!, items);
  },
});
const rule = rules.get("rule.forms.error-suggestion", 1)!;
const answers = (...entries: [string, string][]) => ({ answers: entries.map(([id, verdict]) => ({ id, verdict, reason: `reason for ${id}` })) });
const recording = (provider: ReturnType<typeof fakeProvider>, cassettes = store()): ModelPort => createModelPort({ mode: "record", limits: LIMITS, provider, cassettes });
const verdictsOf = (port: ModelPort, items?: ModelItem[]) => check(items).run([observation], rule, { model: () => port }).map((result) => result.verdict);

describe("askStep", () => {
  it("maps the model's words in code: meets is a pass, does_not_meet is suspected, cannot_tell is inconclusive", () => {
    const port = recording(fakeProvider([answers(["field-1", "does_not_meet"], ["field-2", "meets"])]));
    expect(verdictsOf(port)).toEqual(["suspected_failure", "pass"]);
    expect(verdictsOf(recording(fakeProvider([answers(["field-1", "cannot_tell"], ["field-2", "meets"])])))).toEqual(["inconclusive", "pass"]);
  });

  it("can never produce confirmed: a confirmed word is an invalid answer, so inconclusive", () => {
    const provider = fakeProvider([answers(["field-1", "confirmed_failure"], ["field-2", "fail"])]);
    const port = recording(provider);
    expect(verdictsOf(port)).toEqual(["inconclusive", "inconclusive"]);
    expect(port.ledger().failures).toBe(1);
  });

  it("makes one port call for all items of a step, and none for no items", () => {
    const provider = fakeProvider([answers(["field-1", "meets"], ["field-2", "meets"])]);
    const port = recording(provider);
    expect(verdictsOf(port)).toHaveLength(2);
    expect(provider.prompts).toHaveLength(1);
    expect(port.ledger().calls).toBe(1);
    const idle = fakeProvider();
    expect(verdictsOf(recording(idle), [])).toEqual([]);
    expect(idle.prompts).toHaveLength(0);
  });

  it("sets confidence in code and puts the model id, prompt version and cassette key in assumptions", () => {
    const cassettes = store();
    const results = check().run([observation], rule, { model: () => recording(fakeProvider([answers(["field-1", "does_not_meet"], ["field-2", "meets"])]), cassettes) });
    const files = readdirSync(join(cassettes.dir, "rule.forms.error-suggestion"));
    expect(files).toHaveLength(1);
    const key = files[0]!.replace(".json", "");
    for (const entry of results) {
      expect(entry.confidence).toBe(MODEL_CONFIDENCE);
      expect(entry.strength).toBe("browser_interaction");
      expect(entry.assumptions).toEqual(["model claude-opus-5-5", "prompt test-1", `cassette ${key}`]);
    }
  });

  it("replays from the cassette without a provider, and says what the model said", () => {
    const cassettes = store();
    verdictsOf(recording(fakeProvider([answers(["field-1", "does_not_meet"], ["field-2", "meets"])]), cassettes));
    const replay = createModelPort({ mode: "replay", limits: LIMITS, cassettes });
    const results = check().run([observation], rule, { model: () => replay });
    expect(results.map((result) => result.verdict)).toEqual(["suspected_failure", "pass"]);
    expect(results[0]!.observed).toContain('the model said does not meet: "reason for field-1"');
  });

  it("is inconclusive on a replay miss, with the cassette key it looked for, and when the model is off", () => {
    const replay = createModelPort({ mode: "replay", limits: LIMITS, cassettes: store() });
    const results = check().run([observation], rule, { model: () => replay });
    expect(results.map((result) => result.verdict)).toEqual(["inconclusive", "inconclusive"]);
    expect(results[0]!.observed).toContain("no_recorded_answer");
    expect(results[0]!.assumptions).toEqual(["model pass, prompt test-1", expect.stringMatching(/^cassette [0-9a-f]{64}$/)]);
    expect(verdictsOf(createModelPort({ mode: "off", limits: LIMITS }))).toEqual(["inconclusive", "inconclusive"]);
  });

  it("is inconclusive on every schema failure: extra keys, unknown, missing or repeated ids, a wrong word", () => {
    const bad: unknown[] = [
      { answers: [{ id: "field-1", verdict: "meets", reason: "r" }, { id: "field-2", verdict: "meets", reason: "r" }], extra: true },
      { answers: [{ id: "field-1", verdict: "meets", reason: "r", note: "x" }, { id: "field-2", verdict: "meets", reason: "r" }] },
      answers(["field-1", "meets"], ["field-3", "meets"]),
      answers(["field-1", "meets"]),
      answers(["field-1", "meets"], ["field-1", "meets"]),
      answers(["field-1", "pass"], ["field-2", "meets"]),
      "not json",
    ];
    for (const payload of bad) {
      expect(verdictsOf(recording(fakeProvider([payload]))), JSON.stringify(payload)).toEqual(["inconclusive", "inconclusive"]);
    }
  });

  it("refuses duplicate item ids, which is a programming error", () => {
    expect(() => verdictsOf(recording(fakeProvider()), [item("a", "name", "x"), item("a", "mail", "y")])).toThrow(/unique/);
  });

  it("goes through judge: a suspected finding, a pass with coverage, an inconclusive finding", () => {
    const run = (payload: unknown) => {
      const { findings, coverage } = judge({ runId: "run_test", observations: [observation], checks: [check()], rules, severity, model: recording(fakeProvider([payload])) });
      return { findings, outcome: coverage.find((entry) => entry.ruleId === "rule.forms.error-suggestion")?.outcome };
    };
    const suspected = run(answers(["field-1", "does_not_meet"], ["field-2", "meets"]));
    expect(suspected.findings).toHaveLength(1);
    expect(suspected.findings[0]).toMatchObject({ verdict: "suspected_failure", wcag: ["3.3.3"], element: { name: "Full name" }, ruleApplicationConfidence: MODEL_CONFIDENCE });
    expect(suspected.findings[0]!.assumptions).toEqual(["model claude-opus-5-5", "prompt test-1", expect.stringMatching(/^cassette [0-9a-f]{64}$/)]);
    expect(suspected.outcome).toBe("suspected_failure");
    const passed = run(answers(["field-1", "meets"], ["field-2", "meets"]));
    expect(passed.findings).toEqual([]);
    expect(passed.outcome).toBe("pass");
    const unclear = run(answers(["field-1", "cannot_tell"], ["field-2", "meets"]));
    expect(unclear.findings.map((finding) => finding.verdict)).toEqual(["inconclusive"]);
  });
});
