# Ally AI

An autonomous accessibility testing agent. Give it a product URL; it explores the product the way a keyboard and screen-reader user would and reports WCAG 2.2 AA issues, each with a verdict, the evidence behind it and the rule it was judged by.

- Design: [docs/architecture-brief.md](docs/architecture-brief.md)
- POC spec and benchmark: [docs/poc-spec.md](docs/poc-spec.md)
- Decisions: [docs/decisions/](docs/decisions/)
- Working notes for Claude Code: [CLAUDE.md](CLAUDE.md)

Status: milestone 1 (oracle and benchmark) built. Plan: [docs/plans/milestone-1-plan.md](docs/plans/milestone-1-plan.md).

## What's here

| Path | Contents |
| --- | --- |
| `packages/shared` | The verdict and evidence contract (`Finding`, `TestFailure`, `CoverageEntry`), the phase 1 criteria and their caps, and `validateFinding`, which enforces the schema's rules in code |
| `packages/kb` | Loads and validates rule files |
| `kb/rules` | The 18 versioned rules: the only place that decides what counts as a failure ([format](kb/rules/README.md)) |
| `fixtures` | 20 benchmark pages with `expected.json` and Chromium self-checks ([index](fixtures/README.md)) |
| `packages/benchmark` | Validates the suite and scores results files against it, per criterion and against the spec's targets |

## Development

Node.js 22.12 or later.

```sh
npm install
npm run typecheck
npm test                     # unit tests
npm run test:fixtures        # fixture self-checks in Chromium
npm run bench -- validate    # rules and fixtures
npm run bench -- score <results.json>... [--baseline scorecard.json] [--out scorecard.json]
```

`score` exits with 0 when every measurable target passes, 1 when a target fails or a regression appears, and 2 on invalid input. Synthetic results files for trying it out are in `packages/benchmark/test/data/results/`.
