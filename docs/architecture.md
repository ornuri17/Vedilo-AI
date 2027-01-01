# Architecture as built

How Vedilo works in the code today. [architecture-brief.md](architecture-brief.md) is the original design, and still says where the product is going. Where the two differ, this file is what exists.

**The idea everything follows from:** Vedilo decides where and when to test. It never decides what counts as a failure. That comes only from written, versioned rules, and when the evidence isn't enough the answer is "inconclusive" ([0001](decisions/0001-core-invariant.md)).

## A run, end to end

```mermaid
flowchart LR
  U([URL]) --> P[Perceive<br/>capture]
  P --> D[Classify and plan<br/>discovery]
  K[(Knowledge base<br/>rules, patterns, guards)] --> D
  D --> A{{A person approves}}
  A -- plan and its hash --> X[Act<br/>executor]
  K --> X
  X -- observations --> J[Judge<br/>judgment]
  K --> J
  J -. 2 rules .-> M[Model<br/>quoted text, closed answers]
  J --> R[Report<br/>reporting]
  X -- evidence and trace --> R
```

1. **Perceive** (`capture`). Reads Chrome's full accessibility tree over the DevTools protocol, plus facts from the page: boxes, styles, roles. Each element gets a key made from its role, name and place, so it is still the same element after the page redraws.
2. **Plan** (`discovery`). Code scores the page against the patterns in `kb/patterns` and picks the tests they list. Below 0.7 confidence it asks instead. No model is used.
3. **Approve** (`approval`). The approval holds a hash of the exact plan and the keys of its targets. An edited plan is refused, and so is a page that changed since.
4. **Act** (`executor`). Each test gets a fresh browser. Every step passes the guards, finds its target by role and name (exactly one match, or it stops), acts with real key presses, waits for the page to settle and records before and after.
5. **Judge** (`judgment`). One check per rule reads the recordings. `judge()` throws if a check gives a verdict its rule doesn't define, and folds repeats into one finding.
6. **Report** (`reporting`). `report.json` is the record, and `report.html` is drawn from it alone. It carries a ledger of all 55 criteria: each one's static status from `kb/criteria` and the rules, changed only by what this run's coverage shows. It adds no verdict, and no status reads as a pass ([0041](decisions/0041-criteria-ledger-report.md), [what it looks like](features/criteria-ledger.md)).

## Who decides what

| Question | Decided by |
| --- | --- |
| What kind of page is this, and what to test? | Code, from pattern files |
| May this run? | A person |
| May this step happen? | Code, from guard files |
| Did the page fail? | Code applying a rule, for 22 of 24 rules |
| Does this label or this error message make sense? | A model, for 2 rules: 2.4.6 and 3.3.3 |
| Is a suspected failure real? | A person |

**The model is boxed in** ([0010](decisions/0010-model-port-and-cassettes.md)). It gets quoted, scrubbed page text and fixed questions, and may only answer "meets", "does not meet" or "cannot tell" with a reason. Code turns that into pass, suspected or inconclusive, never confirmed. It has no tools, so a hostile page can't make it act. A run may ask at most 60 times.

**Frames of a page's media** ([#272](decisions/272-media-frames.md)). For the 1.2.x checks only, still frames of a video (sought to fixed times and drawn from its own picture, so every run gives the same frames) can go to the model as pictures after the quoted text, with the same closed answers. A cassette keeps their hashes, not the pictures. A frame is written to disk only as a screenshot when screenshots are on, or in the request log a recording names. The rules that use them aren't built yet.

**Answers are recorded.** The first answer to a question is saved in `packages/judgment/cassettes`, and CI replays it. A fixture run that asks a question with no recorded answer, or a stale one, names the page and the key and fails ([#239](decisions/239-cassettes-checked-in-the-fixture-run.md)). Tests are free and repeatable, and they don't show whether the live model has changed. That is measured apart: asked five more times, 98.7% of answers kept their verdict ([stability](../benchmarks/m4/stability.md)).

## How evidence becomes a verdict

```mermaid
flowchart TD
  O[Observation<br/>tree before and after, probes, focus, settle] --> C[Check for one rule version]
  RU[Rule file<br/>required evidence for each verdict] --> C
  C --> V{Does the evidence<br/>settle it?}
  V -- no --> I[Inconclusive]
  V -- yes --> F[Pass, suspected or confirmed]
  F --> G[validateFinding<br/>evidence cited, rule exists, cap respected]
  G --> S[Finding and coverage]
```

- **Every finding cites its evidence:** the tree before and after, the difference, and the log of the step. A finding with no evidence is rejected in code.
- **Caps.** Some criteria can't be proven from the tree alone. For 9 of the 18 the strongest answer is "suspected" until a person or a real screen reader confirms it (`packages/shared/src/scope.ts`).
- **Scrubbed when written.** Emails, codes, tokens and passwords are masked before anything reaches disk. Screenshots aren't blurred yet.

## What it will never do

Guards live in `kb/guards` and are checked by the executor before each step.

- **Pay or delete:** never, whatever the plan says. Inviting people or changing an account needs the plan to name it.
- **Pass a CAPTCHA or a single sign-on wall:** it stops and says so.
- **Run away:** 20 steps and two minutes per test, and it stops when the same page state comes back three times.
- **Leave your machine:** `discover` and `site` open only local addresses today.
- **Fake input:** no synthetic events. A test fails the build if any code tries.

## The parts

```mermaid
flowchart BT
  shared[shared<br/>types and contracts]
  kb[kb<br/>loads the knowledge base] --> shared
  capture[capture<br/>tree, probes, evidence] --> shared
  judgment[judgment<br/>checks and model port] --> capture & kb
  discovery[discovery<br/>classify and plan] --> judgment
  reporting[reporting<br/>JSON, HTML, compare] --> capture & kb
  executor[executor<br/>runs approved plans] --> discovery
  approval[approval<br/>plan, approve, run] --> executor & reporting
  site[site<br/>crawl and test a site] --> executor
  audit[audit<br/>inside your own tests] --> judgment & reporting
  adjudication[adjudication<br/>blind review] --> reporting
  benchmark[benchmark<br/>scores results] --> kb
```

About 33,000 lines of TypeScript in 12 packages, not counting tests. Outside the code:

| Folder | Holds |
| --- | --- |
| `kb/rules` | 24 rules, one file per version. A published version never changes |
| `kb/criteria` | All 55 criteria and what Vedilo can do about each |
| `kb/patterns` | Kinds of page and the tests each gets |
| `kb/guards`, `kb/severity` | Limits, and how serious each rule's failures are |
| `fixtures` | 48 made-up pages, each with its expected answers. Locked: new ones are added, none is edited |
| `benchmarks` | The baseline every change is scored against |
| `docs/decisions` | One file per decision |

## How quality is held

- **The benchmark is the judge.** Every change to code or rules runs all 48 pages in CI and fails on any regression or missed target ([0003](decisions/0003-benchmark-first.md), [0022](decisions/0022-milestone-4-baseline.md)).
- **The answers are out of reach.** The agent never reads `expected.json`, and the test server doesn't serve it.
- **Rules, fixtures, benchmarks and the spec are protected.** Only Or merges a change to them, so nobody can move the bar they are judged by.

## Coverage today

On 31 December 2026, of the 55 criteria:

- **18 are judged**, by 24 rules. One of them, 2.3.1 (flashing), can only be flagged: a clean recording covers only what was played, so it never reads as a pass.
- **28 more have checks written** that don't run yet, because their rule file isn't published. A rule is what makes a check count.
- **9 have nothing on the main branch yet.**

In all, 8 can only be flagged for a person, such as whether captions are accurate. `npm run bench -- validate` prints today's counts.

## The main decisions and why

| Decision | Why |
| --- | --- |
| Rules decide, never the agent ([0001](decisions/0001-core-invariant.md)) | An agent that invents its own checks can be wrong with confidence |
| Benchmark before the agent ([0003](decisions/0003-benchmark-first.md)) | Otherwise it is easy to build something convincing before knowing if it can be trusted |
| Say "tree analysis", not "screen reader tested" ([0002](decisions/0002-phase-1-is-tree-analysis.md)) | The tree is what a screen reader is given, not what it says |
| Plans are data, bound to an approval ([0009](decisions/0009-plans-and-guards.md)) | What ran is exactly what a person agreed to |
| Code first, one model call per step ([0012](decisions/0012-error-suggestion-pass.md)) | Cheaper, repeatable, and the model can't confirm a failure |
| All 55 criteria in every report ([0041](decisions/0041-criteria-ledger-report.md)) | "No problems found" must never hide what wasn't tested |
| Test one page of each kind in full ([0043](decisions/0043-site-coverage.md)) | A site's pages repeat, and so do their problems |

## In the design and not built

The API, the queue and workers, the database and object storage, live sites, signing in with a test account, resuming a stopped test, real NVDA speech, the knowledge base writing itself, and pull requests that fix problems. Runs are local commands that write folders.
