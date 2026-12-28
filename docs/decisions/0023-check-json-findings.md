# 0023 — `check <folder> --json` prints `ally-ai.findings/v1`

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #48, feature #24 card 1; technical plan on #24, "Card 1")

**Decision.** `npm run ally-ai -- check <folder> --json` prints the report folder's findings as one `ally-ai.findings/v1` document and nothing else on stdout, for a coding agent that fixes what the audit found. It is a flag on `check`, not a new command: the same validation, the same `report.html` rewrite and the same exit codes (0 / 1 / 2, decision 0020). `packages/audit/src/findings.ts` holds the zod schema (`findingsSchema`) and `findingsDocument(report, rules, folder)`.

## Choices

The tech lead's plan on #24 decided the flag, the top-level fields, the order and `action`, what each finding carries, the hint, the `page` block and the scrub. The engineer's choices:

- **`findingsDocument` takes the folder as a third argument.** The plan wrote `findingsDocument(report, rules)`, but the document's `report` field and the evidence paths need the folder, and `report.json` doesn't hold it.
- **`summary` holds the counts only.** The report's `cost` and `durationMs` aren't counts and don't help fix anything, so they're left out. The ten counts are copied as they are.
- **No hint gives `hint: null` and `noHint: "<id> v<n> isn't in this checkout's kb/rules…"`.** The schema requires `noHint` exactly when `hint` is null. `requires` is `requiredEvidence.pass`, or `[]` if a rule has none; every rule has one today.
- **Evidence items are `{ kind, ref, found, note?, path }`.** `path` is `<folder>/evidence/<call>/<ref>`, the place `renderHtml` links to. It is null when the file wasn't stored (`found: false`) or when the ref would leave the folder (a `..` in an edited report.json).
- **The evidence paths are added after the scrub.** The whole document goes through `scrubReport`, which leaves `ref` and the call id alone as our own identifiers. A joined path isn't under an identifier key, so the scrub could mask a run id inside it as a token, and the path wouldn't resolve. The path is joined from the scrubbed folder path and those two identifiers, which is what the scrub would give if it treated the path as an identifier.
- **A whole-page finding has `role`, `name`, `text` and `treePath` as null** under `page`, so the block always has the same keys.
- **Test failures keep `flowId`, `stepId`, `reason`, `detail` and `evidence`.** The `fixture` key of the report is the call id, the same as `flowId` in an audit folder, so it is left out.
- **The document is built and validated before `report.html` is rewritten.** If it can't be made (the rules don't load, a schema issue), `check --json` exits 2 with one line on stderr, stdout stays empty and the folder is left as it was.
- **Warnings still go to stderr**, one line each, as in plain `check`. Stdout holds the document only.
- **`zod` is declared in `packages/audit/package.json`** at 4.6.7, the version the other packages pin and the lockfile already holds. Nothing new is installed.

## How it is tested

- `packages/audit/test/findings.test.ts`, on a report written for the test: schema round trip; the order and each verdict's action, and a document with a wrong action or order is refused; the hint equals the rule file's lines, and `hint: null` with the reason for version 99; every `page` block has the marker, and its text appears nowhere outside it; evidence paths, a stored-off screenshot and a ref with `..`; the test failure is kept. The scrub canary: a `token: …` value and an email in report.json never reach stdout through `main(["check", folder, "--json"])`. Suspected only exits 0, as plain `check` does.
- `packages/audit/test/findings.browser.test.ts`: audit's report folder for every fixture's initial view, with one browser and `startFixtureServer`. Each document validates, has nothing left to scrub, and exits with plain `check`'s code. Every field outside `hint` equals a value in report.json (or the folder, the verdict's action, or the evidence file, which exists), and every `hint` string is a line of the cited rule file. Through `npm run ally-ai -- check … --json`, stdout parses as the document, and on exit 2 stdout is empty, stderr is one line and `report.html` is unchanged.
- `packages/audit/test/cli.test.ts`: `--json` with no folder, and `--json=yes`, exit 2 with the usage line.
