// Parity with the harness, on every benchmark fixture at 1280x800. The fixtures are served page-only
// and never edited. Findings are compared on rule id and version, verdict, criteria and element tree
// path; id, flow and step differ by design.
// - audit(page) on the initial view reaches the same findings as the harness's initial-state flows,
//   for every rule audit runs from one view.
// - auditStep(page, act), with the harness's own keyboard submit as act, reaches the same findings and
//   coverage outcomes as the harness's submit step, for every step rule. The page is brought to the
//   harness's state first (filled the same way, the submit control focused with Tab), and the summary
//   link probe is on, as it always is in the harness.
//
// The fixtures are split over SHARDS files, parity-1.browser.test.ts to parity-<SHARDS>.browser.test.ts,
// so vitest runs them on separate workers (#238). File n takes the ids of the fixtures folder whose
// index modulo SHARDS is n - 1, so a new page lands in exactly one file. Each page does the same work as
// in one file. The floors on what was compared are checked on the sums over the files.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixtureIds, startFixtureServer, type FixtureServer } from "@vedilo/benchmark";
import { captureTree, focusByKeyboard, MemoryEvidenceStore, observeFill } from "@vedilo/capture";
import { fieldsIn, primaryContainer, submitControl, valueFor } from "@vedilo/discovery";
import { defaultModelPort, judge, probesOf } from "@vedilo/judgment";
import type { CoverageEntry, Environment, Observation, ValidFinding } from "@vedilo/shared";
import { runPage, type PageRun } from "../../../fixtures/harness/src/run.ts";
import { audit, auditStep, createSession, knowledge, MODEL_OFF_CHECKS, NEEDS, selectChecks } from "../src/index.ts";

export const SHARDS = 4;
/**
 * The limit of each fixture's two tests. Vitest's 60 s default stopped fx-44's initial-state test on
 * slower CI runners once the four files ran side by side (50 s on a normal one); 180 s is at least 3x
 * the slowest local time of either half (issue #254).
 */
export const PER_FIXTURE_LIMIT_MS = 180_000;
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES_DIR = join(ROOT, "fixtures");
const TEST_DIR = fileURLToPath(new URL(".", import.meta.url));
const VIEWPORT = { width: 1280, height: 800 };
const CORRECT = ["fx-01", "fx-05", "fx-09", "fx-12", "fx-15"];
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "parity", viewport: VIEWPORT, locale: "en-US", timezone: "UTC", featureFlags: [] };

/** The fixture ids of shard n (1 to SHARDS): every SHARDS-th id of the fixtures folder, from the n-th. */
export function shardIds(ids: readonly string[], shard: number): string[] {
  return ids.filter((_, index) => index % SHARDS === shard - 1);
}

/** Defines the parity tests for one shard's fixtures. Called once by each parity-<n>.browser.test.ts. */
export function parityShard(shard: number): void {
  const ids = shardIds(fixtureIds(FIXTURES_DIR), shard);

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

  async function open(id: string) {
    const context = await browser.newContext({ viewport: VIEWPORT, locale: "en-US", timezoneId: "UTC" });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
    const page = await context.newPage();
    await page.goto(server.pageUrl(id));
    return { page, close: () => context.close() };
  }

  // The harness runs each fixture once, for both halves of the parity test.
  const harnessRuns = new Map<string, Promise<PageRun>>();
  function harnessRun(id: string): Promise<PageRun> {
    let run = harnessRuns.get(id);
    if (!run) {
      const runId = `parity_${id}`;
      run = runPage({ runId, open: () => open(id), evidence: new MemoryEvidenceStore(runId), environment: ENVIRONMENT });
      harnessRuns.set(id, run);
    }
    return run;
  }

  describe(`the parity files, shard ${shard} of ${SHARDS}`, () => {
    it("are one file per shard, so every fixture is compared in exactly one", () => {
      const files = readdirSync(TEST_DIR).filter((name) => /^parity-\d+\.browser\.test\.ts$/.test(name)).sort();
      expect(files).toEqual(Array.from({ length: SHARDS }, (_, index) => `parity-${index + 1}.browser.test.ts`).sort());
      expect(ids.length).toBeGreaterThan(0);
    });
  });

  const { rules, severity } = knowledge();
  const viewChecks = selectChecks(rules, new Set(["view"]), MODEL_OFF_CHECKS);
  // The harness side asks the model nothing either: audit never has the media-frames results the
  // 1.2.2, 1.2.3 and 1.2.5 checks would ask about (decision #286), and the harness does.
  const modelOff = () => defaultModelPort({ VEDILO_JUDGMENT_MODEL: "off" });
  const viewRules = new Set(viewChecks.run.map((check) => check.ruleId));
  const notTestedRules = new Set(viewChecks.notTested.map((entry) => entry.ruleId));
  let compared = 0;

  describe("audit(page) against the harness, initial views at 1280x800", () => {
    it("runs exactly the one-view rules", () => {
      expect([...viewRules].sort()).toEqual([
        "rule.contrast.non-text",
        "rule.contrast.text-minimum",
        "rule.controls.accessible-name",
        "rule.controls.label-in-name",
        "rule.forms.input-purpose",
        "rule.forms.instructions-reachable",
        "rule.forms.label-present",
        "rule.media.alternative-present",
        "rule.media.audio-control",
        "rule.media.audio-description",
        "rule.media.captions-present",
        "rule.media.description-or-alternative",
        "rule.media.live-captions",
        "rule.page.bypass-blocks",
        "rule.page.language",
        "rule.page.title",
        "rule.reading.meaningful-sequence",
        "rule.tables.structure",
        "rule.targets.minimum-size",
        "rule.timing.meta-refresh",
      ]);
    });

    for (const id of ids) {
      it(`${id}: the same findings as the harness's initial-state flows`, async () => {
        const pageRun = await harnessRun(id);
        // The checks audit runs with the model off, and no model: grouping is per rule.
        const harness = judge({ runId: `parity_${id}`, observations: pageRun.observations, checks: MODEL_OFF_CHECKS, rules, severity, model: modelOff() });
        const initialFlows = new Set(pageRun.flows.filter((flow) => flow.scenario === "initial-state").map((flow) => flow.flowId));
        const harnessInitial = harness.findings.filter((finding) => initialFlows.has(finding.flowId));

        const { page, close } = await open(id);
        const result = await audit(page, { session: createSession({ runId: `audit_${id}` }) });
        await close();
        expect(result.state, result.message).not.toBe("test_failure");

        const expected = harnessInitial.filter((finding) => viewRules.has(finding.rule.id)).map(comparable).sort();
        expect(result.findings.map(comparable).sort()).toEqual(expected);
        compared += expected.length;
        // Every other initial-state finding of the harness is for a rule audit reports as not tested.
        for (const finding of harnessInitial.filter((candidate) => !viewRules.has(candidate.rule.id))) {
          expect(notTestedRules.has(finding.rule.id), `${finding.rule.id} is neither run nor reported as not tested`).toBe(true);
          expect(result.notTested.some((entry) => entry.ruleId === finding.rule.id)).toBe(true);
        }
        if (CORRECT.includes(id)) expect(result.confirmed).toEqual([]);
      }, PER_FIXTURE_LIMIT_MS);
    }

  });

  // The step rules: what a keyboard step adds to a view audit. The rest of auditStep's checks judge the
  // view after the step, which the first half already compares.
  const stepChecks = selectChecks(rules, new Set(["view", "step", "keyboard-focus"]), MODEL_OFF_CHECKS).run.filter((check) => !NEEDS[check.ruleId]!.includes("view"));
  const stepRules = new Set(stepChecks.map((check) => check.ruleId));
  const stepCounts = { steps: 0, findings: 0, outcomes: 0 };

  /** Fills the view as the harness's fill-view step does, then focuses the submit control with Tab. */
  async function prepare(page: Page, fill: "valid" | "invalid" | undefined): Promise<boolean> {
    if (fill) {
      const { snapshot } = await captureTree(page);
      const entries = fieldsIn(snapshot, primaryContainer(snapshot)).map((key) => ({ key, value: valueFor(snapshot.nodes[key]!, fill) }));
      const context = { runId: "prepare", flowId: "prepare", scenario: "fill-form", evidence: new MemoryEvidenceStore("prepare"), environment: ENVIRONMENT, steps: 0 };
      await observeFill(page, context, entries);
    }
    const tree = await captureTree(page);
    const submitKey = submitControl(tree.snapshot, primaryContainer(tree.snapshot));
    return submitKey !== undefined && (await focusByKeyboard(page, submitKey, tree)).reached;
  }

  describe("auditStep(page, act) against the harness's keyboard submits at 1280x800", () => {
    it("compares the step rules", () => {
      expect([...stepRules].sort()).toEqual([
        "rule.focus.order",
        "rule.forms.error-associated",
        "rule.forms.error-described-in-text",
        "rule.forms.redundant-entry",
        "rule.status.message-announced",
      ]);
    });

    for (const id of ids) {
      it(`${id}: the same findings and outcomes as the harness's submit steps`, async () => {
        const pageRun = await harnessRun(id);
        for (const { scenario, fill } of SUBMITS) {
          const step = keyboardSubmit(pageRun, scenario);
          if (!step) continue;
          const harness = judge({ runId: `parity_${id}`, observations: [step], checks: stepChecks, rules, severity, model: modelOff() });

          const { page, close } = await open(id);
          const ready = await prepare(page, fill);
          expect(ready, `${scenario}: the submit control can't be focused with Tab`).toBe(true);
          const result = await auditStep(page, () => page.keyboard.press("Enter"), { session: createSession({ runId: `step_${id}` }), via: "keyboard", probes: ["keyboard"] });
          await close();
          expect(result.state, result.message).not.toBe("test_failure");

          const findings = result.findings.filter((finding) => stepRules.has(finding.rule.id)).map(comparable).sort();
          expect(findings, `${scenario}: findings`).toEqual(harness.findings.map(comparable).sort());
          const outcomes = result.coverage.filter((entry) => stepRules.has(entry.ruleId) && entry.outcome !== "not_tested").map(outcome).sort();
          expect(outcomes, `${scenario}: coverage outcomes`).toEqual(harness.coverage.map(outcome).sort());
          stepCounts.steps += 1;
          stepCounts.findings += findings.length;
          stepCounts.outcomes += outcomes.length;
        }
      }, PER_FIXTURE_LIMIT_MS);
    }

  });

  // The floors are on the sums over the files, as they were on the one file: a quarter of the pages
  // can hold no finding of a half (#238). Each file adds its counts to the run's ledger, and a file that
  // finds every file's counts there checks the sums. A ledger is written in full before it is renamed
  // into place, so of the files that finish last at least one reads them all. A run of only some of the
  // files compares only some pages, so it checks its own counts only.
  describe("the parity files together", () => {
    it("compared real findings, steps and outcomes, not only empty lists, over every fixture", () => {
      expect(stepCounts.outcomes, "this file's coverage outcomes").toBeGreaterThan(stepCounts.findings);
      const dir = runLedgerDir();
      mkdirSync(dir, { recursive: true });
      const entry: ShardCounts = { shard, ids, compared, ...stepCounts };
      writeFileSync(join(dir, `.shard-${shard}.json`), JSON.stringify(entry));
      renameSync(join(dir, `.shard-${shard}.json`), join(dir, `shard-${shard}.json`));
      const ledgers = readdirSync(dir).filter((name) => /^shard-\d+\.json$/.test(name)).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as ShardCounts);
      if (ledgers.length < SHARDS) return;
      const sum = (key: "compared" | "steps" | "findings" | "outcomes") => ledgers.reduce((total, ledger) => total + ledger[key], 0);
      expect(ledgers.flatMap((ledger) => ledger.ids).sort(), "the files compared every fixture once").toEqual(fixtureIds(FIXTURES_DIR));
      expect(sum("compared"), "initial-view findings compared").toBeGreaterThan(0);
      expect(sum("steps"), "keyboard submits compared").toBeGreaterThan(20);
      expect(sum("findings"), "step findings compared").toBeGreaterThan(0);
      expect(sum("outcomes"), "step coverage outcomes compared").toBeGreaterThan(sum("findings"));
    });
  });

  if (shard !== 1) return;
  describe("an error summary whose links move focus to their fields, with the keyboard probe off", () => {
    it("fx-05: no field is confirmed as failing error-associated, and the rule says why it wasn't run", async () => {
      const { page, close } = await open("fx-05");
      expect(await prepare(page, undefined)).toBe(true);
      const result = await auditStep(page, () => page.keyboard.press("Enter"), { session: createSession({ runId: "step_fx-05_off" }), via: "keyboard" });
      await close();
      expect(result.state, result.message).not.toBe("test_failure");
      expect(result.confirmed).toEqual([]);
      expect(result.findings.filter((finding) => finding.rule.id === "rule.forms.error-associated")).toEqual([]);
      expect(result.notTested.find((entry) => entry.ruleId === "rule.forms.error-associated")?.reason).toMatch(/keyboard probe/);
      // The summary's own text still identifies each field: error-described-in-text passes.
      expect(result.coverage.find((entry) => entry.ruleId === "rule.forms.error-described-in-text")?.outcome).toBe("pass");
    });
  });
}

interface ShardCounts {
  shard: number;
  ids: string[];
  compared: number;
  steps: number;
  findings: number;
  outcomes: number;
}

/**
 * The folder where the parity files of one vitest run leave their counts. vitest runs each file in a
 * child process of its main process (in the main process itself with the threads pool), so the files of
 * one run name the same main process. Its start time, field 22 of /proc/<pid>/stat where there is one,
 * keeps a reused pid from reading an older run's counts.
 */
function runLedgerDir(): string {
  const main = isMainThread ? process.ppid : process.pid;
  const stat = `/proc/${main}/stat`;
  const started = existsSync(stat) ? readFileSync(stat, "utf8").split(")").at(-1)!.trim().split(" ")[19] : "unknown";
  return join(tmpdir(), `vedilo-parity-${main}-${started}`);
}

const comparable = (finding: ValidFinding) =>
  JSON.stringify({ rule: finding.rule, verdict: finding.verdict, wcag: [...finding.wcag].sort(), treePath: finding.element?.treePath ?? null });
const outcome = (entry: CoverageEntry) => JSON.stringify({ ruleId: entry.ruleId, wcag: entry.wcag, outcome: entry.outcome });

const SUBMITS = [
  { scenario: "empty-submit", fill: undefined },
  { scenario: "invalid-submit", fill: "invalid" },
  { scenario: "valid-submit", fill: "valid" },
] as const;

/**
 * The harness's first submit step of a scenario's flow, when it was performed by keyboard on the
 * submit control. A submit that moved to the next view of the form is recorded under the flow's
 * next-step follow-up (flow id "<flow>/next-step"), so it is looked up by flow, not by scenario.
 */
function keyboardSubmit(pageRun: PageRun, scenario: string): Observation | undefined {
  const flowId = pageRun.flows.find((flow) => flow.scenario === scenario)?.flowId;
  const step = pageRun.observations.find((observation) => (observation.context.flowId === flowId || observation.context.flowId === `${flowId}/next-step`) && probesOf(observation, "activation").length > 0);
  return step && probesOf(step, "activation").at(-1)!.via === "keyboard" ? step : undefined;
}
