# Character-keys probe: single character keys pressed with focus on the body, in a page of its own

Date: 2026-12-31 · Status: Agent-decided (tech lead on #70, "Technical plan (wave 2 detection code)", card 6; engineer, issue #197, the choices marked as the engineer's). Feature H (#70), wave 2, code only. No rule, fixture, spec row, `scope.ts`, `checks/index.ts`, `audit` need or model call. Those come with the rule card.

**Decision.** The `character-keys` plan probe (risk `submit`, decision #190) opens a fresh page from the run's opener, as the clock-advance probe does (decision #103). It presses single character keys with `page.keyboard`, only while focus is on the body, and records what each key changed: a navigation, a popup, a browser dialog, a dialog in the tree, focus leaving the body, or another change to the tree. After a change it loads the page again and presses the key once more, and the key counts only when a change of the same kind happens again. Then it loads the page again before the next key. The check `rule.keyboard.character-key-shortcuts` v1 (`judgment/src/checks/shortcuts.ts`, exported as `SHORTCUT_CHECKS`, not in `CHECKS`) reports each such key as `suspected_failure`. Whether the shortcut can be turned off or remapped isn't tested, so the verdict is never stronger.

**Why.** 2.1.4 fails when one letter, digit or punctuation key does something on its own. A speech-input user who says a word, or a keyboard user who types outside a field, sets it off. The probe can see that from outside the page, with trusted keys only. It can't see a setting that turns the shortcut off, so a person or the rule's cap decides that part.

## Choices from the plan (tech lead)

- **A fresh page from the run's opener**, closed afterwards, so the page under test is never touched.
- **A capped set of letters, digits and punctuation**, pressed with focus on the body and never in a field or widget.
- **A change is a navigation, a dialog, a tree diff or focus.** After a change, the page is loaded again.
- **The verdict stays Suspected**: whether the shortcut can be turned off or remapped is a limitation.

## The engineer's choices

- **The keys.** The 26 lowercase letters, the 10 digits, and 12 punctuation keys (`/`, `?`, `.`, `,`, `;`, `'`, `[`, `]`, `-`, `=`, the backtick and the backslash), 48 keys in all (`CHARACTER_KEYS`). `?` is in the set because "show the shortcuts" is a common use of it. Space isn't pressed: with focus on the body it scrolls the page, which is the browser's action, not the page's. Uppercase letters and other shifted symbols aren't pressed (see Limits).
- **Focus on the body, checked before every key.** A key is pressed only when `document.activeElement` is the body or nothing. A body that takes text itself (`contenteditable`, `designMode`) gets no key at all (`editable-body`). When focus is on an element where the next key is due, the probe stops (`focus-off-body`) and keeps that element's role and scrubbed name. That covers an `autofocus` field, or focus that a reload didn't take away. Focus isn't moved off the element by script (`blur()`), because the core rules allow only trusted input. So an autofocus page isn't tested, and the check says so.
- **What counts as a change**, read 250 ms after each key (`CONTEXT_TIMING.dwellMs`, as for the other key probes, and the probe uses that constant):
  - a navigation request of the main frame, also one the network guard refuses, or a URL changed in place (fragment, history API). Only whether it stayed on the page's origin is kept;
  - a popup, which is closed;
  - a browser alert, confirm or prompt, which is dismissed. A leave dialog (a `beforeunload` handler) that a key opens counts too: the key tried to leave the page. It is dismissed, so the page stays, and the check says the key "tried to leave the page". A leave dialog while the probe loads the page again is the probe's own: it is accepted, so the load goes through, and it isn't recorded (reviewer, PR #215);
  - a dialog or alertdialog that appeared and shows (the outermost one only);
  - focus on an element afterwards. It is marked `field` when the element takes text;
  - any other change to the tree: nodes added, removed or changed, or live-region text. Only the counts are kept.
- **What the page does by itself after a load is never a key's** (reviewer, PR #215: a consent banner a timer showed 50 to 250 ms after the load was confirmed as seven shortcuts). After every load, the first and each one the probe makes, no key is pressed until the page has settled: it is at least 2.5 s old (`CONTEXT_TIMING.idleMs`), and nothing but focus has changed in the last 500 ms. So a banner, a dialog or a focus move that a timer makes in the first 2 s or so is part of the page the keys meet. A page whose content still changes after 5 s gets `changesAlone`: no `content` change is recorded for any key on it, and later loads wait for everything but content. A page that loads a document by itself (a redirect) while the probe waits, or still opens a popup or a dialog or changes its address at 5 s, isn't tested further (`unsettled`): the check gives an `inconclusive`.
- **A change counts only when it happens again, at another age of the page, and not with no key.** The page is loaded again (`goto` of the URL the opener loaded), settles, and the same key is pressed once more. That second press is at least two key waits (500 ms) later in the page's age than the first press. When the first press was made on a page that had just settled, the probe watches the page with no key until then. The changes kept are those the second press made the same way (the same dialog name, the same focused element, the same kind of navigation; any change of content) and that weren't seen while watching with no key. A one-shot timer, at whatever delay, can't fire in both presses: when it fired in the first press's wait, it fires again before the second press, while the probe watches with no key. A key whose change didn't come back goes in `unconfirmed`. After each key that changed something, the page is loaded again, so every key meets the page as it loaded.
- **At most 8 keys that changed the page are followed up** (`maxChanges`, two loads each). Then the probe stops (`change-limit`), and the keys left are listed in `notPressed`.
- **Only the page the opener loads.** As in decision #103 (reviewer, PR #175), the probe compares the fresh page's URL with the page under test's, both without their fragment. When they differ, nothing is pressed (`other-page`). Card 0 fixed the probe's signature to return an observation, and `run.ts` has a skip reason for the clock probe only. So this case doesn't skip the step: it gives an observation whose result says no key was pressed, and the check turns that into an `inconclusive`.
- **What is kept.** The keys pressed and not pressed, each confirmed key with the kinds of change that came back, the role and scrubbed name of a dialog or a focused element, a browser dialog's scrubbed message, and the counts of a tree change. Names are capped at 200 characters. No URL is kept, and no tree of the fresh page. The step's evidence is the page under test's own snapshot, as for every probe, and the record as `<flow>-<step>-character-keys.json` (`trace_step`).
- **The check.** For each confirmed key it gives one `suspected_failure`, page-wide (the fresh page's keys aren't the step's), at confidence 0.7, with the probe's record as evidence and the remapping limit as its assumption. When the probe found no shortcut but couldn't rule one out, the page gets ONE `inconclusive` that lists the reasons: another page, a body that takes text, focus on an element, the change limit, keys whose change didn't come back, content that changes by itself. A page where all 48 keys were pressed and none changed anything gives nothing, not a pass: only some keys, of one layout, were pressed. The rule id is `rule.keyboard.character-key-shortcuts` v1, after the rules under `kb/rules/keyboard/`.
- **The executor test.** Card 0's block in `executor/test/wave2-probes.browser.test.ts` expected `environment_error`. This card replaces that block with a run of the probe through `runPlan`: the flow completes, the opener is called twice (the flow's page and the probe's own), and the result is clean.

## Limits

- **A character can land in a field that the page focuses.** When the page's own keydown handler moves focus into a field while the key is down (`s` opens a search dialog and focuses its box), the browser puts that one character there, as it would for a person. The probe can't stop that with trusted keys. It never presses a key with focus in a field, the page is a fresh one, and it is loaded again right after. The test shows both.
- Uppercase letters, shifted symbols, other layouts and keys with modifiers aren't pressed. A shortcut on one of them isn't found.
- A shortcut that changes only what isn't in the accessibility tree (a style, a sound, a canvas) isn't seen. On a page whose content changes by itself, neither is one that changes only content.
- A page that keeps state in storage or a cookie (a shortcut that turns itself off after the first use) can look unconfirmed.
- An autofocus page is not tested (`focus-off-body`). A later card could leave the field by keyboard before pressing.
- **A banner that takes focus stops the probe.** Chromium focuses a `<dialog>` that `show()` opens, also one with nothing focusable inside. A key pressed then would go to that dialog, and a shortcut that works only while a component has focus passes 2.1.4. So such a page ends in `focus-off-body` (an `inconclusive`), with the dialog as `focusedOn`. A `role="dialog"` element that is only shown takes no focus, and the page is tested.
- **A timer later than the settle wait** (a newsletter dialog 5 s after the load) can land in a key's wait. The key comes back `unconfirmed` and is never reported, but such keys use up the 8 follow-ups, and the page can end at `change-limit` (an `inconclusive`).

## Checked

- Pages built in the test: `s` opening a search dialog, `g` navigating, `/` moving focus to a search field, a key opening a popup or a browser alert, and `?` showing a panel are each reported. A page whose shortcuts need Ctrl or Alt, or work only when their field has focus, is clean. So are the autofocus, editable-body, other-page, unconfirmed, self-changing and change-limit edges.
- No key ever went down with focus off the body: an in-page counter of such keys reads 0 on every page. The page under test gets no key, keeps its field's value, and opens no page.
- A timer after the load (reviewer, PR #215), in one test of 40 pages: a consent banner shown 0, 100, 250, 500, 1000, 1500, 2000, 2600, 3000 and 4000 ms after the load, as a `role="dialog"` div and as a `<dialog>.show()`, with and without a real shortcut on `k`. No key is ever confirmed with the banner. `k` is always reported on the div pages. Up to 2000 ms the div pages have nothing unconfirmed, and the `show()` pages stop with focus on the banner before the first key. With the settle wait taken out, 18 of the 40 cases fail. With the second press made at the same age and nothing watched with no key, the four 2600 ms cases fail.
- A page with a `beforeunload` handler: `p` (shows a panel) and `g` (sets `location.href`, so the browser asks whether to leave) are both reported, and the probe's own loads go through. A page that redirects by itself 800 ms after the load stops as `unsettled` before any key.
- A read-only run over all 43 fixtures: no failure, no shortcut, nothing unconfirmed, and none changes by itself. So the check gives no result on any of them. No fixture needs a new version (decision 0007).
- The harness gives byte-identical `results.json` on main and on this branch for fx-01, fx-36 and fx-43, apart from the `runId`. No plan uses the probe yet.

## Time added

The probe runs only where a plan has a `character-keys` step, not on every view. Measured one page at a time on this machine:

| Page | Time of `pressCharacterKeys` |
| --- | --- |
| fx-01 | 16.0 s (14.5 s before the settle wait) |
| fx-36 (the largest fixture, 19.6 KB) | 16.3 s (14.9 s before) |

Most of it is the 250 ms wait after each of the 48 keys, and 2.5 s or more for the page to settle. A key that changes the page adds two loads, each with its settle wait, and up to 500 ms of watching with no key: about 6 s. With 8 such keys at most, that is about 50 s more, at most. The read-only run over the 43 fixtures, four at once, takes about 3 minutes of the browser suite.
