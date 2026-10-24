# Architecture Review: Autonomous Accessibility Agent

**Review of:** *Autonomous Accessibility Agent — Architecture Brief*  
**Overall assessment:** Strong architecture direction, with important gaps in verification, evaluation, autonomy controls, and shared learning.

## Executive summary

This is a strong architecture brief with a sensible execution strategy, but it needs a sharper definition of what constitutes a verified accessibility finding, a more rigorous validation framework, and tighter controls around autonomy and shared learning.

The strongest decisions are intent-based planning, keyboard-first execution, deterministic checks before LLM judgment, isolated browser flows, auditable traces, and a staged rollout from fixtures to a real product. The brief also correctly acknowledges that Chrome's accessibility tree is not equivalent to what a real NVDA user experiences.

Keep the overall architecture and milestone sequence, but resolve a few important design questions before investing heavily in discovery and autonomous knowledge-base updates.

## 1. Five highest-priority improvements

### 1.1 Separate observable facts from accessibility conclusions

**Priority: Critical**

The current design sometimes maps a technical observation directly to a WCAG failure. For example, the absence of a live region does not necessarily prove that an error was not announced, and the presence of one does not prove that NVDA announced the right message at the right time.

**Recommendations**
- Represent each finding as a claim with explicit evidence, applicable criterion, confidence, and verification method.
- Distinguish deterministic failures from heuristic candidates and screen-reader-verified failures.
- Record the observation that supports the claim and the assumptions required to interpret it.
- Avoid reporting an implementation pattern as mandatory when valid alternatives exist.

### 1.2 Turn the POC into a measurable experiment

**Priority: Critical**

Comparing results with the vendor's report is a good start, but report overlap alone is not a sufficient quality metric. The vendor may miss issues, and the agent may find valid issues that the vendor did not report.

**Recommendations**
- Create an independently adjudicated, reproducible benchmark with known defects.
- Track false positives, false negatives, reproducibility, and inconclusive outcomes.
- Measure quality by WCAG criterion and severity, not only aggregate issue counts.
- Define target thresholds and measurement methods before the first benchmark run.
- Use the vendor report as an external reference, not the sole ground truth.

### 1.3 Treat discovery and execution as separate trust boundaries

**Priority: Critical**

The approved-plan model is a good principle, but an approved plan is not automatically safe. A site can change after approval, and a semantic target such as a button named “Continue” can resolve to an unexpected action.

**Recommendations**
- Add runtime preconditions, postconditions, action-risk classifications, origin restrictions, and approval invalidation when material changes occur.
- Treat page content, DOM text, accessibility names, screenshots, and email content as untrusted input to the agent.
- Require unique target resolution and stop on ambiguous matches.
- Constrain what the agent can do through tool permissions rather than relying only on LLM instructions.
- Revalidate the remaining plan after a material deviation.

### 1.4 Make shared learning evidence-based and reversible

**Priority: High**

The knowledge base is central to the product's long-term advantage, but confidence changes driven by human confirmations, outcomes, and reviewer agents can reinforce an incorrect rule if the feedback is noisy or correlated.

**Recommendations**
- Track evidence and provenance per rule.
- Version every change and validate against a held-out benchmark.
- Promote proposed knowledge only after it passes regression tests.
- Keep product-specific observations isolated from generic patterns.
- Support rollback and retirement without losing provenance.
- Separate confidence in a reusable rule from confidence in an individual finding.

### 1.5 Make the accessibility oracle independently testable

**Priority: High**

The capture provider is designed to be swappable, which is useful. However, replacing Chrome-tree capture with NVDA speech alone will not validate every behavior. Focus handling, Browse Mode navigation, speech output, timing, and interaction semantics are different dimensions.

**Recommendations**
- Define a shared observation contract that supports multiple evidence channels.
- Validate each channel against the same scenarios.
- Explicitly describe phase 1 as tree-based testing, not screen-reader coverage.
- Make phase 2 reconcile browser observations with real assistive-technology output rather than treating speech capture as a simple source substitution.

## 2. Review of the core architecture

### 2.1 Discovery and planning

The intent-based approach is one of the strongest parts of the plan. Asking the agent to achieve a goal rather than replay a fixed sequence of clicks should make it more resilient to UI changes.

The main weakness is that the plan is simultaneously an execution script and the expected-outcome oracle. If discovery generates the wrong expectation, execution can faithfully execute the wrong test and judgment can confidently report the wrong result.

**Recommended changes**

1. **Separate test generation from test oracles.** Generate candidate flows from the observed UI, but derive assertions from versioned, independently validated accessibility rules.
2. **Represent coverage explicitly.** Each run should report which WCAG criteria and interaction scenarios were tested, passed, failed, or not tested.
3. **Validate plans before approval.** Check that each flow has valid preconditions, reachable targets, appropriate assertions, cleanup requirements, and a defined stopping condition.
4. **Use a typed, versioned state machine.** Each action should declare preconditions and expected postconditions, with explicit handling for unexpected state transitions.

| Current approach | Suggested improvement |
|---|---|
| Find target by role and name | Resolve uniquely, verify visibility and enabled state, and stop on ambiguous matches |
| Wait for an expected signal | Wait for a state transition, with explicit success, failure, and inconclusive outcomes |
| Treat timeout as failed expectation | Distinguish a genuine failure from an unobservable signal or environment timeout |
| Adapt to in-scope deviations | Require revalidation of the remaining plan after a material deviation |

**Important implementation detail:** the execution loop says to resolve a target in the tree and then send keyboard input. It should explicitly establish how the target receives focus. Finding a button in an accessibility tree does not mean the keyboard is focused on that button.

### 2.2 Execution and browser isolation

The per-flow browser contexts, bounded budgets, loop detection, and independent parking are good choices. Keep them.

The gaps are primarily around containment and reproducibility.

| Risk or gap | Recommendation |
|---|---|
| Arbitrary URL access | Restrict origins and redirects, and block internal services and cloud-metadata destinations |
| Prompt injection through a page or email | Separate untrusted content from agent instructions and constrain available actions |
| Sensitive data in traces | Redact before persistence, detect secrets, restrict raw-evidence access, and test deletion |
| Cross-customer information leakage | Use tenant-scoped storage, authorization tests, and separate namespaces for product knowledge |
| Unintended account creation or side effects | Require explicit action permissions, test environments, quotas, and cleanup workflows |
| Replay inconsistency | Record browser version, viewport, locale, time zone, feature flags, and environment configuration |

Additional recommendations:
- Define explicit action-risk categories. Approval to submit a form should not imply approval to invite users, purchase a service, or change account settings.
- Treat saved Playwright storage state as a partial checkpoint, not a complete restoration of a live browser. It may not restore in-memory application state, pending requests, one-time codes, or server-side transactions.
- Add a cleanup protocol for disposable identities and test data. Browser isolation does not undo accounts created on the target system.
- Make the target customer's authorization explicit before the first live run, including authorization for the test account, data collection, test traffic, and planned side effects.

### 2.3 Capture and Browse Mode

This is the biggest technical limitation in phase 1.

The brief proposes flattening Chrome's accessibility tree into a reading stream that approximates NVDA Browse Mode, and checking heading, landmark, and form-field navigation. This is useful as a heuristic, but it is not a reliable simulation of what a screen-reader user hears or how they navigate. The browser's accessibility tree is an input to assistive technology, not a transcript of its output. Navigation commands, virtual-buffer behavior, speech timing, and browser/AT interactions can produce different results.

Name the two modes explicitly:

- **Phase 1: accessibility-tree analysis.** Report structural and behavioral issues supported by browser evidence, alongside heuristic candidates.
- **Phase 2: assistive-technology verification.** Execute real NVDA scenarios and capture actual speech output, focus behavior, and navigation results.

There is also an architecture inconsistency: the brief says phase 2 changes only capture, but judgment will need to interpret NVDA utterances and reconcile them with tree observations. The capture interface anticipates speech output, but the judgment interface and evidence model need to support it explicitly.

Define a normalized observation model now, even if phase 1 only populates some fields.

#### Proposed observation contract

**Action context**
- User intent, action, target, preconditions, and timestamp.

**Browser evidence**
- Accessibility tree.
- DOM relations.
- Focus state.
- Computed styles.
- Screenshot.
- Relevant state transitions.

**Assistive-technology evidence**
- Speech text.
- Event timing.
- Focus announcement.
- Navigation result.
- Relevant browser and NVDA versions.

**Finding assessment**
- WCAG criterion.
- Evidence references.
- Verification level.
- Verdict.
- Confidence.
- Known limitations.

This gives phase 1 a useful deliverable without pretending its output has the same evidentiary strength as phase 2.

### 2.4 Judgment and WCAG mapping

The deterministic-first strategy is right. However, a checklist implementation should not be treated as a complete WCAG conformance oracle.

Examples of proxies that need care:
- A live region existing does not prove that an error was announced correctly.
- An `aria-describedby` relationship does not prove that the resulting message is useful or understandable.
- A computed outline or `box-shadow` does not prove that focus is visibly distinguishable in the rendered interface.
- A tree-derived reading order does not establish every aspect of meaningful reading order or real assistive-technology behavior.
- An error that is not announced may have several causes and should not automatically be mapped to a single criterion without considering context.

**Recommended change: introduce three verdicts**

| Verdict | Meaning |
|---|---|
| Confirmed failure | Evidence establishes a violation of a specific criterion |
| Suspected failure | Evidence suggests a problem, but an important condition remains unverified |
| Inconclusive | The test could not establish whether the criterion passes or fails |

Track evidence strength independently:
- Static or DOM evidence.
- Browser interaction evidence.
- Human-reviewed reproduction.
- Real assistive-technology verification.

This distinction is more useful than a single confidence score. A model can be highly confident in an inference that the available evidence cannot establish.

Version the rule definitions with explicit preconditions and known limitations. Each rule should specify when it applies, which observations it requires, and which alternative implementations are valid. Otherwise, the system risks turning preferred implementation patterns into false WCAG requirements.

## 3. Knowledge base: make it a learning system, not just a growing repository

The Git-based knowledge base is a reasonable starting point. It gives reviewable changes, provenance, version history, and an accessible authoring format. The risk is that the system gradually accumulates rules that look authoritative but have weak supporting evidence.

### 3.1 Feedback is not ground truth

The brief proposes adjusting rule confidence based on human confirmations, customer false-positive reports, and future NVDA evidence. These signals are not equally reliable.

For example, a customer confirming that a view is a sign-up form does not validate every accessibility expectation associated with sign-up forms. Likewise, the absence of a customer complaint does not prove a finding was correct.

**Recommendations**
1. Separate rule confidence from finding confidence. Confidence in a reusable pattern differs from confidence in a particular finding.
2. Record evidence per rule, including supporting observations, tested environments, known counterexamples, and validation history.
3. Track feedback by type. A classification correction, a false-positive report, and a screen-reader-verified result should update different aspects of the system.
4. Test candidate changes before promotion. Every knowledge-base PR should run against the fixture suite and a held-out regression benchmark.
5. Support rollback and retirement. If a rule degrades performance, revert it without losing history or the findings that depended on it.

### 3.2 Improve the confidence model

Avoid a single confidence field adjusted by informal increments or time-based decay. Track distinct dimensions:

- **Applicability confidence:** How certain are we that this pattern applies to the current view and state?
- **Rule validity:** How well has this rule been validated against known-good and known-bad cases?
- **Finding evidence strength:** Does the available evidence establish a violation, or only suggest one?
- **Freshness:** How recently was the rule tested, and has its environment or underlying specification changed?

These dimensions should influence different decisions. Freshness might trigger revalidation, for example, without automatically making a previously well-supported rule less likely to be true.

### 3.3 Avoid correlated reviewers

The design uses a writer agent, a reviewer agent, and another model vendor for selected critical changes. This is a useful defense, but multiple models can share the same blind spots. Model agreement should not be the primary quality gate.

For knowledge that changes execution behavior, prioritize deterministic schema validation, specification checks, regression tests, and human review for high-impact changes. Use model reviewers as an additional layer rather than a substitute for independent evidence.

## 4. Security and data hygiene need a broader threat model

The brief recognizes the sensitivity of session tokens, verification codes, email addresses, screenshots, and traces. Its proposed scrubbing, secrets management, storage separation, and retention controls are good foundations.

Expand this into a threat model before the first live run.

| Risk | Recommended control |
|---|---|
| Arbitrary URL access | Egress restrictions, redirect validation, and blocking internal or cloud-metadata destinations |
| Prompt injection through a page or email | Explicit separation of untrusted content from agent instructions; constrained action tools |
| Sensitive data captured in screenshots or logs | Redaction before persistence, secret detection, restricted raw-evidence access, and deletion tests |
| Cross-customer information leakage | Tenant-scoped storage, authorization tests, and separate namespaces for product knowledge |
| Unintended account creation or side effects | Explicit action permissions, test environments, quotas, and cleanup workflows |
| Compromised or incorrect knowledge entry | Promotion gates, provenance, regression tests, and rollback |

Redaction at serialization is not sufficient on its own. Sensitive data may already exist in application memory, temporary files, screenshots, error messages, or model requests. Define the full data lifecycle, including what is sent to model providers, what is retained, and who can access raw evidence.

Define retention separately for:
- Raw screenshots.
- Sanitized traces.
- Findings.
- Reusable knowledge.

These artifacts have different privacy and debugging requirements.

Make live-run permission explicit. The system should verify that the customer has authorized the target, test account, relevant data collection, and planned side effects before execution begins.

## 5. The POC needs stronger success criteria

The current acceptance criteria require comparison with the vendor's latest report, including overlap, extras, and misses. That is directionally correct, but the benchmark should measure both detection quality and operational reliability.

Introduce a benchmark with three layers.

### Layer A: Controlled fixtures

Use known-good and deliberately broken forms. Include:
- Duplicate accessible names.
- Incorrect labels.
- Focus traps.
- Validation timing.
- Keyboard failures.
- Dynamic announcement problems.
- Reading-order problems.
- Valid alternative implementations that should not trigger false positives.

### Layer B: Repeatability and robustness

Run the same scenarios repeatedly and under controlled variations in timing, viewport, network latency, and UI state. Measure flaky results, retries, false positives, and failed runs.

### Layer C: Real-world validation

Compare with the vendor's findings, independently adjudicate disagreements, and validate selected cases with experienced NVDA users. Maintain the distinction between phase 1 and phase 2 evidence.

### Metrics to add

| Metric | Why it matters |
|---|---|
| Precision and recall by criterion | Separates over-reporting from missed defects |
| Severity-weighted precision and recall | Prevents trivial findings from hiding missed critical issues |
| Reproducibility rate | Establishes whether a reported defect can be reproduced |
| Inconclusive rate | Reveals gaps in the test oracle or observation pipeline |
| Flow completion rate | Measures whether the agent can execute intended scenarios |
| Human intervention rate | Measures actual autonomy, not just automated step count |
| Cost and duration per validated finding | Establishes operational feasibility |
| Regression rate after knowledge updates | Detects whether learning makes the system worse |

For each metric, define a target and measurement method before the first benchmark run. Numerical targets should reflect the team's acceptable risk, expected usage, and measured baseline.

### Do not make the vendor report the sole truth

A vendor report is a valuable external reference, but it is neither necessarily exhaustive nor a perfect ground truth.

For disagreements, record whether the agent found a valid additional issue, reported a false positive, or missed a confirmed issue. Where evidence is ambiguous, use an independent adjudication process rather than automatically treating either side as correct.

The fixture suite is especially important because it provides a repeatable benchmark as the implementation and knowledge base evolve.

## 6. Specific WCAG and test-design corrections

The following are technical review observations based on the proposed checks, not claims that the live monday.com flow currently has these defects.

| Area | Concern | Suggested refinement |
|---|---|---|
| Focus management | A focus move after empty submission is not universally required; expected behavior depends on interaction and context. | Define expectations per scenario and validate against the applicable criterion. |
| Error association | `aria-invalid` and `aria-describedby` are useful patterns, but they are not the only possible implementations of every relevant requirement. | Check whether the error is identified and programmatically associated, allowing valid alternatives. |
| Status announcements | A live-region mutation does not establish what assistive technology actually announced. Not every error message is a WCAG status message. | Separate DOM evidence from actual announcement verification and map each finding to the correct criterion. |
| Focus visibility | Checking for an outline or `box-shadow` is a useful heuristic, not a complete evaluation of visible focus. | Evaluate rendered output, contrast, clipping, and relevant focus visibility requirements. |
| Input purpose | The `autocomplete` check should be scoped to the input purposes covered by the criterion, rather than requiring the same attribute indiscriminately on every field. | Use an explicit, criterion-aware list of applicable input purposes. |
| Authentication and CAPTCHA | Encountering a CAPTCHA does not automatically establish a WCAG failure. Conformance depends on the authentication mechanism and applicable exceptions or alternatives. | Treat CAPTCHA as an execution blocker first, and assess conformance separately based on available evidence. |

The plan should explicitly distinguish **test execution failure** from **product accessibility failure**. A blocked flow, a missing observation, and a confirmed WCAG violation must not all collapse into a failed expectation.

## 7. Product scope: narrow the promise before broadening coverage

The product vision is ambitious: arbitrary URLs, dynamic interactions, screen-reader behavior, reusable knowledge, and eventually remediation PRs. The first slice is appropriately narrow, but the product promise risks becoming broader than what the POC can prove.

Define the initial supported surface explicitly:
- Web applications in a specified browser and viewport configuration.
- A documented subset of WCAG 2.2 AA criteria that available evidence can evaluate.
- A defined set of interaction patterns, starting with forms, validation, keyboard navigation, and dynamic state changes.
- Explicitly unsupported cases, such as CAPTCHA-protected flows without an authorized test path, certain cross-origin widgets, and scenarios requiring assistive-technology evidence not yet available.

Expand coverage based on measured performance, not simply on the number of patterns in the knowledge base.

Separate two product metrics:

1. **Coverage:** Which relevant criteria and user journeys were actually exercised?
2. **Verification:** How much of the reported behavior was established by deterministic checks, heuristic analysis, or real assistive-technology evidence?

This makes the promise of continuous coverage meaningful without implying that every possible accessibility issue has been found.

## 8. Suggested changes to the build order

The existing eight milestones have a good progression from fixtures to execution, judgment, discovery, and live testing. Preserve that progression, but move several quality gates earlier.

### Recommended implementation sequence

1. **Define the oracle and benchmark.** Specify supported criteria, expected evidence, known-good cases, known-bad cases, and adjudication rules. Establish baseline metrics before building autonomous discovery.
2. **Build capture and deterministic checks.** Implement the normalized tree, focus observations, semantic identity matching, rule definitions, and regression fixtures. Ensure valid implementations do not trigger false positives.
3. **Build the constrained executor.** Add approved plans, unique target resolution, preconditions and postconditions, bounded actions, trace collection, and reproducible failure handling.
4. **Add LLM judgment and reporting.** Require structured verdicts, evidence references, confidence, criterion mappings, and explicit inconclusive results. Evaluate against the benchmark.
5. **Add discovery and approval.** Introduce classification, flow enumeration, completeness checks, and human review. Measure generated-plan quality against the same benchmark.
6. **Harden the system and validate the live flow.** Add network isolation, data scrubbing, quotas, identity cleanup, controlled parallelism, escalation, and replay. Run only with explicit customer authorization.
7. **Introduce evidence-backed learning.** Add knowledge-base proposals, regression gates, provenance, versioning, rollback, and controlled promotion. Start with suggestions before autonomous merges.
8. **Add NVDA verification.** Build the Windows execution environment, speech capture, real Browse Mode scenarios, and evidence reconciliation. Revalidate the claims made in phase 1.

The biggest sequencing change is to define the benchmark and evidence model before the LLM and discovery layers. Otherwise, it is easy to build a convincing agent before knowing whether its findings are trustworthy.

Keep automatic knowledge-base merging separate from automated remediation merging. They have different risk profiles and should earn their permissions independently.

## 9. Decisions to resolve before implementation

### P0: Resolve first

- **What is the exact evidence required to call a finding confirmed?** Defines the correctness contract for every downstream layer.
- **Which WCAG 2.2 AA criteria are actually in scope for phase 1?** Prevents the POC from implying unsupported coverage.
- **What network, account, and action boundaries apply to a run?** Defines the security contract before browser automation is connected to real systems.
- **What benchmark and quality thresholds must pass before a live run?** Makes the POC a measurable experiment rather than a subjective demonstration.

### P1: Resolve next

- **How are tree observations reconciled with NVDA speech and navigation?** Determines whether the capture abstraction supports phase 2 without hiding important differences.
- **How is knowledge promoted, rolled back, and prevented from leaking across customers?** Protects shared learning from incorrect rules and cross-tenant contamination.
- **What is the minimum viable customer approval experience?** Human intervention is a core product cost, not merely an implementation detail.

### P2: Resolve before remediation

- **What evidence is required before remediation PRs can be auto-merged?** Defines a safe future path from detection to changes in customer code.

## 10. Final assessment

The plan is strong as an architecture direction, with the most important caveat being that the system's quality depends on the correctness of its testing oracle, not the sophistication of its browser agent.

The three highest-priority actions are:

1. **Prove finding correctness** on a benchmark before optimizing autonomy.
2. **Make evidence and verification level first-class** throughout capture, judgment, and reporting.
3. **Constrain learning and execution** so that an incorrect judgment cannot silently become a reusable rule or an unsafe action.

The strongest version of this product is not simply an agent that explores websites autonomously. It is a system that can explain exactly what it tested, what it observed, why a particular criterion applies, what remains uncertain, and how independently that conclusion has been verified.

That foundation will make the later goals, especially real NVDA verification and remediation PRs, substantially easier to trust.
