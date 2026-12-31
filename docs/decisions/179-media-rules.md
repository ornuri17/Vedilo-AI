# Rules for 1.2.1 to 1.2.5, the view-facts step in every plan, and fixtures fx-49 to fx-52

Date: 2026-12-31 · Status: Agent-decided (tech lead on #76, "Card L8"; engineer, issue #179, the choices marked as the engineer's). Feature L (#76). Protected paths change (rules, criteria list, spec, scope, pattern, fixtures), so Or merges.

**Decision.** The media facts and checks of decision #172 now judge pages:

- Five rules in `kb/rules/media/`, all version 1 and capped at Suspected: `alternative-present` (1.2.1), `captions-present` (1.2.2), `description-or-alternative` (1.2.3 and 1.2.5), `audio-description` (1.2.5 alone) and `live-captions` (1.2.4). Each says in `limitations` why a person must still check: code sees that a track or a candidate is there, never what it says.
- 1.2.1 to 1.2.5 join `PHASE1_CRITERIA` with cap Suspected and `noPass`, the spec gets the five rows, and "media" leaves the spec's "Out of phase 1" sentence. The criteria list (v5) names the rules, so the ledger shows the five criteria as flagged only, each with its person's reason.
- `MEDIA_CHECKS` is in `CHECKS`. In `audit`, the five rules need only the view.
- The harness, `site` and the discovery `run` launch Chromium with `--enable-blink-features=AudioVideoTracks` (`MEDIA_LAUNCH_ARGS` in `@vedilo/capture`), so a file video's sound is known wherever Vedilo launches the browser. Engineer's choice, on the reviewer's point on PR #225: without the flag there, real site runs would read 1.2.2, 1.2.3 and 1.2.5 inconclusive.
- Fixtures fx-49 to fx-52.

## Choices from the card (tech lead)

- The rule ids and the split of the 1.2.5 defect between `description-or-alternative` and `audio-description` are decision #172's, so one defect gives one finding.
- `inconclusiveWhen` names a candidate alternative near the media and unknown sound, as the checks already do.
- Clips are inline `data:` WebM made with ffmpeg; the commands are in `fixtures/README.md`.

## The engineer's choices

- **A `view-facts` step in every initial-state flow.** Nothing in a fixture run read the view facts: only `audit` did, so the media checks saw no page at all. The card lists `planner.ts`, and the plan probe exists since decision #93. So the initial-state flow gets step `s4`, `view-facts`, after `flash-record`, in the reference planner, in discovery and in `kb/patterns/views/any-view.md` (v5), which the parity test needs. It is added last so no existing step id changes. No other check in `CHECKS` reads the view facts, so no other verdict can change: on fx-07, fx-13, fx-16, fx-25, fx-34, fx-36 and fx-45, run at desktop-1280 and scored against `benchmarks/m4/`, nothing regressed. A page with no media costs two evaluates for the page group and the other fact groups' reads; fx-49 took 16.2 s without the step and 16.9 s with it.
- **Severity.** `serious` for a missing alternative, captions, description or live captions, and `moderate` for `audio-description`, where some alternative is already there.
- **1.2.1 has no pass.** Its rule's `pass` line says so: only a person can tell that what sits near the element is a transcript. The check never emits pass (decision #172).
- **Page scope.** The fixture defects have `page` scope, like 2.3.1's. A video with no controls may not be in the tree under a stable role and name, and `audio` with no controls isn't.
- **Four fixtures, one base.** Each is fx-01 plus a `figure` after the form holding one media element. The figure is the element's section, so the form's links and buttons aren't candidates near it. No element has `controls`, `autoplay`, `muted` or `loop`:
  - no `controls`: the native player's buttons would add Tab stops, hover content and names for the other rules to judge on a frozen fixture;
  - no `autoplay`: playing sound would bring 1.4.2 in, and a playing picture would make the flash recording run 10 s;
  - no `muted` with `loop`: that is the decorative look that makes the checks inconclusive.
  The figure is in the normal flow below the form, so the reading order, the Tab order and the visual order agree.
- **fx-49 has three defects:** 1.2.2 (`captions-present`), and 1.2.3 and 1.2.5 (both `description-or-alternative`), since recall counts one defect per criterion.
- **fx-51's sound** is the audio track of a `MediaStreamAudioDestinationNode`, added to the canvas stream. An `AudioContext` made without a user gesture stays suspended, but its track exists, and a stream's own tracks are read without the launch flag.
- **fx-52's alternatives.** The tracks have `data:` WebVTT sources, so they aren't `empty`. They aren't `default`, so the browser never loads them. The transcript link is the page's one new name, so the 2.4.6 model was asked once, and its answer is recorded (`record_answers`).
- **Self-checks** read each page's own media element with plain Playwright, in a browser launched with the same flag: tag, source, audio and video tracks or the stream's tracks, track elements, ARIA references, the figure's contents and the Tab sequence. They don't use capture's media facts.

## Limits

- The rules read the top document only. Media in a frame (an embedded player) or a shadow root isn't seen.
- A transcript written out beside the media with no link, button or ARIA reference isn't a candidate, so that media reads Suspected. The rules say so.
- An element with nothing to play, such as a lazy player that sets its source on a click, gets no result at all. The rules say so too.
- Inside `audit`, and in a `site` or discovery run given a browser of its own, a file's sound is unknown unless that browser has the AudioVideoTracks feature, and the rules then read inconclusive.
