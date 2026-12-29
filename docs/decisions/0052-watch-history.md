# 0052 — `watchRuns`: findings across several runs

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #136, feature #27 card 1; technical plan on #27, choices 1-8 and "Card 1"). Builds on decision 0025 (`findingKey`, `notCheckedReason`) and decision 0015 (reports hold no run time). Nothing protected changes: no fixture, rule, spec or benchmark file, and no new dependency.

**Decision.** `watchRuns(runs, { last })` in `packages/reporting/src/watch.ts` takes runs as `{ name, reports: NamedReport[] | { gap: reason } }[]` and classifies every finding of the window as new, fixed, still open, flaky or not checked. It also gives a per-criterion trend of confirmed findings, with gaps, and `fails`. Like `compareReports`, it is a pure function with no I/O. The CLI (`ally-ai watch`, card 2) reads the runs folder.

## The choices from the technical plan

- **Identity of a finding.** It is `findingKey` from decision 0025: report folder, rule id, sorted criterion ids and tree path (`(page)` with no element). Watch imports it and doesn't redefine it, so compare, the PR check and watch can't disagree. When feature K (#75) changes the unit of a run, the key changes in one place.
- **Run order comes from folder names.** `report.json` and `run-meta.json` hold no run time (decision 0015), so runs are sorted by name with numeric collation (`localeCompare(…, { numeric: true })`). Both `9, 10` and `2026-12-29T0300Z-41` then sort correctly. The window is the last `last` runs of that order, and runs outside it are not read at all.
- **State per key and run.** A key is in one of three states in each run:
  - **present**, with the strongest verdict among the run's findings with that key (failures and inconclusive results alike, as in `compareReports`);
  - **absent**, only when `notCheckedReason` says the run checked it: the folder is there, the call ran to completion with no test failure, and the rule was tested for each of the finding's criteria;
  - **unknown**, when the run is a gap, holds no report, has no such folder, or the call or rule wasn't tested. Unknown runs are skipped, never counted as absent.
- **The flaky rule.** A flip is a change from present to absent, or back, between two known states. With 2 or more flips in the window, the key is flaky. Flaky wins over every other class and never sets `fails`.
- **The trade-off.** A finding that appears and goes away inside the window (absent, present, absent) is flaky, not "new, then fixed". With a window of 7, a defect fixed the night after it appeared reads as flaky until the window holds only one flip. One clean night after a sighting doesn't prove a fix, and one sighting after clean nights may be noise. Flaky says that plainly instead of a "fixed" that may not hold.
- **The other classes**, for keys with fewer than 2 flips:
  - **new:** present in the latest run, and the previous known state is absent or there is none (a first sighting counts). A rise in verdict from the previous known state is also new, with the old verdict in `was`, so suspected to confirmed is new (decision 0025).
  - **fixed:** absent in the latest run and present in the previous known state, so only on the night the fix is first seen (as `new` is only on the night a finding appears). A key fixed on an earlier night and absent since is in no list, as `compareReports` lists nothing absent on both sides. Card 2's quiet line ("Nothing new or fixed since <run>") then shows the night after a fix.
  - **still open:** present in the latest run and not new. A drop in verdict keeps the old one in `was`.
  - **not checked:** the latest run is unknown for the key and its previous known state is present, with the reason. It is never shown as fixed. "Present before" in the card is read as the previous known state: a key already seen fixed (present, absent, then a run that didn't check it) is in no list, because the fix stands and the gap says nothing new about it.
- **Trend.** Each cell is the count of confirmed findings in `report.findings` that name the criterion, summed over the run's folders. A cell is a gap (`null`, never `0`) when the run is a gap, or when no report of the run tested the criterion (coverage row missing or `notTested`).
- **`fails`** is true only when there is a baseline and at least one new confirmed finding.

## The engineer's choices

- **One state per key and run, not counts.** `compareReports` compares counts, so two identical findings stay two. Watch follows the card: present means the strongest verdict, so two identical findings in a run make one present state. The trend still counts every confirmed finding.
- **Absence is checked against the last finding seen for the key,** for its call (`fixture`, `flowId`), rule and criteria. The key doesn't hold the call, and the latest sighting is the closest to the run being checked.
- **A run with no report** (`reports: []`) is a gap with the reason "the run holds no report", and is listed in `gaps` like an explicit gap. The CLI then has one list of runs to name in its output.
- **Baseline** means at least one run before the latest in the window held a report. With no baseline, every present finding is new and none fails, as in `compareReports`. A new folder's confirmed finding fails when another folder gives a baseline, also as there.
- **A confirmed finding counts in the trend even with no tested coverage row.** A confirmed finding shows that the criterion was tested, so that cell is a count, not a gap. With neither, the cell is a gap.
- **Trend rows** are every criterion named by a coverage row (tested or not) or by a confirmed finding in the window, ordered by id with numeric collation (`2.4.3` before `2.4.11`). Every report has a row for each phase 1 criterion (`buildReport`), so a criterion no rule ever ran for shows as a row of gaps, not as a pass.
- **Input mistakes throw:** two folders with one name in a run (as `compareReports` does for one side), two runs with one name, no run at all, and a `last` that isn't a whole number of at least 1. The duplicate folder check is watch's own, because `compare.ts` doesn't export its helper and the card leaves `compare.ts` unchanged.
- **The result** carries each key's `states` in run order and the window's `runs`, `latest` and `gaps`. Card 2 can then print the history without working it out again. Lists are in key order, which starts with the folder.

## How it is tested

`packages/reporting/test/watch.test.ts` runs on reports that `buildReport` built from results files written for the test, as `compare.test.ts` does. It covers:
- appears (new, and fails with a baseline), a first sighting with no baseline, and a new folder;
- still open, fixed (only on the night of the fix; a fix from an earlier night, with clean or unchecked runs since, is in no list), flickers (flaky, never new or fixed twice, never fails), suspected to confirmed and back, the strongest verdict within a run, and inconclusive results;
- a blocked call and an untested rule in the latest run (not checked, with the reason);
- a missing run, an empty run and a missing folder (unknown: skipped in the middle, not checked at the end), and a blocked or untested run between two sightings, which isn't a flip;
- trend counts against the confirmed findings in each run's reports, summed over folders, and a gap for a missing run, an untested criterion and a criterion no rule ran for;
- numeric order of runs and criteria, the window cut at `last`, input mistakes that throw, and inputs left unchanged.
