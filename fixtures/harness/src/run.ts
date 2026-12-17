// Runs one benchmark page through the milestone 3 pipeline: the reference planner writes a plan
// from the initial view, a fixture approval binds to it, and the executor carries it out under
// guards. Nothing here knows which page it runs on or what is expected of it (milestone 2
// condition 1). Each flow starts from a freshly loaded page in a fresh browser context.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureTree, type EvidenceStore } from "@ally-ai/capture";
import { runPlan, type PageSession } from "@ally-ai/executor";
import { loadGuards, loadRules, type Guards } from "@ally-ai/kb";
import { validatePlan, type Environment, type Observation, type Plan, type PlanApproval, type TestFailure, type TraceStep } from "@ally-ai/shared";
import type { Flow } from "@ally-ai/benchmark";
import { fixtureApproval, planFor } from "./planner.ts";

export type { PageSession };

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export interface PageRunOptions {
  runId: string;
  /** Opens the page under test, freshly loaded, in a new browser context. */
  open(): Promise<PageSession>;
  evidence: EvidenceStore;
  environment: Environment;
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

let loaded: { rules: ReturnType<typeof loadRules>["registry"]; guards: Guards } | undefined;
function knowledge() {
  if (loaded) return loaded;
  const rules = loadRules(join(ROOT, "kb", "rules"));
  if (rules.issues.length > 0) throw new Error(`the rules don't load: ${rules.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  const guards = loadGuards(join(ROOT, "kb", "guards"));
  if (!guards.ok) throw new Error(`the guards don't load: ${guards.issues.join("; ")}`);
  loaded = { rules: rules.registry, guards: guards.guards };
  return loaded;
}

export async function runPage(options: PageRunOptions): Promise<PageRun> {
  const { rules, guards } = knowledge();
  const session = await options.open();
  let plan: Plan;
  let approval: PlanApproval;
  try {
    const { snapshot } = await captureTree(session.page);
    const createdAt = new Date().toISOString();
    const planOptions = { planId: `plan_${options.runId}`, url: session.page.url(), createdAt, rules };
    if (options.maxPointerCandidates !== undefined) Object.assign(planOptions, { maxPointerCandidates: options.maxPointerCandidates });
    if (options.maxDialogOpeners !== undefined) Object.assign(planOptions, { maxDialogOpeners: options.maxDialogOpeners });
    plan = planFor(snapshot, planOptions);
    approval = fixtureApproval(plan, snapshot, createdAt);
  } finally {
    await session.close();
  }
  const validation = validatePlan(plan, rules, guards.budgets.plan);
  if (!validation.ok) throw new Error(`the reference planner wrote an invalid plan: ${validation.issues.map((issue) => `${issue.code} at ${issue.path}`).join("; ")}`);
  const run = await runPlan(validation.value, approval, { runId: options.runId, open: options.open, evidence: options.evidence, environment: options.environment, guards, allowFixtureApprovals: options.allowFixtureApprovals ?? false });
  return { ...run, plan, approval };
}
