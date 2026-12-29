# 0048 — A read-only test doesn't listen for the mouse events Chromium sends by itself

Date: 2026-12-29 · Status: Agent-decided (pm, issue #132; carried out by the engineer, PR for #132). Feature K (#75). Nothing protected changes: no fixture, rule, spec, benchmark or source file.

**Decision.** The test "readLinks > is read-only: no event reaches the page and focus stays where it was" (`packages/capture/test/links.browser.test.ts`) listens for `click`, `focus`, `focusin`, `blur`, `keydown` and `pointerdown`. It no longer listens for `mouseover`, `mousemove` or `pointerover`, and a comment next to the list says why.

## Why

Chromium sends `mousemove`, `mouseover` and `pointerover` into a freshly loaded page by itself, with nothing done to it. Under load the test then failed now and then without `readLinks` doing anything (`expected [ 'pointerover', 'mouseover', …(1) ] to deeply equal []`), which blocked PR #122. A script that opened pages the way `openHtml` does and did nothing for 300 ms saw these three events on about 1 page in 9 with 4 copies and 2 CPU burners on 4 cores. `readLinks` reads hrefs over CDP (`DOM.describeNode`) and sends no input, so these events can't come from it.

## Choices

- **Leave the three out, not "subtract what an idle wait saw".** An idle wait before `readLinks` doesn't stop Chromium from sending the same events during `readLinks`, so the test would still flake, only less often. The three events say nothing a read-only check needs: anything that acts on the page focuses, clicks, presses or presses down the pointer, and those events stay in the list.
- **It stays as strict for what matters.** With scratch edits to `readLinks` (not committed), the test still fails: `.focus()` on a link gives `[ 'focus', 'focusin' ]`; a Playwright `.click()` gives `[ 'pointerdown', 'focus', … ]`; a DOM `.click()` gives `[ 'click' ]`. The focus assertion is unchanged.
- **Only this test.** A grep for `"mouseover"` in `packages/*/test` finds one other use, in `hover.browser.test.ts`, which is a page that shows a toast on hover, not a read-only check.

## Measured

The links test file, 20 runs, 5 at once with 2 CPU burners on 4 cores, 4 batches: 20 of 20 passed. The same load with the old list: 19 passed, 1 failed with the error above.
