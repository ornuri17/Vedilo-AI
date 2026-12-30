# The CI test job may run 45 minutes

Date: 2026-12-30 · Status: Agent-decided (engineer, issue #161, PR #176)

**Decision.** The `test` job in `.github/workflows/ci.yml` gets `timeout-minutes: 45` instead of 30. Nothing else in CI changes: the same steps, the same fixture suite in each state side by side, four pages at a time (decision 145-fixture-pages-run-four-at-once).

**Why.** Main's full CI took 23 minutes at 10:35 UTC on 30 December 2026 with 35 fixtures. PR #176 adds fx-36 to fx-43 and a widget-keys step and a dialog-focus flow to the plans, and its run was cancelled at 30 minutes while the fixture suite was still running (run 52743730578, at fx-37). Measured on a 4-core machine, one page at a time at desktop-1280: a new fixture takes about 25 s, and five old ones (fx-01, fx-07, fx-13, fx-20, fx-35) took 73 s on the PR against 65 s on main. The time is the suite growing, not a page that hangs, so the run needs a higher limit, not a fix in the PR. Cutting the probes' waits would test less (decision 145-fixture-pages-run-four-at-once). The limit only ends a run that is stuck; a green run takes as long as before, so a higher one costs Actions minutes only on a run that hangs. 45 minutes leaves room for about two more cards of fixtures.

**Later.** When the job nears 45 minutes again, split the fixture suite into one job per state rather than raising the limit again. That changes the names of the checks the merge gate requires, so it needs its own decision.
