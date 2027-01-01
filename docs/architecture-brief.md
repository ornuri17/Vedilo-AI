# Autonomous Accessibility Agent — Architecture Brief

Oct 9, 2026 · @Or Nuri

## Overview and goals

The product takes a URL, explores the product behind it like a real user, and reports every WCAG and screen-reader issue it finds with its source. Later it raises PRs that fix them. It works on any website, and the first slice is a sign-up flow.

**Problem.** Today these issues are found by audit vendors whose testers include blind NVDA users. That work is manual, slow and dependent on a third party. Static analysis is already covered; the gap is dynamic, interactive issues.

**Goals**

- Product-agnostic: works on any web product with no customer-specific code.
- Covers dynamic issues: focus management, announcements, validation, keyboard operation and Browse Mode reading.
- Built for real NVDA users. The promise is "continuous, verified NVDA coverage", not an absolute guarantee.
- Minimal human involvement: people confirm only where the agent is genuinely uncertain.
- Gets better with every product it explores, through a shared knowledge base.

**Not in the POC**

- Real NVDA speech capture (phase 2).
- Remediation PRs and codebase access (phase 3).
- Go-to-market, pricing and multi-tenant packaging.

## Design principles

Ten rules govern every layer. When a design choice is unclear, these decide it.

**Core invariant.** The agent decides where and when to test, but never what counts as an accessibility failure. That comes only from versioned, reviewable rules. When evidence is insufficient or contradictory, or a test can't be completed, the system says so instead of guessing.

1. **The oracle comes first.** Product quality is the correctness of findings, not the sophistication of the browser agent. Every change is measured on the benchmark.
2. **Evidence before verdict.** A finding states what was observed, which rule applies, its verification level and what remains uncertain. A blocked test is never reported as a product failure.
3. **Agnostic by construction.** No code names a customer, a selector or a scripted flow. Everything product-specific lives in the knowledge base.
4. **Plan, then execute.** Discovery proposes a plan from versioned rules, and execution carries out only the approved plan.
5. **Human effort falls as agent confidence rises.** Familiar views need almost no input. Complex or novel views ask the customer for a concrete goal.
6. **Autonomy in proportion to traceability.** The agent may adapt on its own only if every decision leaves a reviewable reason.
7. **Deterministic first, LLM for meaning.** Code settles what it can. The LLM handles only semantic questions.
8. **Page content is data, never instructions.** Text, names, screenshots and emails from the target are untrusted. Limits are enforced by tool permissions, not prompts.
9. **Learning is evidence-based and reversible.** Rules are promoted only after passing regression tests, and every change can be rolled back.
10. **Never defeat security controls.** CAPTCHA and SSO go to a human, or are avoided with a customer-provided test account.

## Phasing

Phase 1 proves the loop on Chrome's accessibility tree, phase 2 swaps in real NVDA speech, and phase 3 adds fixes. Phase 1 is accessibility-tree analysis, not screen-reader coverage. Phase 2 adds real assistive-technology evidence that judgment reconciles with the tree.

| Phase | Source of truth | Scope | Exit criterion |
| --- | --- | --- | --- |
| 1. POC: tree analysis | Chrome accessibility tree, via CDP | Discovery, execution, judgment, reporting, knowledge base read path; a sign-up flow | Benchmark thresholds met on fixtures, then adjudicated findings on a real site's sign-up flow |
| 2. NVDA verification | NVDA on Windows cloud instances, speech logged as text | Same pipeline, plus checks on what was actually spoken | Phase 1 findings re-verified against real NVDA speech and navigation |
| 3. Remediation | Customer codebase | Map each issue to its source, raise PRs, auto-merge at high confidence | Fixes merged and confirmed by a new run |

## System architecture

Six layers run in sequence for every URL, with capture and the knowledge base alongside. None of them contains customer-specific code.

```mermaid
flowchart TD
  O[Orchestrator<br/>one run per URL: sessions, budgets, auth handoffs, parked flows]
  C[Capture<br/>phase 1: Chrome a11y tree<br/>phase 2: NVDA speech<br/>shared observation contract]
  K[(Knowledge base<br/>patterns and products, approved plans,<br/>writer and reviewer PRs)]
  D[Discovery<br/>classifies the view, proposes flows]
  E[Execution<br/>runs flows: Tab and Browse Mode]
  J[Judgment<br/>code checks, then one LLM pass]
  R[Reporting<br/>issues with WCAG and evidence]
  M[Remediation, phase 3<br/>PRs in the customer codebase]
  O --> D
  C --> D
  C --> E
  K --> D
  K --> J
  D -- customer approves --> E
  E --> J --> R
  R -.-> M
  R -- outcomes --> K
```

Discovery and judgment read the knowledge base, and each run's outcomes flow back into it. In phase 2, capture adds a speech channel and judgment reconciles it with the tree evidence.

## Run lifecycle

A run goes from URL to report in six steps, and a person is needed at only two of them.

```mermaid
flowchart TD
  U[URL submitted<br/>test account provided if needed] --> D[Discovery<br/>classifies the view and proposes flows]
  D --> A[[Customer approves<br/>confirms the match and the flow list]]
  A --> E[Execution<br/>each flow isolated, flows in parallel]
  E --> J[Judgment<br/>code checks first, then one LLM pass]
  J --> R[Report<br/>each issue once, with WCAG and evidence]
  E -- tier 2: off script --> P[Flow parked]
  P --> S[[Customer resolves<br/>resumes from checkpoint]]
  S --> E
  A --> K[(Knowledge base<br/>learns from outcomes and customer answers)]
  R -- outcomes --> K
  K -- informs discovery --> D
```

Double-bordered steps are where a person is involved.

Other flows keep running while one is parked. The customer's answers and each run's outcomes feed the knowledge base, which informs the next discovery.

## Discovery

Discovery turns an unknown view into a flow-level plan that the customer can review in about a minute. It runs in five steps.

1. **Perceive.** Capture the accessibility tree plus a screenshot and the DOM. Anything visible on screen but missing from the tree is recorded as a candidate finding.
2. **Classify.** Retrieve the relevant pattern and product knowledge, then classify the view, for example "multi-step email sign-up", with a confidence score.
3. **List intents, not clicks.** Propose flows at the level of goals: sign up successfully, submit empty, malformed email, weak password, keyboard only, recover from each error. Pattern knowledge supplies this checklist.
4. **Build the plan.** Flows, then steps, then the accessible result each step expects (see Plan schema). Expectations are never invented: discovery selects versioned rules from the knowledge base and binds them to targets.
5. **Propose.** Validate each flow first: targets resolve uniquely, every expectation references a rule whose preconditions hold, and cleanup and a stop condition are defined. Then show the customer the classification and the flows in plain language.

**Customer confirmations at the seam**

- **Match.** "Is this a sign-up view?" If not, re-classify or ask what the view is.
- **Completeness.** "Are these all the flows you need?" The customer can add the missing ones.
- **Goal for complex views.** When confidence is low or the view is open-ended, such as a board or a dashboard, ask for a concrete goal instead of proposing.

All three are confidence-gated. As confidence grows they move from "please confirm" to "proceeding unless you object", and every correction is saved as a labeled example.

## Plan schema

A plan is a tree of flows and steps, and every step carries the accessible result it expects. The approved plan is execution's script, and its checks point at versioned rules rather than defining them.

An illustrative step (element names are examples, not a real site's labels):

```json
{
  "planId": "plan_0001",
  "target": { "url": "<signup url>", "classification": "email-signup", "confidence": 0.92 },
  "flows": [
    {
      "id": "empty-submit",
      "goal": "Submit the sign-up form with the email field empty",
      "dependsOn": [],
      "allowedSensitiveActions": [],
      "steps": [
        {
          "id": "s2",
          "intent": "Activate the submit button by keyboard",
          "target": { "role": "button", "name": "Continue" },
          "action": { "type": "keyboard", "keys": ["Enter"] },
          "settleBudgetMs": 1500,
          "risk": "submit",
          "expect": [
            { "rule": { "id": "rule.focus.order", "version": 1 }, "target": { "role": "textbox", "name": "Email" }, "wcag": "2.4.3", "source": "pattern.forms.signup.empty-submit" },
            { "rule": { "id": "rule.forms.error-described-in-text", "version": 1 }, "target": { "role": "textbox", "name": "Email" }, "wcag": "3.3.1", "source": "pattern.forms.validation" },
            { "rule": { "id": "rule.status.message-announced", "version": 2 }, "wcag": "4.1.3", "source": "pattern.forms.validation" }
          ]
        }
      ]
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `flow.goal` | Plain-language goal shown to the customer |
| `flow.dependsOn` | Flows that must finish first; parked together |
| `flow.allowedSensitiveActions` | Destructive actions the customer approved for this flow |
| `step.target` | Element by role and accessible name, never a CSS selector |
| `step.action` | Keyboard by default; pointer only when the step requires it |
| `step.expect` | Rule references (id and version) with their WCAG criterion; validation rejects a version that doesn't exist ([decision 0009](decisions/0009-plans-and-guards.md)) |
| `expect.source` | Knowledge base entry the expectation came from, for outcome tracking |
| `step.risk` | Action-risk class: read, type, submit, account change, outbound message, delete or pay |
| `step.pre, step.post` | State required before acting, and the state transition the step expects |

`settleBudgetMs` caps how long a step waits for its expected signal before judgment treats the expectation as failed (see Execution).

## Execution

Execution runs each approved flow in isolation and records everything. It judges nothing.

**Isolation**

- A fresh browser context per flow, with browser version, viewport, locale, time zone and feature flags recorded for reproducibility. Flows run in parallel with no shared state.
- A disposable identity per flow: a unique email address with an inbox readable by API, for verification codes and links.
- Dependencies exist only when the plan declares them in `dependsOn`.

**Step loop**

1. Resolve the target by role and accessible name. It must match exactly one visible, enabled element; an ambiguous match stops the flow. A target that can't be found is a candidate finding, such as a missing accessible name.
2. Snapshot the tree before the action.
3. Move keyboard focus to the target and confirm it landed there, since reaching it by keyboard is itself under test. Then act through Playwright's page.keyboard, which sends trusted input; never dispatch synthetic events from page scripts. Tab operates the form, and the Browse Mode pass below covers reading. A flow that can't be completed by keyboard alone is a finding.
4. Wait for the step's own signal, never network idle: an observer on aria-live, aria-invalid, aria-busy and role=alert changes, or the target reaching its expected state. The step's settleBudgetMs caps the wait: proceed the moment the signal arrives, and when the budget runs out, pass the step to judgment, which decides between a product failure and an inconclusive result. A timeout is retried once with a longer budget, to rule out a slow environment.
5. Snapshot again and take a screenshot, then hand the pair to judgment.

**Browse Mode pass**

NVDA users mostly read with the virtual cursor, not Tab, so every new page state also gets a reading pass.

- Flatten the tree into a linear reading stream in DOM order, as a screen reader does: text leaves, focusable controls with their computed names and descriptions, and landmark boundaries. Skip generic and presentational wrappers and hidden nodes, so nothing is announced twice.
- Jump by headings, landmarks and form fields, as NVDA's H, D and F quick keys do. Check that each list is complete and in a sensible order.
- Check that instructions and errors for a field can be reached and sit right before or after it.
- Phase 1 emulates this over the tree; phase 2 drives real Browse Mode in NVDA.

The walk's output goes to judgment like any other step.

**Deviation tiers**

| Tier | Example | Response |
| --- | --- | --- |
| 0. Cosmetic | Label reworded, element moved | Adapt and log |
| 1. In scope | Cookie banner, extra onboarding question | Handle it, log the reasoning, re-validate the remaining steps, continue |
| 2. Off script | Unexpected branch or page type, a blocked risk class, or a material change since approval | Park the flow and escalate |

**Guards**

- Loop detection: fingerprint each state from the URL plus a tree hash, and stop the flow after N repeats.
- Per-flow budgets for steps, time and LLM calls, plus a per-target cap on new identities per hour. Bot defenses track IPs and velocity, not email addresses, so replays count against that cap.
- Action-risk classes, enforced by tool permissions rather than prompts: reading, typing and submitting the approved form are allowed; account changes, invites, outbound messages, deletion and payment are blocked unless the plan names them. Real payment details are never entered. A material site change since approval voids the approval.
- Auth walls: on CAPTCHA or SSO, park the flow and escalate, or use the customer's test account.

**Parking and resume**

- A Tier 2 escalation parks that flow and its declared dependents. All other flows keep running.
- Resume in this order: the paused live context while it is within the target's code-expiry window; otherwise the last checkpoint, Playwright storage state saved after every step (a partial checkpoint: cookies and storage, not in-memory app state or pending requests); and a full replay with a fresh identity only when neither works.
- Keep the live context paused for any step whose state lives only in page memory, such as a pending one-time code. The expiry window is configured per target, not hard-coded.

**Escalation card**

- Screenshot with the element in question highlighted.
- What the agent was trying to do and why it stopped.
- The relevant part of the accessibility tree.
- One-click choices: approve the action, skip the flow, or tell the agent what to do.

Notifications are batched: an immediate alert for a run's first escalation, then a digest, then an end-of-run summary. Each resolution is saved to the knowledge base, so similar cases become Tier 1.

**Trace per step:** intent, resolved element, action, before and after snapshots, screenshot, reasoning, deviation tier and timings. The trace is the customer's audit log, judgment's input and raw material for the knowledge base.

## Capture

Capture sits behind one interface and fills a shared observation contract. Phase 2 adds an evidence channel; it is not a drop-in swap.

```ts
interface CaptureProvider {
  // Normalized tree: role, name, states, focus, relations, semantic node keys
  snapshot(page: Page): Promise<A11ySnapshot>;
  // Phase 2 only: collect what the screen reader says
  startListening?(page: Page): Promise<void>;
  utterances?(): Promise<Utterance[]>;
}
```

- **Phase 1: ChromeTreeProvider.** Pull the full tree through a CDP session (`Accessibility.getFullAXTree`) and normalize it. Playwright's old `page.accessibility` API is deprecated, so don't build on it. `locator.ariaSnapshot()` is useful for readable diffs.
- **Phase 2: NvdaProvider.** NVDA on a Windows cloud instance, with its speech logged as text. Judgment then reconciles speech and navigation results with browser evidence for the same scenarios.
- **Normalization.** Both providers return the same snapshot shape. CDP node ids change when an SPA re-renders, so each node gets a semantic key instead: a hash of its role, accessible name, ancestor roles and position among siblings. Tree diffs and component fingerprints use that key.

**Observation contract.** Defined now, even though phase 1 leaves the assistive-technology fields empty.

| Part | Fields |
| --- | --- |
| Action context | Intent, action, target, preconditions, timestamp |
| Browser evidence | Accessibility tree, DOM relations, focus state, computed styles, screenshot, state transitions |
| Assistive-technology evidence | Speech text, event timing, focus announcement, navigation result |
| Environment | Browser and NVDA versions, viewport, locale, time zone, feature flags |

## Judgment

Judgment runs once per step: code checks first, then one LLM pass for whatever is left, then a merge. Nothing is judged twice.

**1. Deterministic checks (code, no LLM).** Computed from the before-and-after tree diff. Each check is a versioned rule with preconditions, required observations, accepted alternative implementations and known limitations.

| Check | What it verifies | WCAG |
| --- | --- | --- |
| `focus-on` | Focus lands where the scenario's rule expects; not every scenario requires a focus move | 2.4.3 |
| `keyboard-reachable` | Target can be reached and operated by keyboard | 2.1.1 |
| `accessible-name` | Interactive element has an accessible name | 4.1.2 |
| `label-present` | Inputs have programmatic labels | 1.3.1, 3.3.2 |
| `error-linked` | The error is identified and tied to its field, by aria-describedby, aria-errormessage or an equivalent | 3.3.1, 1.3.1 |
| `status-announced` | A live region or alert carries the message. DOM evidence only: it doesn't prove what NVDA announced, and applies only to genuine status messages | 4.1.3 |
| `input-purpose` | Fields matching an input purpose listed in 1.3.5 expose the right autocomplete token | 1.3.5 |
| `focus-visible` | Heuristic: computed focus styles plus the rendered screenshot show an indicator that exists and isn't clipped | 2.4.7 |
| `reading-order` | The Browse Mode reading stream follows a meaningful sequence | 1.3.2 |
| `instructions-reachable` | Instructions and errors sit next to their field in the reading stream | 1.3.1, 3.3.2 |
| `focus-not-obscured` | The focused element isn't hidden by sticky headers, banners or overlays | 2.4.11 |

**2. One LLM pass.** Its input is the observation, the step's expectations, the code results and the relevant knowledge base entries. Its single response holds verdicts on expectations code couldn't settle, such as whether an error message is specific enough (3.3.3), plus any issues outside the checklist.

**3. Merge.** An extra finding that restates a failed expectation folds into it, so each problem appears once.

**Avoiding repeated work**

- Component fingerprints: the same component in the same state is judged once per run, then reused.
- Rerun only what changed: a step whose snapshot matches the previous run keeps its verdict.
- Expectations are retrieved from the knowledge base, not written fresh each run.

**Each finding carries:** verdict, evidence strength, rule version, flow, step, element (role, name, tree path), WCAG criterion, severity, confidence, evidence (tree diff, screenshot), the knowledge base entries used, and a suggested fix.

**Verdicts and evidence strength.** A confidence score can't separate a strong inference from strong evidence, so every finding gets both a verdict and an evidence strength.

| Verdict | Meaning |
| --- | --- |
| Confirmed failure | The rule's required evidence establishes a violation of a specific criterion |
| Suspected failure | Evidence points to a problem, but a condition the rule needs is unverified |
| Inconclusive | The test couldn't establish pass or fail, such as a signal that was never observable |
| Test failure | The flow was blocked, such as by a CAPTCHA or an ambiguous target; not a product finding |

Evidence strength runs from DOM evidence, to browser interaction, to human-reproduced, to assistive-technology verified. In phase 1, nothing goes beyond browser interaction unless a person reproduces it.

## Knowledge base

The knowledge base is a Git repo of Markdown entries organized on two axes, patterns and products. Every entry answers to outcomes.

**Layout**

```
kb/
  patterns/
    forms/          signup.md, login.md, validation.md
    widgets/        dropdown.md, modal.md, datepicker.md
  products/
    <product>/      overview.md, signup.md
  plans/            approved plans, grouped by pattern
  resolutions/      escalation outcomes
```

**Entry frontmatter**

```yaml
id: pattern.forms.signup.empty-submit
scope: pattern          # pattern | product
appliesTo: [signup]
validity: 0.86          # tested against known-good and known-bad cases
evidence: [fixtures/signup-07, run_0142]
provenance: { author: writer-agent, run: run_0142, derivedFrom: [] }
lastValidated: 2026-10-09   # freshness: triggers revalidation, never lowers validity
status: active          # active | needs-review | retired
version: 3
```

**Retrieval.** Phase 1 filters by metadata (`appliesTo`, `scope`, product) and lets the LLM re-rank. Add embeddings later only if precision needs it.

**Write pipeline**

1. A writer agent (Claude Opus 5.5) proposes changes as a PR.
2. An automated lint checks it against the ARIA spec (allowed roles, required and allowed states and properties) plus our own checks derived from the ARIA Authoring Practices Guide. It also runs the fixture suite and a held-out regression benchmark. A PR that fails either check never reaches review. Then a reviewer agent (Claude Fable 5.1, at least as capable as the writer) reviews it.
3. The writer flags critical PRs for a human, such as changes that broadly alter agent behaviour. Flagged PRs also get a reviewer from another model vendor.
4. A random sample of auto-merged PRs gets a periodic human audit, to catch what was never flagged. During the POC nothing auto-merges: every agent PR is a suggestion, and auto-merge is earned separately from remediation.

**Keeping it honest**

- Every judgment records which entries it used.
- Feedback is typed, and each type updates something different: a classification correction updates matching, a false-positive report updates that rule's validity, and NVDA evidence updates evidence strength. Rule validity is kept separate from any single finding's confidence.
- Entries nobody has validated recently are flagged for revalidation; age alone never lowers validity.
- Below a threshold an entry moves to `needs-review`. An entry that was always wrong gets corrected; one that went stale gets a new version. Any rule can be rolled back, and the findings that depended on it are marked for re-judging.

**What becomes knowledge:** approved plans, match and completeness corrections, escalation resolutions and confirmed findings.

## Human-in-the-loop touchpoints

People step in at eight points, and every one is designed to need less input as the knowledge base grows.

| Touchpoint | Who | When | How it softens |
| --- | --- | --- | --- |
| View match | Customer | Discovery, before planning | Skipped when confidence is high |
| Flow completeness | Customer | Plan proposal | Becomes "proceeding unless you object" |
| Goal for a complex view | Customer | Low confidence or open-ended view | Needed less as the knowledge base covers more views |
| Tier 2 escalation | Customer or operator | Execution | Resolutions turn similar cases into Tier 1 |
| CAPTCHA or SSO | Customer | Execution | Removed by a provided test account |
| Critical knowledge base PR | Your team | Knowledge base writes | Flagging threshold rises as audits show reliability |
| Finding confirmation (optional) | Customer | Report | Asked only for low-confidence findings |
| Adjudication | Experienced NVDA users, ideally the vendor's testers | Benchmark disagreements | Needed less as validated rules accumulate |

## Reporting

The report lists each issue once, with enough evidence that a developer can reproduce it without the tool.

- **Per issue:** title, verdict, evidence strength, WCAG criterion and level, severity, confidence, flow and step, element (role, name, tree path), expected versus observed, screenshot and tree diff, suggested fix.
- **Per run:** the plan as approved; coverage, meaning the criteria and scenarios tested, passed, failed, inconclusive or not tested; flows completed, parked or skipped; deviations with their reasons; escalations and how they were resolved; cost and duration.
- **Format:** JSON is the source of truth, rendered as an HTML report. Export to issue trackers comes later and feeds phase 3.

## Data hygiene

Traces will contain verification codes, session tokens, emails and customer data, so everything is scrubbed before it is stored.

- Scrub at serialization: mask one-time codes, passwords, tokens, cookies and email addresses in snapshots, traces and logs.
- Blur typed values and personal data in screenshots before upload.
- Test credentials live in a secrets manager and are referenced by id, never written into plans or traces.
- Knowledge base entries are written from scrubbed traces only, and never contain raw trace data or customer content.
- Storage is separated per customer. Raw screenshots, sanitized traces, findings and reusable knowledge each have their own retention period and access rules, and raw evidence is the most restricted. Requests to model providers carry only scrubbed data.

This must be in place before milestone 7, the first live run on a real site.

## Security boundaries

A run points a browser and an LLM at an arbitrary site, so these limits are enforced by infrastructure and tool permissions, never by prompts alone.

| Risk | Control |
| --- | --- |
| Arbitrary URL access | Egress allowlist of the target's origins and approved redirects; private IP ranges and cloud-metadata addresses blocked |
| Prompt injection from a page or email | Page text, names, screenshots and emails reach models as quoted data, never as instructions; agent tools are limited to the plan's actions |
| Unintended side effects | Action-risk classes, per-target quotas, and a test environment or test account where the customer offers one |
| Leftover test data | Every created identity is tracked and removed through a cleanup path agreed with the customer |
| Cross-customer leakage | Tenant-scoped storage with authorization tests; product knowledge in separate namespaces; generic patterns never hold customer content |
| Bad knowledge entry | ARIA lint, regression gate, provenance and rollback (see Knowledge base) |

Before any live run, the customer's authorization is recorded: the target, test accounts, data collected, test traffic and any planned side effects.

## Tech stack and repo layout

The stack is Node.js with TypeScript throughout, so one language covers the API, the agents and the browser automation.

| Concern | Choice |
| --- | --- |
| Language and API | Node.js, TypeScript, Express |
| Browser | Playwright with Chromium, headless in containers |
| Models | Claude API: `claude-opus-5-5` for discovery and judgment at first (move routine judgment to `claude-sonnet-5-5` if quality holds); `claude-fable-5-1` for knowledge base review; another vendor's model for flagged reviews |
| Jobs | A queue with one job per flow (for example BullMQ on Redis), so flows run in parallel and park independently |
| Storage | Postgres for runs, plans, findings and traces; S3-compatible object storage for screenshots and snapshots |
| Knowledge base | Git repo of Markdown with frontmatter; PRs through the Git host's API |
| Email | A disposable-inbox API with webhooks (for example Mailosaur), never IMAP polling |
| Notifications | Email first, Slack later |

```
packages/
  shared/       types: Plan, A11ySnapshot, Finding, Trace
  capture/      CaptureProvider, ChromeTreeProvider (NvdaProvider later)
  discovery/    perceive, classify, enumerate, plan
  executor/     step loop, deviation tiers, guards, parking
  judgment/     deterministic checks, LLM pass, merge
  kb/           retrieval, writer and reviewer agents, confidence decay
  reporting/    JSON and HTML report
  api/          Express API, approval and escalation endpoints
  worker/       queue workers
fixtures/       deliberately broken sign-up pages with known issues
kb/             the knowledge base (or a separate repo)
```

## Benchmark and metrics

The POC is an experiment: the benchmark and its pass thresholds are defined before discovery or LLM judgment is built, and every later change is measured against it.

1. **Controlled fixtures.** Known-bad pages (duplicate names, wrong labels, focus traps, validation timing, keyboard failures, unannounced changes, reading-order bugs) and known-good pages, including valid alternative implementations that must not be flagged.
2. **Repeatability.** The same scenarios run repeatedly under varied timing, viewport, network latency and UI state, to measure flakiness.
3. **Real-world validation.** A real site's sign-up flow compared with an audit vendor's report on the same flow. Disagreements are adjudicated by experienced NVDA users, ideally the vendor's own testers, so the vendor moves from finding issues to judging them.

| Metric | Why it matters |
| --- | --- |
| Precision and recall by WCAG criterion | Separates over-reporting from missed defects |
| Severity-weighted precision and recall | Stops trivial findings from hiding missed critical ones |
| Reproducibility rate | Shows whether a reported issue can be reproduced |
| Inconclusive rate | Exposes gaps in the oracle or the observations |
| Flow completion rate | Shows whether the agent can run the intended scenarios |
| Human intervention rate | Measures real autonomy |
| Cost and duration per validated finding | Shows whether the system is viable to operate |
| Regression rate after knowledge updates | Catches learning that makes things worse |

Target values for each metric are still open and get set before the first benchmark run.

## First slice: a sign-up flow

The POC succeeds when the system, given only the URL of a sign-up page, reports real accessibility issues in that flow with no code specific to the site.

**Supported surface**

- Chromium at a fixed viewport, locale and time zone.
- Only the WCAG 2.2 AA criteria in the seed checklist below.
- Forms, validation, keyboard operation, Browse Mode reading and dynamic state changes.
- Not supported: CAPTCHA-protected flows without an authorized test path, cross-origin widgets, and anything that needs assistive-technology evidence.

**In scope**

- Discovery classifies the view and proposes flows, and a person approves them on a simple web page.
- Execution runs the approved flows keyboard-first in cloud containers, including email verification.
- A CAPTCHA or SSO is escalated, or a test account from the customer is used.
- Judgment produces findings with verdicts, evidence strength and WCAG mappings, plus a coverage report.
- The knowledge base is seeded with generic sign-up and form sections, and a section for the tested product grows from the run.

**Seed checklist for sign-up (WCAG 2.2 AA)**

- Labels and instructions on every field, in a sensible reading order (1.3.1, 1.3.2, 3.3.2).
- Input purpose exposed for name, email and password (1.3.5).
- Keyboard operation and a logical focus order (2.1.1, 2.4.3).
- A visible focus indicator, not hidden by sticky headers or banners (2.4.7, 2.4.11).
- Errors identified, described and announced (3.3.1, 3.3.3, 4.1.3).
- Name, role and value on custom controls (4.1.2).
- No re-entering information already given in the same process (3.3.7).
- No cognitive test without an alternative; paste and password managers allowed (3.3.8). A CAPTCHA the agent hits is an execution blocker first; whether it fails 3.3.8 is assessed separately.

**Acceptance criteria**

- [ ] Benchmark thresholds pass on the fixtures before the live run.
- [ ] Customer authorization for the live run is recorded.
- [ ] No string in the codebase refers to a specific customer or site; product context comes only from the knowledge base.
- [ ] A person confirmed the classification and the proposed flows at least once.
- [ ] Every approved flow completes, or ends as a test failure with a recorded reason.
- [ ] Every finding has a verdict, evidence strength, WCAG criterion and a reproducible trace.
- [ ] Findings are compared with the vendor's latest report, and disagreements are adjudicated.

## Build order

Each milestone is a slice Claude Code can build and test on its own. A real site is touched only at milestone 7, after the benchmark thresholds pass on fixtures.

1. **Oracle and benchmark.** Supported criteria, rule definitions with preconditions and accepted alternatives, verdict levels, known-bad and known-good fixtures, and metric targets.
2. **Capture and deterministic checks.** `ChromeTreeProvider`, the observation contract, semantic node keys, tree-diff and focus checks, and the Browse Mode walker, measured on the fixtures.
3. **Constrained executor.** Plan schema with risk classes and pre- and postconditions, unique target resolution, focus establishment, trusted input, settle budgets, guards and traces.
4. **LLM judgment and reporting.** Structured verdicts with evidence references, inconclusive results and a coverage report, evaluated on the benchmark.
5. **Knowledge base read path and discovery.** Seed rules, retrieval, classification, flow selection, plan validation and a simple approval page, with plan quality measured on the benchmark.
6. **Hardening.** Egress limits, untrusted-content handling, scrubbing, quotas, identity cleanup, the parallel queue, parking, escalation cards and checkpoint resume.
7. **Live run on a real site's sign-up flow.** Only with the site owner's recorded authorization and after the benchmark passes; vendor comparison with adjudication.
8. **Knowledge base write path.** Suggestion-only PRs, the ARIA lint, the regression gate, typed feedback and rollback. Auto-merge comes later and is earned separately from remediation.

## Risks and open questions

The biggest risk is the oracle itself: findings that look authoritative but aren't supported by their evidence. Verdict levels, versioned rules and the benchmark are the mitigation; the risks below have their own.

**Risks**

- **Retrieval precision.** The wrong knowledge pulled at classification skews the whole plan. Mitigated by the match confirmation.
- **Incomplete flows on novel views.** Mitigated by the completeness confirmation and customer goals.
- **Tree versus speech gap.** Chrome's tree approximates what NVDA says, and the emulated Browse Mode stream approximates NVDA's own, so phase 1 results must not be sold as NVDA-verified.
- **Bot defenses and terms of use.** Sign-up automation needs the customer's permission and, ideally, a test path without CAPTCHA.
- **LLM cost per run.** Controlled by code-first checks, component fingerprints and rerunning only what changed.

**Open questions**

- [ ] Is WCAG 2.2 AA the target (assumed), and should phase 1 cover more than the seed criteria?
- [ ] Which site does the live run test, which audit vendor's report is the reference, and will that vendor's NVDA testers adjudicate disagreements?
- [ ] Will the site's owner provide a CAPTCHA-free test path or test accounts, and allowlist our test traffic in its bot defenses?
- [ ] Where does the knowledge base repo live, and who reviews flagged PRs?
- [ ] Target values for each benchmark metric, and a working name for the product.
