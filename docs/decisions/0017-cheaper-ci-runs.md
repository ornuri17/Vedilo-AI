# 0017 — CI runs that cost less and check the same things

Date: 2026-12-28 · Status: accepted (Or approved the plan; prepared by Claude in a cloud session)

**Why.** A run took 11 to 15 minutes, and GitHub rounds each job up to a whole minute. The 28 fixture pages went through the harness five times per run, one after the other (the suite at two viewports, the cassette coverage test at two, the audit parity test once), and every merge ran all of it again on content its PR had just passed.

**Decision.**

- **No second test of the same content.** A green PR run leaves an artifact `tested-<git tree>`, kept 3 days. The run on `main` looks for one with its own tree, from a green `ci.yml` run on the head of the PR that the commit merged (another PR could edit `ci.yml` and name any tree), and then finishes without the tests. It still tests when the merge changed `benchmarks/m3/scorecard.json` or `packages/benchmark/targets.json`, because a PR is scored against its base's copies and `main` against its own. Any doubt, an API error included, tests. A PR's own check never skips because of an artifact.
- **Side by side.** The browser test files run several at a time (`--fileParallelism` on the command line; the config, and a plain `npm run test:browser`, stay serial), and the two viewports of the fixture suite run at once. Each has its own Chromium and its own server on a free port.
- **Docs-only PRs** (only `docs/` and the Markdown files at the root) run the typecheck, the unit tests and the rule validation, and skip the browser tests and the fixture suite. Nothing those run reads these files.
- **Chromium's headless build only** is installed.

**Not done.** The two viewports of the cassette coverage test at once: tried, and the browser tests took the same 324 s, because the machine was already busy. `paths-ignore`: a commit with no check never merges, because the merge gate wants at least one. Fewer passes of the harness: the coverage and parity tests check different things about each pass, so folding them together would change the tests.
