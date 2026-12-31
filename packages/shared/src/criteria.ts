// The criteria list (format ally-ai.criteria/v1): every WCAG 2.2 A and AA criterion, what Vedilo can
// do for it and which rules cover it. packages/kb loads and checks the file; shared holds the shape.
// The list decides nothing about what counts as a failure: that stays with the rules in kb/rules.

import type { FailureVerdict } from "./types.ts";

export const CRITERIA_FORMAT = "ally-ai.criteria/v1";

/** settle: rules can give a verdict. flag: Vedilo can at most point a person at it. */
export const VEDILO_CAN = ["settle", "flag"] as const;
export type VediloCan = (typeof VEDILO_CAN)[number];

export const CRITERION_LEVELS = ["A", "AA"] as const;
export type CriterionLevel = (typeof CRITERION_LEVELS)[number];

interface CriterionBase {
  /** The WCAG number, such as "1.3.1". */
  id: string;
  title: string;
  level: CriterionLevel;
  /** The W3C Understanding page. */
  url: string;
  /** Ids of the rules in kb/rules that test this criterion. */
  rules: string[];
}

export interface SettleCriterion extends CriterionBase {
  vediloCan: "settle";
}

export interface FlagCriterion extends CriterionBase {
  vediloCan: "flag";
  /** One line: why a person decides this criterion. */
  personReason: string;
  /** One line: what the person looks at. */
  lookAt: string;
}

export type Criterion = SettleCriterion | FlagCriterion;

export interface CriteriaList {
  format: typeof CRITERIA_FORMAT;
  /** Bumped on every change to the list, such as a new rule. */
  version: number;
  criteria: Criterion[];
}

/** A criterion's status from the list and the loaded rules alone, before any run. */
export const CRITERION_STATUSES = ["settled", "flagged only", "needs a person", "not built yet"] as const;
export type CriterionStatus = (typeof CRITERION_STATUSES)[number];

export interface CriterionStatusRow {
  criterion: Criterion;
  status: CriterionStatus;
  /** The loaded rules whose latest version names this criterion. */
  ruleIds: string[];
  /** Set when PHASE1_CRITERIA caps the criterion below a confirmed failure: it still counts as settled. */
  strongestVerdict?: FailureVerdict;
}
