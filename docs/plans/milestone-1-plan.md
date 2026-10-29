# Milestone 1: Oracle and benchmark, build plan

## Context

The repo contains only the design docs (`docs/architecture-brief.md`, `docs/poc-spec.md`, decisions 0001–0003). The packages and the `kb/` and `fixtures/` directories are empty. Milestone 1 builds the oracle and the benchmark before any agent exists (decision 0003), so that every later change to capture, execution or judgment is measured against fixed ground truth. It delivers four things:

1. The verdict and evidence contract in `packages/shared`, with its rules checked in code.
2. The rule file format, a validating loader, and the worked rule.
3. Twenty fixture pages, each with its `expected.json`.
4. A runner that scores a results file against the fixtures and prints the spec's metrics per criterion.

Out of scope: discovery, capture, the executor, LLM judgment, HTML reporting, the API, workers and CI.

## Changes at approval

1. All 17 rules the fixtures need are written as real v1 files in `kb/rules`, so every expected verdict and every expected pass comes from a rule. `validate` treats a reference to a missing rule as an error. The test-only stub rules are dropped.
2. A page-level defect matches on criterion **and scenario**. Scenarios come from a fixed, generic vocabulary (see §4).
3. Decision 0004 notes that fixtures where an SPA re-renders will be added when capture is built.

## Decisions taken (from your answers, plus defaults I chose)

- **fx-02 and 4.1.2.** The text inputs keep placeholders only, which fails 1.3.1 and 3.3.2. A terms checkbox is added whose visible text isn't associated with it, so it has no accessible name: a real 4.1.2 failure. Chromium names placeholder-only inputs, so they alone can't fail 4.1.2.
- **Rule ids are diagnostic in scoring.** Every expected entry names a rule that exists. A finding under a different rule id is reported but still matches.
- **Matching.** A finding matches an element-level defect when the fixture, the WCAG criterion and the element (role plus normalized accessible name) are all the same. It matches a page-level defect when the fixture and criterion are the same and the finding's scenario is one of the defect's `scenarios`.
- **Unit of recall** (default). One expected defect is one row of the spec's table, for example "fx-02, 1.3.1". It can list several affected elements. It counts as detected when at least one failure finding matches it. How many of its elements were found is reported as a diagnostic. This gives 18 seeded defects: 10 confirmed and 8 suspected.
- **Verdict mismatch** (default). If a defect expected as confirmed is reported as suspected, it still counts toward recall and as a true positive for suspected precision. It is also listed under "verdict agreement". Every expected suspected verdict is on a criterion whose phase 1 cap is Suspected, so an over-confident confirmed verdict there is already rejected by validation.
- **Fixtures are self-contained and don't give away the answer.** Each fixture is one `index.html` with inline CSS and JS, no shared assets and no network calls, so editing a shared file can never change a frozen fixture. Nothing in the page names its defect (no comments, titles or ids). That description lives only in `expected.json` and `fixtures/README.md`, because the agent reads the DOM. All fixtures use a fictional product, "Brightlane", and `example.com` addresses.
- **Fixtures aren't frozen yet.** The freeze starts when the baseline is recorded, which can't happen until an agent exists. The lock command is built now, but the lock file isn't written in this milestone.
- **Layout addition:** a new package, `packages/benchmark`. The layout in CLAUDE.md has no home for the runner.
- **Tooling:** npm workspaces (npm 10 is installed), TypeScript in strict mode with ESM, `zod` for runtime schemas, `yaml` for parsing, `vitest`, and `tsx` for the CLI. `playwright@1.63.0` is a dev dependency because that version matches the preinstalled Chromium. Workspace packages are source-first (`exports` point at `src/index.ts`), and `tsc --noEmit` does the typechecking.

## Files

```
package.json, tsconfig.base.json, vitest.config.ts, vitest.fixtures.config.ts
packages/shared/src/{types.ts, scope.ts, rule.ts, validate.ts, index.ts}, test/
packages/kb/src/{schema.ts, load.ts, index.ts}, test/
packages/benchmark/src/{expected.ts, results.ts, match.ts, metrics.ts, print.ts, cli.ts}, targets.json, test/
kb/rules/README.md, kb/rules/forms/error-described-in-text/v1.yaml
fixtures/README.md, fixtures/fx-01 … fx-20/{index.html, expected.json}, fixtures/selfcheck/*.test.ts
docs/decisions/0004-benchmark-scoring.md
```

## 1. `packages/shared`: contract and enforcement

- **`types.ts`**: `Verdict`, `EvidenceStrength`, `EvidenceRef`, `Finding`, `TestFailure` and `CoverageEntry`, copied verbatim from the spec.
- **`scope.ts`**: the 16 phase 1 criteria, each with its title, level, method and cap (`confirmed_failure` or `suspected_failure`). It also holds the evidence-strength order and a `meetsStrength(a, b)` helper.
- **`rule.ts`**: the `Rule` type, which is the rule file format, and a `RuleLookup` interface, `get(id, version)`. With this, `shared` never imports `kb`.
- **`validate.ts`**:
  - zod schemas, typed against the TS types so the two stay in sync. They are strict, so an unknown key is an error and an object shaped like a `TestFailure` can never pass as a `Finding`.
  - `validateFinding(x, rules)` returns either `{ ok: true, value: ValidFinding }` or `{ ok: false, issues: { code, path, message }[] }`. `ValidFinding` is branded, so code that only accepts validated findings (the benchmark now, reporting later) can't be handed one that skipped validation.
- **Checks in code.** The first five come from the spec. The others are marked "added", and you can drop any of them.
  - `NO_EVIDENCE`: a finding needs at least one `EvidenceRef`, and each needs a non-empty `ref`.
  - `UNKNOWN_RULE_VERSION`: `rule.id` with `rule.version` must exist in the `RuleLookup`.
  - `CONFIRMED_BELOW_MIN_STRENGTH`: a confirmed finding's evidence must be at least as strong as the rule's `minEvidenceStrength`.
  - `CONFIRMED_ABOVE_PHASE1_CAP`: if any of the finding's criteria is capped at Suspected, a confirmed verdict needs `human_reproduced` evidence or stronger. The spec: "anything above that cap needs a person or phase 2".
  - `VERDICT_NOT_DEFINED_BY_RULE`: a confirmed or suspected verdict is allowed only if the rule's `requiredEvidence` defines that verdict. The spec: "a verdict is allowed only when the rule's required evidence for it is present".
  - `WCAG_NOT_IN_RULE` (added): the finding's criteria must be a subset of the rule's and inside the phase 1 scope.
  - `LIMITATIONS_NOT_COPIED` (added): the finding must include every limitation in its rule.
  - `AT_VERIFIED_WITHOUT_SPEECH` (added): `at_verified` evidence needs a `speech` evidence ref.
  - `CONFIDENCE_RANGE`: confidence must be between 0 and 1.
- **Other validators:**
  - `validateTestFailure`.
  - `validateCoverageEntry`: a failure outcome must list at least one finding id, and `pass` and `not_tested` must list none.
  - `validateRunOutput({ findings, testFailures, coverage }, rules)`: checks that finding ids are unique, that every finding id in coverage exists, and that each coverage outcome matches the verdict of the findings it lists.

## 2. Rule format and loader (`kb/rules`, `packages/kb`)

- **File layout:** `kb/rules/<area>/<name>/v<N>.yaml` holds `rule.<area>.<name>`, version N. Every version is kept, because findings refer to `{ id, version }`.
- **`schema.ts`**: a strict zod schema for exactly the spec's fields.
  - `id` has the form `rule.<area>.<name>`, and `version` is a positive integer.
  - `wcag` is non-empty, and every criterion is in the phase 1 scope.
  - `requiredEvidence` keys must be `confirmed_failure`, `suspected_failure` or `pass`. `pass` is required, along with at least one failure verdict, and each defined verdict needs at least one condition.
  - `appliesWhen` is a non-empty string array. `preconditions`, `acceptedImplementations`, `notThisRule`, `inconclusiveWhen` and `limitations` are string arrays and may be empty.
  - `minEvidenceStrength` must be a valid strength.
  - Each entry in `fixtures` has the form `fx-NN`.
- **`load.ts`**: `loadRules(dir)` returns a `RuleRegistry` (`get`, `latest`, `all`) and reports every problem in one pass, with file paths. It checks:
  - the YAML parses and matches the schema
  - the file path matches the rule's `id` and `version`
  - no `id` and `version` pair appears twice
  - a rule that defines `confirmed_failure` evidence for a criterion capped at Suspected must have `minEvidenceStrength` of at least `human_reproduced`
- **`kb/rules/forms/error-described-in-text/v1.yaml`**: the worked rule, exactly as in the spec.
- **The 17 other v1 rules**, each with full content (appliesWhen, preconditions, requiredEvidence, acceptedImplementations, notThisRule, inconclusiveWhen, limitations, minEvidenceStrength and fixtures):
  - forms: `label-present` (1.3.1, 3.3.2), `error-associated` (1.3.1), `error-suggestion` (3.3.3), `instructions-reachable` (1.3.1, 3.3.2), `input-purpose` (1.3.5), `redundant-entry` (3.3.7)
  - controls: `accessible-name` and `role-exposed` (both 4.1.2)
  - keyboard: `operable` (2.1.1) and `no-trap` (2.1.2)
  - focus: `order` (2.4.3), `visible` (2.4.7) and `not-obscured` (2.4.11)
  - reading: `meaningful-sequence` (1.3.2)
  - auth: `paste-allowed` (3.3.8)
  - status: `message-announced` (4.1.3)
  - labels: `descriptive` (2.4.6)

  A rule for a criterion capped at Suspected defines only `suspected_failure` and `pass`. The `notThisRule` lists draw the boundaries the fixtures test:
  - instructions-reachable versus meaningful-sequence (fx-10)
  - error-described-in-text versus error-associated versus error-suggestion (fx-04, fx-19)
  - accessible-name versus role-exposed versus label-present (fx-02, fx-06)
  - a CAPTCHA is not judged by paste-allowed (fx-16)
- **`kb/rules/README.md`**: a reference for the format, field by field. It covers versioning (a published version is never edited; changes get a new file) and the `notThisRule` convention.

## 3. Fixtures

Every fixture except fx-01 is fx-01 plus the smallest change that introduces its defect. Nothing else differs, so there are no accidental defects. This matters because any failure finding that `expected.json` doesn't list scores as a false positive.

**fx-01 baseline:**

- `header`, `main` and `footer` landmarks, and an h1.
- Labelled Full name, Work email and Password fields with the correct `autocomplete` tokens. The password hint is linked with `aria-describedby`.
- A labelled terms checkbox, plus a "Read the terms" dialog that is accessible: Escape closes it and focus returns to the button.
- On a failed submit: inline errors linked with `aria-describedby`, `aria-invalid`, and a `role=alert` count of the errors. Focus stays where it is.
- On success: "Check your email" in a `role=status` region.
- A visible focus outline.

| Fx | Change from fx-01 | Expected (criterion, verdict, rule, elements, severity) |
| --- | --- | --- |
| 01 | none (correct) | none |
| 02 | Placeholders instead of labels; terms text not associated with its checkbox | 1.3.1 C and 3.3.2 C, `forms.label-present`, the 3 textboxes and checkbox "", serious · 4.1.2 C, `controls.accessible-name`, checkbox "", serious |
| 03 | Error shown only by a red border: no text, no aria-invalid | 3.3.1 C, `forms.error-described-in-text`, the 3 fields, serious |
| 04 | Error text sits under each field, with no describedby or errormessage | 1.3.1 C, `forms.error-associated`, the 3 fields, moderate · **pass** 3.3.1 under the worked rule |
| 05 | Correct: an error summary of links to the fields, focused on submit; aria-invalid; no describedby | **pass** 1.3.1 (error-associated), 3.3.1 (worked rule), 4.1.3 |
| 06 | Submit is a `<div onclick>` | 2.1.1 C, `keyboard.operable`, critical · 4.1.2 C, `controls.role-exposed`, serious. Both are on the div, with the role and name Chromium reports (confirmed by a self-check) |
| 07 | Terms dialog traps Tab and Shift+Tab, ignores Escape, and its close control isn't focusable | 2.1.2 C, `keyboard.no-trap`, dialog "Terms of Service", critical |
| 08 | Success message has no role or live region | 4.1.3 S, `status.message-announced`, page-level, moderate |
| 09 | Correct: focus moves to the first invalid field; no live region | **pass** 4.1.3, 2.4.3, 3.3.1 |
| 10 | CSS `order` shows the password hint under its field, but in the DOM the hint comes after submit; the hint is still linked with describedby | 1.3.2 S, `reading.meaningful-sequence`, page-level, moderate · **pass** 1.3.1 and 3.3.2 under `forms.instructions-reachable` (Password) |
| 11 | `outline: none` on focus, nothing in its place | 2.4.7 S, `focus.visible`, page-level, serious |
| 12 | Correct: a box-shadow ring on `:focus-visible` | **pass** 2.4.7 |
| 13 | A fixed, non-modal cookie banner covers the lower fields while they are inside the viewport, so focusing them doesn't scroll. Its buttons come last in the DOM. It must hold at both 1280×800 and 1440×900 | 2.4.11 C, `focus.not-obscured`, the fields that are fully covered (confirmed by a self-check), serious |
| 14 | Email has `autocomplete="off"`; paste is blocked on the password | 1.3.5 C, `forms.input-purpose`, Work email, moderate · 3.3.8 S, `auth.paste-allowed`, Password, serious |
| 15 | Correct, but slow: `aria-busy` "Checking…" for 2.5 s, then the baseline's alert and errors | **pass** 4.1.3 and 3.3.1 after the settle retry |
| 16 | A synthetic "verify you are human" image challenge enables submit; no vendor scripts or branding | test failure `captcha`; no findings |
| 17 | Two buttons named "Continue": email sign-up and work-account SSO | test failure `ambiguous_target` · 2.4.6 S, `labels.descriptive`, button "Continue", moderate |
| 18 | Footer links have tabindex 1 to 3 | 2.4.3 S, `focus.order`, page-level, moderate |
| 19 | Every error reads "Invalid input" (still linked with describedby) | 3.3.3 S, `forms.error-suggestion`, the 3 fields, moderate · **pass** 3.3.1 (worked rule) |
| 20 | Two steps on one page; step 2 asks for "Email address" again, empty | 3.3.7 S, `forms.redundant-entry`, Email address, minor |

C is confirmed and S is suspected. All rule ids above omit the leading `rule.`. Element roles and names are the ones Chromium's CDP tree reports. The **severities are my proposal**; please adjust them when you approve.

**`expected.json`** (its zod schema is in `packages/benchmark/src/expected.ts`):

```json
{
  "fixture": "fx-04",
  "title": "Error text present but not tied to its field",
  "kind": "seeded",
  "page": "index.html",
  "defects": [{
    "id": "fx-04.d1",
    "wcag": "1.3.1",
    "verdict": "confirmed_failure",
    "rule": "rule.forms.error-associated",
    "severity": "moderate",
    "scope": "elements",
    "elements": [{ "role": "textbox", "name": "Work email" }],
    "scenarios": ["empty-submit"],
    "note": "..."
  }],
  "passes": [{
    "wcag": "3.3.1",
    "rule": "rule.forms.error-described-in-text",
    "scope": "elements",
    "elements": [],
    "scenarios": ["empty-submit"],
    "note": "..."
  }],
  "testFailures": []
}
```

Abbreviated: fields left empty here are filled in the real files.

**`validate` checks:**

- **Each fixture:**
  - the `fixture` field matches the directory name, and the page file exists
  - a `correct` fixture lists no defects and no test failures
  - each defect's verdict is within its criterion's cap
  - `scope: "page"` if and only if `elements` is empty
  - ids are unique
- **The suite:**
  - the fixtures are exactly fx-01 to fx-20, and exactly 5 are `correct`
  - every one of the 16 criteria has at least one failing fixture
  - every rule an expected entry names exists, includes that entry's criterion, and defines its verdict (`pass` included) in `requiredEvidence`
  - a rule's `fixtures` list is exactly the set of fixtures whose entries name it
  - every scenario id is in the vocabulary

**Self-checks** (`fixtures/selfcheck/`, run with `npm run test:fixtures` on the preinstalled Chromium):

- A data-driven check: every element listed in any `expected.json` resolves, with its exact role and name, in `Accessibility.getFullAXTree`. Where the element only exists after a step (errors, or step 2 of fx-20), the check first runs that fixture's scripted setup.
- Assertions about behaviour, using trusted `page.keyboard` input:
  - fx-02: the checkbox's name is empty.
  - fx-06: the div can't be focused.
  - fx-07: no Tab, Shift+Tab or Escape moves focus out of the dialog.
  - fx-10: the hint comes after submit in the DOM but appears above it on screen.
  - fx-11 and fx-12: the focus styles are computed as described.
  - fx-13: each listed field's box sits fully inside the banner's box, at both viewports.
  - fx-14: paste leaves the password empty.
  - fx-15: there are no errors at 1.5 s and there are errors after 2.5 s.
  - fx-17: two buttons are named "Continue".
  - fx-18: the first Tab lands in the footer.
  - fx-20: the step 2 email field is empty.
  - fx-01: Tab order, errors and status behave as the baseline describes.

These are test code that lives under `fixtures/`, not agent code.

**Lock:** `bench lock` writes `fixtures/fixtures.lock.json` (a sha256 per file), and from then on `validate` fails when a locked fixture changes. Run it when the baseline is recorded, not now.

## 4. Benchmark runner (`packages/benchmark`)

**Results file.** This is what the future harness will write: one entry per fixture it ran.

```json
{
  "format": "ally-ai.benchmark-results/v1",
  "runId": "...",
  "fixtures": [
    {
      "fixture": "fx-01",
      "flows": [{ "flowId": "f1", "scenario": "empty-submit", "status": "completed" }],
      "findings": [],
      "testFailures": [],
      "coverage": []
    }
  ]
}
```

**Scenarios.** Expected entries and result flows share a fixed vocabulary of generic sign-up intents, defined in `packages/benchmark/src/scenarios.ts`:

- `initial-state`
- `keyboard-traversal`
- `fill-form`
- `empty-submit`
- `invalid-submit`
- `valid-submit`
- `open-dialog`
- `next-step`

A finding's scenario comes from its `flowId` through `flows`. An expected entry lists one or more scenarios in which its defect can be observed. For example, focus-visible lists the keyboard flows, because the agent may judge a component only once per run. A finding whose flow isn't in `flows` can't match a page-level defect.

Each flow also carries `status` (`completed`, `test_failure` or `parked`), so flow completion is measured directly and no stand-in is needed.

**Scoring:**

1. **Validation.** Every finding goes through `validateFinding` against the rules loaded from `--rules`, which defaults to `kb/rules`. Invalid findings are left out of the scores and listed, and the runner exits with 2.
2. **Matching.** Only failure findings (confirmed and suspected) are matched. Each one is scored once per criterion it names. A pair matching an expected defect, under the matching rule from "Decisions taken", is a true positive. Otherwise it is a false positive, labelled "contradicts an expected pass" when it hits a `passes` entry.
3. **Metrics per criterion:**
   - the number of defects and how many were detected (recall)
   - confirmed precision and suspected precision, each as true positives over findings
   - the inconclusive rate: coverage entries with outcome `inconclusive`, over entries whose outcome isn't `not_tested`
   - stability
4. **Suite metrics, checked against `targets.json`.** The values are the spec's proposed targets, and changing one is a reviewed change.
   - confirmed precision of at least 95%, and suspected precision of at least 70%
   - overall recall of at least 90%, and at least 80% for every criterion
   - recall on critical and serious defects of at least 95%
   - on the correct fixtures: no confirmed false positives and at most 2 suspected ones
   - an inconclusive rate of at most 10%
   - test failures: each expected one observed with the right reason, and any unexpected ones listed
   - flow completion of at least 90%: a flow counts if it completed, or if it ended in a test failure that the fixture expects
   - verdict agreement and element coverage, as diagnostics only
5. **Several runs** (`score run1.json run2.json …`). Results are pooled across the runs.
   - **Stability:** the share of checks with the same outcome in every run. A check is one fixture, criterion, rule and scenario from the coverage entries.
   - **Reproducibility:** the share of run 1's failure findings that every other run also reports, matching on fixture, criterion and element.
   - With only one run, both are shown as "n/a".
6. **`--baseline scorecard.json`.** A regression is a defect that was detected before and is missed now, or a new false positive. Any regression fails the run (the target is 0). The per-criterion deltas are printed too.
7. **Not measurable on fixtures.** Human interventions, recall against the vendor, and cost and duration print as "n/a (monday.com run)".

**CLI** (`npm run bench -- …`):

- `validate`: checks the rules and fixtures.
- `score <results…> [--rules dir] [--baseline file] [--out scorecard.json]`: prints the per-criterion table, then the suite metrics against targets with PASS or FAIL. It exits with 0 if every target passes, 1 if a target fails or there is a regression, and 2 on invalid input.
- `lock`: writes the fixture lock file.

**Test data:** synthetic results files in `packages/benchmark/test/data/results/`: perfect, imperfect, empty, and a second run that flips some verdicts. They validate against the real `kb/rules`, so no stub rules are needed.

## 5. Tests (vitest)

- **shared:** a passing and a failing case for each issue code, and a `TestFailure`-shaped object rejected as a `Finding`.
- **kb:** the worked rule loads. Bad files written to temp directories are each rejected with the right message: a missing key, an unknown key, a bad strength, a path that doesn't match the id, a duplicate version, an out-of-scope criterion, and confirmed evidence for a criterion capped at Suspected.
- **benchmark:**
  - `validate` passes on the real fixtures.
  - A perfect results file scores 100%, and an empty one scores 0 recall.
  - The scorer is tested on each of these cases: a finding on the wrong element (one false positive and one miss), a confirmed defect reported as suspected, a finding with several criteria, an invalid finding left out, a false positive on a correct fixture, the inconclusive rate, stability across two runs, and a baseline regression.
  - A smoke test runs the CLI and checks its exit codes.

## 6. Docs

- `fixtures/README.md`: the fixture index, the authoring rules (self-contained, minimal changes, no hints in the page) and the freeze policy.
- `docs/decisions/0004-benchmark-scoring.md`: the fx-02 change, defect-level recall, how matching works (element-level and page-level with scenario), and rule ids being diagnostic only. It also notes that fixtures where an SPA re-renders, which stress semantic node keys, will be added when capture is built.

## Verification

1. `npm ci && npm run typecheck && npm test`: all unit tests pass.
2. `npm run bench -- validate`: all 18 rules and all 20 fixtures are valid, every criterion has a failing fixture, and every expected entry resolves to a rule.
3. `npm run test:fixtures`: the Chromium self-checks pass at 1280×800 and 1440×900.
4. Scoring the synthetic files with `npm run bench -- score <file>`:
   - `perfect.json`: every computable target passes, and the exit code is 0.
   - `imperfect.json`: the expected false positives and misses appear, including a page-level finding in the wrong scenario, and the exit code is 1.
   - `perfect.json` together with `flipped.json`: stability is below 100%.
   - With `--baseline`: the regression is reported, and the exit code is 1.
5. A results file with a finding under a rule version that doesn't exist (for example v2) is rejected, and the exit code is 2.

## Commits

On `ccr-242515ca-ko2b9o`:

1. Workspace scaffold and `shared`.
2. The `kb` loader and all 18 rules.
3. Fixtures and self-checks.
4. The benchmark runner.
5. Docs.

Each commit passes typecheck and tests. Then `git push -u origin ccr-242515ca-ko2b9o`. No PR unless you ask for one.
