// The contract between a deterministic check and the judgment pipeline.

import type { A11ySnapshot, EvidenceRef, EvidenceStrength, Observation, ProbeResult, Rule, RunState } from "@vedilo/shared";
import type { ModelPort } from "./model/types.ts";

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
  /** The run state the verdict was reached in, when it differs from the observation's (a probe that switched state). Defaults to observation.environment.state. */
  state?: RunState;
}

/** What `judge` hands every check for one run. The model port is made on first use, so a run with no model check never loads it. */
export interface RunContext {
  model(): ModelPort;
}

export interface Check {
  ruleId: string;
  ruleVersion: number;
  /** Every verdict this check can return. Failure verdicts must be defined by the rule's requiredEvidence. */
  emits: ResultVerdict[];
  /** True for a check that asks the model port. Such a check needs a recorded answer for every question it asks. */
  usesModel?: boolean;
  /**
   * For a check that uses the model only about some probes' results (decision #286): those probe
   * kinds. A run that records none of them gets the check's verdicts with no question asked.
   */
  modelOver?: readonly ProbeResult["kind"][];
  /**
   * True for a check that uses the model only to add to a finding's assumptions and evidence, never to
   * change a verdict (the 1.2.3 and 1.2.5 "shown, never said" flag, decision #286). The benchmark scores
   * it as any other rule, not as a model-judged one.
   */
  modelFlagsOnly?: true;
  /**
   * True for a check that gives a failure verdict only when its rule defines it, and steps down to
   * the next one the rule defines (decision #285): its `emits` may then list a failure verdict the rule
   * leaves out. Every result is still checked against the rule.
   */
  verdictsFromRule?: boolean;
  /** Judges one page run. `observations` are in the order the harness ran them. */
  run(observations: Observation[], rule: Rule, context?: RunContext): CheckResult[];
}
