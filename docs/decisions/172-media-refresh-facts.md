# Media and refresh facts in the view facts, and checks for 1.2.1 to 1.2.5 and the meta refresh of 2.2.1

Date: 2026-12-30 · Status: Agent-decided (tech lead on #76, "Card L3"; engineer, issue #172 and PR #178, the choices marked as the engineer's). Feature L (#76), wave 1. Nothing protected changes: the rule files, spec rows, `scope.ts`, `planner.ts`, the fixtures, the registration in `CHECKS` and the harness flag `--enable-blink-features=AudioVideoTracks` are cards L7 (2.2.1) and L8 (1.2.x), which Or merges.

**Decision.** Nothing read what may stand for a media element's content, or a page's `meta refresh`, so 1.2.1 to 1.2.5 and the refresh part of 2.2.1 couldn't be judged. The view-facts probe of decision #93 now reads two more groups, and six checks read them:

- `MediaAlternativesFacts` (`packages/shared/src/facts.ts`), an optional `media` on `ViewFacts`. For each audio and video element of the top document, at most 20, it holds:
  - its tag and its place among the media (the same element as `page.media[index]`, which keeps 1.4.2's playback state), and its tree key when it is in the tree;
  - `controls`, `autoplay`, `muted`, `loop`, and whether the author hides it from assistive technology;
  - whether it has nothing to play, its source is a `MediaStream`, and it is live (an infinite duration or a stream);
  - `hasAudio` and `hasVideo`: true, false or `unknown`;
  - its text tracks, at most 20: kind, language code, whether a label is present, and whether it is a `<track>` with no `src`;
  - its section, and the keys of the links and buttons in that section, at most 10, with a count of the rest;
  - the targets of its `aria-describedby` and `aria-details` that exist, keyed when in the tree.
- `RefreshFacts`, an optional `refresh` on `ViewFacts`: the meta refresh the browser acts on (its delay, redirect or reload, and same origin as a yes or no) and how many others it ignores.
- `readMediaAlternatives` (`packages/capture/src/media.ts`) and `refreshFacts` (`packages/capture/src/refresh.ts`), called by `readViewFacts`.
- `packages/judgment/src/checks/media.ts` exports `MEDIA_CHECKS`. `packages/judgment/src/checks/refresh.ts` exports `REFRESH_CHECKS`. Neither is in `CHECKS`, for the reason in decision #93: `judge()` throws for a check whose rule isn't loaded.

**Why.** Code can see that no captions track, transcript link or description is there. It can't see whether one that is there is any good. So absence is Suspected, and a candidate is a person's question.

## Choices from the card (tech lead)

- **Rules and caps.** One check per rule of card L8, all at most Suspected, so one defect gives one finding:
  - `rule.media.alternative-present` (1.2.1);
  - `rule.media.captions-present` (1.2.2);
  - `rule.media.description-or-alternative` (1.2.3 and 1.2.5: neither is present);
  - `rule.media.audio-description` (1.2.5 only);
  - `rule.media.live-captions` (1.2.4).

  `rule.timing.meta-refresh` (2.2.1) is Confirmed. All are version 1. The ids follow the `kb/rules/<group>/<name>` folders, and L7 and L8 may rename them when they write the rules.
- **Candidates.** A link or button in the media's section, or an `aria-describedby` or `aria-details` target, may lead to the alternative, so it gives `inconclusive`. Only when nothing at all is there is the verdict Suspected. Inconclusives are folded to one result per page.
- **Sound unknown is inconclusive.** Chromium lists a file's audio tracks only with its AudioVideoTracks feature, a launch flag. `audit(page)` can't set it, so there the sound is mostly unknown.
- **Meta refresh, from W3C failures F40 (redirect) and F41 (reload).**
  - A delay above 0 and below 20 hours is a confirmed failure.
  - A delay of 0 is no time limit.
  - 20 hours or more is the criterion's exception.
- **What is never kept.** Media sources, URLs, track label text and page text. Only kinds, flags, language codes, delays and element keys are kept.

## The engineer's choices

- **A group of its own, not more fields in `page.media`.** 1.4.2's `page.media` stays as it was, so no existing fact changes. The new group sits next to `colors` and `controls`.
- **Media is read only on a page that has some.** `readMediaAlternatives` runs when `page.media` isn't empty. The refresh contents come back in the evaluate that already reads the title. So a page with no media, like every fixture, costs no extra call. Only page reads are used: one `Runtime.evaluate` that returns the facts and the elements, one `Runtime.getProperties`, and one `DOM.describeNode` per element to find its tree key. No media is played, loaded or seeked. A test checks that the DOM, the focus and the media's state are the same before and after.
- **Sound and picture.**
  - A `MediaStream`'s own tracks are always read, with no flag. A `canvas.captureStream()` video has no sound unless an audio track is added.
  - Otherwise, once metadata has loaded, `audioTracks` and `videoTracks` are read when the browser has them. A video's picture is its `videoWidth` above 0 when it doesn't. An `audio` element has no picture.
  - Decoded audio bytes (`webkitAudioDecodedByteCount` above 0) also show sound, without the flag. So a preloaded video with sound is known to have sound inside `audit(page)` too. This can only turn `unknown` into true, never into false. A video with no sound stays `unknown` without the flag.
- **Text tracks** are read from `textTracks`, so a track a player adds by script counts. The kind is the browser's reading: a missing kind is `subtitles`, an unknown one is `metadata`. A language is kept only in a language tag's shape (letters, digits and hyphens, at most 35 characters); otherwise it is `null`. A `<track>` with no `src` is `empty`, and the checks don't count it.
- **The section** is the nearest `figure`, `section`, `article`, `aside`, `nav`, `main`, `header`, `footer`, `details` or `dialog` around the element, or an element with the role of one of those landmarks. Without one, it is the body. A sectioning element is named by its tag, and an element found by its role as `role=<role>`, so a tag the page chose (a custom element) never reaches a finding's text. Open shadow roots are searched, and the element's own fallback content is not. A link or button counts only when it is in the tree, so a hidden one doesn't. Past 10, the rest are counted as candidates without being keyed.
- **An `aria-describedby` target that isn't in the tree still counts.** A hidden element still gives a description.
- **Which content each rule judges.** Sound and picture are combined with three values (true, false, unknown):
  - 1.2.1 judges prerecorded audio-only and video-only content. A sound file in a `video` element is audio-only.
  - 1.2.2, 1.2.3 and 1.2.5 judge prerecorded video with sound.
  - 1.2.4 judges live video with sound. Live audio-only content has no AA criterion, so it gets no verdict.
  - An element with nothing to play gets no verdict. When whether a rule applies is unknown, the result is `inconclusive`.
- **Passes.** A captions track passes 1.2.2 and 1.2.4. A descriptions track passes 1.2.3 and 1.2.5. Card L8 marks these criteria no-pass with its scope rows (decision 0054), and then `judge()` reports these passes as "needs a person". The same holds for the meta refresh passes, through card L7. 1.2.1 has no pass, because only a person can tell that a transcript is a transcript.
- **Subtitles alone are `inconclusive` for captions.** Subtitles may hold the dialogue and not the other sounds, and sites often mark captions as subtitles.
- **What looks decorative is `inconclusive`.** That is an element hidden from assistive technology, or one that autoplays muted on a loop with no controls, as a background video does. It turns a would-be Suspected into `inconclusive`, never into a pass.
- **1.2.5 alone.** With nothing near the video, `rule.media.description-or-alternative` reports the one defect, and `rule.media.audio-description` gives no verdict. When the only candidates are `aria-describedby` or `aria-details` targets, that is text, and text isn't an audio description. So that check is Suspected while the 1.2.3 check is `inconclusive`. A link or button near the video may lead to a described version, so it makes the check `inconclusive`.
- **Suspected findings state their assumptions.** Examples: captions burned into the picture, or an alternative on another page, aren't seen. A video whose sound says all it shows needs no description. 1.2.4 is about broadcasts, not two-way calls.
- **Parsing the meta refresh.** The content is parsed in Node, as the HTML standard's declarative refresh steps parse it:
  - only a `meta` whose `http-equiv` is exactly `refresh`, in any ASCII case and untrimmed, is read, as Chromium matches it (it ignores `" refresh "`);
  - the whole seconds come first, and a fraction is allowed and dropped from the delay;
  - then `;` or `,`, an optional `url=`, and quotes;
  - a content the browser can't parse, or a URL that doesn't resolve, is ignored.

  Of those that parse, the browser acts on the soonest, and on a tie on the last in document order: that is what Chromium's refresh scheduler does (the reviewer's probe on PR #178: `86400; url=/first` then `1; url=/second` goes to `/second` after 1 s, and two of 1 s go to the second). So a long refresh before a short one can't hide the short one. The delays are compared with their fraction, as Chromium keeps it. A reload is a refresh with no URL, or one to the page's own URL with any fragment. A redirect's origin is compared with the page's. Neither the content nor the URL is stored.
- **A page with no meta refresh gets no 2.2.1 verdict here.** The criterion's other time limits belong to `rule.timing.page-timer` (decision #103).
- **Test clips.** Two clips of 1.9 KB and 0.6 KB, made here with ffmpeg from a test pattern and a sine tone, are in `packages/capture/test/media/`. The commands are in the test. One has sound and a picture, the other only a picture.

## The 35 fixtures

The probe reads all 35 pages (fx-30 to fx-35 are on main since card #93 was planned). It finds no media and no meta refresh on any, so `media` is `{ elements: [], elementsNotRead: 0 }` and `refresh` is `{ ignored: 0 }`. No check gives a result, and two runs give byte-identical facts. The checks aren't in `CHECKS`, so the fixture suite still scores against `benchmarks/m4/` with no regression.

## Limits

- Only the top document is read, like the rest of the view facts. Media in a frame (an embedded player) or in a shadow root isn't seen. An HTTP `Refresh` header isn't seen either.
- A transcript written out as text next to the media, with no link, button or ARIA reference, isn't a candidate. So that media is Suspected. Card L8's rule says so in `limitations`.
- Media with nothing to play gets no result at all, not even `inconclusive`. A lazy player that sets its `src` only on a click is then skipped with no trace. Card L8's rule should say so in `limitations`.
- A meta refresh that fired before the read has already moved the page. The probe then reads the page it landed on.
- Captions a player draws from its own data, captions burned into the picture, and a description mixed into the soundtrack aren't seen until waves 3 and 4.
