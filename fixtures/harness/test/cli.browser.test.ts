// `npm run fixtures:run` on one fixture: run-meta.json lands beside results.json, passes the schema
// the report reads it with, and the report shows its cost, duration and environment as recorded.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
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

it("stops a page that runs past --page-limit, names its fixture and state, exits non-zero and writes no results", { timeout: CLI_RUN_TIMEOUT }, () => {
  // fx-01 takes about 20 s, so a 1 s limit stops it as it would stop a page that hangs.
  const dir = join(mkdtempSync(join(tmpdir(), "vedilo-harness-")), "run-limit-test");
  const started = Date.now();
  const run = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "fixtures", "harness", "src", "cli.ts"), "--only", "fx-01", "--state", "small-320", "--page-limit", "1", "--out", join(dir, "results.json")], {
    cwd: ROOT,
    env: { ...process.env, VEDILO_JUDGMENT_MODEL: "replay", GITHUB_ACTIONS: "true" },
    encoding: "utf8",
  });
  expect(run.status, run.stderr).toBe(1);
  expect(run.stderr).toContain("fx-01 at small-320 ran past the page limit of 1 s and was stopped");
  expect(run.stderr).toContain("1 of 1 pages ran past the 1 s page limit: fx-01. No results file was written.");
  expect(run.stdout).toContain("::error title=Page limit::fx-01 at small-320 ran past the page limit of 1 s and was stopped");
  expect(existsSync(join(dir, "results.json"))).toBe(false);
  // The limit ends the run, not fx-01's own 20 s: startup, the 1 s, and closing the browser.
  expect(Date.now() - started).toBeLessThan(20_000);
  expect(() => execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "fixtures", "harness", "src", "cli.ts"), "--only", "fx-01", "--page-limit", "0"], { cwd: ROOT, stdio: "pipe" })).toThrow(/--page-limit must be a number of seconds above 0, not 0/);
});
