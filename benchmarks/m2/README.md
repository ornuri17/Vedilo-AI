# Milestone 2 benchmark

The measurement that closes milestone 2: the generic harness and the deterministic checks on all 24 fixtures, at two viewports, scored together by the milestone 1 runner. It is the baseline the fixture lock records. The files are the latest re-score, made with `status.message-announced` v2 (decision 0008) and scored with PR #5's scorecard as its baseline. It shows no regressions, nor did the earlier re-score after review of PR B (#4), both below.

| File | Contents |
| --- | --- |
| `results-1280x800.json`, `results-1440x900.json` | The raw results files the harness wrote, kept per PR B plan decision 3 |
| `scorecard.json` | `npm run bench -- score` output as JSON, usable as a later `--baseline` |
| `report.txt` | The printed scorecard, including the comparison with the PR B baseline |

Reproduce:

```sh
npm run fixtures:run -- --viewport 1280x800 --out runs/m2-1280x800/results.json
npm run fixtures:run -- --viewport 1440x900 --out runs/m2-1440x900/results.json
npm run bench -- score runs/m2-1280x800/results.json runs/m2-1440x900/results.json [--baseline scorecard.json]
```

Each viewport takes about two minutes. Evidence (snapshots, diffs, screenshots) goes to `runs/`, which is never committed. The results files hold no typed values: findings carry scrubbed text only.

## Against the exit bar

| Exit bar (PR B plan, section 4) | Result |
| --- | --- |
| Confirmed precision ≥ 95%, suspected ≥ 70% | 60/60 and 14/14, both 100% |
| Correct fixtures: 0 confirmed and ≤ 2 suspected false positives | 0 and 0 |
| All in-scope seeded defects detected | 20/22 per run. The misses are fx-17's 2.4.6 and fx-19's 3.3.3, which need the LLM pass (milestone 4) |
| Floor criteria (1.3.1 and 4.1.2, 3 defects each) ≥ 80% | 100% each |
| Inconclusive rate ≤ 10% | 0.5% (6 of 1,320 coverage entries); per criterion below |
| Stability and reproducibility across viewports ≥ 95% | 100% and 100% |
| Flow completion ≥ 90% | 98.2%; the incomplete flows are fx-16's three parked submits |
| Regressions against the PR B scorecard, and against PR #5's | 0 and 0 |

fx-16's expected `captcha` test failure isn't reported: the harness parks the flows because the submit control is disabled, and CAPTCHA detection is milestone 3. This is the allowed miss.

## Inconclusive rate per criterion

Coverage entries are one per fixture, criterion, rule and scenario, pooled over both viewports. Entries with outcome `not_tested` are left out.

| Criterion | Entries | Inconclusive (PR B) | Inconclusive (PR #5, v1) | Inconclusive (now, v2) | Why |
| --- | --- | --- | --- | --- | --- |
| 1.3.1 Info and Relationships | 184 | 0 | 0 | 0 | |
| 1.3.2 Meaningful Sequence | 114 | 0 | 0 | 0 | |
| 1.3.5 Identify Input Purpose | 52 | 0 | 0 | 0 | |
| 2.1.1 Keyboard | 184 | 0 | 0 | 0 | |
| 2.1.2 No Keyboard Trap | 44 | 0 | 0 | 0 | |
| 2.4.3 Focus Order | 216 | 0 | 0 | 0 | |
| 2.4.6 Headings and Labels | – | – | – | – | not tested until the LLM pass |
| 2.4.7 Focus Visible | 48 | 2 (4.2%) | 2 (4.2%) | 2 (4.2%) | fx-13, both runs. The controls under the cookie banner change style when focused, but their screenshots can't change because the banner covers them |
| 2.4.11 Focus Not Obscured | 2 | 0 | 0 | 0 | |
| 3.3.1 Error Identification | 88 | 0 | 0 | 0 | |
| 3.3.2 Labels or Instructions | 100 | 0 | 0 | 0 | |
| 3.3.3 Error Suggestion | – | – | – | – | not tested until the LLM pass |
| 3.3.7 Redundant Entry | 4 | 0 | 0 | 0 | |
| 3.3.8 Accessible Authentication | 48 | 0 | 0 | 0 | |
| 4.1.2 Name, Role, Value | 104 | 2 (1.9%) | 2 (1.9%) | 2 (1.9%) | fx-07, both runs. The dialog's close control is a clickable span that was never clicked; the harness only clicks candidates in the initial state |
| **4.1.3 Status Messages** | 132 | **80 (60.6%)** | **78 (59.1%)** | **2 (1.5%)** | See below |
| **Suite** | 1,320 | 84 (6.4%) | 82 (6.2%) | **6 (0.5%)** | |

4.1.3 is inconclusive in 1 of its 66 entries per run: fx-23's step change replaces the fields and drops focus to the page, and the rule doesn't say whether a new view's text is a status message. Focus order flags that same step as suspected 2.4.3, as expected.

## Re-score with `status.message-announced` v2

v2 (decision 0008) passes inline error text at fields in error when another message in the same update changed inside a live region that existed before it. Under v1 these were decision 1's 38 inconclusive entries per run: the empty and invalid submits of the 19 fixtures built on the baseline's design, a `role=alert` counting the errors beside inline errors outside any live region. All of them now pass. Scored with PR #5's scorecard as baseline, there are 0 regressions, fx-08's seeded 4.1.3 defect is still detected, and the suite inconclusive rate goes from 6.2% to 0.5%.

## Re-score after review of PR B

Review settled that a focus move is a pass under v1: its pass evidence lists "focus moved to the message, or to a control whose description holds it", and 4.1.3 covers only messages not given focus. So every message in an update that moves focus this way now passes. PR B had made those messages inconclusive. One entry per run changed:

- fx-20, next-step, from inconclusive to pass. Completing step 1 moves focus to the step-2 heading. The new step's "Full name" label text sits outside the content the step added, because the unnamed step-2 form takes over step 1's semantic key. It used to be inconclusive.

PR B's description said fx-05 needed the focus-move reading. That was wrong: fx-05 shows its errors only in the focused summary and never displays inline errors, so it passed under either reading.

## Changes made because of this measurement

The first run failed two targets: confirmed precision was 90% and the inconclusive rate was 10.2%. Nothing was changed to fit a fixture. Each change follows the rule text or fixes a measurement:

- **fx-13's ground truth was incomplete** (corrected before the lock). The cookie banner also fully covers the three footer links once Tab scrolls the page to its end. Under `rule.focus.not-obscured` v1 that fails 2.4.11 exactly as the three listed controls do, so the check's three "false positives" were correct. `expected.json` now lists the links, and the self-check verifies they are covered.
- **Two capture bugs made focus comparisons inconclusive:**
  - Focus-style shots taken at different scrolls couldn't be compared. The probe now restores the scroll, without moving focus.
  - An unpainted outline's offset and colour counted as a style change. They are now ignored.
- **Two judgment bugs:**
  - Focus order judged the failed keyboard fallback rather than the pointer click that performed the step.
  - A submit answered only by a red border read as "nothing changed".
