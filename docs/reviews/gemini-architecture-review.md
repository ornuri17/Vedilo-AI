# Architecture Review & Technical Assessment: Autonomous Accessibility Agent

**Evaluation of:** *Architecture Brief v1.0* (Oct 2026) · **Target:** the sign-up POC

## Executive summary: core strengths

The architecture brief outlines a disciplined, production-minded agent framework. Its three strongest pillars—product-agnostic design, deterministic code prior to LLM evaluation, and reproducible trace capture—avoid the common brittleness of generative UI agents. Below is targeted technical feedback focused on bridging the gap between Chrome tree emulation and real assistive technology dynamics.

## 1. High-impact gaps in navigation & perception

### A. Tab key vs. virtual cursor

Keyboard-first navigation (via Tab/Enter) only proves basic keyboard operability (WCAG 2.1.1). Real NVDA users navigate primarily via Browse Mode using virtual cursors (H for headings, F for forms, arrow navigation over static text). Testing focus alone leaves unannounced inline instructions and static containers completely untested.

### B. Unstable node IDs in SPAs

CDP's `Accessibility.getFullAXTree` does not provide persistent node identifiers across DOM re-renders. Dynamic React sign-up flows re-instantiate nodes on field blur, causing tree diffing and component fingerprinting to fail unless anchored to an explicit semantic hash algorithm.

## 2. Dynamic settle heuristics & timing risks

Relying on standard network idle and DOM mutation quietness introduces immediate flakiness in modern single-page applications. Client-side onboarding flows trigger long-polling sockets, streaming telemetry, and debounced validation timers (typically 300ms–500ms) that either hang the worker or cause premature capture before live-region alerts mount.

### Remediation for phase 1 capture

Replace generic network-idle timeouts with targeted mutation observers monitoring accessibility attributes (`aria-live`, `aria-invalid`, `aria-busy`, and `role="alert"`). Anchor step settle logic directly to the target control's expected state cycle rather than global document quiescence.

## 3. Execution engine & session state resilience

Replaying flows from step 1 upon escalation resume introduces friction during sign-up workflows. Replay will invalidate one-time email verification codes (OTPs), trigger bot rate-limiting, and bloat execution budgets. Stateful flows must adopt memory-checkpointed browser contexts with suspended keep-alive workers rather than blind end-to-end replay.

## 4. Judgment integrity & knowledge base safety

### Visual focus-ring noise (WCAG 2.4.7)

Screenshot diffing for focus visibility is prone to false positives from caret blinking, SVG rasterization, and anti-aliasing. Augment screenshot diffs with computed style checks for `:focus-visible`, outline width, and contrasting box-shadows.

### ARIA APG schema gate for KB PRs

Auto-merging agent-generated patterns risks codifying invalid ARIA assumptions. CI must validate proposed pattern entries against W3C ARIA Authoring Practices Guide schemas before merging into the core knowledge base.

## 5. Implementation roadmap & risk matrix

| Area / component | Severity | Observed vulnerability | Recommended remediation |
| --- | --- | --- | --- |
| Interaction Model (executor / capture) | CRITICAL | Tab-only navigation skips non-focusable reading text. | Add virtual tree-walker mode emulating NVDA Browse Mode navigation. |
| State & Resume (executor / worker) | HIGH | Replaying OTP sign-up steps burns single-use tokens. | Serialize storage state & preserve live browser contexts on Tier 2 pause. |
| Input Dispatch (executor) | MEDIUM | Synthetic JS keyboard events bypass a11y engine. | Enforce Playwright native OS-level keyboard events (`page.keyboard`). |
| Pattern Governance (kb / reviewer-agent) | MEDIUM | Hallucinated pattern PRs pollute shared knowledge. | Integrate strict W3C ARIA APG schema linters in KB review pipeline. |
| Identity Verification (infrastructure) | OPERATIONAL | Polling catch-all IMAP boxes stalls test queues. | Provision webhook-driven disposable inboxes (e.g. Mailosaur/Inbucket API). |

## Open question addition: PII & credential hygiene

Trace logs and S3 artifact buckets will capture verification codes, session tokens, and customer metadata. Prior to milestone 7 (the live run), implement automated data scrubbing on snapshot serialization to ensure no customer PII or auth secrets persist into the shared knowledge base.
