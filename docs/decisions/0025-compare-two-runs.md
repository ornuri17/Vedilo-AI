# 0025 — `ally-ai compare <old> <new>` and `compareReports`

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #54, feature #25 card 1; technical plan on #25, "Card 1")

**Decision.** `npm run ally-ai -- compare <old> <new>` lists the findings that are new, fixed, unchanged, not checked and no longer run between two runs. It exits like `check`: 0 with no new confirmed finding, 1 with one, and 2 for a missing path or a bad `report.json`. The comparison is `compareReports(old, new)` in `packages/reporting/src/compare.ts`: a pure function on report objects with no I/O, so the pull-request check (feature #25, card 3) can use it without `audit` and Playwright.

## Choices

The tech lead's plan on #25 decided the matching key, the verdict moves, what counts as fixed, the exit codes, no baseline and no `--json`. The engineer's choices:

- **`compareReports` takes `{ folder, report }[]` for each side.** The folder name is part of the matching key, and `report.json` doesn't hold it. Two entries with the same folder name on one side throw, because that is a caller's mistake.
- **Pairing within one key.** Findings with the same verdict pair first, and those are unchanged. Then the strongest finding left on each side pair up: a stronger new verdict is new, with the old verdict in `was`, and a weaker one is unchanged, with `was`. The new confirmed count for a key is therefore always the new confirmed findings minus the old ones, whatever the other verdicts do.
- **Confirmed or suspected to inconclusive is unchanged, with `was`,** like confirmed to suspected. A weaker verdict never reads as a fix. Inconclusive to suspected is a new suspected finding, and inconclusive to confirmed is a new confirmed one.
- **"The call that found it"** is the new report's flow with the finding's `fixture` and `flowId`. If that flow is missing, isn't `completed`, or has a test failure, the finding is not checked, and the reason names the call.
- **"The rule was tested"** means that the new report's coverage row for the rule is tested (`notTested: false`) for every one of the finding's criteria. Otherwise the finding is not checked, and the reason carries the run's own reasons. Coverage in a report covers the whole folder, not one call, so a rule tested by another call in the same folder counts as tested. The schema has nothing finer than that.
- **Old inconclusive results that are gone** go through the same fixed and not checked test, so they show up there, marked `inconclusive` on their line.
- **Reading a path.** A path with its own `report.json` is one report folder, named by the folder. Otherwise it is a root: each folder directly inside it that holds a `report.json` is a report, sorted by name. Other folders are ignored, and any `report.json` that doesn't validate exits 2 with the reason.
- **Two single report folders are compared with each other, whatever their names**, because naming two folders means comparing them. With a root on either side, folders are matched by name.
- **A `<new>` that holds no report exits 2.** Otherwise every old finding would read as "no longer run" and a broken run would pass. Card 3 of the plan says the same thing for a PR run that writes no report.
- **`Comparison.fails`** (a baseline and at least one new confirmed finding) is part of the result, so card 3 doesn't work out the exit rule again. With no baseline, `newConfirmed` is still counted, but `fails` is false.
- **Output.** With no baseline the first line is "No baseline yet; all findings are shown as new". Then come a line of counts, and a section for each list that isn't empty: New, Fixed, Unchanged, "Not checked, so not counted as fixed", and No longer run. Each finding line gives the verdict, the rule and version, the criteria, the element, and the folder and call. The standing line comes last. Every line goes through the same scrub and whitespace fold as `check`'s.
- **`compare --json` is a usage error (exit 2)**, not ignored, so no one relies on a format that doesn't exist yet.
- **`USAGE` is one string on two lines**, one per command, so that each usage mistake is still one write to stderr.
- **The type is named `ReportVerdict`**, not `Verdict`, which `@ally-ai/shared` already exports with `pass` in it.

## How it is tested

- `packages/reporting/test/compare.test.ts` runs on reports that `buildReport` built from results files written for the test. It covers new, fixed and unchanged; the key (sorted criteria, `(page)`, folder, rule); duplicates both ways; suspected to confirmed and back; inconclusive results; and not checked for a test failure, a call that still says completed but has a test failure, an untested rule with its reason, no coverage row, one of two criteria untested, a call that didn't run, and a parked call. It also covers no longer run with folders gone and added, no baseline, a new folder's confirmed finding, a duplicate folder name, and inputs left unchanged.
- `packages/audit/test/compare.test.ts` runs on report folders written for the test. It covers exit 0, exit 1 (a new finding, and suspected to confirmed), exit 0 for a drop to suspected, a blocked run never listed as fixed, and a gone folder. It covers exit 2 for a missing path on either side, a file, an invalid `report.json`, bad JSON, and a `<new>` with no report. It also covers the no-baseline output, a report folder against a root, two report folders with different names, and relative paths through `main`.
- `packages/audit/test/compare.browser.test.ts` audits `fixtures/fx-01` from the fixture server, and a temp copy with the email field's label removed. Before to after gives two new confirmed findings and exit 1. After to before gives them as fixed and exit 0. A blocked run of the same test (a closed page) gives not checked and never fixed. The same result comes through `npm run ally-ai -- compare`, and the fixture page's hash is unchanged.
- `packages/audit/test/cli.test.ts` checks that the usage text names both commands, and that compare with no path, one path, three paths, `--json` or an unknown flag exits 2 with it.
