# 0004 — How the benchmark scores results

Date: 2026-11-01 · Status: accepted

**Decision.** The benchmark runner (`packages/benchmark`) scores a results file against the fixtures this way:

- **Unit of recall.** One expected defect is one row of the spec's fixture table for one criterion, for example fx-02 and 1.3.1. It may list several affected elements, and counts as detected when at least one failure finding matches it. How many listed elements were found is reported, not scored. The suite had 18 seeded defects at milestone 1 and has 22 after milestone 2: 13 confirmed and 9 suspected.
- **Matching.**
  - A failure finding is scored once for each criterion it cites.
  - It matches an element-level defect when the fixture, criterion and element are the same. The element is compared by role and normalized accessible name, as Chromium's CDP tree reports them.
  - An element with no accessible name is compared by role and normalized text content instead, because an empty name identifies nothing. So `Finding.element` records `text` whenever the name is empty (`validateFinding` requires it), and `expected.json` gives `text` for every unnamed element. The fixture self-checks require each unnamed expected element to identify exactly one node. This is why fx-06's submit div (generic, no name, text "Create account") can't be matched by a finding on some other unnamed generic.
  - It matches a page-level defect when the fixture and criterion are the same and the finding's flow ran one of the defect's scenarios.
  - Page-level defects are those about the page as a whole: reading sequence, focus order, focus visibility and status messages.
  - Scenarios come from a fixed, generic vocabulary in `packages/benchmark/src/scenarios.ts`. The results file maps each flow to one of them.
- **Per-criterion recall floor.** The spec's "≥ 80% for every criterion" applies only to criteria with at least 3 seeded defects (`recallPerCriterionMinDefects` in `packages/benchmark/targets.json`). With 1 or 2 defects, a single miss moves recall to 0% or 50%, which says more about the sample than the agent. For those criteria, recall below the floor is printed as a diagnostic and doesn't fail the run. Overall recall and recall of critical and serious defects still count every defect. With fx-22 and fx-24 added in milestone 2, 1.3.1 and 4.1.2 have 3 seeded defects each and are held to the floor.
- **The rule-to-fixture index is derived, not stored in rules.** Rule files hold judgment only, so a published version stays fully immutable as fixtures are added. `npm run bench -- coverage` generates `kb/rules/coverage.json` from every `expected.json`. `validate` fails if that file is stale or missing, or if any rule is exercised by no fixture. The `fixtures` field was removed from all 18 v1 rules in a one-time migration at the start of milestone 2, with their judgment fields unchanged.
- **Rule ids are diagnostic.** Every expected entry names a rule that exists. A finding that matches under a different rule id still counts and is listed separately, so renaming or splitting a rule never breaks a frozen fixture.
- **Verdicts.** A defect expected as confirmed but reported as suspected counts toward recall and as a correct suspected finding, and is listed under verdict disagreements. Every expected suspected defect is on a criterion capped at Suspected, so an over-confident confirmed finding there is already rejected by `validateFinding`.
- **Anything not listed is a false positive.** That includes findings on the wrong element or in the wrong scenario, and findings that contradict an expected pass.
- **Duplicates count against precision.** Within one run, only the first matching pair per pair key (fixture, criterion, and the element, or the scenario for a finding with no element) is a true positive. Later matching pairs with the same key are listed as duplicates and count against precision like false positives. They don't affect recall, the false-positive list or regressions. Otherwise reporting one defect three times would raise precision.
- **Additional instances of a page-scope defect are left out of precision.** A page-scope defect has one true positive per run: the first pair that matches it. A later pair that matches the same defect with a different key, such as fx-11's removed outline reported on a second or third control, is an additional instance. It is listed as one and is neither a true nor a false positive, so it is left out of precision entirely. Otherwise a page-wide defect reported on every control would raise precision. A later pair with the same key as an earlier one is still a duplicate. Element-scope defects are unaffected: each listed element's first pair is its own true positive.
- **fx-02 and 4.1.2.** Chromium uses a placeholder as an input's accessible name, so placeholder-only inputs have names and alone don't fail 4.1.2 under the ACT rules. fx-02 fails 1.3.1 and 3.3.2 through its placeholder-only inputs. It fails 4.1.2 through a tips checkbox whose visible text isn't associated with it, which leaves it with no name. `rule.controls.accessible-name` accepts placeholder names, and fx-02 records that as an expected pass.
- **Several runs** are pooled.
  - *Stability* is the share of coverage checks with the same outcome in every run. A check is one fixture, criterion, rule and scenario.
  - *Reproducibility* is the share of the first run's failures that every other run also reports.
  - Both need at least two runs.
- **Regressions** are defects detected in every run of the baseline scorecard but not now, plus false positives the baseline didn't have. The target is 0.

**Why.** Recall counted per defect matches the spec's table and its per-criterion targets. Matching on element, or on scenario for page-level defects, stops a finding on the wrong element or flow from counting. A finding that only names the right criterion isn't enough. Keeping rule ids out of scoring keeps frozen fixtures valid as rules evolve.

**Follow-ups.**

- **More defects per criterion.** New fixtures that seed a third defect for a criterion bring it under the per-criterion floor.
- **SPA re-render fixtures.** Fixtures in which a single-page app re-renders the form (new DOM nodes and CDP ids, same semantics) will be added when capture is built in milestone 2. They will exercise semantic node keys and tree diffs, and like every new fixture they are added, never edited into existing ones.
- **Flow completion** is measured from the flows each results file declares. It becomes meaningful once the executor (milestone 3) writes real flow records.
- **Not measured on fixtures:** human interventions, recall against the vendor, and cost and duration. They come from the live run.
