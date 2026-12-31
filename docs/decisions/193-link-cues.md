# Link cue facts, and a check for 1.4.1 Use of Color on links inside a sentence

Date: 2026-12-30 · Status: Agent-decided (tech lead on #70, "Technical plan (wave 2 detection code)", card 3; engineer, issue #193, the choices marked as the engineer's). Feature H (#70), wave 2, code only. No rule, fixture, spec row, `scope.ts`, `checks/index.ts`, `audit` need, opt-in name or model call: those come with the rule card, which Or merges and which sets the final cap.

**Decision.** Vedilo couldn't tell whether a link inside a sentence is set apart from the text around it by more than its colour. The view-facts probe now fills `ViewFacts.linkCues` (decision #190 left it empty), and one check reads it:

- `LinkCuesFacts` (`packages/shared/src/link-cue-facts.ts`). For each link that `ControlFacts.inline` marks, at most 50, in tree order, it holds:
  - its tree key;
  - its cues at rest, with `:hover` forced, and with `:focus` and `:focus-visible` forced. A cue is a decoration line, a bottom border, a background, a box shadow, an outline, generated content, a font weight or a font style;
  - the decoration lines, weight and style of the text around it;
  - both texts' colours as painted, or why they can't be worked out from computed styles;
  - how many links that may be inside a sentence weren't read (`linksNotRead`), and how many that were read couldn't be judged (`linksNotJudged`).
- `readLinkCues` (`packages/capture/src/link-cues.ts`): one read-only call for the resting state, then one call per forced state.
- `packages/judgment/src/checks/use-of-color.ts` exports `linksByColorOnly` (`rule.color.link-in-text`, version 1) and `USE_OF_COLOR_CHECKS`. It uses `contrast-math.ts` without editing it, and it is not in `CHECKS` (decision #93's reason).

## Choices from the card (tech lead)

- A link inside a sentence that shows no cue besides its colour is reported (failure F73) when:
  - its colour is under 3:1 against the text around it; or
  - its colour is 3:1 or more but no cue shows when it is hovered or focused (technique G183).
- An unknown background gives `inconclusive`, folded to one result per page.
- The hover and focus states are forced through CDP `CSS.forcePseudoState`. That sends no input and changes no page state.
- At most 50 links are read. Wave 2 verdicts are at most Suspected.

## The engineer's choices

- **Which links are inside a sentence.** `readLinkCues(page, tree)` has no access to the controls that `readViewFacts` read just before it, and passing them would edit `capture/src/facts.ts`. Card 0 kept that file out of every wave 2 card. So the reader runs `readControls` on a view of the tree with only its links in its order. That uses the same `inline` flag with no copy of its logic and no edit to `controls.ts`. It costs one more `Accessibility.getFullAXTree` per view (see the times below). A later card that may touch `facts.ts` can pass the controls in.
- **One capped scan.** Only the view's first 500 links (`MAX_CONTROLS`), in tree order, are looked at to tell which are inside a sentence: one `readControls` read, as every other reader is capped. A scan of every link took 3.8 to 4.7 s on a page with 3,000 links (review of PR #210). Each link past the 500 may be inside a sentence, so it counts in `linksNotRead`, with the inline links past the 50. A page with any of them gets an `inconclusive` that says how many links "may be inside a sentence" weren't read, never a pass for them.
- **No link is dropped in silence.** A link inside a sentence that the reader takes but can't judge counts in `linksNotJudged`, and the page gets an `inconclusive` that names them. That is a node that couldn't be resolved, a block with no shown text around the link, or a link that shows no text of its own when hovered or focused (`a:hover span { visibility: hidden }`). Only a link that shows no text at rest (an image link) is left out, as below.
- **Which texts are compared.** For the link, its first shown text. For the text around it, the longest shown text of the same block, outside any control, that has a letter or digit. This is how `controls.ts` finds a sentence.
  - The block's other texts and colours aren't compared.
  - A link with no shown text (an image link) isn't read: 1.4.1's link case is about text.
- **Decoration lines are read as they are drawn.**
  - A line counts when its element or an ancestor declares it, as CSS propagates lines. An inline-block, a float or a positioned box takes no lines from above it.
  - The line's colour must not be transparent, and its thickness must be above 0.
  - A line on the sentence underlines the text around the link too, so it counts on both sides and is no cue.
- **What counts as a cue.**
  - At rest, any of these on the link or an element inside it around its text is a cue:
    - a decoration line that the text around it doesn't have;
    - a bottom border, a background, a box shadow or an outline that shows;
    - generated content that shows. That is a `::before` or `::after` with content, or an empty one with a background or a border, that isn't 0 wide or high, scaled to nothing, transparent or hidden;
    - a font weight 200 or more away from the text's (400 against 600 or 700);
    - another font style.
  - On hover or focus, a change from rest in any of the same properties is a cue, and a colour change is not.
  - The browser's own focus ring is an outline, so it is a focus cue. A link with `outline: none` on focus has none.
  - A background counts as a cue because it draws a box. Whether that box contrasts with the page isn't measured, so this can only miss a failure, never invent one. The same holds for a colour the probe can't parse in a line, border or outline: it counts as showing.
- **Both states are needed above 3:1.** G183 asks for a cue on hover and on focus. A link with only one of them is reported, and the message names the state that has nothing.
- **A cue at rest settles the link whatever its background.** An underlined link over a gradient passes. Only a link with no cue at rest needs its colours, so of the links judged, only that one can be `inconclusive`.
- **Colours are painted as decision #94 paints them.** The solid backgrounds of the chain are composited with their alpha and opacity over the canvas. The colours are unknown when any of these is in play: an image or gradient showing through, a filter, a blend mode, a text shadow or stroke, text filled from its background, an inset box shadow, another element or an ancestor's `::before` or `::after` painting there, SVG text, a dark canvas, or a colour that can't be read. The link's own `::before` and `::after` are its cues, not a background, so they don't make its colours unknown.
- **Transitions are read at their end.** A forced state starts the transitions a site sets (an underline that fades in, a drawn underline that grows). Computed styles at that moment show the start. So each property is read from the last keyframe of a running `CSSTransition` on it, on the element or its `::before` or `::after`. That reads the animation and doesn't change it.
- **Forced states are cleared.** The states are forced in a CDP session of their own, the same way `controls.ts` reads matched styles. After each state's read they are set back to none in a `finally`. Then the CSS domain is disabled and the session is closed. All links are forced at once in each state: one call per link for each change of state, and one read for all of them.
- **One group on every page.** The group is `{ links: [], linksNotRead: 0, linksNotJudged: 0 }` on a page with no link inside a sentence, as `media` is (decision #172). An absent group still means facts read before the reader.
- **What is kept.** Colours, flags, weights, styles and tree keys only: never the link's text, its target or the sentence. A test checks that none of them is in the facts.
- **Tests.**
  - `packages/capture/test/link-cues.browser.test.ts` covers the facts and the page after the read: the same DOM, focus and resting styles once the transitions end, no pointer, focus, key or click event, and no link left in a forced state. Without the clearing and the session close, that test fails with 13 links still forced.
  - The same file scans pages with 500, 3,000 and 10,000 links, in a list and inside one sentence, and checks the counts of links read and not read. A page with a link whose text hides on hover, one with no text around it and an image link checks that the first two count as not judged and only the image link is left out.
  - `packages/judgment/test/use-of-color.test.ts` covers the check on facts built in the test, also that a page with a link not read or not judged never gets only a pass.
  - `packages/judgment/test/use-of-color.browser.test.ts` has the card's conditions on built pages and the read-only run over the fixtures. The card's list of files didn't name that file. It is a new file, so it shares nothing with the other cards.
  - Card 0's block for this group in `wave2-facts.browser.test.ts` now checks that the group is present.

## The 43 fixtures

- Every fixture's links are list items in the footer (Privacy, Help, Contact), so none is inside a sentence. On all 43 the group is `{ links: [], linksNotRead: 0, linksNotJudged: 0 }`, and the check gives no result.
- So the read-only run shows no false positive and no error, and that two reads give byte-identical facts and leave the DOM as it was. It measures no recall: the rule card's fixtures have to add links inside sentences.
- The groups read before this card are byte-identical on main and on this branch for all 43 fixtures. Only `linkCues` is added.
- The harness gives byte-identical `results.json` on main and on this branch for fx-01, fx-36 and fx-43, apart from the `runId` taken from the output folder's name.
- No fixture needs a new version (decision 0007).

## Time added per view-facts read

| Page | Elements | Median time of `readLinkCues` |
| --- | --- | --- |
| fx-01 | 52 | 4.6 ms |
| fx-36 (the largest fixture, 19.6 KB) | 97 | 5.7 ms |
| A page built for the cap: 60 links in one sentence (50 read) and 3,000 other elements | 3,183 tree nodes | 234 ms |
| 3,000 links in a list (500 scanned, 2,500 not read) | 3,000 links | 463 ms (the capped `readControls`: 514 ms) |
| 3,000 links in one sentence (500 scanned, 50 read) | 3,000 links | 960 ms (`readControls`: 695 ms) |
| 10,000 links in a list | 10,000 links | 1,039 ms (`readControls`: 1,167 ms) |
| 10,000 links in one sentence | 10,000 links | 1,803 ms (`readControls`: 1,342 ms) |

These are medians of 5 reads. Past the 500 links the time grows only as the capped `readControls` does, with the page's full accessibility tree and its elements, not with one more scan per 500 links. On the fixtures the time is the link-only `readControls` read; there is no link to force. The harness took 14.3 s on main and 14.8 s on this branch for fx-01, and 26.2 s against 27.9 s for fx-36. Runs vary by about that much from one to the next.

## Limits

- A cue drawn outside the link isn't read: an icon image beside it, a style set on an ancestor's `:hover` or `:focus-within`, or one on the sentence's other texts. The suspected finding says so in its assumptions.
- Only the link's first shown text is read. A link whose second part alone is underlined counts as having no underline.
- A link whose cue is a size, family or letter-spacing change isn't credited. That leans toward reporting, and the verdict stays Suspected for a person to dismiss.
- Hover is forced on the link alone, not on its ancestors, so a `p:hover a` rule isn't seen.
- A keyframe animation (not a transition) that a state starts is read at its current frame.
- Colours used for any other meaning than a link (errors, charts, required fields) are the later model's question.
- The probe reads the top document only, like the rest of the view facts.
- Forcing a state sends no input and changes nothing in the DOM, but on a link with a transition it fires `transitionrun`, `transitionstart` and `transitioncancel`, which a page script can see.
- A background counts as a cue even when it is the colour of the page around it (`a { background: #fff }` on white). That can only miss a failure, and costs recall.
- On a page with more than 500 links the links past them aren't read, so the page is `inconclusive` for them.
