# 0004 — How the benchmark scores results

Date: 2026-11-01 · Status: accepted

**Decision.** The benchmark runner (`packages/benchmark`) scores a results file against the fixtures this way:

- **Unit of recall.** One expected defect is one row of the spec's fixture table for one criterion, for example fx-02 and 1.3.1. It may list several affected elements, and counts as detected when at least one failure finding matches it. How many listed elements were found is reported, not scored. The suite has 18 seeded defects: 10 confirmed and 8 suspected.
- **Matching.**
  - A failure finding is scored once for each criterion it cites.
  - It matches an element-level defect when the fixture, criterion and element are the same. The element is compared by role and normalized accessible name, as Chromium's CDP tree reports them.
  - It matches a page-level defect when the fixture and criterion are the same and the finding's flow ran one of the defect's scenarios.
  - Page-level defects are those about the page as a whole: reading sequence, focus order, focus visibility and status messages.
  - Scenarios come from a fixed, generic vocabulary in `packages/benchmark/src/scenarios.ts`. The results file maps each flow to one of them.
- **Rule ids are diagnostic.** Every expected entry names a rule that exists. A finding that matches under a different rule id still counts and is listed separately, so renaming or splitting a rule never breaks a frozen fixture.
- **Verdicts.** A defect expected as confirmed but reported as suspected counts toward recall and as a correct suspected finding, and is listed under verdict disagreements. Every expected suspected defect is on a criterion capped at Suspected, so an over-confident confirmed finding there is already rejected by `validateFinding`.
- **Anything not listed is a false positive.** That includes findings on the wrong element or in the wrong scenario, and findings that contradict an expected pass.
- **fx-02 and 4.1.2.** Chromium uses a placeholder as an input's accessible name, so placeholder-only inputs have names and alone don't fail 4.1.2 under the ACT rules. fx-02 fails 1.3.1 and 3.3.2 through its placeholder-only inputs. It fails 4.1.2 through a tips checkbox whose visible text isn't associated with it, which leaves it with no name. `rule.controls.accessible-name` accepts placeholder names, and fx-02 records that as an expected pass.
- **Several runs** are pooled.
  - *Stability* is the share of coverage checks with the same outcome in every run. A check is one fixture, criterion, rule and scenario.
  - *Reproducibility* is the share of the first run's failures that every other run also reports.
  - Both need at least two runs.
- **Regressions** are defects detected in every run of the baseline scorecard but not now, plus false positives the baseline didn't have. The target is 0.

**Why.** Recall counted per defect matches the spec's table and its per-criterion targets. Matching on element, or on scenario for page-level defects, stops a finding on the wrong element or flow from counting. A finding that only names the right criterion isn't enough. Keeping rule ids out of scoring keeps frozen fixtures valid as rules evolve.

**Follow-ups.**

- **SPA re-render fixtures.** Fixtures in which a single-page app re-renders the form (new DOM nodes and CDP ids, same semantics) will be added when capture is built in milestone 2. They will exercise semantic node keys and tree diffs, and like every new fixture they are added, never edited into existing ones.
- **Flow completion** is measured from the flows each results file declares. It becomes meaningful once the executor (milestone 3) writes real flow records.
- **Not measured on fixtures:** human interventions, recall against the vendor, and cost and duration. They come from the live run.
