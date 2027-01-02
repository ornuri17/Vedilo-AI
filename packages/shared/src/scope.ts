// Phase 1 WCAG scope from docs/poc-spec.md ("WCAG scope"): the criteria in scope, and the strongest
// verdict that tree evidence can support for each. Anything above a cap needs a person or phase 2.

import type { EvidenceStrength, FailureVerdict } from "./types.ts";

export const EVIDENCE_STRENGTHS = [
  "dom",
  "browser_interaction",
  "human_reproduced",
  "at_verified",
] as const satisfies readonly EvidenceStrength[];

/** The weakest strength that lifts a phase 1 cap: a person reproduced it, or phase 2 verified it. */
export const CAP_LIFTING_STRENGTH: EvidenceStrength = "human_reproduced";

export function strengthRank(strength: EvidenceStrength): number {
  return EVIDENCE_STRENGTHS.indexOf(strength);
}

/** True when `actual` is at least as strong as `required`. */
export function meetsStrength(actual: EvidenceStrength, required: EvidenceStrength): boolean {
  return strengthRank(actual) >= strengthRank(required);
}

export interface Phase1Criterion {
  id: string;
  title: string;
  level: "A" | "AA";
  method: string;
  /** Highest verdict phase 1 tree evidence can support. */
  cap: FailureVerdict;
  /**
   * Set on a criterion Vedilo can at most flag (vediloCan: flag in kb/criteria): a clean check never
   * reads pass on it, a person decides. checkCriteria keeps it on exactly those rows. Decision 0054.
   */
  noPass?: true;
}

export const PHASE1_CRITERIA: readonly Phase1Criterion[] = [
  { id: "1.2.1", title: "Audio-only and Video-only (Prerecorded)", level: "A", method: "Each audio and video element read from the page: prerecorded audio-only or video-only content with no link, button, ARIA reference or text track near it that may lead to an alternative; confirmed, for the part played, only for audio whose speech the speech check heard with no transcript or text alternative anywhere on the page", cap: "confirmed_failure", noPass: true },
  { id: "1.2.2", title: "Captions (Prerecorded)", level: "A", method: "Each prerecorded video with sound read from the page: no captions track, and nothing near it that may lead to captions; confirmed, for the part played, only when the speech check heard speech in it and the model sees no captions burned into frames sampled over that speech", cap: "confirmed_failure", noPass: true },
  { id: "1.2.3", title: "Audio Description or Media Alternative (Prerecorded)", level: "A", method: "Each prerecorded video with sound read from the page: no descriptions track, and nothing near it that may lead to a description or an alternative; the model's flag for information shown in its frames and never said is noted, never raising the verdict", cap: "suspected_failure", noPass: true },
  { id: "1.2.4", title: "Captions (Live)", level: "AA", method: "Each live stream with sound and a picture read from the page: no captions track, and nothing near it that may turn captions on", cap: "suspected_failure", noPass: true },
  { id: "1.2.5", title: "Audio Description (Prerecorded)", level: "AA", method: "Each prerecorded video with sound read from the page: no descriptions track, and nothing near it, or only text tied by an ARIA reference; the model's flag for information shown in its frames and never said is noted, never raising the verdict", cap: "suspected_failure", noPass: true },
  { id: "1.3.1", title: "Info and Relationships", level: "A", method: "Labels, groups and error associations exposed in the tree", cap: "confirmed_failure" },
  { id: "1.3.2", title: "Meaningful Sequence", level: "A", method: "Reading stream compared with visual order", cap: "suspected_failure" },
  { id: "1.3.4", title: "Orientation", level: "AA", method: "The view put in the other orientation (the desktop size turned on its side) and compared with the run's own layout: a quarter turn the page gives itself there, and content it shows in its own orientation and not in the other", cap: "confirmed_failure" },
  { id: "1.3.5", title: "Identify Input Purpose", level: "AA", method: "autocomplete tokens on fields matching a listed purpose", cap: "confirmed_failure" },
  { id: "1.4.2", title: "Audio Control", level: "A", method: "Each audio and video element read from the page, and read again 3 s later while it plays with sound: sound that plays on its own for more than 3 s, or on a loop, with no browser controls and no control on the page whose name says it pauses, stops or mutes sound", cap: "confirmed_failure" },
  { id: "1.4.3", title: "Contrast (Minimum)", level: "AA", method: "Each visible text's colour, with its opacities, read from computed styles against its background worked out over its ancestors: under 4.5:1, or under 3:1 for large text (24 px, or 18.67 px bold); text in a disabled control is exempt, and text over an image, a gradient or anything else computed styles can't show is inconclusive, once per page", cap: "confirmed_failure" },
  { id: "1.4.4", title: "Resize Text", level: "AA", method: "The view put at 200% browser zoom in the run's own window and its text compared with the run's own layout: text a box or the view's edge cuts off, and texts that overlap, there and not at 100%", cap: "suspected_failure" },
  { id: "1.4.10", title: "Reflow", level: "AA", method: "The view put at 320 CSS px wide and compared with the run's own layout: text past the page's edge with the page scrolling sideways, outside tables, images, maps and toolbars, and content shown at the run's size and not at 320", cap: "confirmed_failure" },
  { id: "1.4.11", title: "Non-text Contrast", level: "AA", method: "Each visible field's and icon-only button's border sides, outline and fill read from computed styles against the background around it: none has 3:1; a browser-drawn checkbox or radio and a button that shows text get no verdict, and a background computed styles can't show, a box shadow or an icon-only button with no 3:1 boundary is inconclusive, once per page", cap: "suspected_failure" },
  { id: "1.4.12", title: "Text Spacing", level: "AA", method: "The 1.4.12 text spacing applied to every element of the view and its text compared with the page's own spacing: text a box or the view's edge cuts off, and texts that overlap, there and not without it", cap: "suspected_failure" },
  { id: "1.4.13", title: "Content on Hover or Focus", level: "AA", method: "Pointer moved onto elements and Tab through the view; content that appears is tested for persistent, hoverable and dismissible by Escape", cap: "suspected_failure" },
  { id: "2.1.1", title: "Keyboard", level: "A", method: "Flow completed with keyboard only", cap: "confirmed_failure" },
  { id: "2.1.2", title: "No Keyboard Trap", level: "A", method: "Focus can leave every component by standard keys", cap: "confirmed_failure" },
  { id: "2.2.1", title: "Timing Adjustable", level: "A", method: "The view's meta refresh read from the page (W3C failures F40 and F41), and the page loaded again with a fake clock whose own timers are moved forward up to 20 hours: a navigation, or a dialog the model reads as out of time with no way to extend", cap: "confirmed_failure", noPass: true },
  { id: "2.3.1", title: "Three Flashes or Below Threshold", level: "A", method: "The view recorded for up to 10 s; flashes counted per second against the general and red flash thresholds over a 341 by 256 px field", cap: "confirmed_failure", noPass: true },
  { id: "2.4.1", title: "Bypass Blocks", level: "A", method: "The reading stream and the page's in-page links: a block of 5 or more links before the content, with no main landmark, no heading and no skip link to an element that exists", cap: "suspected_failure" },
  { id: "2.4.2", title: "Page Titled", level: "A", method: "The page's title read from the document: a missing or blank title", cap: "confirmed_failure" },
  { id: "2.4.3", title: "Focus Order", level: "A", method: "Tab sequence and focus after actions, judged against the rule", cap: "suspected_failure" },
  { id: "2.4.6", title: "Headings and Labels", level: "AA", method: "LLM judges whether labels describe purpose", cap: "suspected_failure" },
  { id: "2.4.7", title: "Focus Visible", level: "AA", method: "Computed focus styles plus screenshot", cap: "suspected_failure" },
  { id: "2.4.11", title: "Focus Not Obscured (Minimum)", level: "AA", method: "Focused element's box compared with overlay boxes", cap: "confirmed_failure" },
  { id: "2.5.3", title: "Label in Name", level: "A", method: "Each control's visible label, read from its own text or label element, compared with its accessible name: the name doesn't contain the label's text as whole words, case, punctuation and symbols aside", cap: "confirmed_failure" },
  { id: "2.5.8", title: "Target Size (Minimum)", level: "AA", method: "Each target's box in the view's tree: under 24 by 24 CSS px, and a 24 px circle centred on it meets another target or another small target's circle; a target in a sentence or sized by the browser is exempt, and one that may be essential, have an equivalent or take clicks outside its box is inconclusive, once per page", cap: "suspected_failure" },
  { id: "3.1.1", title: "Language of Page", level: "A", method: "The lang attribute of <html> read from the page: missing, empty, or not a well-formed language tag whose language the platform knows", cap: "confirmed_failure" },
  { id: "3.2.1", title: "On Focus", level: "A", method: "The tab walk's change-of-context watch at each stop when focus lands there: focus moved on without a key press, a new page or window opened, a form sent or a new document loaded; a change that keeps the document counts only when the same Tab makes it again (after Escape closes a modal dialog it opened) and the page makes none by itself with no key pressed, and a URL changed in place, a submit the page handles in place, a change not made again, a frame, or a walk at its cap or ended with a modal dialog the page opened still open is inconclusive", cap: "suspected_failure" },
  { id: "3.2.2", title: "On Input", level: "A", method: "Each select, radio group and checkbox changed with one key and put back, with the same watch: a change of context its change makes, counting only when the same change makes it again and the page makes none by itself with no key pressed; a control with a description that may warn of it, a URL changed in place, a submit the page handles in place, or a control not changed is inconclusive", cap: "suspected_failure" },
  { id: "3.3.1", title: "Error Identification", level: "A", method: "Error described in text and names the field", cap: "confirmed_failure" },
  { id: "3.3.2", title: "Labels or Instructions", level: "A", method: "Label or instruction present for each input", cap: "confirmed_failure" },
  { id: "3.3.3", title: "Error Suggestion", level: "AA", method: "LLM judges whether the error says how to fix it", cap: "suspected_failure" },
  { id: "3.3.4", title: "Error Prevention (Legal, Financial, Data)", level: "AA", method: "The controls on each view whose name would pay or delete, and the submit of a form with card fields, tagged and never pressed; code clears one that opens a popup or sits in a form with a checkbox, and the LLM judges from the view's names whether the rest commit with no review, confirmation or undo shown", cap: "suspected_failure", noPass: true },
  { id: "3.3.7", title: "Redundant Entry", level: "A", method: "Same information requested twice in one flow", cap: "suspected_failure" },
  { id: "3.3.8", title: "Accessible Authentication (Minimum)", level: "AA", method: "Paste and password managers allowed; CAPTCHA assessed separately", cap: "suspected_failure" },
  { id: "4.1.2", title: "Name, Role, Value", level: "A", method: "Every interactive element exposes name, role and state", cap: "confirmed_failure" },
  { id: "4.1.3", title: "Status Messages", level: "AA", method: "Role or live region on genuine status messages", cap: "suspected_failure" },
];

const criteriaById = new Map(PHASE1_CRITERIA.map((criterion) => [criterion.id, criterion]));

export function getPhase1Criterion(id: string): Phase1Criterion | undefined {
  return criteriaById.get(id);
}

export function isPhase1Criterion(id: string): boolean {
  return criteriaById.has(id);
}

/** True when `id` is a no-pass criterion of `criteria`, which is PHASE1_CRITERIA unless a test passes its own. */
export function isNoPassCriterion(id: string, criteria: readonly Phase1Criterion[] = PHASE1_CRITERIA): boolean {
  const criterion = criteria === PHASE1_CRITERIA ? criteriaById.get(id) : criteria.find((entry) => entry.id === id);
  return criterion?.noPass === true;
}

/** True when `verdict` is within the criterion's phase 1 cap for evidence of this strength. */
export function withinPhase1Cap(criterionId: string, verdict: FailureVerdict, strength: EvidenceStrength): boolean {
  const criterion = criteriaById.get(criterionId);
  if (!criterion) return false;
  if (verdict === "suspected_failure" || criterion.cap === "confirmed_failure") return true;
  return meetsStrength(strength, CAP_LIFTING_STRENGTH);
}
