# 0015 — `audit(page)` writes a report folder; `assertNoConfirmed()`

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #31, feature A card 2 of 5; technical plan in #22, "Card 2")

**Decision.** Every `audit(page)` call adds itself to one report folder per test, `ally-ai-report/<name>/`, which holds `results.json` (`ally-ai.benchmark-results/v1`, one entry per call), `run-meta.json`, `evidence/<call>/`, and `report.json` and `report.html` built by `reporting`'s own `readRun`, `buildReport` and `renderHtml`. The whole report is rewritten after every call, because a plain function has no end-of-test hook. `result.assertNoConfirmed()` fails the test on confirmed findings only.

## Choices

- **Folder name.** `options.name`, else the running Playwright Test test's title path (file, describes, title, joined with " > "), read through `test.info()` from `@playwright/test` with a dynamic import. It is optional and not added as a dependency. With neither, `audit` throws a clear error that names both ways. The project name is added (`<name>--<project>`) whenever a Playwright Test test is running, even with `options.name`, so a browser or viewport matrix writes one folder per project. `--repeat-each` adds `--repeat-<n>`. A name is used as is when it is already letters, digits, dot, dash and underscore; otherwise it is slugged, lowercased, capped at 80 characters and given an 8-character hash of the original, so two names never share a folder and `..` can't leave the root. `options.dir` moves the root (default `ally-ai-report` in the current directory), and `ally-ai-report/` is in `.gitignore`.
- **Sessions are per folder now, not per page.** In one process the first call for a folder makes its session, so all calls of a test add to one report, from any page. Card 1's `sessionFor(page)` is replaced by `sessionForFolder(folder)`. `createSession({ folder })` writes a folder. `createSession()` and `createSession({ evidence })` write nothing (in memory, for tests), and their `reportPath` is undefined.
- **A session owns its folder.** On creation it removes `results.json`, `run-meta.json`, `report.json`, `report.html` and every `evidence/audit-<n>/` left by an earlier run. It removes nothing else, so a folder the team points at keeps the team's own files. A retry in a new worker therefore replaces the failed attempt's report.
- **Atomic writes.** Each file is written to `<file>.<pid>.<n>.tmp` and renamed. The write is synchronous, so two calls in flight (`Promise.all`) never interleave. Calls are listed by call number.
- **Scrubbing.** Everything in the folder gets three passes: capture's (on the way into the store), the report's (`scrubReportText`, which also masks `password: x`-style labelled secrets), and a new one in `packages/audit/src/scrub.ts` that masks the value of every URL parameter (`?token=[removed]`). Capture's scrubber only catches opaque strings of 32 characters or more, so a short `?token=abc` in a link or the page's address reached the tree snapshot evidence. The extra pass wraps the evidence store and is applied to `results.json` and `run-meta.json`; the report built from `results.json` inherits it. Our own ids and refs never hold `?name=value`, so the mask is safe on them. Capture itself is unchanged (outside this card; listed as debt).
- **"Nothing to audit".** When every call of the folder found an empty page, `report.json` and `report.html` say `no_results` with the same sentence as the call ("Nothing to audit: the page has no content yet. …"), instead of `buildReport`'s "No failures found. This is not a pass", which would read like a clean result. The writer sets this after `buildReport` and validates the result with `reportSchema` again. A folder with any non-empty call keeps `buildReport`'s state.
- **A reason per `not_tested` criterion, additive.** `CoverageEntry` gets an optional `reason` (`shared/src/types.ts`, `validate.ts`). `validateCoverageEntry` rejects a reason on an outcome other than `not_tested` (new issue code `COVERAGE_REASON_MISMATCH`). The report's coverage row gets an optional `reasons` (each distinct reason, in order), added only when an entry gave one, so a run without reasons gives the same bytes as before and the report stays `ally-ai.report/v1`. The HTML shows "Why not tested: …" under the outcome. The fallback (no per-criterion reason) wasn't needed.
- **HTML label.** `renderHtml(report, base, { unitLabel })`, default "Fixture". The audit passes "Audit call", which replaces "Fixture" in each finding, test failure, table header and alt text.
- **`run-meta.json`** holds the run id and the first call's environment (browser, user agent, viewport, locale, time zone). No start or finish time: the span between calls is the team's test, not the audit, and would read as the audit's duration.
- **`assertNoConfirmed()`** is a function on the result, bound to it, so `const { assertNoConfirmed } = result` works. With no confirmed finding it returns. Otherwise it throws:

  ```
  2 confirmed accessibility failures:
  - rule.forms.label-present v1, WCAG 1.3.1, textbox at main/form/textbox (audit-1)
  - …
  Report: ally-ai-report/<name>/report.html
  ```

  The path is relative to the current directory when it is under it. The message is scrubbed, because tree paths hold the page's text and the message goes to a CI log. Suspected and inconclusive findings and test failures never throw (pm decision 3 in 0014).
- **Write errors throw.** A folder that can't be written is not the page's state, so it is not turned into a `TestFailure`.

## How it is tested

- `packages/audit/test/write.browser.test.ts`:
  - The folder's files. `report.json` validates with `reportSchema`, every cited evidence file exists, every `not_tested` row has a reason, the HTML says "Audit call", and no `.tmp` file is left.
  - Four calls from two pages (two of them at once) give one report with flows `audit-1`…`audit-4`. Two names and two projects give four folders.
  - An empty page reads "Nothing to audit" in both files.
  - A typed password, a short and a long token in the URL and a link, a shown and a typed email, and a shown and a typed one-time code appear in no file of the folder, evidence included. The test also checks the evidence did record the link (`token=[removed]`), so it can't pass by recording nothing. Without the store wrapper it fails.
  - `assertNoConfirmed()` passes on a clean page, throws with one line per confirmed finding and the report path, passes on suspected-only findings, and names the missing report for an in-memory session.
- `packages/audit/test/write.test.ts`: folder names (hash on change, no `..`, project and repeat), the `test.info()` path with a fake `TestInfo`, the clear error without a name (`@playwright/test` isn't installed here), cleanup of an earlier run that keeps the team's files, a coverage entry with and without a reason, and `benchmarks/m3/results-1280x800.json` giving a v1 report with no `reasons` and the "Fixture" label.
- The `reporting` tests are unchanged and pass.

## Not done

`auditStep` (card 3), probes and screenshots (card 4), the CLI and README (card 5).
