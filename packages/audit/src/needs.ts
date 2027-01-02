// What each rule needs before audit can judge it. A rule runs only when every one of its needs is
// met; otherwise it is reported as not_tested with the reason of its first unmet need, never as a
// pass. Every rule in kb/rules must have an entry (a test enforces it), so a new rule forces a
// decision here instead of being run or skipped silently. Nothing here says what passes or fails.

/**
 * - view: the current view alone (tree, reading stream, attributes), read-only.
 * - step: an action the team's test performs, captured before and after it.
 * - keyboard: the opt-in keyboard probe (probes.ts), which moves focus on the team's page.
 * - keyboard-focus: focus moved by keyboard, which the keyboard probe's Tab sequence or a step taken
 *   with via: "keyboard" from a focused element gives.
 * - tab-reach: a target reached with Tab and then activated. audit never reaches a target itself,
 *   and auditStep doesn't know how the team's test focused the element it acted on.
 * - paste: the opt-in paste probe, which pastes into empty fields and overwrites the clipboard.
 * - hover: the opt-in hover probe, which moves the pointer onto elements, Tabs through the page and
 *   presses Escape on content that appears.
 * - widgets: the opt-in widget probe, which Tabs through the page and presses navigation keys in tab
 *   lists, listboxes, comboboxes and menu buttons (decision 0059). The widget-keys and state-exposed
 *   rules need it.
 * - inputs: the opt-in input-change probe, which changes each select, radio group and checkbox by
 *   keyboard and puts it back (decision #96). A change may submit a form.
 * - dialog: the dialog-focus probe, which presses Enter on a button to open a dialog. audit never runs
 *   it: it would have to press buttons on the team's page to find openers (decision 0059).
 * - recording: the flash-record probe, which records the view for up to 10 s (decision #102). audit
 *   doesn't run it: no probe option asks for it yet.
 * - layout: the reflow and orientation probes, which resize the window to 320 px wide or turn it to
 *   portrait and put it back (decision #143). audit doesn't run them: it works on the team's page at
 *   the size the team's test set, and no probe option asks for them yet (issue #187).
 * - text-states: the text-resize and text-spacing probes, which put the page at 200% zoom or give it
 *   the 1.4.12 text spacing and put it back (decision #144). audit doesn't run them: it works on the
 *   team's page as the team's test set it, and no probe option asks for them yet (issue #188).
 * - pointer: a real pointer click, which audit never performs.
 * - model: a model pass, which sends the page's text, scrubbed, to Claude: only with model: "claude-code".
 */
export type Need = "view" | "step" | "keyboard" | "keyboard-focus" | "tab-reach" | "paste" | "hover" | "widgets" | "inputs" | "dialog" | "recording" | "layout" | "text-states" | "pointer" | "model";

export const NEEDS: Record<string, readonly Need[]> = {
  "rule.forms.label-present": ["view"],
  "rule.controls.accessible-name": ["view"],
  "rule.forms.input-purpose": ["view"],
  "rule.reading.meaningful-sequence": ["view"],
  "rule.forms.instructions-reachable": ["view"],
  // Confirms only after a real pointer click shows the element acts as a control.
  "rule.controls.role-exposed": ["pointer"],
  "rule.forms.error-described-in-text": ["step"],
  "rule.forms.error-associated": ["step"],
  "rule.forms.redundant-entry": ["step"],
  "rule.status.message-announced": ["step"],
  "rule.forms.error-suggestion": ["step", "model"],
  "rule.labels.descriptive": ["model"],
  // Tab order through the page, or where focus goes after an action taken by keyboard.
  "rule.focus.order": ["keyboard-focus"],
  "rule.focus.visible": ["keyboard"],
  "rule.focus.not-obscured": ["keyboard"],
  "rule.keyboard.no-trap": ["keyboard"],
  // Operable needs a target reached with Tab and activated, which neither audit nor auditStep does.
  "rule.keyboard.operable": ["tab-reach"],
  "rule.auth.paste-allowed": ["paste"],
  "rule.hover.content-on-hover": ["hover"],
  "rule.keyboard.widget-keys": ["widgets"],
  "rule.controls.state-exposed": ["widgets"],
  // Opening a dialog means pressing Enter on a button of the team's page.
  "rule.focus.dialog": ["dialog"],
  // Reads the view's tree alone.
  "rule.tables.structure": ["view"],
  // Records the view's frames for up to 10 s.
  "rule.flash.three-flashes": ["recording"],
  // Read from the view's media facts alone. Without Chromium's AudioVideoTracks launch flag, which
  // audit can't set, a file's sound is often unknown and the rules read inconclusive (decision #172).
  // Their v2 checks (decision #286) also read the speech-check and media-frames probes, which audit
  // doesn't offer, so here they judge as v1 did: never confirmed, and no frame is asked of the model.
  // rule.media.speech-text reads only the speech-check probe, so it is in NOT_OFFERED (probes.ts).
  "rule.media.alternative-present": ["view"],
  "rule.media.captions-present": ["view"],
  "rule.media.description-or-alternative": ["view"],
  "rule.media.audio-description": ["view"],
  "rule.media.live-captions": ["view"],
  // Read from the view's refresh facts alone (decision #172). rule.timing.page-timer needs a fresh
  // load with a fake clock, which audit never offers, so it is in NOT_OFFERED (probes.ts) instead.
  "rule.timing.meta-refresh": ["view"],
  // The window resized to 320 px wide, or turned to portrait, and put back (issue #187).
  "rule.layout.reflow": ["layout"],
  "rule.layout.orientation": ["layout"],
  // The page put at 200% zoom, or given the 1.4.12 spacing, and put back (issue #188).
  "rule.text.resize": ["text-states"],
  "rule.text.spacing": ["text-states"],
  // Read from the view's page and control facts alone, which audit adds to every view it records
  // (decisions #93 and #95, issue #201). 1.4.2 reads the media state when audit reads the view, and
  // again 3 s later while sound plays.
  "rule.page.title": ["view"],
  "rule.page.language": ["view"],
  "rule.media.audio-control": ["view"],
  "rule.page.bypass-blocks": ["view"],
  "rule.controls.label-in-name": ["view"],
  // Read from the view's colour and control facts, which audit adds to every view too (decisions
  // #94 and #95, issue #202).
  "rule.contrast.text-minimum": ["view"],
  "rule.contrast.non-text": ["view"],
  "rule.targets.minimum-size": ["view"],
  // A change of context when focus lands on a Tab stop is watched by the keyboard probe's Tab walk;
  // one when a select, radio group or checkbox changes, by the opt-in input-change probe (decision
  // #96, issue #203).
  "rule.context.on-focus": ["keyboard"],
  "rule.context.on-input": ["inputs"],
  // rule.forms.error-prevention (3.3.4) judges the executor's pay and delete tags, which only a planned
  // run reads, so it is in NOT_OFFERED (probes.ts) too (issue #181).
};

/** Why a rule wasn't run, by its first unmet need. Plain words, for a CI log. */
export const NEED_REASONS: Record<Need, string> = {
  view: "needs a view of the page",
  step: "needs an action captured before and after it, which a view audit doesn't perform",
  keyboard: "needs the opt-in keyboard probe (probes: [\"keyboard\"]), which moves focus on the page",
  "keyboard-focus": "needs focus moved by keyboard: the opt-in keyboard probe, or auditStep with via: \"keyboard\" from a focused element",
  "tab-reach": "needs the target reached with Tab and then activated, which audit doesn't do",
  paste: "needs the opt-in paste probe (probes: [\"paste\"]), which pastes into empty fields and overwrites the clipboard",
  hover: "needs the opt-in hover probe (probes: [\"hover\"]), which moves the pointer onto elements, Tabs through the page and presses Escape on content that appears",
  widgets: "needs the opt-in widget probe (probes: [\"widgets\"]), which Tabs through the page and presses arrows, Home, End and Escape in tab lists, listboxes, comboboxes and menu buttons, and Alt+ArrowDown, ArrowDown or Enter on an opener",
  inputs: "needs the opt-in input-change probe (probes: [\"inputs\"]), which changes each select, radio group and checkbox with one key and puts it back; a change may submit a form",
  dialog: "needs the dialog-focus probe, which presses Enter on a button to open a dialog; audit doesn't run it, because it would press buttons on the page",
  recording: "needs the flash-record probe, which records the view for up to 10 s and counts its flashes; audit doesn't run it",
  layout: "needs the reflow and orientation probes, which resize the window to 320 px wide or turn it to portrait, compare the page with its own layout and put it back; audit doesn't run them, since it works on the page at the size the test set",
  "text-states": "needs the text-resize and text-spacing probes, which put the page at 200% zoom or give every element the 1.4.12 text spacing, compare its text with its own layout and put it back; audit doesn't run them, since it works on the page as the test set it",
  pointer: "needs a pointer click, which audit never performs",
  model: "needs a model pass, which is off by default because it sends the page's text, scrubbed, to Claude; turn it on with model: \"claude-code\" (it uses the claude CLI logged in on this machine)",
};

/** The first need of `ruleId` that `met` doesn't cover, or undefined when it can run. Throws for a rule with no entry. */
export function unmetNeed(ruleId: string, met: ReadonlySet<Need>): Need | undefined {
  const needs = NEEDS[ruleId];
  if (!needs) throw new Error(`${ruleId} has no entry in packages/audit/src/needs.ts: decide what it needs before audit can report on it`);
  return needs.find((need) => !met.has(need));
}
