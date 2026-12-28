# @ally-ai/adjudication

Or's tool for the blind review of the live run ("Adjudication protocol" in `docs/poc-spec.md`, feature #26). Two reviewers judge every issue the agent and the vendor reported, without being told which side reported it. Their judgments are merged into the protocol's outcomes. This is not part of the `ally-ai` CLI that teams use.

Vendor files, keys, built pages and returned judgments stay outside this repo. Never commit them.

The tool refuses to read a vendor file or image, or to write a page, key or merged file, at a path inside the repository (`src/paths.ts`). `.gitignore` also lists `adjudicate.html`, `key.json` and `adjudication-*.json`.

## Build the review page

```sh
npm run adjudicate -- build --report <run>/report.json --vendor ~/review/vendor.json --out ~/review/set-1
```

- **In:** the run's `report.json` (its screenshots are read from `<run>/evidence/`) and the vendor's issues in `ally-ai.vendor-issues/v1` (`src/schema.ts`), which Or types up. A vendor issue the agent also reported gets `matchedFindingId` (decision 0030).
- **Out:** two files in the `--out` folder, which must be outside the repo. Neither is ever overwritten, so use a new folder for each build.
  - `adjudicate.html` goes to the reviewers. It is one file with no requests: the issues, their evidence as embedded images and text, three choices per issue, and the export section. It holds no source, rule, verdict, finding id or file name.
  - `key.json` (`ally-ai.adjudication-key/v1`) maps each issue id to its source and holds the seed. Keep it and never send it: the merge needs it.
- **Warnings** go to the console, never to the page: an agent screenshot that couldn't be read, or evidence of one kind (screenshots, text) that only one side has, which could give the source away.
- **Nothing to review:** with no findings and no vendor issues, the build says "No issues to review: the report has no findings and the vendor file has no issues. Nothing was built.", writes nothing and exits 1.
- Exit codes: 0 built, 1 refused (a path inside the repo, a broken input, an empty set, a folder already holding a build), 2 a usage error.

The page follows the designer's UX spec on #26 (layout, states, colours, `forced-colors`, the `noscript` text) and decisions 0034 and 0035. Its script saves each judgment in the reviewer's browser (`localStorage`, keyed by the set id), restores them when the page opens again, exports `adjudication-{setId}-{name}.json` once every issue is judged and a name is entered, and loads an exported file back. The merge comes with #66.

## Code

| File | What it does |
| --- | --- |
| `src/schema.ts` | The five formats: vendor issues, the neutral issue, the key, a reviewer's judgments, the merged result. |
| `src/collect.ts` | Turns `report.json` and the vendor file into neutral issues and the key: the same fields for both sides, scrubbed, opaque ids, seeded order. |
| `src/images.ts` | PNG and JPEG only, with every metadata chunk or segment dropped. |
| `src/paths.ts` | The guard that keeps customer files out of the repository. |
| `src/page.ts` | Renders `adjudicate.html` from the neutral issues only. |
| `src/page-script.ts` | The page's one script: save, restore, export and load. The page's CSP allows it by its hash. |
| `src/build.ts` | The `build` command: reads, collects, writes the page and the key. |
| `src/cli.ts`, `src/command.ts` | The command table, usage and exit codes. |

Tests: `npm test` runs the unit tests. `npm run test:browser` runs `test/page.browser.test.ts`, which holds the page to the product's own checks (`captureTree`, a keyboard traversal and `judge`) in light, dark and forced colours, at 1280 and 320 px, and with JavaScript off. It also runs a keyboard-only judge, save and export, and drives every state of the page script.
