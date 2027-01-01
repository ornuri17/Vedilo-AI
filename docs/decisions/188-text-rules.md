# Rules for 1.4.4 Resize Text and 1.4.12 Text Spacing, the text steps in every plan, and fixtures fx-66 to fx-68

Date: 2027-01-01 · Status: Agent-decided (tech lead on #74, "Card G"; engineer, issue #188, the choices marked as the engineer's). Feature J (#74). Protected paths change (rules, criteria list, spec, scope, pattern, fixtures), so Or merges.

**Decision.** The text-resize and text-spacing probes and checks of decision #144 now judge pages:

- Two rules in `kb/rules/text/`, both version 1: `resize` (1.4.4) and `spacing` (1.4.12). Each defines `suspected_failure` and `pass` only, with `notThisRule`, `inconclusiveWhen` and `limitations`, and `minEvidenceStrength: browser_interaction`. `text` is a new rule area.
- 1.4.4 and 1.4.12 join `PHASE1_CRITERIA`, **both capped at Suspected**, and not no-pass: both are `vediloCan: settle` in the criteria list (v9), which now names their rules. The spec gets both rows and the two probe steps in its run protocol, and "text resize" is no longer in its "Out of phase 1" sentence.
- `TEXT_CHECKS` are in `CHECKS`.
- Every initial-state flow ends with `s8`, `text-resize`, and `s9`, `text-spacing`, in the reference planner, in discovery and in `kb/patterns/views/any-view.md` (v9).
- In `audit`, both rules need `text-states`, a need no probe option offers, so they read not tested with the reason. `result.ts` needed no change, because not-tested entries already carry their reason.
- Fixtures fx-66 to fx-68.

## Choices from the card (tech lead)

- **The rule ids are decision #144's:** `rule.text.resize` and `rule.text.spacing`.
- **Cap Suspected for both.** The probe measures boxes, not what a reader can still read: a box that hides a quarter of a line may hide a whole line or only descenders. The checks already give no more than suspected, and the rules define no `confirmed_failure` evidence, so the loader and `validateFinding` hold the cap too.
- **Full-page zoom.** Zoom is emulated with the device metrics of a window half as many CSS px wide and tall at twice the pixel ratio (decision #88), so the 1.4.4 rule's limitations say it is full-page browser zoom, not text-only zoom.
- **Three fixtures:** text cut off at 200%, text cut off under the 1.4.12 values, and one correct alternative whose boxes grow with their text.

## The engineer's choices

- **The steps are `s8` and `s9`, after the screen probes of #187.** Added last, as #187 added its steps, so every existing step id stays. The probes send no input and put the page back, or the flow ends in `environment_error`, so nothing after them needs a fresh page. Over the 68 fixture pages both probes take about 2.6 s a page, four pages at once (the fixture sweep in `text.browser.test.ts` took 44 s), so a state's run gets about 45 s longer on CI.
- **Severity `serious` for both**, like reflow: text a reader enlarges or spaces out and then can't see is content lost to them.
- **200% zoom of a window under 640 px is inconclusive, not a finding.** The probe zooms the run's own window (decision #144). In a small-320 run that lays the page out 160 CSS px wide, and there fx-33's app bar, which a screen narrower than 600 px shows, was cut off: a new Suspected 1.4.4 on a frozen fixture. WCAG asks no content to work below 320 CSS px (1.4.10's floor), and the small-320 state already stands for 1280 px at 400%, so that reading isn't what 1.4.4 asks. The check now answers inconclusive, with the window and the layout width, when the zoomed layout is under 320 CSS px (`MIN_LAYOUT_WIDTH`, the small-320 state's width), and the rule lists the case in `inconclusiveWhen`. The spacing has no zoom and is judged at every size. This is a measurement the rule doesn't describe, as in #187's review, not a fixture that really fails, so decision 0007 has nothing to log. The card keeps the check code out of scope beyond registering it; this is the one change, and it is a guard in the check, not a change to the probe.
- **The `text-states` need in audit.** The probes zoom or respace the team's page and put it back. `audit(page)` works on the page as the team's test set it, and an opt-in probe option is outside this card, as for #187's `layout`.
- **Fixture bases.** Each is fx-01 plus its rules at the end of the styles and its blocks:
  - fx-66 adds, right after `<body>`, a notice, Scheduled maintenance on Sunday from 02:00 to 04:00 UTC. Your saved work is kept., one 20 px line in a box `height: 4vh` with 6 px padding and `overflow: hidden`. It is 32 px tall at 1280 by 800 and 36 px at 1440 by 900, so the line fits, with or without the 1.4.12 spacing (21 px lines). At 200% the window is half as many CSS px tall, the box is 16 or 18 px, and the probe reads 47% and 35% of the text hidden. Below 480 px wide `@media (max-width: 480px)` sets the box to `height: auto` (a desktop bar's narrow layout). Without it, at 320 CSS px the notice wraps to three lines and the 4vh box cut off two of them: a 1.4.10 failure that the page isn't meant to seed and that the reflow probe doesn't read yet (it doesn't measure text a box cuts off vertically), so it would have scored as a wrong 1.4.10 pass now and a false positive later. Agent-decided (engineer, PR #282, from review): keep the seeded defect to 1.4.4 rather than list a 1.4.10 defect no rule finds. 200% of 1280 and 1440 is 640 and 720 CSS px wide, above 480, so the 1.4.4 failure stays. The height is in `vh`, so the failure doesn't depend on the font: a first version held the text to one line by its width (a fixed `height: 36px`), and whether it wrapped at 200% of 1440 and stayed on one line with the spacing at 1280 both depended on the font's width, with little room either way.
  - fx-67 adds, after the lead, a paragraph, Free plan, Up to 3 projects and 2 GB of storage on three lines, at `line-height: 1.25` in a box `height: 3.8em` with `overflow: hidden`. The three lines need 3.75em, and with the 1.4.12 line height of 1.5 they need 4.5em, so close to half of 2 GB of storage is cut off (47%). Zoom changes nothing, since the height is in em.
  - fx-68 adds both, each with `min-height` in place of `height` and no `overflow: hidden`. It expects passes for 1.4.4 and 1.4.12.
  - No page adds a heading or a control name, so the 2.4.6 pass asks fx-01's questions and needs no new recorded answer.
- **Page scope for every entry.** The results name a text node (`StaticText`), which no fixture has matched as an element so far (as for #187's reflow entries).
- **Self-checks** use plain Playwright on each page's own boxes and styles: 200% zoom is a context at half the window's size and a device scale factor of 2, and the 1.4.12 spacing is the criterion's values written out as a style sheet. They use neither capture's text probes, `applyState`, nor the checks. Each page diffs against fx-01 by exactly its seeded styles and blocks. fx-66's box is 4% of the window tall and its line fits at 1280 and 1440, with or without the spacing, and at 200% at least a third of the line's glyph box is below the box. At 320 CSS px (320 by 568, and 320 by 200 and 320 by 256 at 4x, a 1280-wide window at 400%) it takes more than one line and its box grows to hold them, with or without the spacing. Whether text fits is read from the line boxes (lines times the computed line height against the content box), not from the glyph box, whose height depends on the font: in a font with tall glyphs the glyph box pokes past a box that holds its lines. fx-67's lines fit at both sizes and at 200%, and with the spacing (21 px lines) over a third of the last line is below the box. fx-68's two boxes hide nothing and hold their text in all three cases.

## Results on the new fixtures (desktop-1280, here)

| Fixture | 1.4.4 | 1.4.12 |
| --- | --- | --- |
| fx-66 | Suspected: the notice's text, 47% hidden by a box that hides its overflow | Pass |
| fx-67 | Pass | Suspected: 2 GB of storage, 47% hidden by a box that hides its overflow |
| fx-68 | Pass | Pass |

Every other result on the three pages is fx-01's. Both probes run over all 68 fixture pages at 1280 by 800 (`text.browser.test.ts`) and 1440 by 900 (by hand), reach each state and put each page back, and only fx-66 and fx-67 give a result other than clean. In the small-320 state, fx-33, the only page scored there, reads inconclusive for 1.4.4 (above) and clean for 1.4.12. The reflow and orientation probes read fx-66 to fx-68 clean at 1280, 1440 and 320.

## Limits

- Only the view as loaded is measured. Errors, dialogs and next steps aren't zoomed or respaced.
- Text at 200% that a page moves behind a menu button reads inconclusive; the probe opens no menu.
- Text inside a form field, `clip-path`, `mask` and an element covered by an opaque one are not measured (decision #144).
- audit(page) doesn't run the probes in v1.
