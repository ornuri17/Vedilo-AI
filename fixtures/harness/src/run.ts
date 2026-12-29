// Runs one benchmark page through the pipeline: a planner writes a plan from the initial view, a
// fixture approval binds to it, and the executor carries it out under guards. The planner is
// discovery (discoverPlan with the entries in kb/patterns, milestone 5) or the frozen reference
// planner (planner.ts, milestone 3). Nothing here knows which page it runs on or what is expected
// of it (milestone 2 condition 1). Each flow starts from a freshly loaded page in a fresh browser
// context.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureTree, type EvidenceStore } from "@ally-ai/capture";
import { discoverPlan } from "@ally-ai/discovery";
import { runPlan, type PageSession } from "@ally-ai/executor";
import { loadGuards, loadPatterns, loadRules, type Guards, type PatternEntry, type RuleRegistry } from "@ally-ai/kb";
import { validatePlan, type Environment, type Observation, type Plan, type PlanApproval, type TestFailure, type TraceStep } from "@ally-ai/shared";
import type { Flow } from "@ally-ai/benchmark";
import { fixtureApproval, planFor, type PlannerOptions } from "./planner.ts";

export type { PageSession };

/** Who writes the plan: discovery with the kb/patterns entries, or the frozen reference planner. */
export const PLANNERS = ["discovery", "reference"] as const;
export type Planner = (typeof PLANNERS)[number];
export const DEFAULT_PLANNER: Planner = "discovery";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export interface PageRunOptions {
  runId: string;
  /** Opens the page under test, freshly loaded, in a new browser context. */
  open(): Promise<PageSession>;
  evidence: EvidenceStore;
  environment: Environment;
  /** Defaults to DEFAULT_PLANNER. */
  planner?: Planner;
  /** Upper bounds, so a page with many controls can't run away with the budget. */
  maxPointerCandidates?: number;
  maxDialogOpeners?: number;
  /** Tests on inline pages only: their origin isn't the loopback fixture server. */
  allowFixtureApprovals?: boolean;
}

export interface PageRun {
  flows: Flow[];
  observations: Observation[];
  testFailures: TestFailure[];
  traces: TraceStep[];
  plan: Plan;
  approval: PlanApproval;
}

let loaded: { rules: RuleRegistry; guards: Guards; patterns: PatternEntry[] } | undefined;
function knowledge() {
  if (loaded) return loaded;
  const rules = loadRules(join(ROOT, "kb", "rules"));
  if (rules.issues.length > 0) throw new Error(`the rules don't load: ${rules.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  const guards = loadGuards(join(ROOT, "kb", "guards"));
  if (!guards.ok) throw new Error(`the guards don't load: ${guards.issues.join("; ")}`);
  const patterns = loadPatterns(join(ROOT, "kb", "patterns"), rules.registry);
  if (!patterns.ok) throw new Error(`the pattern entries don't load: ${patterns.issues.join("; ")}`);
  loaded = { rules: rules.registry, guards: guards.guards, patterns: patterns.patterns };
  return loaded;
}

/**
 * Discovery's plan for the view. A question or a reason is no plan: the page can't be tested
 * without a person, so the run stops with it rather than guess a classification.
 */
function discoveredPlan(snapshot: Parameters<typeof discoverPlan>[0], options: PlannerOptions, patterns: PatternEntry[], guards: Guards): Plan {
  const discovery = discoverPlan(snapshot, { ...options, patterns, limits: guards.budgets.plan });
  if (discovery.kind === "question") throw new Error(`discovery asks a question instead of planning ${options.url}: ${JSON.stringify(discovery)}`);
  if (discovery.kind === "reason") throw new Error(`discovery gives no plan for ${options.url}: ${discovery.code}: ${discovery.reason} ${discovery.issues.join("; ")}`);
  return discovery.plan;
}

export async function runPage(options: PageRunOptions): Promise<PageRun> {
  const { rules, guards, patterns } = knowledge();
  const planner = options.planner ?? DEFAULT_PLANNER;
  const session = await options.open();
  let plan: Plan;
  let approval: PlanApproval;
  try {
    const { snapshot } = await captureTree(session.page);
    const createdAt = new Date().toISOString();
    const planOptions: PlannerOptions = { planId: `plan_${options.runId}`, url: session.page.url(), createdAt, rules };
    if (options.maxPointerCandidates !== undefined) planOptions.maxPointerCandidates = options.maxPointerCandidates;
    if (options.maxDialogOpeners !== undefined) planOptions.maxDialogOpeners = options.maxDialogOpeners;
    plan = planner === "reference" ? planFor(snapshot, planOptions) : discoveredPlan(snapshot, planOptions, patterns, guards);
    approval = fixtureApproval(plan, snapshot, createdAt);
  } finally {
    await session.close();
  }
  const validation = validatePlan(plan, rules, guards.budgets.plan);
  if (!validation.ok) throw new Error(`the ${planner} planner wrote an invalid plan: ${validation.issues.map((issue) => `${issue.code} at ${issue.path}`).join("; ")}`);
  const run = await runPlan(validation.value, approval, { runId: options.runId, open: options.open, evidence: options.evidence, environment: options.environment, guards, allowFixtureApprovals: options.allowFixtureApprovals ?? false });
  return { ...run, plan, approval };
}
