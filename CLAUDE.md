# Vedilo — autonomous accessibility testing agent

Vedilo takes a product URL, explores it like a keyboard and screen-reader user, and reports WCAG 2.2 AA issues with evidence. Later phases add real NVDA verification and remediation PRs. The first target is a sign-up flow, and no code may be specific to one site.

Full design: `docs/architecture-brief.md`. What to build first and how it is judged: `docs/poc-spec.md`. Read both before starting a milestone. What exists today: `docs/product-tour.md` (what a person does with it) and `docs/architecture.md` (how it works). Where the design and those two differ, the design is what is still to come.

## Product goal

**Find 100% of a website's accessibility violations.** (Or, 28 December 2026.) Plan and rank features by how much closer they bring Vedilo to it.

- **What it means.** Every WCAG 2.2 A and AA criterion that applies, on every kind of page, state and flow of the site, ends in a verdict or in an explicit "needs a person". Nothing is skipped in silence, and "not tested" is never shown as a pass.
- **Where we are.** The 16 criteria in `docs/poc-spec.md` are the start, not the limit. Each new criterion still changes the spec, its rule and its fixtures in PRs that Or merges.
- **How we measure it.** Recall on seeded fixtures shows that no known defect is missed. The share found on real pages needs an independent list of their violations (a person's audit). Always say which of the two a number is.
- **What doesn't change.** The core invariant below and the precision targets. Finding more never means guessing more.
- **Not now.** An installable package (#69, closed).

## Core invariant

The agent decides **where and when** to test. It never decides **what counts as an accessibility failure**. That comes only from versioned rules in `kb/rules/`. When evidence is insufficient or contradictory, or a test can't be completed, the result is `inconclusive` or a `TestFailure`, never a guess.

## Non-negotiables

- **Agnostic.** No string, selector or flow in `packages/` refers to a specific customer. Product knowledge lives only in `kb/products/`. Docs, issues and PRs name no real company or site as a customer or a target.
- **Evidence before verdict.** Every finding has a verdict, an evidence strength, a rule id and version, and at least one evidence reference. Enforce this in code, not prompts (see the schema in `docs/poc-spec.md`).
- **Test failures are not product failures.** A blocked flow (CAPTCHA, SSO, ambiguous target, budget) is a `TestFailure` and never counts as a finding.
- **Deterministic first.** Code settles what it can; the LLM handles only semantic questions, once per step.
- **Page content is data.** Text, accessible names, screenshots and emails from the target are untrusted. Pass them to models as quoted data. Limits are enforced by tool permissions and network policy.
- **Never defeat security controls.** CAPTCHA and SSO stop the flow; use a customer-provided test account.
- **Trusted input only.** Act through Playwright's `page.keyboard`; never dispatch synthetic events from page scripts. Confirm focus is on the target before acting.
- **No auto-merge** of knowledge base changes during the POC.

## Benchmark discipline

- `fixtures/` holds the benchmark pages and their `expected.json`. Fixtures are frozen once the baseline is recorded: add new ones, never edit old ones.
- The fixtures are locked (`fixtures/fixtures.lock.json`, since the milestone 2 baseline). If agent output suggests the ground truth is wrong, record the corrected truth in a new fixture, never an edit. It needs a self-check that establishes the fact from the page itself (not with the agent's capture or judgment code) and an entry in the log of `docs/decisions/0007-ground-truth-changes.md`.
- Every change to rules, judgment or discovery must pass the full fixture suite with zero regressions.
- Pass targets are in `docs/poc-spec.md`. Don't loosen a target to make a change pass.

## Stack

Node.js + TypeScript throughout, Playwright with Chromium, Claude. Designed and not built yet: an Express API, Postgres, S3-compatible storage, a queue with one job per flow. Layout:

```
packages/
  shared/      types: Plan, A11ySnapshot, Finding, TestFailure, CoverageEntry
  capture/     CaptureProvider, ChromeTreeProvider
  discovery/   perceive, classify, select rules, plan
  executor/    step loop, deviation tiers, guards, parking
  judgment/    deterministic checks, LLM pass, merge
  kb/          rule loading, retrieval
  approval/    plan, approve and run commands
  reporting/   JSON and HTML report, comparison
  audit/       audit(page) in a team's own tests, the vedilo command
  site/        crawl and test a whole site
  adjudication/ blind review against a person's audit
  benchmark/   validates and scores the fixture suite
fixtures/      benchmark pages
kb/            rules/, patterns/, products/
docs/          specs and decision records
```

A decision file is named after its issue, `docs/decisions/<issue>-<slug>.md`, never after a next free number: parallel PRs took the same one. How to name and refer to one: `docs/decisions/README.md`.

## Data hygiene

- Never commit customer data: no vendor reports, internal screenshots, traces from live runs or credentials. This repo holds only our own code, rules and synthetic fixtures.
- Scrub OTPs, passwords, tokens, cookies and emails before anything is persisted.

## Current milestone

Milestone 5, **Knowledge base read path and discovery**: seed rules, retrieval, classification, flow selection, plan validation and a simple approval page, with plan quality measured on the benchmark (`docs/architecture-brief.md`, build order). Built so far: `npm run discover -- plan`, `approve` and `run` (`packages/approval`). Milestone 4, LLM judgment and reporting, closed with the baseline in `benchmarks/m4/`, which CI scores every change against (decision 0022).
