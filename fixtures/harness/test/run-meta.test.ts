// The run record the harness writes beside results.json: it passes the schema the report reads it
// with, sums the cost of every page's model port (replayed calls at their recorded usage), and is
// scrubbed like the report.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { LedgerSnapshot } from "@ally-ai/judgment";
import { buildReport, readRun, RESULTS_FORMAT, runMetaSchema } from "@ally-ai/reporting";
import { RUN_META_FILE, runMeta, writeRunMeta, type RunRecord } from "../src/run-meta.ts";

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

  it("throws rather than write a record the report would ignore", () => {
    expect(() => runMeta(record({ environment: { ...ENVIRONMENT, viewport: { width: 0, height: 844 } } }))).toThrow();
  });
});

describe("writeRunMeta", () => {
  it("writes run-meta.json beside results.json, and the report shows what it records", () => {
    const dir = mkdtempSync(join(tmpdir(), "ally-run-meta-"));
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
