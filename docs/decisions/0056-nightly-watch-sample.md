# 0056 — The sample nightly watch workflow

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #138, feature #27 card 3; technical plan on #27, choice 9 and "Card 3"). Builds on decision 0055 (`ally-ai watch`). Nothing protected changes: the workflow is a sample in `docs/examples/`, not under `.github/workflows/`, and there is no new dependency.

**Decision.** `docs/examples/ally-watch.yml` runs a team's tests that call `audit()` on `schedule` and `workflow_dispatch`, with `contents: read` only. It keeps the runs in `ally-ai-runs/` through `actions/cache/restore` and `actions/cache/save` (key `ally-ai-runs-${{ github.run_id }}`, restore-keys `ally-ai-runs-`), adds tonight's `ally-ai-report/` as one run, keeps the last `LAST` runs, runs `ally-ai watch` with `--last "$LAST"`, tees its output to `ally-ai-watch.md` and `$GITHUB_STEP_SUMMARY`, and uploads tonight's run with that file. `packages/audit/test/ally-watch-workflow.test.ts` reads it as text and runs its two shell steps on a temp folder.

## Choices

- **A run is named for the UTC time with dashes, `2026-12-29T03-17-05Z`.** Runs are ordered by name (decision 0015), so the name must sort in time order, both in `compareNames` and in the prune step's C-locale `sort`. `watch` scrubs its whole text, and a first try, `…T031705Z-<run id>`, came out as `…T[code]Z-…`: six digits read as a one-time code. With the run id it is also 32 characters, which the scrubber masks as a token. Dashes keep every number short, and the run id is left out: one night runs at a time (below), so the time to the second is unique. The test renders the format with `date` and checks that `scrubDocument` leaves the name as it is.
- **`LAST` is one number for both the pruning and `--last`, 7 like `DEFAULT_LAST`.** Keeping more runs than the window reads would only grow the cache. Keeping fewer would shrink the window without saying so.
- **The tests' exit code doesn't decide the job** (`continue-on-error: true`), for the reason the PR action gives (decision 0027): `assertNoConfirmed()` also fails on findings that were there before. `watch` decides the job.
- **The cache is saved with `if: always()`, before `watch` runs.** A night whose tests wrote no report still saves the history it restored, and a `watch` that exits 1 can't lose tonight's run. When the tests wrote no `ally-ai-report/`, the add step fails with that reason, so `watch` doesn't run and doesn't report last night's run as tonight's.
- **`shell: bash` on the steps with a pipe or bash syntax.** GitHub runs an explicit `shell: bash` with `-eo pipefail`, so `watch | tee …` keeps `watch`'s exit code. Without it the tee's 0 would pass every night.
- **`npm run --silent ally-ai -- watch`.** `npm run` prints its own `> ally-ai …` header on stdout, which would land in the summary. `--silent` is npm's flag; the test strips it and checks the rest against `USAGE`.
- **`concurrency` with `cancel-in-progress: false`.** A run started by hand during the nightly one waits, so two runs never restore the same history and save over each other.
- **The pruning removes with `"${RUNS_FOLDER:?}/${runs[$i]:?}"`**, so an empty variable stops the step instead of removing from the workspace root.
- **The artifact holds tonight's run and `ally-ai-watch.md`**, uploaded whenever tonight's run was added, even when `watch` failed, since a failed night is the one a person opens.

## What is left

- The workflow works only where `@ally-ai/audit` and the `ally-ai` script resolve, as the PR action does, until the package is published (no card yet).
- A longer history than the cache keeps is the team's own storage: point `<runs-folder>` at it (README, "Nightly watch").
