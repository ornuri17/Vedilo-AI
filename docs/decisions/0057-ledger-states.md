# 0057 — Ledger states: a "Tested in" value per criterion, and "tested on desktop only"

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #147, feature #74 card J). Builds on decision 0041 (the criteria ledger) and decision 0042 (run states). Nothing protected changes: no rule, fixture, spec, benchmark or criteria file, and no new dependency.

**Decision.** Every ledger row of a criterion the run tested carries `testedIn: { states, text }`, built in `packages/reporting/src/ledger.ts` from the `state` on the criterion's tested coverage entries (outcome other than `not_tested`).

- `states` lists each distinct state in the order the run first used it.
- `text` is "tested on desktop only" when every one was a desktop size, and otherwise "tested in" followed by the states by name ("tested in desktop-1280 and small-320").
- A criterion the run didn't test has no `testedIn`. Its status and reason read as before.
- The report's HTML ledger gains a "Tested in" column between Status and Reason. An untested row reads "Not tested" there.
- The audit result's `ledger` gains `testedIn`, keyed by criterion id, holding only the criteria that call tested.
- Neither changes a status, a reason, a count or a verdict. A test checks that the rows are equal with and without states.

## The engineer's choices

- **What a desktop size is.** The states `desktop-1280` and `desktop-1440` (`DESKTOP_STATE_IDS`) are desktop sizes. `zoom-200`, `text-spacing`, `portrait` and `small-320` are not, even though three of them keep the desktop window: what they test is exactly what "desktop only" says was left out. For a window with no named state (a legacy entry, or a team's own Playwright page), a desktop size is one at least 1280 pixels wide and not taller than wide. So Playwright's default 1280 by 720 reads "tested on desktop only". A state id the code doesn't name counts as desktop only when the run's environment recorded that state with a desktop window, no zoom and the page's own spacing.
- **The fallback for an entry without a state.** The card says the environment's viewport. The order is the entry's own `state`, then the environment's `state.id`, then its viewport. The viewport is named as a desktop state when the size matches one exactly ("desktop-1280"), and otherwise written as "1366 by 768 pixels". With no environment at all (no `run-meta.json`), the entry reads "a window size not recorded" and never counts as desktop. Claiming "desktop only" for a size nobody recorded would be a guess.
- **The report's environment is the run's one `run-meta.json` environment.** A run has one, so every entry without a state in a report falls back to it. The audit passes each call's page environment to `buildResult`.
- **An old report still renders.** `testedIn` is optional in `ledgerSchema`, so a report written before this decision validates. A settled or flagged-only row is always tested, so when such a row has no `testedIn` it comes from an old report. The HTML then says "Not recorded", not "Not tested", so an old report never reads as if a tested criterion wasn't tested.
- **A column, not a line in the Reason cell.** One value per criterion is easier to scan in its own column. The first and third columns keep their `nowrap` rule because the new column comes after Status. The table already scrolls in its own region on a narrow screen.

## How it is tested

- `packages/reporting/test/ledger.test.ts` covers entries in desktop sizes only, `small-320`, mixed states, `zoom-200`, `text-spacing` and `portrait`, legacy entries falling back to a desktop window, a 1280 by 720 window, a phone window and an environment state, no environment, an unnamed state, `not_tested` entries left out, rows equal with and without states, and an old ledger without `testedIn` still validating.
- `packages/reporting/test/html.test.ts` renders the column for desktop only, mixed and legacy entries, and an old report whose rows have no `testedIn` ("Not recorded" on a settled row).
- `packages/audit/test/ledger.test.ts` checks the audit result's `ledger.testedIn`, the case with no environment, and that counts, state and message don't move.
