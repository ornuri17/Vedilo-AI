---
id: pattern.views.any-view
scope: pattern
appliesTo: [any]
provenance:
  author: engineer
  derivedFrom: [reference planner scenario-to-rule map, fixtures/harness/src/planner.ts]
status: active
version: 13
signals: []
intents:
  - scenario: initial-state
    goal: Read the view as loaded
    requires: []
    rules:
      - rule.forms.label-present
      - rule.controls.accessible-name
      - rule.controls.role-exposed
      - rule.reading.meaningful-sequence
      - rule.forms.instructions-reachable
      - rule.forms.input-purpose
      - rule.labels.descriptive
      - rule.hover.content-on-hover
      - rule.tables.structure
      - rule.flash.three-flashes
      - rule.media.alternative-present
      - rule.media.captions-present
      - rule.media.description-or-alternative
      - rule.media.audio-description
      - rule.media.live-captions
      - rule.media.speech-text
      - rule.timing.meta-refresh
      - rule.timing.page-timer
      - rule.forms.error-prevention
      - rule.layout.reflow
      - rule.layout.orientation
      - rule.text.resize
      - rule.text.spacing
      - rule.page.title
      - rule.page.language
      - rule.media.audio-control
      - rule.page.bypass-blocks
      - rule.controls.label-in-name
      - rule.contrast.text-minimum
      - rule.contrast.non-text
      - rule.targets.minimum-size
  - scenario: keyboard-traversal
    goal: Move through the view with Tab and Shift+Tab
    requires: []
    rules:
      - rule.keyboard.operable
      - rule.focus.order
      - rule.focus.visible
      - rule.focus.not-obscured
      - rule.keyboard.widget-keys
      - rule.controls.state-exposed
      - rule.context.on-focus
  - scenario: open-dialog
    goal: Open a dialog and try to leave it by keyboard
    requires: [has-dialog-opener]
    rules:
      - rule.keyboard.no-trap
      - rule.focus.order
      - rule.focus.dialog
---

# Any view

The flows every view gets, whatever it is classified as. It has no signals, so it is never a classification; its intents join the matched entry's.

- **Initial state.** The view as loaded, read in order, then the pointer moved onto its elements and Tab through it, testing content that appears on hover or focus, then the view recorded for up to 10 s and its flashes counted. Then the view's facts are read, its audio and video elements are judged for an alternative, captions and an audio description (1.2.1 to 1.2.5), and its meta refresh for a time limit (2.2.1). The same facts settle the page itself: it has a title (2.4.2) and a valid language on `<html>` (3.1.1), sound that plays on its own for more than 3 s can be paused or turned down (1.4.2), a block of links before the content has a way past it (2.4.1), and each control's name contains the text of its visible label (2.5.3). They also settle colour and size: each visible text has 4.5:1 against its background, or 3:1 when large (1.4.3), each field's boundary has 3:1 against what is around it (1.4.11), and each target is 24 by 24 CSS px or spaced from the others (2.5.8). Then the page is loaded again in a context of its own with a fake clock, and its own timers are moved forward up to 20 hours: a redirect, or a dialog that says time ran out with no way to extend it, is a time limit (2.2.1). Then the page is put at 320 CSS px wide and in the other orientation, each compared with its own layout and put back: text past the page's edge, content that is lost, or a page that turns itself (1.4.10 and 1.3.4). Then the page is put at 200% zoom and given the 1.4.12 text spacing, each compared with its own layout and put back: text a box or the view's edge cuts off, or texts that overlap, there and not in the page's own layout (1.4.4 and 1.4.12). The media get a flow of their own, on a fresh page with the flow's own wall budget: each audio and video element is started by keyboard (Space on its own controls, or on a button named Play near it), its audio is transcribed on the machine to tell whether it holds speech, and each video's still frames are sampled over that speech and asked of the model: speech with no captions, no passage of the page's text that holds it and no captions in the picture (1.2.2), or audio speech with no transcript anywhere on the page (1.2.1), fails for the part played, and information only the picture shows is flagged on 1.2.3 and 1.2.5. On every view a flow reaches, the controls that would pay or delete are tagged, never pressed, and judged for a review, a confirmation or an undo (3.3.4); they are expected here, where a page is first read. Each element presented as a control without a control's role (a pointer cursor or a click listener on a `div`) also gets a flow of its own: it is activated with the pointer on a fresh page, and what changes is recorded. Those flows carry the same rules. The rules about labels, instructions and input purpose find nothing to judge on a view with no fields.
- **Keyboard traversal.** Tab through every focusable element until focus cycles, then back with Shift+Tab: focus order, a visible focus indicator, focus that isn't hidden behind sticky content, and focus landing on an element that doesn't move focus on, open a page, submit a form or load a new one (3.2.1). Then each tab list, listbox, combobox and menu button is reached with Tab and only its navigation keys are pressed: can its items be reached, and does it expose its state? The tree's ARIA tables are judged in the initial state, from the tree alone.
- **Dialogs.** Each button other than the submit control that resolves to one element is activated by keyboard on a fresh page. If a dialog opens, the trap probe tries to leave it. Each such button also gets a flow of its own, on a fresh page, that opens the dialog with Enter and closes it with Escape: does focus move into it, and back to the button? Planned only when the view has such a button.
