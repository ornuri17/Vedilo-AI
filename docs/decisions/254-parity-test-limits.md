# Each fixture's two parity tests have a 180 s limit

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #254)

**Decision.** In `packages/audit/test/parity.ts`, both per-fixture tests (the initial view against the harness's initial-state flows, and the keyboard submit steps against the harness's submit steps) take an explicit limit, `PER_FIXTURE_LIMIT_MS` = 180 s, one constant in `parity.ts` used by both, so it holds for every page of all four parity files. The assertions, the floors on what was compared and the fixture ids from the fixtures folder are unchanged.

**Why.** With no limit of its own, a test is stopped at vitest's 60 s default (`vitest.browser.config.ts`). Since the CI jobs split (#237), the four parity files run side by side on one runner, and fx-44's initial-state test took 50 s on a normal runner and was stopped at 60 s on a slower one, on main at 5232eca and cecc190; fx-43 and fx-39 came close or over too. Each fixture's first test also waits for the harness run of that page, which is shared with its second test, so most of a page's time lands on whichever test runs first. 180 s is at least three times the slowest local time of either half (the times are in the PR), the same margin as #244. A page that truly hangs is still stopped by the step's 15-minute limit in `ci.yml`, which names it.
