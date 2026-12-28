# 0020 — `npm run ally-ai -- check <folder>`, the audit README and its runnable example

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #34, feature A card 5 of 5; technical plan in #22, "Card 5")

**Decision.** `packages/audit/src/cli.ts` has one command, `check <folder>`. It reads `<folder>/report.json`, validates it with `reportSchema` and rewrites `report.html` from it with `renderHtml`. It exits 0 when no confirmed failure is in the report, 1 when one is, and 2 when the folder or its report can't be read or doesn't validate. The root script `"ally-ai": "tsx packages/audit/src/cli.ts"` runs it. `packages/audit/README.md` says what the audit does and doesn't do, with a 10-line example that a test runs as written.

## Choices

- **What counts for exit 1** is the report's own findings with the verdict `confirmed_failure`, not `summary.confirmed`. The schema only ties the sum of confirmed and suspected to the findings, so an edited count could otherwise hide a finding. Suspected, inconclusive and test failures exit 0, as `assertNoConfirmed` never throws on them.
- **Exit 2 covers every way the folder can't be used:** a path that doesn't exist or isn't a folder, no `report.json`, a file that isn't JSON, a report that doesn't validate, and a `report.html` that can't be written. A usage mistake (no command, another command, no folder, two folders, an unknown flag) exits 2 too, so CI never reads a typo as "no confirmed failure".
- **One-line reasons.** A report that doesn't validate gives the first three zod issues by path, then "and N more", with whitespace folded and the text scrubbed (`scrubReportText`), because an issue message may quote a key from the file. Lines printed from a finding are scrubbed the same way, as `assertNoConfirmed`'s are.
- **The HTML is written atomically** (`writeAtomic`, now exported from `write.ts`, not copied), and only after the report validates. A bad report leaves the old `report.html` as it was.
- **The rewrite uses the audit's labels** (`unitLabel: "Audit call"`, evidence base `""`), so on an unchanged folder it gives the same bytes `audit` wrote. A benchmark run's `report.json` validates too, but its HTML would then say "Audit call"; `check` is documented for audit report folders only.
- **A relative folder is read from where the command was typed.** `npm run` moves to the repo root and keeps the typed-in directory in `INIT_CWD`, so `main` resolves against `INIT_CWD` and falls back to the current directory. Without this, `npm run ally-ai -- check ally-ai-report/x` from a package folder would look in the repo root.
- **The README example is a plain script, not a Playwright Test test.** `@playwright/test` isn't installed in this repo, and adding it is a new dependency. A plain script with `playwright` can be run as written. The URL comes from `APP_URL`, with a localhost default, so the test can point it at a local server without editing the example. The README says in prose that inside Playwright Test the `name` can be left out.
- **The test runs the README's first `ts` block** in its own process with `tsx`, saved as a temporary file inside `packages/audit/` so `@ally-ai/audit` resolves as it does for a team in this workspace, with the working directory in a temp folder. It then runs the README's `sh` command, word for word, from that folder with `npm --prefix <repo>`.
- **`CLAUDE.md`'s layout list doesn't name `packages/audit/`.** It is protected, so this is left to Or (see the PR).

## How it is tested

- `packages/audit/test/cli.browser.test.ts`, on report folders `audit(page)` wrote from two inline pages: exit 0 on a clean page, with `report.html` rewritten byte for byte; exit 1 on a page with an unlabeled field, with one line per confirmed failure; exit 2 on a copy whose `report.json` has `summary.confirmed: "two"` (one line, naming `summary.confirmed`, HTML left alone), and on an unknown field, broken JSON, a missing `report.json`, a missing folder and a file. The same three codes through `npm run ally-ai -- check`.
- `packages/audit/test/readme.browser.test.ts` runs the README example against a local server and then the README's check command on the folder it wrote (exit 1).
- `packages/audit/test/cli.test.ts`: usage mistakes exit 2, and a relative folder is read from the given directory.
