# 0046 — The hover probe watches from inside the page for content coming back

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #129; plan agreed with the tech lead, who asked for the changes in "Choices" below). Feature K (#75). Changes one step of decision 0041, "Did the trigger show it?". Nothing protected changes: no fixture, rule, spec or benchmark file.

**Decision.** Before the probe tests whether the element shows the content, it requires the content to go and stay gone once the pointer or focus has left. Until now "stay gone" meant that no capture of the accessibility tree, taken every 100 ms plus capture time for `hideWaitMs`, showed the content again. Captures slow down under CPU load, so content that comes back only briefly (a rotating banner showing each message for 120 ms of every 360) could fall between every capture. The probe then hovered again, happened to catch the banner, and recorded a false 1.4.13 lead: `reproduced: true, persistent: false`.

Now `withdrawn` also starts a watcher in the page before it takes the pointer or focus away. The content counts as back when either a capture shows it or the watcher saw its text come back. So the new check is never less strict than the old one.

## How the watcher works

- It runs in a CDP isolated world (`evaluateIsolated`, now exported from `states.ts`), so the page's scripts can't see or change it. It only reads: no DOM writes, no events.
- A `MutationObserver` on `document` (subtree, child list, character data, attributes). It runs on the change itself, however slow captures are. A 50 ms timer catches changes CSS makes without a DOM mutation.
- It watches the whole document, not the content's nearest ancestor. A tooltip that is built again in a portal lands outside the old ancestor.
- For each content root it follows the root's read-out text (`subtreeText`, or its name), lowercased with whitespace collapsed. After each batch of changes, and on each tick, it counts how often that text appears in `document.body.innerText`. `innerText` holds rendered text only: display:none and visibility:hidden are left out. One `innerText` read covers all roots.
- It keeps the lowest count seen since it started. A count above that lowest one means the text came back. Counting, not "is it there", means the same words elsewhere on the page don't look like a return. A fade-out, a removal or a rebuild in the same task never raises the count.
- It never throws. If it can't start or can't be read (for example, a navigation took the world away), it reads as "not seen back", and the captures decide alone, as before. It also stops itself after `2 × hideWaitMs + 10 s` in case the probe never reads it.

## Choices

- **The watcher, not "gone across N samples".** More samples only lower the odds of missing a brief return. Under load, N samples also take N times the capture time. The watcher doesn't depend on capture speed at all.
- **Start before leaving (tech lead).** The watcher starts while the content is still open. A return during the CDP call that would install it later can't then become its starting point.
- **The starting count can be 0.** The tech lead proposed following only roots whose text is in `innerText` while open, so that roots named by `aria-label`, `alt` or `::before` would be left to sampling. That doesn't work for the banner this card is about: by the time the watcher starts, its message has often changed already, so the count starts at 0. It must still see the message's next return. A root whose text never reaches `innerText` keeps a count of 0, and the watcher never fires for it unless that text appears somewhere. That case is covered by the trade-off below.
- **At least 4 characters (tech lead).** Shorter texts ("OK", "Help") are too likely to turn up in unrelated changing text, so only sampling covers them.
- **The trade-off.** A substring count can mistake a new copy of the same words elsewhere on the page for the content coming back. The probe then drops a real tooltip: a missed lead, never a false one. The test "reports a correct tooltip clean while other text on the page, holding the same words, keeps changing" shows that text which changes but keeps its count doesn't do this. A watcher that only asked "is the text there" fails that test.

## Known limits

The watcher doesn't cover the following, so only sampling does, as before:

- content inside shadow roots or iframes;
- content that a pure CSS animation cycles without any DOM change (the 50 ms tick sees it, but only as often as it runs);
- content hidden or shown by `aria-hidden`, `opacity` or `clip`: its text stays in `innerText`, so its count doesn't move.

## Tests

`packages/capture/test/hover.browser.test.ts`:

- New: "drops content that came back by itself only for a moment, shorter than a capture takes". An offer shows on a link's hover, flashes back by itself for 3 ms once the pointer has left, then shows on the next hover and goes before `persistMs`. It failed on the old `withdrawn` in 5 of 5 runs with the false `persistent: false` result, and it passes now.
- New: a tooltip that fades out, and one the page builds again on every hover and focus, are both still reported clean.
- New: the counter test above.
- Unchanged and passing: every other hover test.
