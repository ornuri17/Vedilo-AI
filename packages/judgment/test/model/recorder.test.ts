import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CassetteStore, createModelPort, logRequests, requestKey, scrubRequest, StabilityStore } from "../../src/index.ts";
import { jobsFromRequestLog, parseRecordArgs, runRecord } from "../../src/model/recorder.ts";
import { fakeProvider, LIMITS, request } from "./helpers.ts";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-record-"));
  dirs.push(dir);
  return dir;
};

const answer = (verdict: string) => ({ answers: ["q1", "q2"].map((id) => ({ id, verdict, reason: "r" })) });

describe("judge:record", () => {
  it("parses its arguments", () => {
    expect(parseRecordArgs([])).toEqual({ repeat: 0, check: false });
    expect(parseRecordArgs(["--repeat", "5"])).toEqual({ repeat: 5, check: false });
    expect(parseRecordArgs(["--check"])).toEqual({ repeat: 0, check: true });
    expect(parseRecordArgs(["--repeat", "0"])).toHaveProperty("error");
    expect(parseRecordArgs(["--repeat"])).toHaveProperty("error");
    expect(parseRecordArgs(["--bogus"])).toHaveProperty("error");
    expect(parseRecordArgs(["--check", "--repeat", "2"])).toHaveProperty("error");
    expect(parseRecordArgs(["--requests", "runs/r.jsonl"])).toEqual({ repeat: 0, check: false, requests: "runs/r.jsonl" });
    expect(parseRecordArgs(["--requests"])).toHaveProperty("error");
    expect(parseRecordArgs(["--requests", "--check"])).toHaveProperty("error");
  });

  it("logs the requests a run makes, and records from the log with the same keys, once each", () => {
    const log = join(folder(), "requests.jsonl");
    const logging = logRequests(createModelPort({ mode: "off", limits: LIMITS }), log);
    const other = request({ input: { items: [{ role: "button", name: "Other, jo@example.com" }] } });
    for (const asked of [request(), other, request()]) logging.ask(asked);
    logging.recorded(request());
    logging.sample(other); // a drift sample isn't a request the run made
    const jobs = jobsFromRequestLog(readFileSync(log, "utf8"));
    expect(jobs).toHaveLength(2);
    // The logged request is scrubbed; it has the key the original has.
    expect(jobs.map((job) => requestKey("claude-opus-5-5", scrubRequest(job.request)))).toEqual([request(), other].map((asked) => requestKey("claude-opus-5-5", scrubRequest(asked))));
    expect(readFileSync(log, "utf8")).not.toContain("jo@example.com");

    const cassettes = new CassetteStore(folder());
    const report = runRecord({ makePort: () => createModelPort({ mode: "record", limits: LIMITS, provider: fakeProvider([answer("meets")]), cassettes }), jobs, repeat: 0, check: false, stability: new StabilityStore(folder()) });
    expect(report.lines.map((line) => line.status)).toEqual(["recorded", "recorded"]);
    expect(readdirSync(join(cassettes.dir, "rule.test.demo"))).toHaveLength(2);
  });

  it("refuses a request log line that isn't a request", () => {
    expect(() => jobsFromRequestLog("not json")).toThrow(/line 1 is not JSON/);
    expect(() => jobsFromRequestLog('{"a":1}')).toThrow(/not a model request/);
    expect(jobsFromRequestLog("\n\n")).toEqual([]);
  });

  it("records the first answer, and --repeat puts extra answers in the stability record, not the cassette", () => {
    const cassettes = new CassetteStore(folder());
    const stability = new StabilityStore(folder());
    const provider = fakeProvider([answer("meets"), answer("does_not_meet"), answer("meets")]);
    const makePort = () => createModelPort({ mode: "record", limits: LIMITS, provider, cassettes });
    const report = runRecord({ makePort, jobs: [{ label: "demo", request: request() }], repeat: 2, check: false, stability });
    expect(report.ok).toBe(true);
    expect(report.lines).toMatchObject([{ label: "demo", status: "recorded" }]);
    expect(report.ledger).toMatchObject({ calls: 3, live: 3 });

    const key = JSON.parse(readFileSync(join(cassettes.dir, "rule.test.demo", readdirOf(cassettes.dir)), "utf8")).key as string;
    const cassette = JSON.parse(readFileSync(join(cassettes.dir, "rule.test.demo", `${key}.json`), "utf8"));
    expect(cassette.answer.answers[0].verdict).toBe("meets");
    const record = JSON.parse(readFileSync(join(stability.dir, "rule.test.demo", `${key}.json`), "utf8"));
    expect(record.samples.map((sample: { answer: { answers: { verdict: string }[] } }) => sample.answer.answers[0]!.verdict)).toEqual(["does_not_meet", "meets"]);

    // Running it again keeps the cassette.
    const again = runRecord({ makePort, jobs: [{ label: "demo", request: request() }], repeat: 0, check: false, stability });
    expect(again.lines[0]).toMatchObject({ status: "kept" });
  });

  it("--check re-asks live, reports drift, and writes nothing", () => {
    const cassettes = new CassetteStore(folder());
    const stability = new StabilityStore(folder());
    const jobs = [{ label: "demo", request: request() }];
    const recorder = () => createModelPort({ mode: "record", limits: LIMITS, provider: fakeProvider([answer("meets")]), cassettes });
    const noCassette = fakeProvider([answer("meets")]);
    const unrecorded = () => createModelPort({ mode: "record", limits: LIMITS, provider: noCassette, cassettes });
    const missing = runRecord({ makePort: unrecorded, jobs, repeat: 0, check: true, stability });
    expect(missing.lines[0]).toMatchObject({ status: "error", detail: expect.stringContaining("no cassette") });
    expect(noCassette.prompts).toHaveLength(0); // no paid live call for a job with nothing to compare
    runRecord({ makePort: recorder, jobs, repeat: 0, check: false, stability });

    const same = runRecord({ makePort: recorder, jobs, repeat: 0, check: true, stability });
    expect(same).toMatchObject({ ok: true, lines: [{ status: "same" }] });

    const drifted = runRecord({ makePort: () => createModelPort({ mode: "record", limits: LIMITS, provider: fakeProvider([answer("does_not_meet")]), cassettes }), jobs, repeat: 0, check: true, stability });
    expect(drifted.ok).toBe(false);
    expect(drifted.lines[0]).toMatchObject({ status: "drift", detail: "recorded q1=meets, q2=meets; live q1=does_not_meet, q2=does_not_meet" });
    expect(readdirOf(cassettes.dir)).toMatch(/\.json$/); // still the one cassette, unchanged
  });
});

function readdirOf(dir: string): string {
  const files = readdirSync(join(dir, "rule.test.demo"));
  expect(files).toHaveLength(1);
  return files[0]!;
}
