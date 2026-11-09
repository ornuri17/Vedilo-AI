// Every deterministic check, one per rule version, and the rules no check covers yet.

import type { Check } from "../types.ts";
import { AUTH_CHECKS } from "./auth.ts";
import { CONTROLS_CHECKS } from "./controls.ts";
import { FOCUS_CHECKS } from "./focus.ts";
import { FORMS_CHECKS } from "./forms.ts";
import { KEYBOARD_CHECKS } from "./keyboard.ts";
import { READING_CHECKS } from "./reading.ts";
import { STATUS_CHECKS } from "./status.ts";

export const CHECKS: Check[] = [...FORMS_CHECKS, ...CONTROLS_CHECKS, ...KEYBOARD_CHECKS, ...FOCUS_CHECKS, ...READING_CHECKS, ...AUTH_CHECKS, ...STATUS_CHECKS];

/** Rules whose judgment is semantic and waits for the LLM pass (milestone 4): reported as not tested. */
export const NOT_TESTED: { ruleId: string; criteria: string[] }[] = [
  { ruleId: "rule.labels.descriptive", criteria: ["2.4.6"] },
  { ruleId: "rule.forms.error-suggestion", criteria: ["3.3.3"] },
];

export { roleExposedCandidates } from "./controls.ts";
export { inferPurpose, declaredPurpose, autocompleteToken, PURPOSE_TOKENS } from "./purpose.ts";
export { erroredFields } from "./util.ts";
