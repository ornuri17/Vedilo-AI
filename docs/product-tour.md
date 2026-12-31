# Product tour

What someone does with Vedilo today, from start to finish, and what they see. Everything here was run on the repo's own test pages. For how it works inside, see [architecture.md](architecture.md). To show it to someone, run the [demo](demo/README.md).

**In one line:** Vedilo uses a page with a keyboard, reads what Chrome hands to screen readers, and reports the accessibility problems it can prove against WCAG 2.2 A and AA.

**What it is today:** a set of commands you run from this repo, on pages served on your own machine. There is no app, no account and no hosted service.

## Who it is for, and the way in for each

| You are | You run | You get |
| --- | --- | --- |
| Checking one page by URL | `npm run discover -- plan`, then `approve`, then `run` | A plan to approve, then a report |
| A developer with Playwright tests | `audit(page)` in the test | A report per test, and a test that fails on confirmed problems |
| Reviewing pull requests on GitHub | the action in `action.yml` | One comment with what the pull request added or fixed |
| A coding agent fixing problems | `npm run vedilo -- check <folder> --json` | Findings in the order to fix them, each with the rule's own wording |
| Checking a whole site | `npm run site`, then `npm run report -- --site` | One report over every page, grouped by kind of page |
| Comparing Vedilo with a person's audit | `npm run adjudicate -- build`, then `merge` | A blind review page and agreed outcomes |

## The main path: a URL in, a report out

### 1. Plan

```sh
npm run discover -- plan --url http://127.0.0.1:4173/sign-up --out runs/sign-up
```

Vedilo opens the page once, works out what kind of page it is and proposes tests. It took about two seconds on a test page:

> Wrote proposal.json: a plan of 9 flows for pattern.forms.signup (confidence 1.00)

The folder now holds the proposal, a picture of the page and its accessibility tree. If Vedilo isn't sure what the page is, it writes a question instead of a plan.

### 2. Approve

A person says whether Vedilo recognised the page, which tests to keep and what is missing. Nothing runs without this.

**Today this is a hand-written file.** You write `answers.json` with the ids of the tests to keep, from `proposal.json`, and run `approve`. A page that lets you tick them is being built.

```json
{ "match": "yes", "flows": ["keyboard-traversal", "empty-submit"], "missing": [], "goal": "" }
```

```sh
npm run discover -- approve --dir runs/sign-up --answers answers.json --by <your name>
```

### 3. Run

```sh
npm run discover -- run --dir runs/sign-up
```

Vedilo runs each approved test in a fresh browser with real key presses. A sign-up page takes about 30 seconds. It ends with one line:

> 2 failures found: 2 confirmed and 0 suspected.

### 4. Read the report

![The top of a report](images/report-top.webp)

`report.html` is one file with no scripts. In order:

1. **Summary:** what was found, what couldn't be settled, how many criteria were tested.
2. **Findings:** worst first. Each has what should happen, what happened, the element, the rule and version that decided, and the evidence files.
3. **Inconclusive results** and **test failures:** what Vedilo couldn't settle, and where it was stopped. Neither is a finding, and neither is a pass.
4. **Criteria ledger:** all 55 WCAG 2.2 A and AA criteria, each marked settled, flagged only, needs a person, not built yet or not tested in this run. A report with no findings still lists them, so it never reads as a pass.

![The criteria ledger](images/report-ledger.webp)

The five statuses, what each asks of you and where the ledger stops: [the criteria ledger](features/criteria-ledger.md).

![A finding](images/report-finding.webp)

**The four answers a check can give:**

| Answer | Meaning |
| --- | --- |
| Confirmed failure | The evidence the rule asks for is there |
| Suspected failure | It points to a problem, and a person decides |
| Inconclusive | The evidence doesn't settle it |
| Test failure | Vedilo was blocked, for example by a CAPTCHA. This says nothing about the page |

## Inside a team's own tests

```ts
const result = await audit(page, { name: "sign-up-form" });
result.assertNoConfirmed();
```

`audit(page)` reads the page as the test left it and sends no input unless asked. `auditStep(page, action)` judges what an action did, such as sending a form. The test fails only on confirmed problems. Details: [packages/audit/README.md](../packages/audit/README.md).

## On a pull request

The action runs the team's tests before and after the change and posts one comment, which each push updates. This is its text for a change that broke the error messages of a form:

> **Vedilo: 3 new confirmed findings**
>
> - **confirmed** `rule.forms.error-associated` v1, WCAG `1.3.1`, `textbox` `Full name` …

It fails the check only when a new confirmed problem appears. For now it works only in this repo.

## Over time

`npm run vedilo -- compare <old> <new>` lists what is new, fixed and unchanged. `npm run vedilo -- watch <runs>` does it over the last seven runs and sets apart findings that come and go.

## A whole site

![A site report](images/site-top.webp)

Vedilo follows links from the first page, groups pages that share a layout, tests the first of each group in full and the rest lightly, and compares pages with each other for the four criteria that need it.

> **Known problem (31 December 2026).** As documented, `npm run site` tests no page. Its default run id holds a 14-digit time, the plan check takes that for a secret code, and every plan is refused. The same site gave 8 of 8 pages when `runSite` was called with another `runId`.

## Comparing with a person's audit

![The blind review page](images/adjudicate.webp)

`adjudicate build` mixes Vedilo's findings with the issues from a person's audit on one page, without saying which is whose. Two reviewers judge each one, and `merge` counts who was right.

## What exists and what is planned

| | Today | Planned |
| --- | --- | --- |
| Where it runs | Pages on your own machine | Live sites, once the network limits and authorization records exist |
| Criteria judged | 18 of 55, one of them (2.3.1, flashing) only flagged for a person | All 55: 47 it can settle or suspect, and 8 it can only flag |
| Approving a plan | A hand-written file | A page with ticks |
| Screen reader | Chrome's accessibility tree | Real NVDA speech |
| Fixes | The rule's own wording of what passes | Pull requests that fix the code |
| Install | A clone of this repo | Not planned now |

## Where the experience is weak

1. **The report reads like a data dump.** Titles are built from code words (`Keyboard: generic "Create account"`), there is no picture of the page with the problem marked, and the evidence links open raw JSON.
2. **No finding says how to fix it.** The report has a place for a suggested fix, and nothing fills it. The rule's own wording of what passes is only in `check --json`.
3. **Approval is a hand-written file.**
4. **The commands don't feel like one product.** Five scripts (`discover`, `vedilo`, `site`, `report`, `adjudicate`) with different names for the same steps.
5. **On a new page, two rules can't answer by default.** 2.4.6 and 3.3.3 need a model, and `discover` and `site` only replay recorded answers. Without `VEDILO_JUDGMENT_MODEL=record` they read inconclusive.
6. **Site reports are noisy.** On an eight-page site, eight of nine site-level findings were the same remark about one page each.
