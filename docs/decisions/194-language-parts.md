# Language facts in the view facts and a code-only check for 3.1.2

Date: 2026-12-31 · Status: Agent-decided (tech lead on #70, "Technical plan (wave 2 detection code)", card 4; engineer, issue #194, the choices marked as the engineer's). Feature H (#70), wave 2, code only. Nothing protected changes: the rule file, spec rows, `scope.ts`, fixtures, the registration in `CHECKS` and `checks/index.ts`, and `audit`'s needs come with the rule card, which Or merges.

**Decision.** Nothing read the language attributes below `<html>`, so 3.1.2 Language of Parts couldn't be judged. The `languages` group that decision #190 declared on `ViewFacts` is now read, and a check reads it:

- `LanguagesFacts` (`packages/shared/src/language-facts.ts`). For each element of the top document and its open shadow roots with a `lang` or an `xml:lang`, `<html>` left out, at most 500 (the rest counted in `languagesNotRead`), it holds:
  - a tree key: the element's own, or the nearest ancestor's (up to 6 levels) when the element isn't in the tree, with `keyIsAncestor` to say which;
  - its tag;
  - both values, scrubbed and then cut to 80 characters, as `{ text, cut }`;
  - whether `xml:lang` is in the XML namespace, so sets the language;
  - the length of its text, with whitespace collapsed;
  - whether it is hidden.
- `readLanguages` (`packages/capture/src/languages.ts`), called by `readViewFacts` as card 0 set up.
- `packages/judgment/src/checks/language-parts.ts` exports `languageParts` (`rule.language.parts` v1, in `LANGUAGE_CHECKS`). It uses `isValidLanguageTag` from `checks/page.ts`, the 3.1.1 check's, imported and not edited. It isn't in `CHECKS` or `checks/index.ts`: `judge()` throws for a check whose rule isn't loaded, and the rule card adds both.

**Why.** Code can see that a language attribute holds no valid tag. It can't see whether a passage in another language has no attribute at all, which is the later model's question. So an invalid tag is Suspected, and a pass says only that every language attribute is valid, never that every part of the page is marked.

## Choices from the plan (tech lead)

- `lang=""` is allowed: HTML reads it as "language unknown".
- `xml:lang` is read too.
- No page text is kept besides the attribute values, which are scrubbed and cut. No model call and no screenshot.
- The reader is capped, and the PR reports the added time on fx-01 and on the largest fixture.

## The engineer's choices

- **Each element is judged on the attribute that sets its language.** That is `xml:lang` when it is in the XML namespace, otherwise `lang`. In an HTML page the parser puts `xml:lang` in the XML namespace only on svg and math elements, and there it comes before `lang` (HTML's "language of a node"). On an HTML element, `xml:lang` is an attribute in no namespace that sets nothing. This was checked in Chromium: `<b xml:lang="es">` inside `<p lang="fr">` matches `:lang(fr)`, while `<text xml:lang="it">` in an svg matches `:lang(it)`. So a valid `lang` beside an invalid `xml:lang` on a `p` passes, and an invalid `xml:lang` in an svg is reported even beside a valid `lang`.
- **What the check says, per element.** Inconclusives and passes are folded to one result per page, as in decision #191.
  - hidden: no verdict;
  - `lang=""`: no verdict;
  - only an `xml:lang` that sets nothing: inconclusive. The author marked a language that never reaches the tree, and whether it differs from the language around it is unknown;
  - a value that was cut or changed by the scrubber: inconclusive, since the check would judge a value that isn't the author's;
  - a value of spaces only: inconclusive. It is neither a tag nor `""`, and may have been meant as "unknown";
  - not a valid tag: suspected. On an element with no text, inconclusive: it may still hold content in an attribute (`alt`, `aria-label`) that the facts don't read;
  - a valid tag with whitespace around it (`" fr "`, `"fr\n"`): the same as not a valid tag, so suspected, or inconclusive with no text. `isValidLanguageTag` trims first, but Chromium doesn't: `<p lang=" fr ">` doesn't match `:lang(fr)`, while `lang="FR"` does. A BCP 47 tag has no spaces, and the browser doesn't use the value as one, so a pass would be the check guessing in the page's favour (review of PR #213). The check handles it, and `page.ts` is left as it is;
  - a valid tag: pass;
  - elements past the cap: inconclusive.
- **A page with no language attribute below `<html>` gives no result.** There is nothing to judge, as with a page with no images. Whether its passages are all in the page's language is the model's question.
- **The key falls back to an ancestor.** Chromium leaves a `span` or `div` out of the tree, and that is where a `lang` usually sits. The nearest ancestor in the tree, usually the paragraph, is the best place to point a finding to. An ancestor is described only for the elements that have no key nearer, one level at a time, so a page whose elements are in the tree costs one `DOM.describeNode` each.
- **Hidden** means a screen reader doesn't reach it: `aria-hidden="true"` on it or an ancestor, or not rendered (`checkVisibility` false, so in `<head>`, `display: none` or `visibility: hidden`) and not in the tree. What must be true: an element a screen reader reaches is never hidden. Exceptions to "not rendered":
  - **an element with a tree key of its own** is in Chromium's tree, which drops ignored nodes, so it is shown unless `aria-hidden`. The options and optgroups of a collapsed `<select>` have no box, but a screen reader reads each as you arrow through it, and a language picker is where a `lang` most often sits below `<html>` (review of PR #213). A `<datalist>`'s options and `display: none` content have no key, so stay hidden;
  - an image map's `area` has no box and no key, but is read with its image. It counts as shown when an image that uses its map (`usemap`, by the map's `name` or `id`) is rendered. With no text of its own, an invalid tag on it is inconclusive, never silent;
  - a `title` or `desc` element names another element, so it is never not-rendered;
  - an element with `display: contents` has no box of its own, so its parent's counts.
- **The text length counts the text of elements inside it.** That is the passage the attribute covers until a nearer one takes over. It is only used to tell an element with no text apart, and to say how much text a finding is about.
- **The cut reuses `CutText`** from `link-context-facts.ts`. Its `cut` also says when the scrubber changed the value.
- **The rule id** `rule.language.parts` follows the `kb/rules/<group>/<name>` folders. The rule card may rename it when it writes the rule.
- **The fixture run is its own browser test,** `packages/judgment/test/language-parts.browser.test.ts`, as card 1 did. The card lists only the capture browser test, but capture can't import judgment's check.
- **The card 0 test** for the group (`wave2-facts.browser.test.ts`) now checks the group is read, in its own block.

## Checked

- Every fixture page (43), read only: none has a language attribute below `<html>`. The reader gives an empty list on each, the check gives no result, and two runs give byte-identical facts and results.
- The fixture harness gives the same `results.json` on main and on this branch for fx-01, fx-16 and fx-36 (the largest page), once the run id, port and times are normalized. It also gives the same evidence files, and each JSON evidence file is the same. One of fx-01's 18 focus screenshots differs in one anti-aliased pixel of the focus ring, by 2 colour levels. It is the same in two runs of each side, and no result changes.
- Added time, median of 25 reads at 1280 by 800:

  | Page | `readLanguages` | `readViewFacts` |
  | --- | --- | --- |
  | fx-01 | 1.6 ms | 42 ms |
  | fx-36 | 1.5 ms | 53 ms |
  | a built page at the cap of 500 (600 `span`s, each keyed to its paragraph) | 130 ms | 454 ms |

## Limits

- Only the top document and its open shadow roots are read, like the rest of the view facts. A frame's language attributes aren't seen.
- `isValidLanguageTag` knows the languages of the platform's language data, so a tag for a language registered after it would be reported. The finding names that assumption.
- A passage in another language with no attribute, and an attribute whose valid tag names the wrong language, wait for the model pass.
