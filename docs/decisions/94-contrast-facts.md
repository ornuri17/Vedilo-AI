# Colours in the view facts, and contrast checks for 1.4.3 and 1.4.11

Date: 2026-12-29 · Status: Agent-decided (tech lead on #70, "Card 3"; engineer, issue #94, the choices marked as the engineer's). Feature H (#70), card 3. The rule files, `scope.ts` and spec rows (including the spec's "Out of phase 1" sentence that lists contrast), the fixtures and the registration in `CHECKS` are card 8, which Or merges.

**Decision.** Vedilo couldn't judge 1.4.3 Contrast (Minimum) or 1.4.11 Non-text Contrast. The view-facts probe of decision #93 now reads a `colors` group, and two checks read it:

- `ColorFacts` (`packages/shared/src/facts.ts`), an optional `colors` on `ViewFacts`: each visible text with its computed colour, the opacity chain, font size and weight, the background worked out over its ancestors with alpha composited, and the text colour as painted. When computed styles can't show what is painted, `backgroundKnown` is false and `unknown` says why. Each visible field and button has its border sides, outline, fill and the background around it.
- `readColors` (`packages/capture/src/colors.ts`), called by `readViewFacts`. It makes one `Runtime.callFunctionOn` call in the top document, with the snapshot's nodes as arguments so each entry gets its snapshot key. It sends no input, and a test checks that the DOM is the same before and after.
- `packages/judgment/src/checks/contrast-math.ts`: WCAG 2.2 relative luminance, the contrast ratio, large text, and the threshold test. It never rounds.
- `packages/judgment/src/checks/contrast.ts` exports `CONTRAST_CHECKS`: `rule.contrast.text-minimum` (1.4.3) and `rule.contrast.non-text` (1.4.11), both version 1. They are not in `CHECKS`, for the same reason as decision #93.

## Choices from the card (tech lead)

- 1.4.3: 4.5:1, or 3:1 for large text. Disabled controls and incidental text are exempt.
- 1.4.11: 3:1 for a field's boundary.
- An unknown background gives `inconclusive`, folded to one result per rule and page.
- Pointer hover, focus states and images of text are left out.

## The engineer's choices

- **The text comes from the DOM, not the accessibility tree.** Chromium's tree leaves out some visible text, such as a `<label for>` next to a checkbox, and that is the text the card expected to fail. The probe walks the DOM's text nodes, including open shadow roots. Each text gets the key of its own StaticText node, or of the nearest element in the tree. A label's text gets its control's key.
- **Placeholders and field values.** A shown placeholder is read from `::placeholder`, including its opacity. A field that shows a value, a select's shown option and an input button's value are read as `value`. A field's own value is never kept (its `text` is ""), and all text is scrubbed and cut to 80 characters.
- **Compositing.** The probe walks from the text up to the root. Each element's background goes under what is above it, and each `opacity` is applied to the text and its background together. The result is composited over the canvas, which is white unless the page's colour scheme is dark (then the background is unknown: `canvas`). An ancestor's background counts only while what is above it is still see-through. `display: contents` has no box, so its background doesn't count. The root and body backgrounds cover the whole canvas, so the text doesn't have to be inside their boxes.
- **When the background is unknown.** It is unknown when any of these is in play:
  - a background image or gradient showing through, or text filled with one (`background-clip: text`);
  - a `filter` or `backdrop-filter` on the text or an ancestor;
  - a `mix-blend-mode`;
  - a `text-shadow` or `-webkit-text-stroke`;
  - an inset `box-shadow` that isn't transparent, on the text's element or an ancestor whose background shows through (`shadow`). It is drawn over that element's own background, so it counts even when that background is opaque. Bootstrap 5.3 paints its striped, hover and active table rows this way: without it, `#6c757d` in a striped row reads 4.69:1 and passes, though it is 4.20:1. A transparent one, the resting state of such a row, paints nothing and is ignored. On a field it changes the fill, so the field's boundary is unknown too;
  - a `transform`, `scale` or `zoom` on the text or an ancestor that shows it larger or smaller than its computed `font-size` (`scaled`), because whether it is large text then can't be told from the computed size. A transform that only moves or turns it doesn't count;
  - an overlap: another element that paints (a background, an image, a video, a canvas, an SVG or a frame) covers part of the text's line boxes by more than 2 px each way, an ancestor's `::before` or `::after` with a background, or text that sits outside the box of an ancestor whose background is counted;
  - SVG text, whose colour is its fill;
  - a colour that can't be read.

  The overlap test uses boxes, not hit testing, so text below the fold is tested too. A field's background image that doesn't repeat (a select's arrow, a search icon) is taken to be beside the text, not behind it, when the field's own colour is opaque.
- **Text that isn't read.** Text no one can see is counted in `hiddenTexts` and not judged: no box, a box of 1 px or less, a 1 px clipping ancestor (the screen-reader-only pattern), `visibility` not visible, an opacity of 0 on it or an ancestor, a transparent colour, or a position above or to the left of the page. 1.4.3 doesn't apply to text no one can see. At most 1,500 texts and 300 controls are read. Past that, each check gives the page an inconclusive that names how many weren't read. A visible text past the cap is only counted, not painted, so a page of 6,000 texts costs little more than one at the cap.
- **Exempt text.** Text in or part of a disabled control is exempt: inside a `:disabled` element, under `aria-disabled="true"`, or the label of a disabled control. Code can't tell a logotype or decoration from other text, so they are judged like any text. A logotype that fails would be a false positive, so a person can dismiss it.
- **1.4.3 results.** A failure is `confirmed_failure` (strength `dom`), one per element and kind, with the lowest ratio of its text nodes. The message gives the painted colours, the ratio cut (never rounded up) to two decimals, and the size and weight. Text that passes gets one `pass` per page that counts it. Large text is 18 pt (24 px), or 14 pt (18.67 px) at a weight of 700 or more. A ratio meets its threshold at a tolerance of 1e-9, which only absorbs floating-point error.
- **1.4.11 results.** A field passes when a border side or its outline, 1 px wide or more, or its fill has 3:1 against the background around it. A failure is at most `suspected_failure`: a wrapper or a pseudo-element the probe doesn't read can draw the boundary.
  - A box shadow may draw the boundary, so a field with one and no 3:1 edge counts with the unknowns.
  - A checkbox or radio with `appearance` other than none is drawn by the browser. 1.4.11 exempts a look the author didn't change, so these get no verdict.
  - A button that shows text gets no verdict. The Understanding document for 1.4.11 says its text identifies it, and 1.4.3 judges the text. This narrows the card's "button boundaries".
  - An icon-only button passes on a 3:1 boundary. Otherwise its icon would have to identify it, and the icon isn't measured, so it counts with the unknowns.
  - A disabled control is exempt.
- **One verdict per page.** Each check reads the first observation with colour facts for each URL, as in decision #93.
- **Colours not in `rgb()`.** A computed colour in another syntax (oklch, `color()`) is painted onto a 1×1 `OffscreenCanvas` and read back in sRGB. The page's DOM isn't touched.
- **Keyed by the view's tree.** `observeViewFacts` now captures the tree first and passes it to `readViewFacts`. `audit()` still calls `readViewFacts(page)` with no tree, so the probe captures its own. The keys match, because the DOM hasn't changed between the two reads.
- **The page function's source.** `colorsInPage` is a typed function, sent as source inside a wrapper that defines a `__name` that does nothing. tsx, which runs the repo's CLIs and the audit README example, keeps function names. It adds `__name(...)` calls to the compiled source, and the page can't resolve them. The audit README and action tests caught this; vitest doesn't add them.

## The 29 fixtures

Before any rule exists, both checks run over all 29 pages, and two runs give byte-identical results. Neither check reports a failure on any fixture. The default terms checkbox is drawn by the browser and gets no verdict, and Chromium's default placeholder colour (#757575) is 4.6:1 on white. Two pages give one `inconclusive` each, as the view really can't show their colours:

- fx-13, 1.4.3: the fixed cookie banner covers the bottom 220 px of the view, so the 8 texts under it can't be measured.
- fx-16, 1.4.11: the nine picture tiles are buttons with an SVG icon and no 3:1 boundary, and the icon isn't measured.

So no fixture needs a new version (decision 0007). The fixture suite at 1280×800 and 1440×900 scores against `benchmarks/m4/` with no regression, because the checks aren't in `CHECKS` and no existing result or snapshot changes.

## Limits

- Hover and focus states, images of text and an icon's own contrast aren't measured.
- An element with `pointer-events` or `z-index` tricks that paints over text without a box of its own (a `::backdrop`, a border, an outer shadow) isn't seen.
- A `::before` or `::after` of an element that isn't an ancestor of the text isn't seen, though it can paint behind or over the text (a sibling's `position:absolute; inset:0; background:#000` layer under white text reads as a confirmed 1:1 failure). Only the ancestors' pseudo-elements are checked: a pseudo-element's box can't be read from the page. Such a layer usually comes with an element or an image, which the overlap test does see.
- A field's boundary drawn by a wrapper or a pseudo-element isn't read, so its failure is only suspected.
- The probe reads the top document only, like the rest of the view facts.
