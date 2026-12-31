# 0029 — The pull-request action runs on this repository's own sample

Date: 2026-12-28 · Status: Or-decided (Or on #25, 28.12.2026: "Add the workflow (I merge it), keep private"); the choices below are Agent-decided (engineer, issue #61, feature #25 card 4; technical plan on #25, "Card 4"). Waits for Or's merge: `.github/workflows/` is protected.

**Decision.** This repository runs its own pull-request action (`action.yml`, decision 0027) on itself: `.github/workflows/vedilo-pr.yml` runs `uses: ./` on the sample in `docs/examples/sample/` for each pull request that touches the action. The action stays private: no public repository, separate action repository or Marketplace listing.

## Choices

The tech lead's plan on #25 decided: the `pull_request` trigger with a paths filter on `packages/audit/**`, `packages/reporting/**`, `action.yml` and `docs/examples/**`, `contents: read` and `pull-requests: write`, `actions/checkout@v6` with `persist-credentials: false` and `fetch-depth: 1`, a concurrency group per pull request that cancels the older run, never `pull_request_target`, a sample with no confirmed finding on `main`, not a required check, and a unit test that reads the workflow as text. The engineer's choices:

- **One sample script, two audits: `docs/examples/sample/sign-up.ts`.** It serves fixture fx-01 (the accessible sign-up, "No findings") with `page.route` and audits it twice: the form as it opens, with the keyboard probe, and the errors an empty submit shows, through `auditStep` with Enter on the focused "Create account" button. So the check covers the view rules, the keyboard probe and the step rules. Each audit has its own report folder (`sample-sign-up`, `sample-sign-up-errors`). It reads `fixtures/fx-01/index.html` and writes nothing there.
- **The sample refuses every other request** (`route.abort()`), so a page change can't make the check reach the network.
- **The sample ends with `assertNoConfirmed()`,** as the README's example does. Its exit code is shown in the comment but doesn't decide the check (decision 0027).
- **The command is `npx tsx docs/examples/sample/sign-up.ts`,** a plain Playwright script, not a Playwright Test file: the workspace has `playwright`, not `@playwright/test`. It isn't a `.test.ts` file and isn't under `packages/*/test` or `fixtures/`, so neither `vitest.config.ts` nor `vitest.browser.config.ts` picks it up and main CI doesn't run it twice. The unit test checks both configs' `include`.
- **`setup` runs `npm ci` only where `node_modules` is missing.** `uses: ./` already runs `npm ci` in the checkout before the tests step, and a second `npm ci` there would delete `node_modules` under the running action. The base runs in a worktree outside the checkout with no `node_modules`, so it installs there. Then `npx playwright install --with-deps --only-shell chromium`, as `ci.yml` installs it.
- **The workflow file itself is in the paths filter too,** so a change to how the check runs is tested by its own pull request.
- **`timeout-minutes: 20`.** The job runs two installs and two short audits; a hang shouldn't use an hour of this repository's minutes.
- **`tsconfig.json` includes `docs/examples/sample`,** so `npm run typecheck` holds the sample to the package's types.
- **`packages/audit/test/vedilo-pr-workflow.test.ts`** reads the workflow as text, with comments stripped. It checks the trigger and the paths, no `pull_request_target`, exactly the two permissions, `persist-credentials: false` and `fetch-depth: 1` on checkout, `uses: ./` after it, the concurrency group, the "Not a required check" header, that the `command`'s script exists and isn't in either vitest config's globs, and that the sample reads its page from `fixtures/` and writes no file. Turning off each of these in the workflow made a test fail.

## Why not a required check

The paths filter means the workflow doesn't run on every commit, and the merge gate needs a check on every commit (the `ci.yml` header). It is proof that the action works, not a gate. Its runs use this repository's Actions minutes, so they are kept to pull requests that touch the action.

## Out of scope

Making the action reachable from other repositories, a cached-baseline mode, a required check, a GitHub App.
