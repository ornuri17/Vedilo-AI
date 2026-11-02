// The contract between a deterministic check and the judgment pipeline.

import type { A11ySnapshot, EvidenceRef, EvidenceStrength, Observation, Rule } from "@ally-ai/shared";

export type ResultVerdict = "confirmed_failure" | "suspected_failure" | "pass" | "inconclusive";

/** One verdict a check reached, at one place, from one observation. */
export interface CheckResult {
  ruleId: string;
  ruleVersion: number;
  /** The rule's criteria this verdict is about; a subset of rule.wcag. */
  criteria: string[];
  verdict: ResultVerdict;
  /** The observation the verdict was reached in: flow, step, scenario and its evidence. */
  observation: Observation;
  /** The node the verdict is about, with the snapshot it was read from; absent for page-wide verdicts. */
  element?: { key: string; snapshot: A11ySnapshot };
  expected: string;
  observed: string;
  /** Evidence specific to this verdict, beyond the observation's own. */
  evidence: EvidenceRef[];
  assumptions: string[];
  /** 0..1: how sure the check is that the rule applies here. */
  confidence: number;
  strength: EvidenceStrength;
  /** Set when the defect stops a keyboard user completing the flow (severity escalation). */
  blocksKeyboardCompletion?: boolean;
}

export interface Check {
  ruleId: string;
  ruleVersion: number;
  /** Every verdict this check can return. Failure verdicts must be defined by the rule's requiredEvidence. */
  emits: ResultVerdict[];
  /** Judges one page run. `observations` are in the order the harness ran them. */
  run(observations: Observation[], rule: Rule): CheckResult[];
}
