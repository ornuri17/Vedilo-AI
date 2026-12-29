# 0047 — Hover probe: measuring a text-node content root, and the flaky hover tests

Date: 2026-12-29 · Status: Agent-decided (engineer, issues #121 and #128, PR #122). Builds on decision 0041 (the hover probe). Nothing protected changes: no fixture, rule, spec or benchmark file.

**Decision.** `RECTS_FN` in `packages/capture/src/hover.ts` measures an element with `getBoundingClientRect()` and any other node (a text node) with a `Range` over its contents. A node that can't be measured either way is `null`, so the probe never aborts on one node.

## The engineer's choices

- **A Range, not null, for a text node.** Content a hover opens can be a bare text node: the page rewrites the text of an element it already had, so the new `StaticText` is the content root. Returning null for it would leave such content untested for "hoverable" (`hoverable: null`) on every page that works this way. A Range measures the text's own box, which is where a user moves the pointer, so the hoverable check runs. Element content is measured as before, so no verdict for element content changes.
- **try/catch around the measuring.** `liveRects` promises "null for each one that is gone or has no box". A throw in the page made `callWithObjects` fail the whole `hoverProbe` run, so a single odd node (a doctype, which a Range can't select) now gives null instead.
- **The test page's self-hide delay is 600 ms** (card #121): `showWaitMs` 250 + 350 and `persistMs` 700 − 100, as the comment in the test says.
- **The other race goes to its own card (#129), fixed in PR #131.** Under load the `CYCLING` test still failed about 1 run in 20: the probe's `withdrawn` check sampled the tree too slowly to see a banner that comes back for 120 ms at a time, called it "gone", and recorded it as content the element shows. That is a precision bug in how the probe decides "gone". PR #131 fixes it with an in-page watcher (decision 0046), so this PR leaves `withdrawn` as it is. An earlier push of this PR fixed it a second way, by watching the content's DOM parents. That fix was taken out again so the two don't conflict, and because the reviewer showed it dropped delayed tooltips in the focus pass.
- **`nodeType === 1`, not `Node.ELEMENT_NODE`.** A page can replace its own `Node` global, but it can't change the number.
- **Stress runs in batches of 5.** The container's memory limit is 3 GB, and 5 browser test runs at once peak at about 2.55 GB, so the card's "20 runs at once" is run as 4 batches of 5 at once, each with 2 CPU burners on 4 cores.
