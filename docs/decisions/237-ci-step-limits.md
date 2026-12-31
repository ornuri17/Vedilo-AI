# CI's work is split over jobs, each step has its own limit, and each fixture page has one

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #237, PR for #237)

**Decision.** This replaces "Later" in decision 161-ci-time-limit.

- **The jobs.** `.github/workflows/ci.yml` runs five jobs instead of one:
  - `plan`: the old "Decide what this change needs" step, unchanged. Its outputs (`tree`, `tests`, `browser`) go to the other jobs.
  - `checks`: typecheck, `npm test` and `bench validate`, then, when the change needs the browser, the four parity files in one vitest run, a check that their totals ran, the fixture suite in its three states side by side as before, the baseline from the base branch, and the score.
  - `browser tests (1/2)` and `browser tests (2/2)`: every other browser test file, split by vitest's own `--shard` (37 and 36 of 73 files), with the parity files left out by `--exclude`.
  - `test`: needs the other four and runs unless the run was cancelled. It fails when a job the change needs did not succeed, whether it failed, ran out of time, was cancelled or was skipped because a job before it failed. A job the change doesn't need (on a docs-only PR, or on main when a green PR run already tested the tree) must be skipped. On a PR, this job leaves the "tested content" artifact (decision 0017), so the artifact exists only when the whole run is green.
- **The check name.** The merge gate requires `test`, and `test` is still a job of that name. The gate needs no change. The other jobs are new checks the gate doesn't require. A failure in any of them fails `test` too.
- **The parity totals.** `parity-1` to `parity-4` stay together in `checks`, in one vitest run, so `packages/audit/test/parity.ts` sees all four ledgers and checks the sums. The step after it fails unless exactly one run's ledger folder holds a ledger for every parity file, and writes the totals as a notice ("Parity totals: checked over 4 parity files: …"). If the totals check stops running, CI says so.
- **Step limits.** Normal times are the tech lead's local measurements on #227's head (4 cores), times 1.4, the ratio between that job locally (27 min) and on CI (40 min). The limits:

  | Step | Normal on CI | `timeout-minutes` |
  |---|---|---|
  | checkout, decide | seconds | 3 |
  | setup-node | seconds | 5 |
  | `npm ci` | about 1 min (not measured) | 10 |
  | Playwright install | about 1 to 2 min (not measured) | 10 |
  | typecheck | 10 s | 5 |
  | `npm test` | 30 s | 10 |
  | validate | under 1 s | 5 |
  | parity files | about 6.5 min (276 s locally) | 15 |
  | parity totals check | under 1 s | 2 |
  | fixture suite, three states side by side | about 6 min (247 s locally) | 15 |
  | baseline, score | seconds | 3, 5 |
  | browser tests, each half | about 13 min (estimated, see below) | 25 |

  Job limits: `plan` 5, `checks` 35 (normal about 17), each browser half 35 (normal about 16), `test` 5. Each job's limit is above its longest step's limit plus the normal time of its other steps, so a stuck step ends with its own name before the job's limit.
- **Per-page limit.** `npm run fixtures:run` takes `--page-limit <seconds>`, default 300 (`fixtures/harness/src/limit.ts`). A page that runs past it is stopped. Its browser contexts are closed, and one line names it by fixture id and state (`fx-07 at desktop-1280 ran past the page limit of 300 s and was stopped`), with an `::error` annotation on CI. The other pages go on, so one run names every page that hangs. Then the run exits 1 and writes no results file: a run that is missing pages must not be scored as if those pages had no findings. Other errors stop the run as before.

**Why.**

- **Where the time goes.** The job neared 45 minutes (PR #229's run was cancelled at 45m0s with no step named). The fixture suite is not the long step: in the tech lead's measurement it took 247 s of the 27-minute local run, and the browser tests 1,352 s. One job per state, which decision 161 proposed, would save about 4 minutes and leave the long step as it was. So the browser tests are split in two instead, and the fixture suite stays in one job with its three states side by side, as before. That keeps every result file on one runner for scoring, with no artifacts to pass between jobs.
- **The browser-half estimate.** Before #238 the browser step took 1,352 s locally, and the old single parity file took 990 s of that, on one worker. The other files filled four workers until the parity file started, at about 362 s, and three workers after that: about 74 worker-minutes locally. Split in two halves, with four workers each, that is about 9 minutes locally, or 13 on CI. vitest splits by file, not by time, and the halves have 679 and 466 tests, so one half may take a few minutes more. The 25-minute limit covers that.
- **The page limit.** The slowest page takes about 31 s alone. With four pages at once in each of three states it takes about a minute on a CI runner. 300 s is about five times that, and well below the fixture step's 15 minutes.
- **Going on after a stopped page.** One run then shows every page that hangs, not one per run. A stopped page's contexts are closed, so it stops using the machine.
- **Cost.** GitHub bills each job's time rounded up to the minute. The work is the same, but setup (checkout, `npm ci`, Chromium) now runs on three runners with a browser instead of one, and `plan` and `test` add about a minute each. Estimate: about 8 to 11 more billed minutes per full run, from about 42 to about 51, while the time to a result falls from about 42 minutes to about 17. These are estimates: the engineer App gets 403 from the Actions API, so the run's step times and billed minutes have to be read on GitHub.

**Later.** When a job nears 30 minutes, split it further: more browser halves (`--shard=i/3`), or the fixture states in their own jobs, rather than raise a limit.
