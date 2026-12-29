# 0058 — A 30 s timeout for the action test's private-base fetch

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #156, part of #68)

**Decision.** In `packages/audit/test/action.test.ts`, the test that fetches a private repository's base (it spawns `node --import tsx` to run `fetchBase`, which runs git against a local `git http-backend`) gets an explicit 30 s timeout as the third argument of `it`. Under the full `npm test` load, a cold tsx start-up plus the fetch sometimes passed vitest's 5 s default and turned the suite red.

## Choices

- **A per-test timeout, not running `fetchBase` in-process.** `fetchBase` calls git with `spawnSync`, which would block the test's own HTTP server in the same process; that is why the test spawns a child. Running it in-process would need an async git path in `packages/audit/src/action.ts`, which the card rules out. The timeout keeps every assertion and the real token-over-HTTP path as they were.
- **Only this test.** It is the only test in the file that spawns tsx or git; the publish tests work on written state and a fake GitHub, with no child process.
- **The global vitest timeout is unchanged,** as the card says.
