// Lists every model answer the benchmark fixtures need and the repository doesn't hold, at one
// viewport. cassette-coverage-1280.browser.test.ts and cassette-coverage-1440.browser.test.ts each
// register one, so the two viewports run in two vitest workers side by side: in one file, one after
// the other, they took about 14 minutes of one worker and set the length of a CI browser half. It
// runs the same pipeline as `npm run fixtures:run` in replay, so a missing cassette, a stale one
// (the prompt or the question builder changed) or an invalid one fails here with the fixture,
// viewport and key. Record what it lists with `VEDILO_JUDGMENT_MODEL=record npm run fixtures:run --
// --viewport <v>` (decisions 0012 and 0013), never by hand. Pages run a few at a time, as
// fixtures:run runs them (fixtures/harness/src/pool.ts).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixtureIds, startFixtureServer, type FixtureServer } from "@vedilo/benchmark";
import { MemoryEvidenceStore } from "@vedilo/capture";
import { loadGuards } from "@vedilo/kb";
import type { Environment } from "@vedilo/shared";
import { DEFAULT_JOBS, mapPool } from "../../../fixtures/harness/src/pool.ts";
import { runPage } from "../../../fixtures/harness/src/run.ts";
import { judge, limitsFromGuard, createModelPort, MODEL_FREE_CHECKS, CHECKS, type ModelError, type ModelPort } from "../src/index.ts";
import { rules, severity } from "./fakes.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES_DIR = join(ROOT, "fixtures");

const guardLoad = loadGuards(join(ROOT, "kb", "guards"));
if (!guardLoad.ok) throw new Error(guardLoad.issues.join("; "));
const modelLimits = limitsFromGuard(guardLoad.guards.model);

/** The rules a model judges, and the fixtures whose expected.json seeds a defect under one: the only places that rule may find one. */
const MODEL_RULES = ["rule.forms.error-suggestion", "rule.labels.descriptive", "rule.timing.page-timer", "rule.forms.error-prevention"];
function seededFor(fixture: string, ruleId: string): boolean {
  const expected = JSON.parse(readFileSync(join(FIXTURES_DIR, fixture, "expected.json"), "utf8")) as { defects: { rule: string }[] };
  return expected.defects.some((defect) => defect.rule === ruleId);
}

const describeError = (error: ModelError) => `${error.kind}${error.key ? ` ${error.key}` : ""}`;

/** Registers the coverage test at one viewport; with `checksList`, also the test that MODEL_RULES are the checks that ask a model. */
export function cassetteCoverage(viewport: { width: number; height: number }, { checksList = false } = {}): void {
  let browser: Browser;
  let server: FixtureServer;
  beforeAll(async () => {
    browser = await chromium.launch();
    server = await startFixtureServer(FIXTURES_DIR);
  });
  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  describe("model answers for the benchmark fixtures", () => {
    if (checksList) {
      it("knows which checks ask a model", () => {
        expect(CHECKS.filter((check) => check.usesModel).map((check) => check.ruleId)).toEqual(MODEL_RULES);
        expect(MODEL_FREE_CHECKS.length).toBe(CHECKS.length - MODEL_RULES.length);
      });
    }

    it(`has a recorded answer for every question at ${viewport.width}x${viewport.height}, and finds the seeded defect and nothing else`, { timeout: 900_000 }, async () => {
      const environment: Environment = { browser: `chromium ${browser.version()}`, userAgent: "", viewport, locale: "en-US", timezone: "UTC", featureFlags: [] };
      const pages = await mapPool(fixtureIds(FIXTURES_DIR), DEFAULT_JOBS, async (fixture) => {
        const unanswered: string[] = [];
        const wrong: string[] = [];
        const open = async () => {
          const context = await browser.newContext({ viewport, locale: "en-US", timezoneId: "UTC" });
          await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
          const page = await context.newPage();
          await page.goto(server.pageUrl(fixture));
          return { page, close: () => context.close() };
        };
        const pageRun = await runPage({ runId: `coverage-${fixture}`, open, evidence: new MemoryEvidenceStore(`coverage-${fixture}`), environment });
        const replay: ModelPort = createModelPort({ mode: "replay", limits: modelLimits });
        const port: ModelPort = { ...replay, ask: (request) => {
          const reply = replay.ask(request);
          if (!reply.ok) (reply.error.kind === "no_recorded_answer" ? unanswered : wrong).push(`${fixture} @ ${viewport.width}x${viewport.height}: ${describeError(reply.error)}`);
          return reply;
        } };
        const { findings } = judge({ runId: `coverage-${fixture}`, observations: pageRun.observations, checks: CHECKS, rules, severity, model: port });
        const where = `${fixture} @ ${viewport.width}x${viewport.height}`;
        const answered = unanswered.length + wrong.length === 0;
        for (const ruleId of MODEL_RULES) {
          const suspected = findings.filter((finding) => finding.rule.id === ruleId && finding.verdict === "suspected_failure");
          if (seededFor(fixture, ruleId)) {
            if (answered && suspected.length === 0) wrong.push(`${where}: the seeded ${ruleId} defect is not found`);
          } else if (suspected.length > 0) {
            wrong.push(`${where}: ${suspected.length} ${ruleId} finding(s) on a fixture with no such defect: ${suspected.map((finding) => finding.element?.name ?? "page").join(", ")}`);
          }
        }
        return { unanswered, wrong };
      });
      const unanswered = pages.flatMap((page) => page.unanswered);
      const wrong = pages.flatMap((page) => page.wrong);
      expect(wrong, "answers that don't fit").toEqual([]);
      expect(unanswered, "missing cassettes: record them (decisions 0012 and 0013)").toEqual([]);
    });
  });
}
