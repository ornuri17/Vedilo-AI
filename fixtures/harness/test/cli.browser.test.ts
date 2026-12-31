// `npm run fixtures:run` on one fixture: run-meta.json lands beside results.json, passes the schema
// the report reads it with, and the report shows its cost, duration and environment as recorded.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { buildReport, readRun, runMetaSchema } from "@vedilo/reporting";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// Each test runs the whole fx-01 plan through the CLI, hover step included (decision #145): about
// 20 s a run alone, and past the 60 s default when the rest of the browser suite runs beside it.
const CLI_RUN_TIMEOUT = 180_000;

it("writes run-meta.json beside results.json, and the report reads it", { timeout: CLI_RUN_TIMEOUT }, () => {
  const dir = join(mkdtempSync(join(tmpdir(), "vedilo-harness-")), "run-cli-test");
  const results = join(dir, "results.json");
  const started = Date.now();
  execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "fixtures", "harness", "src", "cli.ts"), "--only", "fx-01", "--viewport", "390x844", "--out", results], {
    cwd: ROOT,
    env: { ...process.env, VEDILO_JUDGMENT_MODEL: "replay" },
    stdio: "pipe",
  });

  const meta = runMetaSchema.parse(JSON.parse(readFileSync(join(dir, "run-meta.json"), "utf8")));
  expect(meta.runId).toBe("run-cli-test");
  expect(meta.durationMs).toBe(Date.parse(meta.finishedAt!) - Date.parse(meta.startedAt!));
  expect(meta.durationMs!).toBeLessThanOrEqual(Date.now() - started);
  expect(Date.parse(meta.startedAt!)).toBeGreaterThanOrEqual(started);
  expect(meta.cost).toMatchObject({ usd: expect.any(Number), modelCalls: expect.any(Number) });
  expect(meta.environment).toMatchObject({ browser: expect.stringMatching(/^chromium /), viewport: { width: 390, height: 844 }, locale: "en-US", timezone: "UTC", featureFlags: [] });
  expect(meta.environment?.userAgent).not.toBe("");

  const report = buildReport(readRun(results));
  expect(report.warnings).toEqual([]);
  expect(report.summary.cost.status).toBe("recorded");
  expect(report.summary.durationMs.status).toBe("recorded");
  expect(report.run.environment.status).toBe("recorded");
});

it("takes --planner: reference and the default discovery write the same results on a sign-up page, and an unknown planner is refused", { timeout: CLI_RUN_TIMEOUT }, () => {
  const base = mkdtempSync(join(tmpdir(), "vedilo-harness-"));
  const runCli = (dir: string, ...args: string[]) =>
    execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "fixtures", "harness", "src", "cli.ts"), "--only", "fx-01", "--out", join(base, dir, "results.json"), ...args], {
      cwd: ROOT,
      env: { ...process.env, VEDILO_JUDGMENT_MODEL: "replay" },
      stdio: "pipe",
    });
  runCli("same-run");
  const discovered = readFileSync(join(base, "same-run", "results.json"), "utf8");
  const discoveredPlan = JSON.parse(readFileSync(join(base, "same-run", "plans", "fx-01.json"), "utf8"));
  runCli("same-run", "--planner", "reference");
  const reference = readFileSync(join(base, "same-run", "results.json"), "utf8");
  const referencePlan = JSON.parse(readFileSync(join(base, "same-run", "plans", "fx-01.json"), "utf8"));

  expect(discoveredPlan.plan.source).toBe("discovery");
  expect(referencePlan.plan.source).toBe("reference-planner");
  expect(discovered).toBe(reference);
  expect(() => runCli("bad-run", "--planner", "guess")).toThrow(/--planner must be discovery or reference, not guess/);
});
