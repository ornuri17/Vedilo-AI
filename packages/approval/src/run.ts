// The `run` command (decision 0059; #68, Card 7). It runs the plan a person approved, and only that
// plan: approved-plan.json must hash to the planHash in approval.json (planHash in packages/shared,
// canonical JSON and SHA-256), or nothing runs and no browser is launched. The executor (runPlan)
// then also voids the approval when the live view no longer matches its target fingerprint.
// Judgment turns the observations into findings under the versioned rules, and reporting writes
// report.json and report.html with the criteria ledger, as `npm run report` builds them.
//
// A view discovery couldn't classify (the proposal holds a question) has no plan and no approval.
// It still gets a report: every criterion a rule covers reads "not tested in this run" with the
// reason "the view could not be classified", and the rest keep the status the criteria list gives
// them, so nothing is skipped in silence and nothing reads as a pass. v1 opens loopback pages only.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { LocalEvidenceStore, MEDIA_LAUNCH_ARGS } from "@ally-ai/capture";
import { runPlan, type PageSession, type PlanRun } from "@ally-ai/executor";
import { CHECKS, defaultModelPort, judge, NOT_TESTED, type ModelPort } from "@ally-ai/judgment";
import type { Guards, RuleRegistry, SeverityMap } from "@ally-ai/kb";
import { buildReport, HTML_FILE, readRun, renderHtml, reportSchema, RESULTS_FORMAT, RUN_META_FORMAT, runMetaSchema, scrubReport, type LedgerInput, type Report } from "@ally-ai/reporting";
import { approvalMatches, validatePlan, type CoverageEntry, type Environment, type Finding, type PlanApproval, type TestFailure, type ValidPlan } from "@ally-ai/shared";
import { APPROVAL_FILE, APPROVED_PLAN_FILE } from "./approve.ts";
import { checkLoopbackUrl, DEFAULT_VIEWPORT, guardLoopback, PROPOSAL_FILE, PROPOSAL_FORMAT, type Proposal } from "./plan.ts";

export const RESULTS_FILE = "results.json";
export const RUN_META_FILE = "run-meta.json";
export const REPORT_FILE = "report.json";
export { HTML_FILE };
/** The one unit a run folder holds: its results entry, plans/view.json and evidence/view/. */
export const VIEW_UNIT = "view";
export const UNIT_LABEL = "View";
/** What `run` writes. One that is already in the folder is refused: a run is never overwritten. */
export const RUN_OUTPUTS = [RESULTS_FILE, RUN_META_FILE, REPORT_FILE, HTML_FILE, "plans", "evidence"] as const;

export const UNCLASSIFIED = "the view could not be classified";
/** The scenario of the not_tested entries of a view that had no plan: no flow ran. */
export const NO_FLOW_RAN = "no-flow-ran";

/** What a run judges and reports with, from kb/. */
export interface RunKnowledge {
  rules: RuleRegistry;
  guards: Guards;
  severity: SeverityMap;
  /** The criteria list's statuses, for the ledger. */
  ledger: LedgerInput;
}

export interface RunOptions extends RunKnowledge {
  dir: string;
  /** A browser to run in; otherwise `launch` makes one, and it is closed at the end. */
  browser?: Browser;
  launch?: () => Promise<Browser>;
  /** The model port judgment uses; the default port (replay unless ALLY_JUDGMENT_MODEL says otherwise) when absent. */
  model?: ModelPort;
  now?: () => Date;
}

export type RunResult =
  | { kind: "ran"; dir: string; report: Report; run: PlanRun }
  | { kind: "not-tested"; dir: string; report: Report; reason: string }
  | { kind: "refused"; reason: string };

function readJson(file: string): { ok: true; value: unknown } | { ok: false; reason: string } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { ok: false, reason: `${file} can't be read` };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, reason: `${file} isn't valid JSON` };
  }
}

/** A run id the evidence store accepts, from the folder's name. */
export function runIdFor(dir: string): string {
  const slug = basename(dir).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  return `run-${slug || "view"}`;
}

/**
 * One not_tested entry per rule of each criterion a rule covers, with `reason`. The ledger reads
 * them as "not tested in this run" with that reason. A criterion with no rule keeps its status from
 * the criteria list (not built yet, or needs a person): no run can change it (decision 0041).
 */
export function notTestedCoverage(ledger: LedgerInput, reason: string): CoverageEntry[] {
  return ledger.statuses.flatMap((row) =>
    row.status === "settled" || row.status === "flagged only"
      ? row.ruleIds.map((ruleId) => ({ wcag: row.criterion.id, ruleId, scenario: NO_FLOW_RAN, outcome: "not_tested" as const, findingIds: [], reason }))
      : [],
  );
}

export async function runApproved(options: RunOptions): Promise<RunResult> {
  const refuse = (reason: string): RunResult => ({ kind: "refused", reason });
  const dir = resolve(options.dir);
  const now = options.now ?? (() => new Date());
  const startedAt = now();

  const read = readJson(join(dir, PROPOSAL_FILE));
  if (!read.ok) return refuse(`${read.reason}; pass the run folder \`plan\` wrote`);
  const proposal = read.value as Proposal;
  if (proposal?.format !== PROPOSAL_FORMAT || !proposal.discovery) return refuse(`${PROPOSAL_FILE} isn't an ${PROPOSAL_FORMAT} proposal`);
  const existing = RUN_OUTPUTS.filter((file) => existsSync(join(dir, file)));
  if (existing.length > 0) return refuse(`${existing.join(", ")} already ${existing.length === 1 ? "exists" : "exist"} in ${dir}, and a run is never overwritten; plan the view again in a new folder`);
  const approvalFiles = [APPROVED_PLAN_FILE, APPROVAL_FILE].filter((file) => existsSync(join(dir, file)));

  const { discovery } = proposal;
  if (discovery.kind !== "plan") {
    if (approvalFiles.length > 0) return refuse(`the proposal holds no plan, yet ${approvalFiles.join(" and ")} ${approvalFiles.length === 1 ? "is" : "are"} in ${dir}; nothing is run from a folder that contradicts itself`);
    const reason = discovery.kind === "question" ? UNCLASSIFIED : `discovery proposed no plan (${discovery.reason})`;
    const report = writeRunFolder(dir, options, { startedAt, finishedAt: now(), findings: [], testFailures: [], coverage: notTestedCoverage(options.ledger, reason), flows: [] }, {
      state: "no_results",
      stateMessage: `Nothing was tested: ${reason}, so there was no plan to run. This is not a pass; a person checks the view.`,
    });
    return { kind: "not-tested", dir, report, reason };
  }

  // The approval binds to the exact plan: checked before a browser is launched.
  const missing = [APPROVED_PLAN_FILE, APPROVAL_FILE].filter((file) => !approvalFiles.includes(file));
  if (missing.length > 0) return refuse(`${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} missing from ${dir}: run \`approve\` first, since only an approved plan is run`);
  const planRead = readJson(join(dir, APPROVED_PLAN_FILE));
  if (!planRead.ok) return refuse(planRead.reason);
  const approvalRead = readJson(join(dir, APPROVAL_FILE));
  if (!approvalRead.ok) return refuse(approvalRead.reason);
  const bound = approvalMatches(planRead.value as ValidPlan, approvalRead.value);
  if (!bound.ok) {
    return refuse(`${APPROVED_PLAN_FILE} doesn't match the plan hash in ${APPROVAL_FILE} (${bound.reason}), so it was changed after approval and isn't run; plan and approve the view again`);
  }
  const approval: PlanApproval = bound.approval;
  if (approval.kind !== "customer") return refuse(`${APPROVAL_FILE} is a ${approval.kind} approval, not a person's; \`run\` runs only a plan someone approved`);
  const validation = validatePlan(planRead.value, options.rules, options.guards.budgets.plan);
  if (!validation.ok) return refuse(`${APPROVED_PLAN_FILE} doesn't validate: ${validation.issues.map((issue) => `${issue.code} at ${issue.path}: ${issue.message}`).join("; ")}`);
  const plan = validation.value;
  if (!approvalMatches(plan, approval).ok) return refuse(`${APPROVED_PLAN_FILE} reads differently once validated, so the approval doesn't bind to it`);
  const target = checkLoopbackUrl(plan.target.url);
  if (!target.ok) return refuse(`refusing ${plan.target.url}: ${target.reason}`);

  let browser: Browser;
  try {
    browser = options.browser ?? (await (options.launch ?? (() => chromium.launch({ args: [...MEDIA_LAUNCH_ARGS] })))());
  } catch (error) {
    return refuse(`the browser couldn't be launched: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
  const viewport = proposal.viewport ?? DEFAULT_VIEWPORT;
  const runId = runIdFor(dir);
  const environment: Environment = { browser: `chromium ${browser.version()}`, userAgent: "", viewport, locale: "en-US", timezone: "UTC", featureFlags: [] };
  let run: PlanRun;
  try {
    const open = async (): Promise<PageSession> => {
      const context = await browser.newContext({ viewport, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block", acceptDownloads: false });
      try {
        await guardLoopback(context);
        await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: target.url.origin });
        const page = await context.newPage();
        if (!environment.userAgent) environment.userAgent = await page.evaluate(() => navigator.userAgent);
        await page.goto(target.url.href);
        const landed = checkLoopbackUrl(page.url());
        if (!landed.ok) throw new Error(`the page ended on another address (${landed.reason})`);
        return { page, close: () => context.close() };
      } catch (error) {
        await context.close();
        throw error;
      }
    };
    run = await runPlan(plan, approval, { runId, open, evidence: new LocalEvidenceStore(join(dir, "evidence", VIEW_UNIT), runId), environment, guards: options.guards });
  } catch (error) {
    return refuse(`the run stopped: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  } finally {
    if (!options.browser) await browser.close();
  }

  const model = options.model ?? defaultModelPort();
  const { findings, coverage } = judge({ runId, observations: run.observations, checks: CHECKS, rules: options.rules, severity: options.severity, model, notTested: NOT_TESTED });
  const cost = model.ledger();
  mkdirSync(join(dir, "plans"));
  // The approved plan as it ran, beside its approval, so the report lists it with its hash.
  writeFileSync(join(dir, "plans", `${VIEW_UNIT}.json`), `${JSON.stringify({ plan, approval }, null, 2)}\n`, { flag: "wx" });
  const report = writeRunFolder(dir, options, {
    startedAt,
    finishedAt: now(),
    findings,
    testFailures: run.testFailures,
    coverage,
    flows: run.flows,
    environment,
    cost: { usd: cost.costUsd, modelCalls: cost.calls, inputTokens: cost.inputTokens, outputTokens: cost.outputTokens },
  });
  return { kind: "ran", dir, report, run };
}

interface RunRecord {
  startedAt: Date;
  finishedAt: Date;
  flows: PlanRun["flows"];
  findings: Finding[];
  testFailures: TestFailure[];
  coverage: CoverageEntry[];
  environment?: Environment;
  cost?: { usd: number; modelCalls: number; inputTokens: number; outputTokens: number };
}

/** Writes results.json and run-meta.json, scrubbed, then report.json and report.html built from them by reporting. */
function writeRunFolder(dir: string, options: RunOptions, record: RunRecord, state?: Pick<Report, "state" | "stateMessage">): Report {
  const runId = runIdFor(dir);
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const resultsFile = join(dir, RESULTS_FILE);
  const entry = { fixture: VIEW_UNIT, flows: record.flows, findings: record.findings, testFailures: record.testFailures, coverage: record.coverage };
  writeFileSync(resultsFile, json(scrubReport({ format: RESULTS_FORMAT, runId, fixtures: [entry] })), { flag: "wx" });
  const meta = runMetaSchema.parse(
    scrubReport({
      format: RUN_META_FORMAT,
      runId,
      startedAt: record.startedAt.toISOString(),
      finishedAt: record.finishedAt.toISOString(),
      durationMs: Math.max(0, record.finishedAt.getTime() - record.startedAt.getTime()),
      ...(record.cost ? { cost: record.cost } : {}),
      ...(record.environment ? { environment: record.environment } : {}),
    }),
  );
  writeFileSync(join(dir, RUN_META_FILE), json(meta), { flag: "wx" });

  const built = buildReport(readRun(resultsFile), { ledger: options.ledger });
  const report = state ? reportSchema.parse({ ...built, ...state }) : built;
  writeFileSync(join(dir, REPORT_FILE), json(report), { flag: "wx" });
  writeFileSync(join(dir, HTML_FILE), renderHtml(report, "", { unitLabel: UNIT_LABEL }), { flag: "wx" });
  return report;
}
