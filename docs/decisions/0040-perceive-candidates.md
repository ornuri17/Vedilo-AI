# 0040 — Perceive: candidates, what is visible but missing from the tree

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #106, PR for #106). Feature F (#68), Card 2 of the tech lead's plan. "A candidate, never a finding", "no check reads it", "frames get no candidates in v1" and the files are the card's. The choices below are the engineer's.

**Decision.** `packages/capture/src/candidates.ts` adds `listCandidates(page)`. It reads the main frame's accessibility tree over CDP, then makes one read-only page call that walks the DOM and returns `Candidate { id, tag, text, bounds, cues }` in document order. Nothing reads the list yet. Card 6 shows it in the approval proposal.

## The engineer's choices

- **"No accessibility node" means no node that says what the element is.** Chromium gives most divs and spans a `generic` node, so "no node at all" would miss the very div that looks like a button. An element counts as exposed when it has a node that isn't ignored and either has a role other than `generic`, `none` or `presentation`, or has a name.
- **An unexposed element is listed only when it shows a cue.** If every unexposed element with text were listed, every plain span on a page would become a candidate, and the approval page couldn't be read in a minute. There are four cues, and each candidate names the ones it shows:
  - `text-not-in-tree`: the element shows text of its own and none of it is in the tree (for example visible text under `aria-hidden`).
  - `pointer-cursor`: a pointer cursor starts at the element, not inherited from its parent.
  - `focusable`: a `tabindex` of 0 or more.
  - `styled-box`: a background, a full border or a shadow around plain text, on an element that isn't `display: inline`, so a highlighted word in a sentence stays out.

  The pointer, focusable and styled-box cues also need text, or a size of at least 16 by 16 px. Decorative empty boxes have neither, so they stay out. The field is named `cues`, not `signals`, so it isn't mixed up with the classification signals of Card 3.
- **The parts of a control are the control's.** Nothing inside an exposed button, link, field, option or the like is listed. A pointer or tabindex wrapper around a real control (for example a clickable row around a checkbox) is not listed either. A `<label>` whose control is exposed gives no `text-not-in-tree`, nor does anything inside it: Chromium drops a label that wraps its control from the tree, text and all, because that text is the control's name (review of PR #111).
- **One candidate per thing.** Once an element is listed, its descendants are not, so a styled box and the span inside it give one candidate, not two.
- **Visible means rendered, at least 4 by 4 px, and on the page.** `checkVisibility` with opacity and visibility, a box of at least 4 px on each side, and not wholly at negative page coordinates. The usual 1 px off-screen "visually hidden" text drops out at the size check.
- **The id comes from structure, never from text.** It is `candidate-` plus 12 hex characters of a SHA-256 of the element's tag and sibling index on the path from the root, through open shadow roots. A text change keeps the id. No page text and no DOM id gets into it.
- **The excerpt is the element's visible text (`innerText`), at most 80 characters.** It is read from at most 500 characters on the page, cut back to the last whole word, with whitespace collapsed. Without the cut back, a long token that scrubs down to `[token]` could pull half an email or the head of a code at character 500 into the 80 characters (review of PR #111). It is scrubbed whole, then cut to 80 characters with an ellipsis, then scrubbed again. Cutting first could turn an email or a code into a fragment the scrubber no longer knows.
- **Open shadow roots are walked**, because the accessibility tree reads them too. Iframes, SVG internals and MathML are not walked. An `svg` is listed whole or not at all.
- **What the page call returns is checked in TypeScript.** It runs in the page's world, so a tag outside `[a-z][a-z0-9-]*` becomes `element`, unknown cues are dropped, and an entry with no known cue or a bad box is dropped.

## Not in this card

Using candidates in view facts, classification or plans (Cards 3 and 4), showing them (Card 6), frames, and closed shadow roots.
