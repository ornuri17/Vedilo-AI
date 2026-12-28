# 0032 — The audit navigation test starts its navigation from capture's first write

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #77, feature #23)

**Decision.** In `packages/audit/test/audit.browser.test.ts`, "a page that navigates during capture" no longer races `page.goto` against `audit()` on a large page. Its session's evidence store (`createSession({ evidence })` around a `MemoryEvidenceStore`) starts `page.goto` on capture's first write and makes that write wait for the main frame's `framenavigated`. Capture reads the tree before it writes, so the tree always comes from the first page, and capture can't end before the navigation commits. The outcome then depends only on the `navigated` check in `audit()`.

## Choices

- **The store starts the navigation, rather than the test starting it alongside `audit()`.** The card suggested a first write that only waits for `framenavigated`, with `page.goto` started next to `audit()`. Tried that way, a navigation that commits during `environmentOf` or `captureTree` makes `audit()` throw "execution context was destroyed". The catch reports that as a navigation through `NAVIGATION_ERROR`. The test passed, but along a path chosen by timing, and with the `navigated` flag's final check removed it still passed. Starting the navigation from the first write keeps it out of the tree read.
- **The `/next` response isn't held back instead.** Tried too: while a navigation is in flight, capture doesn't reach its first write, so the test deadlocked.
- **A small first page.** The 1,500-field page was there only to make capture slow enough. Timing no longer matters, so the first page is one heading.
- **`navigation()` rejects when capture wrote nothing.** A run that never reaches a write then fails at once with a reason, instead of waiting for the test timeout.

## Checked

- 20 runs in a row of `npm run test:browser -- --fileParallelism --maxWorkers=4 -t "navigates during capture"`: 20 passed.
- By hand, not committed: with `if (navigated) return failed(...)` after capture removed, and again with the listener no longer setting `navigated`, the test fails with `expected 'no_failures' to be 'test_failure'`.
