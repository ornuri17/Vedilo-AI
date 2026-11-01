// The rule file format (kb/rules/README.md). packages/kb loads and validates rule files;
// shared only needs the shape and a way to look rules up, so it never imports kb.
// A rule holds judgment only. Which fixtures exercise it is derived from the fixtures'
// expected.json into kb/rules/coverage.json, so a published version never has to change.

import type { EvidenceStrength } from "./types.ts";

export type RuleVerdict = "confirmed_failure" | "suspected_failure" | "pass";

export interface Rule {
  id: string;
  version: number;
  wcag: string[];
  appliesWhen: string[];
  preconditions: string[];
  requiredEvidence: Partial<Record<RuleVerdict, string[]>>;
  acceptedImplementations: string[];
  notThisRule: string[];
  inconclusiveWhen: string[];
  limitations: string[];
  minEvidenceStrength: EvidenceStrength;
}

export interface RuleLookup {
  get(id: string, version: number): Rule | undefined;
  has(id: string): boolean;
}

/** True when the rule states the evidence a verdict needs; a verdict is allowed only then. */
export function ruleDefinesVerdict(rule: Rule, verdict: RuleVerdict): boolean {
  return (rule.requiredEvidence[verdict]?.length ?? 0) > 0;
}
