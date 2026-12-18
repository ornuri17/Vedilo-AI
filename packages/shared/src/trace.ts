// The trace per step (architecture brief, "Trace per step"; milestone 3 plan, section 6). The
// trace is the audit log of what the executor did and why. It records decisions about where and
// when to act, never verdicts. It is scrubbed before it is stored, like all evidence.

import type { EvidenceRef } from "./types.ts";
import type { SettleResult, TargetRef } from "./observation.ts";
import type { Condition, PlanAction, RiskClass } from "./plan.ts";

export interface GuardDecision {
  guard: string;
  version: number;
  /** "pass" lets the step run; anything else stopped it. */
  result: "pass" | "stop";
  detail?: string;
}

export interface ConditionResult {
  condition: Condition;
  held: boolean;
}

export interface TraceStep {
  runId: string;
  planId: string;
  flowId: string;
  stepId: string;
  /** The plan step this ran, which differs from stepId when onNewView steps repeat. */
  planStepId: string;
  intent: string;
  target?: TargetRef;
  resolution?: { key?: string; treePath?: string; matches: number; outcome: "resolved" | "target_not_found" | "ambiguous_target" | "target_disabled" | "view-level" };
  /** View-level steps: the targets discovery found on the live view, by role and name. */
  viewTargets?: TargetRef[];
  focus?: { method: "keyboard" | "implicit-submit" | "pointer" | "none"; presses?: number; landed: boolean };
  /** The action as planned. Typed values are never recorded: only their source. */
  action: PlanAction;
  risk: { declared: RiskClass; inferred?: RiskClass; effective: RiskClass; allowed: RiskClass[] };
  guards: GuardDecision[];
  pre: ConditionResult[];
  post: ConditionResult[];
  settle?: SettleResult;
  evidence: EvidenceRef[];
  deviation: { tier: 0 | 2; reason: string } | null;
  outcome: "ran" | "stopped" | "skipped";
  timings: { startedAt: string; elapsedMs: number };
  /** Deterministic reasons for each decision, such as "resolved by role and name, 1 match". */
  reasoning: string[];
  llmCalls: number;
}
