// Every check, one per rule version, and the rules no check covers yet.

import type { Check } from "../types.ts";
import { AUTH_CHECKS } from "./auth.ts";
import { CONTEXT_CHECKS } from "./context.ts";
import { CONTRAST_CHECKS } from "./contrast.ts";
import { CONTROLS_CHECKS } from "./controls.ts";
import { DESCRIPTIVE_CHECKS } from "./descriptive.ts";
import { ERROR_PREVENTION_CHECKS } from "./error-prevention.ts";
import { ERROR_SUGGESTION_CHECKS } from "./error-suggestion.ts";
import { FOCUS_CHECKS } from "./focus.ts";
import { FLASH_CHECKS } from "./flash.ts";
import { FORMS_CHECKS } from "./forms.ts";
import { contentOnHover } from "./hover.ts";
import { KEYBOARD_CHECKS } from "./keyboard.ts";
import { LABEL_CHECKS } from "./label-in-name.ts";
import { SCREEN_CHECKS } from "./layout.ts";
import { MEDIA_V2_CHECKS } from "./media-verdicts.ts";
import { PAGE_CHECKS } from "./page.ts";
import { READING_CHECKS } from "./reading.ts";
import { REFRESH_CHECKS } from "./refresh.ts";
import { STATUS_CHECKS } from "./status.ts";
import { TARGET_CHECKS } from "./targets.ts";
import { TEXT_CHECKS } from "./text.ts";
import { TIMING_CHECKS } from "./timing.ts";
import { WIDGET_CHECKS } from "./widgets.ts";

export const CHECKS: Check[] = [
  ...FORMS_CHECKS, ...CONTROLS_CHECKS, ...KEYBOARD_CHECKS, ...FOCUS_CHECKS, ...READING_CHECKS, ...AUTH_CHECKS, ...STATUS_CHECKS,
  ...ERROR_SUGGESTION_CHECKS, ...DESCRIPTIVE_CHECKS, contentOnHover, ...WIDGET_CHECKS, ...FLASH_CHECKS,
  ...MEDIA_V2_CHECKS, ...REFRESH_CHECKS, ...TIMING_CHECKS, ...ERROR_PREVENTION_CHECKS, ...SCREEN_CHECKS, ...TEXT_CHECKS,
  ...PAGE_CHECKS, ...LABEL_CHECKS, ...CONTRAST_CHECKS, ...TARGET_CHECKS,
  ...CONTEXT_CHECKS,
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
export { SCREEN_CHECKS, reflow, orientation } from "./layout.ts";
export { TEXT_CHECKS, textResize, textSpacing } from "./text.ts";
export { TIMING_CHECKS, pageTimer, PAGE_TIMER_PROMPT_VERSION } from "./timing.ts";
export { MEDIA_CHECKS, alternativePresent, captionsPresent, descriptionOrAlternative, audioDescription, liveCaptions } from "./media.ts";
// The frame questions that the 1.2.x v2 checks ask (decisions #272 and #286).
export { askMediaFrames, MEDIA_FRAMES_INSTRUCTIONS, MEDIA_FRAMES_PROMPT_VERSION, MEDIA_FRAMES_QUESTION_IDS, type MediaFramesAnswer, type MediaFramesElement, type MediaFrameFact, type MediaFramesOutcome, type MediaFramesRule } from "./media-frames.ts";
export { REFRESH_CHECKS, metaRefresh, TWENTY_HOURS_S } from "./refresh.ts";
export { ERROR_PREVENTION_CHECKS, errorPrevention, ERROR_PREVENTION_PROMPT_VERSION } from "./error-prevention.ts";
// The 1.2.x v2 checks over the media facts and the speech and frame answers (decisions #285 and #286); MEDIA_V2_CHECKS is in CHECKS.
export { MEDIA_V2_CHECKS, MEDIA_VERDICT_CHECKS, MEDIA_FRAMES_RULE, alternativePresentV2, captionsPresentV2, speechCaptions, speechTranscript, descriptionOrAlternativeSeen, audioDescriptionSeen, withShownNeverSaid, withSpeech } from "./media-verdicts.ts";
// Not in CHECKS yet: rule.media.speech-text comes with fx-86, the fixture that exercises it (#286, the PR after #304).
export { SPEECH_CHECKS, speechText } from "./speech.ts";
