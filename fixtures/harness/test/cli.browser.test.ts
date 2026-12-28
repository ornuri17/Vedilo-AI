// `npm run fixtures:run` on one fixture: run-meta.json lands beside results.json, passes the schema
// the report reads it with, and the report shows its cost, duration and environment as recorded.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { buildReport, readRun, runMetaSchema } from "@ally-ai/reporting";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

it("writes run-meta.json beside results.json, and the report reads it", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "ally-harness-")), "run-cli-test");
  const results = join(dir, "results.json");
  const started = Date.now();
  execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "fixtures", "harness", "src", "cli.ts"), "--only", "fx-01", "--viewport", "390x844", "--out", results], {
    cwd: ROOT,
    env: { ...process.env, ALLY_JUDGMENT_MODEL: "replay" },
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
