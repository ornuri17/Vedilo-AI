# Ally AI

An autonomous accessibility testing agent. Give it a product URL; it explores the product the way a keyboard and screen-reader user would and reports WCAG 2.2 AA issues, each with a verdict, the evidence behind it and the rule it was judged by.

Ally AI is the product. It is built by Or's agent team, [Nuri's Agents](https://github.com/ornuri17/nuri-agents): the builder agents (PM, tech lead, designer, engineer, reviewers and the rest) plan, write and review it. Market, competitor and customer questions are about Ally AI, not about the agents.

- **What it does today:** [docs/product-tour.md](docs/product-tour.md)
- **How it works today:** [docs/architecture.md](docs/architecture.md)
- **Something to show:** [docs/demo](docs/demo/README.md), a page that replays real runs
- **What a report says about all 55 criteria:** [docs/features/criteria-ledger.md](docs/features/criteria-ledger.md)
- Original design: [docs/architecture-brief.md](docs/architecture-brief.md)
- POC spec and benchmark: [docs/poc-spec.md](docs/poc-spec.md)
- Decisions: [docs/decisions/](docs/decisions/)
- Working notes for Claude Code: [CLAUDE.md](CLAUDE.md)

Status: milestones 1 to 3 are done. Milestone 4 (LLM judgment and reporting) is measured, with 0 regressions on the 29 fixtures, every seeded defect detected and every measurable target met ([benchmarks/m4](benchmarks/m4/README.md)). CI replays recorded model answers, so it does not test the live model. The 5-run stability of the two model rules is measured live: 98.7% of checks keep the recorded verdict, meeting the 95% bar, with 3.3.3 alone at 93.8% ([stability](benchmarks/m4/stability.md), [decision 0028](docs/decisions/0028-model-rule-stability.md)). Plans: [milestone 1](docs/plans/milestone-1-plan.md), [milestone 2](docs/plans/milestone-2-plan.md), [milestone 2 PR B](docs/plans/milestone-2-pr-b-plan.md), [milestone 3](docs/plans/milestone-3-plan.md), milestone 4 (issue #12).

## What's here

| Path | Contents |
| --- | --- |
| `packages/shared` | The verdict and evidence contract (`Finding`, `TestFailure`, `CoverageEntry`), the observation contract (`A11ySnapshot`, `Observation`), the plan schema with `validatePlan` and the trace (`TraceStep`), the phase 1 criteria and their caps, and `validateFinding`, which enforces the schema's rules in code |
| `packages/capture` | `ChromeTreeProvider`, semantic keys, diffs, settle, target resolution, probes, the Browse Mode walker and scrubbed evidence storage ([decision 0005](docs/decisions/0005-capture-and-observation.md)) |
| `packages/judgment` | The deterministic checks, one per rule version, and the pipeline that folds their results into validated findings and coverage ([README](packages/judgment/README.md), [decision 0006](docs/decisions/0006-judgment-pipeline.md)) |
| `packages/kb` | Loads and validates rule files, the severity map and the guards (`kb/guards`) |
| `packages/discovery` | Reads a view (fields, submit control, dialog openers), recognises what kind of page it is, picks the tests and writes the plan. Generates values by purpose |
| `packages/approval` | The `discover` command: `plan` a page, `approve` the plan, `run` exactly what was approved |
| `packages/executor` | The constrained executor: runs approved plans under guards and writes a trace per step ([README](packages/executor/README.md), [decision 0009](docs/decisions/0009-plans-and-guards.md)) |
| `packages/reporting` | The report in JSON and HTML, for a page or a site, and the comparison of two reports |
| `packages/audit` | `audit(page)` and `auditStep(page, action)` for a team's own Playwright tests, and the `ally-ai` command ([README](packages/audit/README.md)). `action.yml` runs it on pull requests |
| `packages/site` | Crawls a site on this machine, groups its pages by layout, tests them and compares them |
| `packages/adjudication` | A blind review of Ally's findings beside a person's audit ([README](packages/adjudication/README.md)) |
| `kb/rules` | The 24 versioned rules: the only place that decides what counts as a failure ([format](kb/rules/README.md)), plus the derived rule-to-fixture index `coverage.json` |
| `kb/criteria` | All 55 WCAG 2.2 A and AA criteria and what Ally can do about each |
| `kb/patterns`, `kb/guards` | Kinds of page with the tests each gets, and the limits every run keeps |
| `kb/severity` | The versioned severity map: a default per rule and the keyboard-blocking escalation ([README](kb/severity/README.md)) |
| `fixtures` | 48 locked benchmark pages with `expected.json` and Chromium self-checks, the reference planner, and the harness that runs its plans through the executor ([index](fixtures/README.md)) |
| `packages/benchmark` | Validates the suite, serves fixture pages for runs, and scores results files against the suite, per criterion and against the spec's targets |
| `benchmarks/m2` | The milestone 2 measurement: raw results at two viewports, the scorecard and the report |
| `benchmarks/m3` | The milestone 3 measurement, and the baseline it was compared with |
| `benchmarks/m4` | The milestone 4 measurement with the model rules, and CI's baseline |

## Test a page

The page has to be served on your own machine: other addresses are refused today.

```sh
npm run discover -- plan --url http://127.0.0.1:<port>/<page> --out runs/<id>
npm run discover -- approve --dir runs/<id> --answers <answers.json> --by <name>
npm run discover -- run --dir runs/<id>
```

The report is `runs/<id>/report.html`. [The product tour](docs/product-tour.md) shows each step and the other ways in.

## Development

Node.js 22.12 or later.

```sh
npm install
npm run typecheck
npm test                     # unit tests, no browser
npm run test:browser         # capture, judgment, executor and harness tests on inline pages, and fixture self-checks, in Chromium
npm run test:fixtures        # fixture self-checks only
npm run fixtures:run -- --viewport 1280x800 --out runs/<id>/results.json [--only fx-01,fx-02] [--jobs 4]
npm run bench -- validate    # rules, fixtures and the rule coverage index
npm run bench -- coverage    # regenerate kb/rules/coverage.json after changing an expected.json
npm run bench -- score <results.json>... [--baseline scorecard.json] [--out scorecard.json]
npm run bench -- lock        # rewrite fixtures/fixtures.lock.json after adding a fixture
```

`score` exits with 0 when every measurable target passes, 1 when a target fails or a regression appears, and 2 on invalid input. Synthetic results files for trying it out are in `packages/benchmark/test/data/results/`.
