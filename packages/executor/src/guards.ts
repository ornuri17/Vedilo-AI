// The executor's guards (milestone 3 plan, section 5). Each one reads its versioned definition from
// kb/guards and can only let a step run or stop it. A stop is a test failure or a parked flow, and
// never a finding: guards decide when to stop, and only rules decide what counts as a failure.

import { createHash } from "node:crypto";
import type { Guards } from "@vedilo/kb";
import { actionRiskFloor, DEFAULT_RISKS, NEVER_RISKS, stricterRisk, type A11ySnapshot, type GuardDecision, type PlanAction, type PlanFlow, type RiskClass, type TestFailure } from "@vedilo/shared";
import type { PageResources } from "@vedilo/capture";

export interface Stop {
  reason: TestFailure["reason"];
  detail: string;
}

const isVisible = (snapshot: A11ySnapshot, key: string) => {
  const bounds = snapshot.nodes[key]?.bounds;
  return bounds !== undefined && bounds.width > 0 && bounds.height > 0;
};

/**
 * Auth walls: a CAPTCHA or an SSO page in view. Checked before any step that types or submits, so
 * the agent never acts on a security control. Steps that only read the view still run.
 */
export function authWall(guards: Guards, snapshot: A11ySnapshot, resources: PageResources, planOrigin: string): { decision: GuardDecision; stop?: Stop } {
  const { authWalls } = guards;
  const base = { guard: authWalls.id, version: authWalls.version };
  const url = [...resources.scriptUrls, ...resources.frameUrls].find((entry) => authWalls.matchesCaptchaUrl(entry));
  if (url) return stop(base, "captcha", `a CAPTCHA service is loaded on the view (${new URL(url).host})`);
  if (resources.classesPresent.length > 0) return stop(base, "captcha", `the view holds a CAPTCHA widget (class ${resources.classesPresent[0]})`);
  const text = snapshot.order.find((key) => {
    if (!isVisible(snapshot, key)) return false;
    const node = snapshot.nodes[key]!;
    return authWalls.matchesChallengeText(node.name) || (node.text !== undefined && authWalls.matchesChallengeText(node.text));
  });
  if (text) return stop(base, "captcha", "visible text on the view asks for a CAPTCHA's test");
  if (authWalls.sso.crossOriginPasswordField && originOf(resources.url) !== planOrigin) {
    const password = snapshot.order.some((key) => isVisible(snapshot, key) && snapshot.nodes[key]!.dom?.attributes.type === "password");
    if (password) return stop(base, "sso", `the flow reached another origin (${originOf(resources.url)}) that asks for a password`);
  }
  return { decision: { ...base, result: "pass" } };
}

function stop(base: { guard: string; version: number }, reason: Stop["reason"], detail: string) {
  return { decision: { ...base, result: "stop" as const, detail }, stop: { reason, detail } };
}

export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** The risk classes a flow may use: read, type and submit, plus what it names, never delete or pay. */
export function allowedRisks(flow: PlanFlow): RiskClass[] {
  return [...new Set([...DEFAULT_RISKS, ...flow.allowedSensitiveActions])].filter((risk) => !NEVER_RISKS.includes(risk));
}

/**
 * The risk floor: the stricter of the declared class, the class the action carries (typing is
 * type, activating is submit), and the class inferred from the activated control's name. Without
 * `target`, only the declared class and the action count: that is the floor before resolution.
 */
export function riskFor(guards: Guards, flow: PlanFlow, declared: RiskClass, action: PlanAction, target?: { role: string; name: string }) {
  const fromAction = actionRiskFloor(action);
  const fromName = target ? guards.risk.floorFor(target.role, target.name) : undefined;
  let effective = stricterRisk(declared, fromAction);
  if (fromName) effective = stricterRisk(effective, fromName);
  const inferred = fromName ? stricterRisk(fromAction, fromName) : fromAction;
  const allowed = allowedRisks(flow);
  const ok = allowed.includes(effective);
  const decision: GuardDecision = { guard: guards.risk.id, version: guards.risk.version, result: ok ? "pass" : "stop" };
  const risk = { declared, effective, allowed, inferred };
  if (ok) return { decision, risk };
  const name = target ? ` ${target.role} "${target.name}"` : "";
  const why = effective === declared ? "" : fromName && effective === fromName ? ` (inferred from its name; the plan declared ${declared})` : ` (carried by the ${action.type} action; the plan declared ${declared})`;
  const detail = `activating${name} is ${effective}${why}, which the flow doesn't allow`;
  return { decision: { ...decision, detail }, risk, stop: { reason: "blocked_risk_class" as const, detail } };
}

/** A view's state fingerprint: its URL plus a hash of its visible nodes' semantic keys. */
export function stateFingerprint(url: string, snapshot: A11ySnapshot): string {
  const keys = snapshot.order.filter((key) => isVisible(snapshot, key)).sort();
  return `${url.split("#")[0]}#${createHash("sha256").update(keys.join("\n")).digest("hex").slice(0, 16)}`;
}

/** Loop detection: stops a flow once the same state has been seen `maxRepeats` times. */
export class LoopGuard {
  private readonly seen = new Map<string, number>();
  private readonly guards: Guards;
  constructor(guards: Guards) {
    this.guards = guards;
  }

  record(fingerprint: string): { decision: GuardDecision; stop?: Stop } {
    const count = (this.seen.get(fingerprint) ?? 0) + 1;
    this.seen.set(fingerprint, count);
    const base = { guard: this.guards.budgets.id, version: this.guards.budgets.version };
    if (count < this.guards.budgets.loop.maxRepeats) return { decision: { ...base, result: "pass" } };
    const detail = `loop: the same view state was reached ${count} times`;
    return { decision: { ...base, result: "stop", detail }, stop: { reason: "budget_exceeded", detail } };
  }
}

/**
 * Per-flow budgets: steps and wall time. LLM calls are 0 in milestone 3 and checked all the same.
 * `startedAt` is moved on by the time steps spent outside the browser on a program with caps of its
 * own (the transcriber, decision 286-speech-flow-budget), so the wall time is the browser's.
 */
export function budget(guards: Guards, used: { steps: number; startedAt: number; llmCalls: number }): { decision: GuardDecision; stop?: Stop } {
  const { perFlow } = guards.budgets;
  const base = { guard: guards.budgets.id, version: guards.budgets.version };
  const over =
    used.steps >= perFlow.maxSteps ? `the flow used its ${perFlow.maxSteps} steps`
    : Date.now() - used.startedAt >= perFlow.maxWallMs ? `the flow used its ${perFlow.maxWallMs / 1000} s`
    : used.llmCalls > perFlow.maxLlmCalls ? `the flow used more than ${perFlow.maxLlmCalls} LLM calls`
    : undefined;
  if (!over) return { decision: { ...base, result: "pass" } };
  return { decision: { ...base, result: "stop", detail: over }, stop: { reason: "budget_exceeded", detail: over } };
}

/** The settle budgets a step may use: its own, with the retry capped by the budgets guard. */
export function settleBudgets(guards: Guards, step: { settleBudgetMs: number; retryBudgetMs?: number }) {
  const cap = Math.round(step.settleBudgetMs * guards.budgets.settle.maxRetryFactor);
  return { budgetMs: step.settleBudgetMs, retryBudgetMs: Math.min(step.retryBudgetMs ?? cap, cap) };
}
