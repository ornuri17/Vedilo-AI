# Milestone 2 benchmark

The measurement that closes milestone 2: the generic harness and the deterministic checks on all 24 fixtures, at two viewports, scored together by the milestone 1 runner. It is the baseline the fixture lock records.

| File | Contents |
| --- | --- |
| `results-1280x800.json`, `results-1440x900.json` | The raw results files the harness wrote, kept per PR B plan decision 3 |
| `scorecard.json` | `npm run bench -- score` output as JSON, usable as a later `--baseline` |
| `report.txt` | The printed scorecard |

Reproduce:

```sh
npm run fixtures:run -- --viewport 1280x800 --out runs/m2-1280x800/results.json
npm run fixtures:run -- --viewport 1440x900 --out runs/m2-1440x900/results.json
npm run bench -- score runs/m2-1280x800/results.json runs/m2-1440x900/results.json
```

Each viewport takes about two minutes. Evidence (snapshots, diffs, screenshots) goes to `runs/`, which is never committed. The results files hold no typed values: findings carry scrubbed text only.

## Against the exit bar

| Exit bar (PR B plan, section 4) | Result |
| --- | --- |
| Confirmed precision ≥ 95%, suspected ≥ 70% | 60/60 and 14/14, both 100% |
| Correct fixtures: 0 confirmed and ≤ 2 suspected false positives | 0 and 0 |
| All in-scope seeded defects detected | 20/22 per run. The misses are fx-17's 2.4.6 and fx-19's 3.3.3, which need the LLM pass (milestone 4) |
| Floor criteria (1.3.1 and 4.1.2, 3 defects each) ≥ 80% | 100% each |
| Inconclusive rate ≤ 10% | 6.4% (84 of 1,320 coverage entries) |
| Stability and reproducibility across viewports ≥ 95% | 100% and 100% |
| Flow completion ≥ 90% | 98.2%; the incomplete flows are fx-16's three parked submits |

fx-16's expected `captcha` test failure isn't reported: the harness parks the flows because the submit control is disabled, and CAPTCHA detection is milestone 3. This is the allowed miss.

## Inconclusive results

Per run, 42 coverage entries of 660 are inconclusive:

- 40 are 4.1.3, from the readings of `status.message-announced` v1 in decision 0006. In 39, an update both announced a message and added an unannounced one. One is a new view after a submit. Without these, the rate would be 0.3%.
- 1 is 4.1.2 on fx-07: the dialog's close control is a clickable span that was never clicked, because the harness only clicks candidates in the initial state.
- 1 is 2.4.7 on fx-13: the controls under the cookie banner change style when focused, but their screenshots can't change because the banner covers them.

## Changes made because of this measurement

The first run failed two targets: confirmed precision was 90% and the inconclusive rate was 10.2%. Nothing was changed to fit a fixture. Each change follows the rule text or fixes a measurement:

- **fx-13's ground truth was incomplete** (corrected before the lock). The cookie banner also fully covers the three footer links once Tab scrolls the page to its end. Under `rule.focus.not-obscured` v1 that fails 2.4.11 exactly as the three listed controls do, so the check's three "false positives" were correct. `expected.json` now lists the links, and the self-check verifies they are covered.
- **Two capture bugs made focus comparisons inconclusive:**
  - Focus-style shots taken at different scrolls couldn't be compared. The probe now restores the scroll, without moving focus.
  - An unpainted outline's offset and colour counted as a style change. They are now ignored.
- **Two judgment bugs:**
  - Focus order judged the failed keyboard fallback rather than the pointer click that performed the step.
  - A submit answered only by a red border read as "nothing changed".
