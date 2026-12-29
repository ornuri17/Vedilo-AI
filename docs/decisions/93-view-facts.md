# View facts: page title, language, audio control and bypass blocks

Date: 2026-12-29 · Status: Agent-decided (tech lead on #70, "Card 2"; engineer, issue #93, the choices marked as the engineer's). Feature H (#70), card 2. The rule files, `scope.ts` and spec rows, the fixtures, the registration in `CHECKS`, the planner's `view-facts` step and the `NEEDS` entries are card 7, which Or merges.

**Decision.** The accessibility snapshot holds no page title, `lang`, media state or in-page link targets, so 2.4.2, 3.1.1, 1.4.2 and 2.4.1 couldn't be judged. A read-only probe now records them, and four checks read them:

- `ViewFacts` (`packages/shared/src/facts.ts`) has a `page` group: the title, `lang` and `xml:lang` on `<html>` (scrubbed), each `audio` and `video` element's `autoplay`, `paused`, `muted`, `volume`, `loop`, `duration`, `controls`, `currentTime`, `ended`, `readyState` and `played` (seconds played in total; never its `src`), the in-page links and the page's link count. It rides on a new optional `Observation.browser.facts`. Cards 3 and 4 add their groups to it.
- `readViewFacts` and `observeViewFacts` (`packages/capture/src/facts.ts`) read it in the top document with two `evaluate` calls: one for the title, language and links, and `readMedia` for the media. When media is playing with sound, they wait 3 s and read that element again with the same `readMedia` (`later`).
- `view-facts` is a plan probe with risk `read` and no target. The executor runs `observeViewFacts`: the view (snapshot and reading stream) with its facts, and no input.
- `audit()` adds the facts to the view it records on every call, with no opt-in, because it only reads (`addViewFacts` in `packages/audit/src/probes.ts`, called from `audit.ts`).
- `packages/judgment/src/checks/page.ts` exports `PAGE_CHECKS`: `rule.page.title` (2.4.2), `rule.page.language` (3.1.1), `rule.media.audio-control` (1.4.2) and `rule.page.bypass-blocks` (2.4.1). They are not in `CHECKS`, because `judge()` throws for a check whose rule isn't loaded, and `scope.ts` doesn't list these criteria yet.

## Choices from the plan (tech lead)

- `snapshot.ts` isn't edited, so no fixture's snapshot changes.
- Language validity comes from `Intl.getCanonicalLocales` and `Intl.DisplayNames` with `fallback: "none"`: no dependency.
- A blocked autoplay is `inconclusive`, never a pass.
- 2.4.1 uses the reading stream, and is at most suspected. The other three can confirm.
- Facts are read in the top document only.

## The engineer's choices

- **Rule ids.** `rule.page.title`, `rule.page.language`, `rule.media.audio-control` and `rule.page.bypass-blocks`, all version 1. Card 7 writes their rule files under these ids.
- **One verdict per page.** Each check reads the first observation with facts for each URL in the run, so a flow that reads facts on several steps of one page is judged once.
- **2.4.2.** A blank title (after whitespace is collapsed) is a confirmed failure, whether the `<title>` element is missing or empty. Any other title passes: whether it describes the page is a person's question, and no model is asked here.
- **3.1.1.** The check reads `lang` only. `xml:lang` alone doesn't set an HTML page's language, so a page with only `xml:lang` fails, and the message says it has one. The value is trimmed first. A tag counts as valid when its syntax is well formed and its primary language has a name in the platform's language data. So `english`, `xx`, `en_US`, `und` and private-use tags such as `qaa` fail.
- **1.4.2.** Each media element is judged on its own, named by its place among its kind ("the page's 1st audio element"). It has no key, because an `audio` element without controls isn't in the tree.
  - Media that isn't playing and has no `autoplay` gets no verdict: it waits for the user.
  - Playing with no sound (muted or volume 0) passes.
  - How long a sound lasted is the time it played in total, summed from the element's `played` ranges, not only the 3 s between the two reads: `audit()` reads at any time after load, often well after it (review of PR #162). `played` counts what was actually played, so a seek or a `#t=` start isn't counted, and a loop counts its timeline once, however many times it went round.
  - Autoplay that is stopped with nothing played is `inconclusive`: the browser's autoplay policy may have blocked it, or it hadn't loaded.
  - Autoplay that had stopped (paused or ended) when it was read lasted more than 3 s when it played more than 3 s in total. A looping one with 3 s or less is `inconclusive`, because `played` can't show how many times it went round (review of PR #162). Any other with 3 s or less passes.
  - Media playing with sound lasted more than 3 s when it had played more than 3 s at the first read, or, read again 3 s later, it is still playing with sound and its time moved on. Looping sound counts as well, once it was read again.
  - Sound that lasted, or loops, passes with the browser's `controls`. Without them it is a confirmed failure, unless the page has a button, switch, checkbox or slider whose name has the word pause, stop, mute, unmute, sound, audio, volume or play. That control may be the page's own, so the verdict is then `inconclusive`. The word list is English, and it only ever lowers a verdict to `inconclusive`.
  - Sound that stopped by the second read passes when its total is 3 s or less. Sound muted or turned down by then passes only if the whole total is 3 s or less, because time played after the mute can't be told from time played with sound; otherwise it is `inconclusive`. So is an element that couldn't be read again, or whose time didn't move while it played with sound.
  - A limit: the total is the time played, not the time it played with sound. An element that is heard now is taken to have been heard for all of it, so one muted at first and unmuted later (by the page, or by a key a flow step pressed) can count time it played muted.
- **2.4.1.**
  - A main landmark or any heading passes the page: each is a way to move past a block.
  - Otherwise the block is the links at the start of the reading stream, before the first text or control that isn't a link. Inside a navigation or banner landmark only links count and other text is passed over. Elsewhere, text with no letter or digit (a `|` separator) is passed over.
  - A block of 5 or more links (`LINK_BLOCK`) needs a skip link. That is an in-page link whose target exists, placed among the block's links or before them (its index among the page's links is below the block's length). A skip link whose target is missing doesn't count, and the message names it. Fewer than 5 links pass.
  - A page that holds only links is `inconclusive`: the links may be its content.
  - One view can't show that the links repeat on other pages, so a failure is `suspected_failure`.
- **What the facts never hold.** A media element's `src` and any URL. The link text, the fragment, `lang` and `xml:lang` are cut to 80 characters and scrubbed. At most 20 in-page links are kept.
- **Evidence.** The facts travel on the observation, next to the snapshot and reading stream it stores. No new evidence kind is added, so `types.ts` isn't changed.
- **Audit's cost.** Reading facts adds two `evaluate` calls to each `audit()` call, and 3 s only when media is playing with sound.

## The 29 fixtures

The probe runs over all 29 pages with no failure and no inconclusive result. Each has a title, `lang="en"`, a `<main>` and no media. Two runs give byte-identical results. No fixture is planned with the probe (the planner is card 7's), and `audit()` results don't include facts, so no existing result or snapshot changes.
