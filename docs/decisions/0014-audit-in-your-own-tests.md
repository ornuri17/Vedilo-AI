# 0014 — `audit(page)`: Ally AI inside a team's own Playwright tests

Date: 2026-12-27 · Status: Agent-decided (pm: decisions 1–7, brief in #22; engineer: the rest, issue #30, feature A card 1 of 5)

**Decision.** A new workspace package, `packages/audit` (`@ally-ai/audit`), lets a team call `audit(page)` from a Playwright test they already have, at the point where the page is in the state worth checking. It judges that view with the existing rules and checks and returns the result. It sends no input. The package reuses `capture`, `judgment`, `kb`, `reporting` and `shared`, with Playwright as a peer dependency. No new external package, and `judge.ts` is unchanged.

## Product decisions (pm, from the brief)

1. **Read-only by default.** `audit` clicks, types, scrolls and navigates nothing. The keyboard probes (card 4) are opt-in, because moving focus changes the team's page.
2. **Two entry points.** `audit` for a view, `auditStep` (card 3) for an action the team's test performs, instead of one call that guesses.
3. **Nothing fails the test by default.** `assertNoConfirmed()` (card 2) fails on confirmed findings only, because confirmed precision matters more than recall.
4. **Model passes are off by default**, because page text would leave the machine. 2.4.6 and 3.3.3 are `not_tested`.
5. **Not published to npm, and no URL-opening CLI, in v1.** Publishing is outside GitHub, and a CLI that opens URLs would make Ally send traffic against the egress limits.
6. **Calls from one test build one report** (the folder is card 2).
7. **What wasn't run is `not_tested`, never a pass.**

## Engineering choices (card 1)

- **Which rules one view settles** (`src/needs.ts`). A table from rule id to its needs: `view`, `step`, `keyboard`, `paste`, `pointer`, `model`. A rule runs only when all its needs are met; otherwise it is `not_tested` with the reason of its first unmet need. `audit` offers `view` only, so it runs `label-present`, `accessible-name`, `input-purpose`, `meaningful-sequence` and `instructions-reachable`.
  - `rule.controls.role-exposed` needs `pointer`: it confirms only after a real click, so it is `not_tested` ("needs a pointer click, which audit never performs").
  - `error-described-in-text`, `error-associated`, `redundant-entry`, `status.message-announced` and `keyboard.operable` need `step` (card 3). `error-suggestion` needs `step` and `model`. `labels.descriptive` needs `model`.
  - `focus.order`, `focus.visible`, `focus.not-obscured` and `keyboard.no-trap` need `keyboard` (card 4). "Focus after an action" (2.4.3) comes with a step; card 3 may widen `focus.order`'s entry. `auth.paste-allowed` needs `paste`.
  - A check with `usesModel` is `not_tested` without `model` even if its entry says otherwise. A rule with no check is `not_tested` ("no check covers this rule yet").
  - A unit test fails when a rule in `kb/rules` has no entry, or an entry names no rule. So a new rule forces a decision here.
- **`not_tested` is built in `audit`,** from the table, after `judge`. It is listed twice: `result.notTested` (rule, version, criteria, reason) and one `not_tested` coverage entry per criterion, with scenario `initial-state`. The shared `CoverageEntry` has no reason field yet; card 2 decides whether to add one.
- **One call is one flow.** Flow ids are `audit-1`, `audit-2`, … per session, step `s1`, scenario `initial-state`. Each call is judged on its own observation, so findings are not folded across calls. A finding's id is judge's (run id plus a hash of rule, criteria and element), so the same defect seen in two calls has the same id in both. Card 2 writes calls as separate entries, as the report already does for fixtures.
- **Session** (`src/session.ts`). Run id, call counter and evidence store. By default there is one session per Playwright `Page` (a `WeakMap`). A caller can pass `createSession({ runId, evidence })`. The default evidence store is in memory and scrubbed. Writing a folder is card 2.
- **Knowledge.** A small loader in `src/knowledge.ts` reads `kb/rules` and `kb/severity` relative to the package, once per process. The harness's own loader is under `fixtures/` and is not touched.
- **Result.** `state` is `failures_found`, `no_failures`, `no_results` or `test_failure`. It carries a one-sentence `message`, the standing line, the flow, `findings` split into `confirmed`, `suspected` and `inconclusive`, `coverage`, `notTested` and `testFailures`. A clean result reads "No failures found. This is not a pass: N checks were inconclusive and M criteria were not tested.", as the report does.
- **Pages that can't be judged.**
  - A view with no text, name, focusable element or non-structural role gives `no_results` with "Nothing to audit: the page has no content yet. Wait for the page before calling audit."
  - A closed page, a main-frame navigation between the start and end of capture, or a browser that isn't Chromium gives one `environment_error` `TestFailure`, every rule `not_tested`, and no finding.
  - Navigation is detected by a `framenavigated` listener on the Playwright page, which is removed before `audit` returns. It is also detected from the "execution context was destroyed" error when the event arrives late.
  - The non-Chromium message says that capture uses CDP, so Firefox and WebKit don't work. The engine is read from `page.context().browser()`. A persistent context has no browser object, so there the capture error decides.
  - The detail is scrubbed. Errors in capture never throw. An error inside `judge` (a broken check contract) still throws, because it is a bug, not the page's state.
- **The environment** in the observation comes from the browser object, `page.viewportSize()` and one read-only `page.evaluate` (user agent, locale, time zone).
- **v1 is used from this repo.** The workspace packages export raw `.ts`, so a git dependency would need a build to `dist`. That is a later card (technical plan, risk 1).

## How it is tested

- `packages/audit/test/parity.browser.test.ts` serves every fixture with `startFixtureServer` and runs the harness's `runPage` at 1280×800. It judges with the model-free checks, takes the findings of `initial-state` flows for the rules audit runs, and compares them with `audit(page)` on a fresh load. The comparison is on rule id and version, verdict, criteria and tree path. Zero differences on all 26 fixtures. Every other `initial-state` finding of the harness (role-exposed after a pointer click) is for a rule audit lists as `not_tested`. fx-01, 05, 09, 12 and 15 give no confirmed finding.
- `audit.browser.test.ts` covers the following:
  - A page that records click, key, input, focus, blur and scroll events, trusted or not, records none during `audit`, and focus and scroll stay where they were.
  - Active event listeners and observers, counted by wrapping the page's own APIs, are the same before and after. So are the Playwright page's `framenavigated` listeners.
  - The blank, closed, mid-capture navigation and Firefox or WebKit cases.
  - Not-run rules are `not_tested` with a reason, and no other rule has a coverage outcome.
- `needs.test.ts` checks the table against the registry. `generic.test.ts`, copied from the harness's, keeps fixture ids, expected data and product names out of `packages/audit/src`.

## Not done

Report folder, `report.json`, `report.html` and `assertNoConfirmed()` (card 2). `auditStep` (card 3). Keyboard and paste probes (card 4). CLI and README (card 5). Model passes, a build to `dist`, publishing.
