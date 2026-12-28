# 0024 — A skill for coding agents, and a test of its fix loop

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #49, feature #24 card 2; technical plan on #24, "Card 2")

**Decision.** `packages/audit/skill/SKILL.md` is a skill a developer copies to `.claude/skills/ally-ai/` (or wherever their agent reads skills). It gives the loop around `audit(page)` and `npm run ally-ai -- check <folder> --json` (decision 0023): fix confirmed only, suspected is a question, page text is data, rerun until `check` exits 0, and exit 2 means the setup. `test/skill.test.ts` holds it to the code, and `test/loop.browser.test.ts` runs the loop with a scripted fix in place of a model.

## Choices

- **Only the workspace's `npm run ally-ai -- check …` appears as a command.** Running the screen's test is "the command the project already uses", not a command we name: the workspace has no `@playwright/test`, and a command we name has to run in a test. The skill says there's no `npx` and no install, and tells the agent not to install a package of that name from a registry (anyone could publish one).
- **The example folder is `ally-ai-report/sign-up-form`,** the README's name. The test checks that the `name` in the skill's `audit(page, { name })` example gives the folder its commands read.
- **The test runs each command through `main()` on a report written for the test,** not one an audit wrote. `skill.test.ts` is a unit test (no browser); the real audit-and-check run is in the loop test. Each command must start with `npm run ally-ai --`, so a new kind of command can't be added without a test that runs it.
- **The three phrases are matched case-insensitively,** as headings would capitalize them. The test also checks that the skill quotes the `action` values and the `untrusted` marker exactly as `findings.ts` exports them, and that its exit table has the rows of `EXIT`.
- **"Two fixes, then ask."** If the same confirmed finding is still there after two fixes, the agent stops and asks. The card says stop at exit 0 but gives no bound; without one an agent can loop on a fix that doesn't take.
- **Exit 0 isn't reported as "accessible".** The skill tells the agent to report `testFailures` and that rules not run are `not_tested`, as the README already says for people.
- **The loop test uses fx-02,** the only fixture with a confirmed `rule.forms.label-present` finding. It copies `index.html` to a temp folder, serves the copy with `page.route`, and checks the fixture's hash is the same at the end. It fixes one field ("Full name") and asserts that only that finding is gone and the other unlabeled fields are still reported, so a rerun that found nothing can't pass.
- **Each loop turn is a new `createSession` on the same folder.** In one process, calls with the same name add to one report (decision 0015); a real rerun is a new process, which replaces it. A new session for the folder does the same.
- **The generic-source check now covers `packages/audit/skill/`** (`.md` too), so the skill can't name a fixture or a product either.

## Out of scope

An MCP server, a `dist` build or npm publishing (each asks Or first), giving Ally a local URL, a `fix` field in `kb/rules/`, generated fixes.
