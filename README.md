# Ally AI

An autonomous accessibility testing agent. Give it a product URL; it explores the product the way a keyboard and screen-reader user would and reports WCAG 2.2 AA issues, each with a verdict, the evidence behind it and the rule it was judged by.

- Design: [docs/architecture-brief.md](docs/architecture-brief.md)
- POC spec and benchmark: [docs/poc-spec.md](docs/poc-spec.md)
- Decisions: [docs/decisions/](docs/decisions/)
- Working notes for Claude Code: [CLAUDE.md](CLAUDE.md)

Status: milestone 1 (oracle and benchmark) done. Milestone 2 (capture and deterministic checks) in progress: the capture layer is built and the checks come next. Plans: [milestone 1](docs/plans/milestone-1-plan.md), [milestone 2](docs/plans/milestone-2-plan.md).

## What's here

| Path | Contents |
| --- | --- |
| `packages/shared` | The verdict and evidence contract (`Finding`, `TestFailure`, `CoverageEntry`), the observation contract (`A11ySnapshot`, `Observation`), the phase 1 criteria and their caps, and `validateFinding`, which enforces the schema's rules in code |
| `packages/capture` | `ChromeTreeProvider`, semantic keys, diffs, settle, target resolution, probes, the Browse Mode walker and scrubbed evidence storage ([decision 0005](docs/decisions/0005-capture-and-observation.md)) |
| `packages/kb` | Loads and validates rule files |
| `kb/rules` | The 18 versioned rules: the only place that decides what counts as a failure ([format](kb/rules/README.md)), plus the derived rule-to-fixture index `coverage.json` |
| `fixtures` | 23 benchmark pages with `expected.json` and Chromium self-checks ([index](fixtures/README.md)) |
| `packages/benchmark` | Validates the suite, serves fixture pages for runs, and scores results files against the suite, per criterion and against the spec's targets |

## Development

Node.js 22.12 or later.

```sh
npm install
npm run typecheck
npm test                     # unit tests, no browser
npm run test:browser         # capture tests on inline pages and fixture self-checks, in Chromium
npm run test:fixtures        # fixture self-checks only
npm run bench -- validate    # rules, fixtures and the rule coverage index
npm run bench -- coverage    # regenerate kb/rules/coverage.json after changing an expected.json
npm run bench -- score <results.json>... [--baseline scorecard.json] [--out scorecard.json]
```

`score` exits with 0 when every measurable target passes, 1 when a target fails or a regression appears, and 2 on invalid input. Synthetic results files for trying it out are in `packages/benchmark/test/data/results/`.
