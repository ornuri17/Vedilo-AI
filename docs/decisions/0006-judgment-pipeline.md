# 0006 — The deterministic judgment pipeline

Date: 2026-11-02 · Status: proposed (PR B of milestone 2)

**Decision.** Deterministic judgment (`packages/judgment`) works as follows.

- **One check per rule version.** Each check implements one published rule version and declares the verdicts it may emit. `judge` enforces the contract at run time. It throws when a check emits an undeclared verdict, cites a criterion outside its rule, or emits a failure verdict the rule's `requiredEvidence` doesn't define. A unit test checks every check's declared verdicts against its rule, and checks that every rule's latest version has exactly one check or a `not_tested` entry.
- **Applies, or inconclusive.** When a rule's `appliesWhen` or `preconditions` don't hold, the check returns nothing. When they hold but the evidence doesn't settle the verdict, it returns `inconclusive`. A check never turns missing evidence into a pass:
  - A focus-style comparison that couldn't be made (`screenshotChanged: null`) is inconclusive, and so is a mixed result where only one of style and screenshot changed. A unit test runs the null case through `judge` and checks the finding and the coverage entry.
  - Every ambiguity the rule text leaves open is inconclusive, such as the status-message cases listed below.
- **Results, not findings.** A check returns results: verdict, criteria, the element's key with the snapshot it came from, the observation (which gives the scenario and step), `expected` and `observed` text, evidence, assumptions, confidence and evidence strength. Findings cite an element whenever the rule's evidence centres on one. Results about the page as a whole (focus order, status messages) cite none.
- **Folding.** Results for the same rule, criteria and element key fold into one finding. Page-wide results fold by scenario instead. This is the architecture brief's "same component, same state, judged once": a field in error in both the empty and the invalid submit is one finding, not a duplicate.
  - The strongest verdict wins. The order is confirmed, suspected, inconclusive, pass.
  - The first result with that verdict, in scenario order, supplies the flow, step, evidence strength, confidence, and `expected` and `observed` text.
  - Evidence from every folded result and its observation is kept.
  - Assumptions are unioned, and the rule's limitations are copied.
  - The finding id is the run id plus a hash of the fold key, so it is stable across runs.
- **Pass results never become findings.** Inconclusive results do, so a reader can see what couldn't be settled and why.
- **Coverage.** There is one entry per criterion, rule and scenario. Its outcome is the strongest verdict among the scenario's results. A result that folded into a finding contributes that finding's verdict, so a scenario that saw the same defect isn't reported as passing it. Each entry lists the failure findings behind it. Rules without a check get one `not_tested` entry with scenario `all`.
- **Severity** comes from a versioned map, `kb/severity/v1.yaml`, loaded and validated by `packages/kb`. Each rule has a default. A result that stops a keyboard user completing the flow (`blocksKeyboardCompletion`, set by `keyboard.operable` on a target only the pointer can activate and by `keyboard.no-trap`) escalates to critical. Severity never decides what counts as a failure.
- **Validation.** Every finding goes through `validateFinding` before `judge` returns. An invalid finding is a programming error and throws, so it can't reach a report.
- **Readings of v1 adopted in PR B.** These put the rules' words into practice without adding meaning. Each is stated in the check's comments and in the package README:
  1. **Error marked visually** (PR B plan, decision 2): a border or background change during the submit, on a field that is invalid by its own constraints (`validity.valid` false, or required and empty). Outline and box-shadow don't count.
  2. **Several status messages in one update** (PR B plan, decision 1, extended): an unannounced message is inconclusive when another message in the same update was announced. Decision 1 named live regions; PR B also counts a focus move, which leaves the same question open. For example, fx-05 has an error summary that receives focus and unlinked inline errors.
  3. **First field in error:** when focus moves to the first field in error and its description holds the error, every field's error passes 4.1.3. This is the rule's accepted implementation, read as covering the whole set of field errors (fx-09).
  4. **New views:** when a submit replaces the form's fields, its unannounced text is inconclusive for 4.1.3, because v1 doesn't say whether a new view is a status message.
  5. **A live region added with its message** is inconclusive, since ARIA22 needs the container to exist before the message.
  6. **The element acted on** is the one the activation that performed the step was on. When the pointer performed it after keyboard fallbacks failed, focus order has nothing to judge, because the click put focus where it is.
  7. **A response** to an activation includes a change in an unfocused field's appearance, not only a change in the tree.

**Why.** The core invariant (decision 0001) puts the definition of failure in the rules, so judgment must be traceable line by line to rule text and must refuse to guess. Folding stops the same defect being counted once per scenario. Validating at the boundary keeps the evidence contract in code, not in prompts. The v1 readings are recorded here so a reviewer can reject any one of them. Each can be replaced by a v2 rule that cites W3C sources fetched in a session that can reach w3.org. This session couldn't, so PR B has no v2 rules.

**Results.** On the 24 fixtures at 1280×800 and 1440×900 (`benchmarks/m2/`), every measurable target passes:

- confirmed precision 100% and suspected precision 100%
- recall 20/22 per run; the misses are fx-17's 2.4.6 and fx-19's 3.3.3, which wait for the LLM pass
- no false positives on the correct fixtures
- stability and reproducibility 100%
- inconclusive rate 6.4%, of which 4.1.3's readings 2 and 4 account for 6.1 points

fx-16's expected `captcha` test failure isn't reported yet. The harness parks its flows because the submit control is disabled; CAPTCHA detection is milestone 3.
