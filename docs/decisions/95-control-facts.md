# Control facts in the view facts, and checks for 2.5.8 target size and 2.5.3 label in name

Date: 2026-12-29 · Status: Agent-decided (tech lead on #70, "Card 4"; engineer, issue #95, the choices marked as the engineer's). Feature H (#70), card 4. The rule files, spec rows, `scope.ts`, fixtures and the registration in `CHECKS` are cards 7 (2.5.3) and 8 (2.5.8), which Or merges.

**Decision.** Vedilo couldn't judge 2.5.3 Label in Name or 2.5.8 Target Size (Minimum). Nothing in the snapshot said what label a control shows or whether the page sets its size. The view-facts probe of decision #93 now reads a `controls` group, and two checks read it:

- `ControlsFacts` (`packages/shared/src/facts.ts`), an optional `controls` on `ViewFacts`. For each interactive node it holds:
  - the label it shows, and whether part of it is hidden, cut off, an image or text added by CSS;
  - whether a pointer can reach it;
  - whether it sits in a sentence;
  - whether the browser or the author sets its size;
  - whether a positioned pseudo-element may widen where it takes clicks.
- `readControls` (`packages/capture/src/controls.ts`), called by `readViewFacts` with the same tree as the colours. It makes:
  - one `Accessibility.getFullAXTree` call for the name sources;
  - one `Runtime.callFunctionOn` in the top document;
  - for native form controls only, one `CSS.getMatchedStylesForNode` each, in a CDP session of its own that is detached after, so the DOM and CSS domains don't stay on in the shared one.

  It sends no input, and a test checks that the DOM is the same before and after.
- `packages/judgment/src/checks/targets.ts` exports `TARGET_CHECKS`: `rule.targets.minimum-size` v1 (2.5.8). `spacingConflicts` and `circleIntersectsRect` are the pure geometry.
- `packages/judgment/src/checks/label-in-name.ts` exports `LABEL_CHECKS`: `rule.controls.label-in-name` v1 (2.5.3).
- Neither is in `CHECKS`, for the same reason as decision #93: `judge()` throws for a check whose rule isn't loaded. The rule ids follow the `kb/rules/<group>/<name>` folders. Cards 7 and 8 may rename them when they write the rules.

## Choices from the card (tech lead)

- **Where the label comes from.** The visible label comes from the accessible-name sources Chromium returns: the contents and the `label` elements, superseded ones too.
- **2.5.8.** It is judged from the bounds, at 24 px. The spacing exception uses 24 px circles. A target that is inline in a sentence, or sized by the browser, is exempt. One that may be equivalent or essential is `inconclusive`.
- **2.5.3.** The check asks whether the accessible name contains the visible label text, normalized. Hidden or clipped text, or an image of text, is `inconclusive`.

## The engineer's choices

- **Which nodes.** The nodes read are:
  - nodes with an interactive role: the snapshot's `INTERACTIVE_ROLES` without `gridcell`, plus `togglebutton`;
  - any node the snapshot saw handling clicks (`clickSignals`).

  At most 500 are read. Past that, each check gives the page an inconclusive that says how many weren't read.
- **The label source.** The sources are taken in Chromium's order:
  1. the `label` elements (`labelfor`, `labelwrapped`), when they give text;
  2. else the contents, when the role takes its name from contents and they give text;
  3. else `label` elements with no text. Chromium gives no text for a hidden label, and that case is what marks the label hidden;
  4. else the empty contents.

  An input button's label is its value. An image input's label is an image.
- **Text that is shown.** The label's text is read from the DOM's text nodes, open shadow roots too, not from Chromium's string:
  - Text that `aria-hidden` takes out of the name is still on the screen, so it is part of the label. A button named "Go" that shows an `aria-hidden` "Submit order" fails.
  - Text no one can see is left out and sets `hidden`. It uses the tests of decision #94: no box, a 1 px clipping ancestor, not visible, an opacity of 0, a transparent colour, or above or left of the page.
  - Blocks, separate label elements and a rendered `<br>` (one with a box: not hidden itself or by an ancestor) between two texts are joined with a space, as in Chromium's name: `<button>Save<br>draft</button>` reads "Save draft". A line that wraps adds none, since Chromium adds none.
  - The text is scrubbed and cut to 200 characters (`cut`).
- **Cut off, images and generated text.**
  - `clipped` is set by an ellipsis that shows, or by an ancestor that clips its overflow and doesn't hold all of a text's boxes.
  - `image` is set by an `img`, an image input, an SVG with a title or `aria-label`, or `role="img"` with a name, if it has a box. A `url()` in a pseudo-element's `content` sets it too.
  - `generated` is set by a `::before` or `::after` whose `content` has a letter or digit, or uses `attr()` or a counter.
- **Comparing (2.5.3).**
  - Both texts are folded: NFKC, lower case, punctuation and symbols turned into spaces, whitespace collapsed. The criterion lets a name leave out punctuation and symbols.
  - The name must hold the label as whole words in order: "Good" doesn't hold "Go".
  - The name is scrubbed like the label, so an email in both still matches.
- **Verdicts (2.5.3).**
  - When the label's shown text is in the name, the control passes. A label that was `cut` is inconclusive.
  - When part is hidden and the rest shows, the shown part is judged. "Docs" with a screen-reader-only "(opens in a new tab)" and the name "Documentation, opens in a new tab" fails. The card's "hidden is inconclusive" is kept for a label with no shown text at all.
  - When the shown text isn't in the name, the result is inconclusive if the label is clipped, holds an image, has generated text or is one character (it may be a symbol, like "X" for close). Otherwise it is `confirmed_failure` (strength `dom`), one per control. The label's text and the name are both read from the page, and the label is the control's own contents or its own `label` element.
  - A label with only symbols or an icon is no text label, so it gets no verdict.
- **Inline in a sentence (2.5.8).** A control is in a sentence when:
  - it is `display: inline`;
  - and its block container's own lines, not a block inside it, hold text with a letter or digit;
  - and that text is outside any control below the block.

  Links between separators ("Privacy | Help") aren't in a sentence.
- **An inline-level box in a sentence (2.5.8).** An `inline-block` or other `inline-*` control, such as a `button`, is in a sentence only when it passes the same test and its height is a line of its block, within half a pixel. A set line-height is read from the block. The browser default, `line-height: normal`, has no number, and its line box holds the font's line gap, which no text box shows, so no pixel tolerance fits every font (FreeSans 16 px: 18 against 16; WenQuanYi Zen Hei 18 px: 24 against 22). So under `normal` the styles are compared: the control's own line-height is `normal`, its font size and family are the block's, and its top and bottom padding and border are 0. Its height must then be at least a text box of its own text, which must match one of the sentence's within half a pixel, and at most 0.3 em and 1 px more, so a set height doesn't pass and a control with no text of its own is never sized by the line (reviewer, PR #168 rounds 3 to 6). The 0.3 em is Agent-decided by the engineer in PR #168: the line gaps measured were at most 0.13 em, and a padding, border or font of its own is already out by style. Checked over 10 fonts, 12 to 20 px, with link-styled, bordered, padded and 2 em tall buttons (360 cases). Then the sentence's lines set its size, which is what 2.5.8's inline exception means by "constrained by the line-height of non-target text". A default button (its own padding, border and `line-height: normal`) or a 16 px icon button in a line of text still isn't. Agent-decided by the engineer in PR #168, after CI failed: on the runner's wider font, fx-13's link-styled "Terms of Service" button wrapped to the start of its line, right above the cookie banner's button, and was reported, though it is in a sentence and fx-13 seeds no 2.5.8 defect. Checked over the 29 fixtures in nine fonts.
- **Sized by the browser (2.5.8).** Only these native form controls can be sized by the browser:
  - `input` (not hidden, not image), `select` and `textarea`;
  - a `button` with no image, SVG or other replaced element in it, since its content sets its size.

  It is sized by the browser when no author rule sets its size: no style sheet rule of origin `regular`, no `style` attribute and no HTML attribute (`attributesStyle`) sets width, height, padding, their min, max and logical forms, or `all` (it resets padding, and with `initial` or `revert-layer` the rest, so `all: unset` on an icon button is author sizing). Font, border and line-height properties don't count, as card #95 asks; a button the author shrinks only with them (`font-size: 6px`) is exempt, which card 8 may revisit. Inspector sheets, such as text-spacing states, aren't the author's. A node the CSS read fails on counts as author-sized, so it is never exempt by mistake. The options of a native `select` are treated like the select.
- **Spacing (2.5.8).**
  - A target is undersized when it is under 24 px each way, less 1/64 px, which is layout's unit.
  - Its circle conflicts with another undersized target when their centres are under 24 px apart. It conflicts with any target, undersized or not, whose box it enters. A box wider than its circle still counts by its box.
  - Touching is not intersecting. Exempt targets still count against their neighbours.
  - A target nested in another, such as a button on a clickable card, isn't counted against it. This is lenient, and it is the lenient side for precision.
- **Which targets (2.5.8).** A target must be shown: a box over 1 px each way, visible, not inert, not clipped away by an ancestor, on the page, and without `pointer-events: none`. A disabled control isn't a target. A visually hidden skip link is therefore not reported.
- **What is inconclusive (2.5.8).** An undersized target that fails the spacing test is inconclusive when any of these holds:
  - Its size may be essential: an image map `area`, or a target inside `role="application"`.
  - It may have an equivalent: another target with the same role and name is 24 px or more.
  - A `::before` or `::after` positioned absolutely or fixed may take clicks outside its box.
  - It has a `label` element with text, which takes clicks too.
- **2.5.8 failures are suspected.** Every other failure is `suspected_failure`. Code can't see an equivalent with another name, or a hit area drawn by a wrapper's listener.
- **One verdict per page.** Each check reads the first observation with control facts for each URL, as in decisions #93 and #94. Failures are per control. What can't be settled gives one inconclusive per page, which names how many and the first. What meets the criterion gets one pass, and for 2.5.8 an exempt target meets it: a page whose only small targets are exempt gets a pass, not silence.

## The 35 fixtures

Before any rule exists, both checks run over all 35 pages (fx-30 to fx-35, from main, included since the merges), and two runs give byte-identical results. Neither check reports a failure or an inconclusive on any fixture, and both pass on every page:

- **2.5.8.** The default terms checkbox is 18 px and sized by the author, and the footer links are 17 px high. Each is spaced so that its 24 px circle meets no other target, so they pass on spacing.
- **2.5.3.** Every name contains its control's visible label.

So no fixture needs a new version (decision 0007). The fixture suite scores against `benchmarks/m4/` with no regression, because the checks aren't in `CHECKS` and no existing result or snapshot changes.

## Limits

- Visible text next to a field that isn't its `label` element, or a placeholder used as a label, isn't read as its label. So such a field gets no 2.5.3 verdict.
- Text a CSS pseudo-element adds is only flagged, not read. An icon font's private-use glyph counts as no text.
- Text that clips, such as a box with `overflow: hidden`, is judged by boxes. Text scrolled out of view inside a scroll box counts as clipped.
- 2.5.8 reads each element's border box. A target that another element covers, or whose hit area a wrapper's listener extends, isn't seen. Neither is an equivalent with another name.
- Touch-only behaviour isn't tested.
- 2.5.3 counts all of a control's shown text as its label. A count badge ("🔔 12" on a button named "Notifications") or a tag ("Reports New" named "Reports") is then a confirmed failure. Card 7 decides whether such text is part of the label, or makes it suspected.
- The probe reads the top document only, like the rest of the view facts.
