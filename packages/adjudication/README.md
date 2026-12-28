# @ally-ai/adjudication

Or's tool for the blind review of the live run ("Adjudication protocol" in `docs/poc-spec.md`, feature #26). Two reviewers judge every issue the agent and the vendor reported, without being told which side reported it. Their judgments are merged into the protocol's outcomes. This is not part of the `ally-ai` CLI that teams use.

Vendor files, keys, built pages and returned judgments stay outside this repo. Never commit them.

The tool refuses to read a vendor file or image, a key or a judgments file, or to write a page, key or merged file, at a path inside the repository (`src/paths.ts`). `.gitignore` also lists `adjudicate.html`, `adjudicate-tie-break.html`, `key.json`, `issues.json` and `adjudication-*.json`.

## Build the review page

```sh
npm run adjudicate -- build --report <run>/report.json --vendor ~/review/vendor.json --out ~/review/set-1
```

- **In:** the run's `report.json` (its screenshots are read from `<run>/evidence/`) and the vendor's issues in `ally-ai.vendor-issues/v1` (`src/schema.ts`), which Or types up. A vendor issue the agent also reported gets `matchedFindingId` (decision 0030).
- **Out:** three files in the `--out` folder, which must be outside the repo. None is ever overwritten, so use a new folder for each build.
  - `adjudicate.html` goes to the reviewers. It is one file with no requests: the issues, their evidence as embedded images and text, three choices per issue, and the export section. It holds no source, rule, verdict, finding id or file name.
  - `key.json` (`ally-ai.adjudication-key/v1`) maps each issue id to its source and holds the seed. Keep it and never send it: the merge needs it.
  - `issues.json` (`ally-ai.adjudication-issues/v1`) holds the page's issues as the page shows them, and nothing about who reported them. Keep it beside the key: the tie-break page is built from it (decision 0037).
- **Warnings** go to the console, never to the page: an agent screenshot that couldn't be read, or evidence of one kind (screenshots, text) that only one side has, which could give the source away.
- **Nothing to review:** with no findings and no vendor issues, the build says "No issues to review: the report has no findings and the vendor file has no issues. Nothing was built.", writes nothing and exits 1.
- Exit codes: 0 built, 1 refused (a path inside the repo, a broken input, an empty set, a folder already holding a build), 2 a usage error.

The page follows the designer's UX spec on #26 (layout, states, colours, `forced-colors`, the `noscript` text) and decisions 0034 and 0036. Its script saves each judgment in the reviewer's browser (`localStorage`, keyed by the set id), restores them when the page opens again, exports `adjudication-{setId}-{name}.json` once every issue is judged and a name is entered, and loads an exported file back. On a tie-break page it keeps its judgments under their own entry, so a browser that held the first page neither shows nor replaces them.

## Break the ties

When the two reviewers judged some issues differently, a third reviewer settles them on a page of only those issues. The tie-breaker never sees the first two's judgments.

1. Build the tie-break page from the two returned files and the key:

   ```sh
   npm run adjudicate -- build --tie-break ~/review/adjudication-s-…-dana.json ~/review/adjudication-s-…-noa.json --key ~/review/set-1/key.json [--out ~/review/set-1-ties]
   ```

   It checks the two files against the key the same way the merge does, then writes `adjudicate-tie-break.html` beside the key (or in `--out`, outside the repo, never over an existing page). The page is the review page with the "Break {n} ties" heading and the line "Two reviewers judged these issues differently. You don't see their judgments." It holds only the disagreed issues, with the same ids and set id as the first page, and is built from `issues.json` and the key alone: no choice, note or name from the two files reaches it.
2. Send `adjudicate-tie-break.html` to a third reviewer, never to either of the first two. They judge and export it as before.
3. Merge with `--tie-break` and the file they send back (below). It must hold exactly the disagreed issues.

- **No ties:** when the two agree on every issue, it says "No ties to break: the two reviewers judged all {n} issues of set {setId} the same way. Nothing was built. Merge without --tie-break.", writes nothing and exits 0.
- **Refused, exit 1, nothing written:** the reviewers' files or the key the merge would refuse (the same messages, ending "Nothing was built."), an `issues.json` that is missing or doesn't hold the key's issues in its order, a path inside the repo, a tie-break page already in the folder. Exit 2 is a usage error.

## Merge the judgments

```sh
npm run adjudicate -- merge --key ~/review/set-1/key.json ~/review/adjudication-s-…-dana.json ~/review/adjudication-s-…-noa.json [--tie-break ~/review/adjudication-s-…-lior.json] [--out ~/review/outcomes.json]
```

- **In:** the key and the two reviewers' exported files (`ally-ai.adjudication/v1`). Each must hold exactly one judgment per issue of the key's set. A tie-break file holds exactly the issues the two disagree on.
- **Outcomes** (decision 0035): an agent finding judged real is a **valid extra**, and judged not real a **false positive**. A vendor issue judged real is **missed**, and judged not real **vendor not real**. Any issue judged out of scope is **out of scope**. A tie is settled when the tie-breaker sides with one reviewer; a third, different choice leaves it **not settled**.
- **Out:** the agreement and disagreements, a table per WCAG criterion (an issue counts under each of its criteria, and once in the total), and the precision of confirmed and of suspected failures and the recall against the vendor, each beside the spec's target. "Reported by both" issues count as found and as correct. "Vendor not real" stays out of recall.
- **The merged file** (`ally-ai.adjudication-merged/v1`) goes beside the key as `adjudication-merged-<set>.json`, or to `--out`, never inside the repo and never over an existing file.
- **Refused, exit 1, nothing written:** ties not settled (the counts and the table are still printed), files for different sets, a file that lacks or has extra issues, a key that is missing, broken or for another set, a path inside the repo. Exit 2 is a usage error. Only a full merge exits 0.

## Code

| File | What it does |
| --- | --- |
| `src/schema.ts` | The six formats: vendor issues, the neutral issue, the stored issues, the key, a reviewer's judgments, the merged result. |
| `src/collect.ts` | Turns `report.json` and the vendor file into neutral issues and the key: the same fields for both sides, scrubbed, opaque ids, seeded order. |
| `src/images.ts` | PNG and JPEG only, with every metadata chunk or segment dropped. |
| `src/paths.ts` | The guard that keeps customer files out of the repository. |
| `src/page.ts` | Renders `adjudicate.html` from the neutral issues only. |
| `src/page-script.ts` | The page's one script: save, restore, export and load. The page's CSP allows it by its hash. |
| `src/build.ts` | The `build` command: reads, collects, writes the page, the key and the issues. With `--tie-break`, the page of the ties from the key and the issues. |
| `src/merge.ts` | The `merge` command: checks the files against the key, maps choices to outcomes, counts them per criterion and writes the merged file. `readFirstRound()` and `disagreements()` are shared with the tie-break build. |
| `src/cli.ts`, `src/command.ts` | The command table, usage and exit codes. |

Tests: `npm test` runs the unit tests. `npm run test:browser` runs `test/page.browser.test.ts`, which holds the page to the product's own checks (`captureTree`, a keyboard traversal and `judge`) in light, dark and forced colours, at 1280 and 320 px, and with JavaScript off. It also runs a keyboard-only judge, save and export, and drives every state of the page script. One case holds the tie-break page to the same checks and to its own storage entry.
