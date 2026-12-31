# The browser tests get more time on CI

Date: 2026-12-31 · Status: Pending (`.github/workflows/ci.yml` is protected, so it needs Or's approval) · Decided by: Claude, on Or's yes ("Prepare both")

**Decision.** This replaces the browser row and the browser jobs' limit in decision 237-ci-step-limits. The step that runs one half of the browser tests may take 35 minutes instead of 25, and its job 45 instead of 35. No test, test limit or other step changes.

**Why.** The first runs of the split jobs, on 31 December:

| Commit | Half 1, minutes | Half 2, minutes |
|---|---|---|
| e1005ab (PR #251) | 19 | 14 |
| f6058a6 (PR #216) | 21 | 13 |
| 5232eca (main) | 24 | 12 |
| cecc190 (main) | 20 | 11 |
| 7d24e30 (main) | 17 | 12 |
| 8ea0b6a (main) | stopped at 25 | 12 |

Half 1 needs 17 to 24 minutes where 13 were expected, and GitHub's machines differ in speed. So a slow machine alone can fail main, with nothing wrong in the code. 35 minutes is about 1.5 times the longest run that passed.

**Cost.** None on a run that passes: it takes as long as before. A run that hangs is stopped 10 minutes later.

**Later.** Half 1 takes about 8 minutes more than half 2. Three parts (`--shard=i/3`), as decision 237 says, would shorten the run. That costs a few more paid minutes for each run's setup, so it is a change of its own.
