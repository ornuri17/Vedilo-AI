# A report counts "not tested" once, on the ledger's 55, and names what stopped the run

Date: 2026-12-31 · Status: Agent-decided (pm, issue #234: one base, the ledger's; engineer, issue #234: how)

**Decision.**

- **One base.** In a report with a criteria ledger, `summary.criteriaNotTested` is the ledger's "not tested in this run" count, and `summary.criteriaTested` is the number of ledger rows that were tested (those with a "Tested in" value: settled or flagged only). The old count, the phase 1 criteria minus those tested, is used only in a report built without a ledger, as before the ledger.
- **The names and the format stay.** The fields keep their names and `ally-ai.report/v1` stays: the shape is the same, and each field still counts criteria tested and not tested, now over the list the report shows. The schema's comments say which base applies. The findings document (`npm run vedilo -- check <folder> --json`) copies the report's summary, so it follows.
- **The message says the number once.** "No failures found. This is not a pass: 0 checks were inconclusive; of the 55 criteria, 8 are settled by Vedilo, 3 need a person, 30 are not built yet and 14 were not tested in this run." The old "and N criteria were not tested" clause is dropped when the ledger's clause follows, so the sentence has one not-tested number. Without a ledger the old clause stays. The audit result's message reads the same way.
- **The HTML "Criteria tested" field** reads "8 of 55 tested, 14 not tested in this run" with a ledger, and as before without one.
- **The reason names the stop.** A criterion with a rule and no coverage entry, in a run with test failures, reads "Not tested in this run: 26 of 28 flows were stopped by a CAPTCHA before a rule for it could run." The reason comes from each test failure's `reason`, in plain words (`STOPPED_BY` in `packages/reporting/src/ledger.ts`), each flow counted once. Several reasons are listed most flows first. A parked flow records no reason of its own, so a run with parked flows and no test failure keeps "no rule for it ran". A criterion with a `not_tested` entry keeps that entry's own reason.
- **Not in this card.** The site report's ledger is built over pages, not flows, and keeps today's reason. The audit result exposes the ledger's counts and "Tested in", not its reasons, so only the audit's report shows the stop.

**Why.** Two numbers for the same thing in one sentence leave a reader unable to tell which is right, and the ledger's is the one that adds up to 55 and matches the table. A reason that says "no rule for it ran" on a run a CAPTCHA stopped hides why nothing was tested; the run already records the stop, so the report repeats it in the run's own terms and guesses nothing.
