// The run record the harness writes beside results.json: it passes the schema the report reads it
// with, sums the cost of every page's model port (replayed calls at their recorded usage), lists every
// model question a page got no answer to (issue #239), and is scrubbed like the report.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CassetteStore, createModelPort, DEFAULT_MODEL_ID, requestKey, scrubRequest, type Cassette, type LedgerSnapshot, type ModelPort, type ModelRequest } from "@vedilo/judgment";
import { buildReport, readRun, RESULTS_FORMAT, runMetaSchema, scrubReport } from "@vedilo/reporting";
import { describeModelProblem, RUN_META_FILE, runMeta, watchModelPort, writeRunMeta, type RunRecord } from "../src/run-meta.ts";

const ENVIRONMENT = { browser: "chromium 140.0.7339.16", userAgent: "Mozilla/5.0 HeadlessChrome/140.0.7339.16", viewport: { width: 390, height: 844 }, locale: "en-US", timezone: "UTC", featureFlags: [] };

const ledger = (part: Partial<LedgerSnapshot>): LedgerSnapshot => ({
  calls: 0, replayed: 0, live: 0, misses: 0, failures: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, ...part,
});

const record = (part: Partial<RunRecord> = {}): RunRecord => ({
  runId: "run-390x844",
  startedAt: new Date("2026-12-28T10:00:00.000Z"),
  finishedAt: new Date("2026-12-28T10:01:30.250Z"),
  ledgers: [],
  environment: ENVIRONMENT,
  modelProblems: [],
  ...part,
});

describe("runMeta", () => {
  it("records the run's times, cost and environment, and passes runMetaSchema", () => {
    const meta = runMeta(record({ ledgers: [ledger({ calls: 2, replayed: 2, inputTokens: 1200, outputTokens: 80, costUsd: 0.0041 }), ledger({}), ledger({ calls: 1, live: 1, inputTokens: 300, outputTokens: 20, costUsd: 0.0012 })] }));
    expect(meta).toEqual({
      format: "ally-ai.run-meta/v1",
      runId: "run-390x844",
      startedAt: "2026-12-28T10:00:00.000Z",
      finishedAt: "2026-12-28T10:01:30.250Z",
      durationMs: 90_250,
      cost: { usd: 0.0053, modelCalls: 3, inputTokens: 1500, outputTokens: 100 },
      environment: ENVIRONMENT,
      modelProblems: [],
    });
    expect(runMetaSchema.safeParse(JSON.parse(JSON.stringify(meta))).success).toBe(true);
  });

  it("records a run with no model calls as zero cost, not as not recorded", () => {
    expect(runMeta(record({ ledgers: [ledger({}), ledger({})] })).cost).toEqual({ usd: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0 });
    expect(runMeta(record()).cost).toEqual({ usd: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0 });
  });

  it("scrubs emails, tokens and labelled secrets from every string, and keeps the run id", () => {
    const meta = runMeta(record({
      runId: "run_eyJhbGciOiJIUzI1NiJ9-abcdefghijklmnopqrstuvwxyz98765",
      environment: { ...ENVIRONMENT, userAgent: "agent jane.doe@example.com", featureFlags: ["password=Hunter2-Correct-Horse", "otp 482913", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"] }, // # scrub:allow made-up JWT ({"alg":"HS256"}, {"sub":"1"}, "signature") for the scrub test
    }));
    const text = JSON.stringify(meta);
    for (const secret of ["jane.doe@example.com", "Hunter2-Correct-Horse", "482913", "eyJzdWIiOiIxIn0"]) expect(text).not.toContain(secret);
    expect(meta.environment?.userAgent).toBe("agent [email]");
    expect(meta.runId).toBe("run_eyJhbGciOiJIUzI1NiJ9-abcdefghijklmnopqrstuvwxyz98765");
  });

  it("lists the model questions with no answer, with the key unscrubbed though it looks like a token", () => {
    const problems = [
      { fixture: "fx-17", ruleId: "rule.labels.descriptive", kind: "no_recorded_answer", cassetteKey: KEY },
      { fixture: "fx-19", ruleId: "rule.forms.error-suggestion", kind: "stale_cassette", cassetteKey: OTHER_KEY },
    ];
    // Both keys would come out as "[token]" if they were scrubbed like the rest of the record.
    for (const key of [KEY, OTHER_KEY]) expect(scrubReport(key)).not.toBe(key);
    const meta = runMeta(record({ modelProblems: problems }));
    expect(meta.modelProblems).toEqual(problems);
    expect(runMetaSchema.safeParse(JSON.parse(JSON.stringify(meta))).success).toBe(true);
    expect(runMeta(record()).modelProblems).toEqual([]);
    // Only a SHA-256 fits under the unscrubbed key, so no page text can ride along in it.
    expect(() => runMeta(record({ modelProblems: [{ fixture: "fx-17", ruleId: "rule.labels.descriptive", kind: "no_recorded_answer", cassetteKey: "jane.doe@example.com" }] }))).toThrow();
  });

  it("throws rather than write a record the report would ignore", () => {
    expect(() => runMeta(record({ environment: { ...ENVIRONMENT, viewport: { width: 0, height: 844 } } }))).toThrow();
  });
});

const REQUEST: ModelRequest = {
  ruleId: "rule.labels.descriptive",
  ruleVersion: 1,
  promptVersion: "test-1",
  instructions: "Answer each question.",
  questions: [{ id: "q1", text: "Does the name describe the control's purpose?" }],
  input: { items: [{ id: "q1", name: "Continue" }] },
};
const KEY = requestKey(DEFAULT_MODEL_ID, scrubRequest(REQUEST));
const OTHER_KEY = requestKey(DEFAULT_MODEL_ID, scrubRequest({ ...REQUEST, ruleId: "rule.forms.error-suggestion" }));
const LIMITS = { maxCalls: 2, maxQuestionsPerCall: 10, maxInputBytes: 10_000 };
const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.001 };

/** A replay port over a cassette folder of its own, holding what `cassettes` writes into it. */
function replayPort(cassettes: (store: CassetteStore) => void = () => undefined): ModelPort {
  const store = new CassetteStore(mkdtempSync(join(tmpdir(), "vedilo-cassettes-")));
  cassettes(store);
  return createModelPort({ mode: "replay", limits: LIMITS, cassettes: store });
}
const cassette = (request: ModelRequest): Cassette => ({
  format: "ally-ai.model-cassette/v1",
  key: KEY,
  modelId: DEFAULT_MODEL_ID,
  request: scrubRequest(request),
  raw: "{}",
  answer: { answers: [{ id: "q1", verdict: "meets", reason: "it says what happens" }] },
  usage: USAGE,
});

describe("watchModelPort", () => {
  it("notes nothing when every question is answered, and passes the answers on", () => {
    const { port, problems } = watchModelPort(replayPort((store) => store.writeFirst(cassette(REQUEST))), "fx-17");
    const reply = port.ask(REQUEST);
    expect(reply.ok && reply.answer.answers[0]!.verdict).toBe("meets");
    expect(port.recorded(REQUEST).ok).toBe(true);
    expect(problems).toEqual([]);
    expect(port.ledger().replayed).toBe(2);
  });

  it("notes each question with no answer, by page, rule, kind and key, from ask and from recorded", () => {
    const missing = watchModelPort(replayPort(), "fx-17");
    expect(missing.port.ask(REQUEST).ok).toBe(false);
    expect(missing.port.recorded(REQUEST).ok).toBe(false);
    expect(missing.problems).toEqual([
      { fixture: "fx-17", ruleId: "rule.labels.descriptive", kind: "no_recorded_answer", cassetteKey: KEY },
      { fixture: "fx-17", ruleId: "rule.labels.descriptive", kind: "no_recorded_answer", cassetteKey: KEY },
    ]);

    // A cassette filed under the key whose request differs: the instructions changed without a new prompt version.
    const stale = watchModelPort(replayPort((store) => store.writeFirst(cassette({ ...REQUEST, instructions: "Answer each question briefly." }))), "fx-19");
    stale.port.ask(REQUEST);
    expect(stale.problems).toEqual([{ fixture: "fx-19", ruleId: "rule.labels.descriptive", kind: "stale_cassette", cassetteKey: KEY }]);

    const invalid = watchModelPort(replayPort((store) => {
      mkdirSync(join(store.dir, REQUEST.ruleId), { recursive: true });
      writeFileSync(store.path(REQUEST.ruleId, KEY), "not json");
    }), "fx-20");
    invalid.port.ask(REQUEST);
    expect(invalid.problems).toEqual([{ fixture: "fx-20", ruleId: "rule.labels.descriptive", kind: "invalid_cassette", cassetteKey: KEY }]);

    const capped = watchModelPort(createModelPort({ mode: "replay", limits: { ...LIMITS, maxCalls: 0 }, cassettes: new CassetteStore(mkdtempSync(join(tmpdir(), "vedilo-cassettes-"))) }), "fx-21");
    capped.port.ask(REQUEST);
    expect(capped.problems).toEqual([{ fixture: "fx-21", ruleId: "rule.labels.descriptive", kind: "call_cap", cassetteKey: KEY }]);

    const badRequest = watchModelPort(replayPort(), "fx-22");
    badRequest.port.ask({ ...REQUEST, questions: [] });
    expect(badRequest.problems).toEqual([{ fixture: "fx-22", ruleId: "rule.labels.descriptive", kind: "invalid_request" }]);
  });

  it("doesn't note a run with the model off: it asks nothing on purpose", () => {
    const { port, problems } = watchModelPort(createModelPort({ mode: "off", limits: LIMITS }), "fx-17");
    expect(port.ask(REQUEST).ok).toBe(false);
    expect(problems).toEqual([]);
  });

  it("names the page, the rule, the kind and the key in one line", () => {
    expect(describeModelProblem({ fixture: "fx-17", ruleId: "rule.labels.descriptive", kind: "no_recorded_answer", cassetteKey: KEY })).toBe(`fx-17: rule.labels.descriptive no_recorded_answer (key ${KEY})`);
    expect(describeModelProblem({ fixture: "fx-22", ruleId: "rule.labels.descriptive", kind: "invalid_request" })).toBe("fx-22: rule.labels.descriptive invalid_request");
  });
});

describe("writeRunMeta", () => {
  it("writes run-meta.json beside results.json, and the report shows what it records", () => {
    const dir = mkdtempSync(join(tmpdir(), "vedilo-run-meta-"));
    writeFileSync(join(dir, "results.json"), `${JSON.stringify({ format: RESULTS_FORMAT, runId: "run-390x844", fixtures: [] })}\n`);
    const file = writeRunMeta(dir, record({ ledgers: [ledger({ calls: 1, replayed: 1, inputTokens: 10, outputTokens: 5, costUsd: 0.25 })] }));
    expect(file).toBe(join(dir, RUN_META_FILE));
    expect(runMetaSchema.safeParse(JSON.parse(readFileSync(file, "utf8"))).success).toBe(true);

    const report = buildReport(readRun(join(dir, "results.json")));
    expect(report.warnings).toEqual([]);
    expect(report.summary.cost).toEqual({ status: "recorded", value: { usd: 0.25, modelCalls: 1, inputTokens: 10, outputTokens: 5 } });
    expect(report.summary.durationMs).toEqual({ status: "recorded", value: 90_250 });
    expect(report.run.environment).toEqual({ status: "recorded", value: ENVIRONMENT });
  });
});
