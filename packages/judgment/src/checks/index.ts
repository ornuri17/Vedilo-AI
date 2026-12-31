// Every check, one per rule version, and the rules no check covers yet.

import type { Check } from "../types.ts";
import { AUTH_CHECKS } from "./auth.ts";
import { CONTROLS_CHECKS } from "./controls.ts";
import { DESCRIPTIVE_CHECKS } from "./descriptive.ts";
import { ERROR_SUGGESTION_CHECKS } from "./error-suggestion.ts";
import { FOCUS_CHECKS } from "./focus.ts";
import { FLASH_CHECKS } from "./flash.ts";
import { FORMS_CHECKS } from "./forms.ts";
import { contentOnHover } from "./hover.ts";
import { KEYBOARD_CHECKS } from "./keyboard.ts";
import { MEDIA_CHECKS } from "./media.ts";
import { READING_CHECKS } from "./reading.ts";
import { STATUS_CHECKS } from "./status.ts";
import { WIDGET_CHECKS } from "./widgets.ts";

export const CHECKS: Check[] = [
  ...FORMS_CHECKS, ...CONTROLS_CHECKS, ...KEYBOARD_CHECKS, ...FOCUS_CHECKS, ...READING_CHECKS, ...AUTH_CHECKS, ...STATUS_CHECKS,
  ...ERROR_SUGGESTION_CHECKS, ...DESCRIPTIVE_CHECKS, contentOnHover, ...WIDGET_CHECKS, ...FLASH_CHECKS,
  ...MEDIA_CHECKS,
];

/** The checks that never ask a model: for tests on inline pages, which have no recorded answers. */
export const MODEL_FREE_CHECKS: Check[] = CHECKS.filter((check) => !check.usesModel);

/** Rules no check covers yet, reported as not tested. Empty since the 2.4.6 pass (decision 0013). */
export const NOT_TESTED: { ruleId: string; criteria: string[] }[] = [];

export { roleExposedCandidates } from "./controls.ts";
export { pasteApplies } from "./auth.ts";
export { inferPurpose, declaredPurpose, autocompleteToken, PURPOSE_TOKENS } from "./purpose.ts";
export { erroredFields, errorTextFor } from "./util.ts";
export { ERROR_SUGGESTION_PROMPT_VERSION } from "./error-suggestion.ts";
export { DESCRIPTIVE_PROMPT_VERSION } from "./descriptive.ts";
export { contentOnHover };
export { FLASH_CHECKS, threeFlashes } from "./flash.ts";
// Exported but not in CHECKS until their rules are in kb/rules (decision #143).
export { SCREEN_CHECKS, reflow, orientation } from "./layout.ts";
// Exported but not in CHECKS until their rules are in kb/rules (decision #144).
export { TEXT_CHECKS, textResize, textSpacing } from "./text.ts";
// Exported but not in CHECKS until its rule is in kb/rules (decision #103).
export { TIMING_CHECKS, pageTimer, PAGE_TIMER_PROMPT_VERSION } from "./timing.ts";
export { MEDIA_CHECKS, alternativePresent, captionsPresent, descriptionOrAlternative, audioDescription, liveCaptions } from "./media.ts";
// Exported but not in CHECKS until its rule is in kb/rules (decision #172: card L7).
export { REFRESH_CHECKS, metaRefresh, TWENTY_HOURS_S } from "./refresh.ts";
// Exported but not in CHECKS until its rule is in kb/rules (decision #104).
export { ERROR_PREVENTION_CHECKS, errorPrevention, ERROR_PREVENTION_PROMPT_VERSION } from "./error-prevention.ts";
