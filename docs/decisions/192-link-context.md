# Link context facts and a 2.4.4 check for same-name links that go to different places

Date: 2026-12-30 · Status: Agent-decided (tech lead on #70, "Technical plan (wave 2 detection code)", card 2; engineer, issue #192, the choices marked as the engineer's). Feature H (#70), wave 2, code only. No rule, fixture, spec row, `scope.ts` change, `NEEDS` entry or model call: those come with the rule card, which also sets the final verdicts (wave 2 is capped at Suspected).

**Decision.**

- **Reader.** `readLinkContext` (`packages/capture/src/link-context.ts`, the body of card 0's reader, decision #190) fills `ViewFacts.linkContext`. It covers each link of the top document, at most 500:
  - its target from `linkFacts` (imported, not edited);
  - where it goes, as two numbers among the view's targets;
  - its context: the block, the sentence, the cell's header cells, the heading before it and its description.

  It sends no input and changes nothing on the page, and a test checks that the DOM is the same before and after.
- **Check.** `linkPurpose` (`packages/judgment/src/checks/link-purpose.ts`, rule id `rule.links.purpose-in-context` v1) is exported as `LINK_PURPOSE_CHECKS`. It is not in `CHECKS` and not in `checks/index.ts`, because `judge()` throws for a check whose rule isn't loaded. It groups the links of a view by name, compared as a screen reader says them (case and spacing aside). For each link in a group whose links don't all go to the same place, it compares the link with each other link of the name that may go elsewhere:
  - goes to another page, and the contexts are the same: `suspected_failure`;
  - otherwise, a target is unknown, the targets differ only in their query or fragment, or a context couldn't be read or was cut where it would count: `inconclusive`;
  - told apart from each one by its context: `pass`.

  The worst result over those links is the link's verdict. A link with no name is left to `rule.controls.accessible-name`. A name used once gets no verdict, because whether a name says the purpose is the later model pass's question, so there is no word list.

**Why.** WCAG's "programmatically determined link context" is the sentence, paragraph, list item or table cell, and the cell's header cells. Techniques H80 and ARIA1 add the heading before the link and its description. Two links with one name that go to different places, with all of that the same, can't be told apart by a screen reader user who lists the links. Only that last step is a judgment, and it is the criterion's own exception ("ambiguous to users in general"). So the failure is Suspected and gives that as an assumption.

## The engineer's choices

- **Comparable targets with no URL kept.** `LinkFact.target` keeps only a class (`page`, `external`, `mailto`, `tel`, `other`). Two external links, or two pages whose ids were scrubbed to `/blog/[token]`, could not be compared with it. So each entry also has `goesTo: { place, exact }`. These are the numbers of its destination among the view's, in document order: `place` is the resolved URL without query and fragment, `exact` the whole URL. They are counted from the raw hrefs in memory (`readLinkHrefs`), and no URL or part of one is stored. The same `exact` means the same target. Another `place` means different targets. The same `place` with another `exact` is unknown, because `?ref=header` and `?ref=footer` go to one page while `?id=1` and `?id=2` go to two, and code can't tell which. `goesTo` is null for `other` (no href, `javascript:`, `data:`). Decision 0013 left exactly this to "a card of its own (it would serve 2.4.4 too)".
- **Which context tells two links apart:**
  - a different heading before them, description or set of header cells;
  - in two different blocks, a different block text;
  - in the same block, a different sentence. The block's text is the same for both there, so it can't tell them apart.

  Text is compared after scrubbing, whitespace collapsing and lowercasing. Every part is compared the same way: kept texts that differ are apart, since a cut keeps the start of the text and so two that differ there differ in full. The same kept text with either side cut is unknown, so the pair is `inconclusive`, never alike. That holds for the heading, the description, each header's text, the list of headers past its cap of 5, a cell past the part of its table that is laid out (1,000 rows, 200 cells a row), the block and the sentence. (Round 1 of the review on PR #209 found the heading, description and headers compared as if whole.)
- **Any block counts, not only `p`, `li` and cells.** The block is the nearest ancestor laid out as a block. A `div` of text acts as a paragraph to a reader. Leaving it out would report links that a person would call told apart, so the reader is lenient here. `block.kind` (`paragraph`, `listitem`, `cell`, `other`) only describes the block.
- **The sentence comes from Unicode sentence breaks.** The page gives up to 300 characters on each side of the link, within its block, cut on a word. Node splits them with `Intl.Segmenter("und", { granularity: "sentence" })`, so the page's own `Intl` is never trusted, and the result doesn't depend on the machine's locale. UAX #29 doesn't break before a lower-case word ("Done. link" is one sentence). That errs toward a longer sentence, which tells more links apart, never fewer. A link with no text of its own (an image) takes its name in the sentence.
- **Header cells.** The `headers` attribute comes first. Otherwise the reader lays the table out on rows and columns with spans, once per table, as the HTML table model does. Then it takes the column headers above the cell and the row headers before it in its rows. A cell is a header by its role (`columnheader`, `rowheader`), else a `th` by its `scope`, else a `th` in `thead` or in a row of `th` only is a column header and any other `th` a row header. ARIA tables (`role=table`, `grid`, `treegrid`) use their `row` and cell roles, with `aria-colspan` and `aria-rowspan`. At most 5 headers of 100 characters are kept. A header's text is read like a block's, so hidden text (a sort icon's label) is left out.
- **Hidden text is left out.** Text that CSS hides (`display: none`, `visibility: hidden`, `content-visibility: hidden`) or that is in `aria-hidden="true"` is not context. Visually hidden text (an off-screen or clipped span) is read, as a screen reader reads it. A parent with `display: contents` is skipped, since `checkVisibility` calls it hidden.
- **Top document only, like the other view facts.** Links in a frame have no node in the top document. They are counted in `linksNotRead` with those past the cap. A link at the top of a shadow root has no block the walker can enter, so its entry has no `context` and its pairs are `inconclusive`. A pass says when some links weren't compared.
- **The group is always present.** A view with no links gives `{ links: [], linksNotRead: 0 }`, so a check can tell "read, no links" from facts read before this reader.
- **Limits.** 500 links, 300 characters of block text, 200 of sentence, 120 of heading and 200 of description. Every text is scrubbed in Node and cut after a whole word, so a token is never kept in part.

## Checked

- **The 43 fixtures**, read only (`link-context.browser.test.ts`). The check gives no result on any: every fixture link has a name of its own. No fixture needs a new version (decision 0007). Two runs give byte-identical facts and results, and no facts hold the fixture origin.
- **Results unchanged.** `npm run fixtures:run -- --only fx-01,fx-36` gives the same `results.json` on main and on this branch, apart from the `runId` taken from the output folder's name. The check isn't in `CHECKS`, so the suite still scores against `benchmarks/m4/`.
- **Time added to each view-facts probe**, the median of 5 reads at 1280×800 on this machine:
  - fx-01: 4 ms (3 links);
  - fx-36, the largest fixture (19.6 KB): 3 ms (3 links);
  - every fixture: under 6 ms.

  On built pages at the 500-link cap, it is about 0.2 s for 500 list items, for one paragraph that holds 500 links and for a 300-row table.

## Limits

- What a person sees and the reader doesn't is not context: an image next to the link, the layout, a frame or a shadow root. A pair that only such context tells apart is a false Suspected. The rule card should say so in `limitations`.
- Whether a name used once says its purpose (a lone "Click here") is not judged here. That waits for the later model pass.
- A link that a script sends somewhere other than its href is compared by its href.
- A link that is a sentence of its own in a shared block (`Cats are great. <a>Read more</a>. Dogs are great. <a>Read more</a>.`) is compared by that sentence only, so the sentence before it, which says what it is about, doesn't count, and the pair is Suspected. The rule card should list it in `limitations`.
