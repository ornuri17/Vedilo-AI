# The criteria ledger: what a report says about all 55 criteria

Every Vedilo report lists all 55 WCAG 2.2 A and AA criteria and says what happened to each one in that run. A report with no findings can't be read as "the page passes", because the ledger shows how much was never tested.

Everything on this page was run on the repo's own made-up test pages. For the rest of the product, see the [product tour](../product-tour.md). To watch it, run the [demo](../demo/README.md).

## See it

Serve a test page on your own machine. Vedilo opens only local addresses today. This small server shows the repo's test pages at `/fx-01/`, `/fx-06/` and so on:

```js
// serve.mjs: node serve.mjs
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
createServer((req, res) => {
  const m = /^\/(fx-\d{2})\/(?:index\.html)?$/.exec(new URL(req.url, "http://x").pathname);
  const file = m && `fixtures/${m[1]}/index.html`;
  if (!file || !existsSync(file)) return res.writeHead(404).end("no");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(readFileSync(file));
}).listen(4173, "127.0.0.1");
```

Then plan, approve and run, as in the [product tour](../product-tour.md#the-main-path-a-url-in-a-report-out). Here is the run on `fx-01`, a sign-up page with nothing wrong in it:

```sh
npm run discover -- plan --url http://127.0.0.1:4173/fx-01/index.html --out runs/fx-01
# approve it with an answers file, then:
npm run discover -- run --dir runs/fx-01
```

The last command prints one line. It took about 20 seconds:

> No failures found. This is not a pass: 0 checks were inconclusive and 4 criteria were not tested; of the 55 criteria, 14 are settled by Vedilo, 8 need a person, 30 are not built yet and 3 were not tested in this run.

Open `runs/fx-01/report.html`. The **Criteria ledger** section sits after the findings and the test failures. It has a line with the counts, a short note, and one row for each of the 55 criteria.

![The criteria ledger in a report](../images/report-ledger.webp)

`npm run report -- runs/fx-01/results.json` writes the report again from a finished run and prints the same counts:

> criteria ledger: 14 of 55 settled by Vedilo, 0 flagged only, 8 need a person, 30 not built yet, 3 not tested in this run.

## The five statuses

The five counts always add up to 55. None of the statuses means "pass".

| Status | What it means | What you do |
| --- | --- | --- |
| **Settled** | Vedilo has a rule for it, and this run tested it. The reason says what was found, or "Nothing found in what was tested; a person checks the rest." | Fix the findings. A person still checks what the run didn't reach. |
| **Flagged only** | Vedilo can measure it but can't prove it clean, so it only points at it. The one case today is flashing (2.3.1): a clean recording covers only what was played, so a run that saw no flash reads "needs a person", and one that measured a breach reads "flagged only". | A person decides, and the row says what to look at. |
| **Needs a person** | Only a person can judge it, such as whether captions are accurate. The row says what to look at. | A person checks it. |
| **Not built yet** | No rule tests it. | A person checks it. |
| **Not tested in this run** | There is a rule, but this run never gave it what it needs, so it says nothing about the page. | Run it again with a test that reaches it, or check it by hand. |

A **Tested in** column says where each tested criterion was tested. In every run on this page it reads "tested on desktop only": no small screen, zoom or text spacing was tried. A criterion the run didn't test reads "Not tested" there.

## Why "no findings" isn't a pass

Three runs of the same command, on three test pages:

| Test page | Findings | Settled | Not tested in this run |
| --- | --- | --- | --- |
| `fx-01`: nothing wrong | none | 14 | 3 |
| `fx-06`: the submit "button" is a plain box | 2 confirmed | 14 | 3 |
| `fx-16`: a CAPTCHA stands before the submit button | none | 8 | 9 |

- **`fx-01` has no findings because it has nothing wrong in what was tested.** Even so, 30 criteria have no rule yet, 8 need a person and 3 weren't tested. The report never says "pass".
- **`fx-06` has findings.** The ledger row for 2.1.1 says "3 checks found a failure in this run; see the findings." Checks and findings differ: a finding folds repeats of one check into one.
- **`fx-16` has no findings, but it is the weakest result.** Vedilo stops at a CAPTCHA and never tries to pass one. It stops 26 of its 28 tests there. That leaves 9 criteria "not tested in this run", 6 more than on `fx-01`: 2.1.1, 2.1.2, 3.3.1, 3.3.3, 3.3.8 and 4.1.3. Only 8 are settled. "No failures found" here means "it was stopped".

## In a team's own tests

`audit(page)` returns the counts as `result.ledger`. This run used the same page, `fx-01`, in a test:

```ts
const result = await audit(page, { name: "sign-up-form" });
console.log(result.message);
console.log(result.ledger.counts);
```

> No failures found. This is not a pass: 0 checks were inconclusive and 13 criteria were not tested; of the 55 criteria, 5 are settled by Vedilo, 7 need a person, 30 are not built yet and 13 were not tested in this run.

`audit(page)` reads one view and sends no input, so 13 criteria go untested, against 3 in the full run above. The report folder has the same ledger table. More: [packages/audit/README.md](../../packages/audit/README.md).

## What it doesn't do yet

- **It doesn't say how many criteria apply to the page.** A page with no video still lists the five video criteria (1.2.1 to 1.2.5) as "needs a person".
- **30 criteria have no rule yet.** 1.1.1, 1.3.3, 1.3.4, 1.4.1 to 1.4.5, 1.4.10 to 1.4.12, 2.1.4, 2.2.2, 2.4.1, 2.4.2, 2.4.4, 2.4.5, 2.5.1 to 2.5.4, 2.5.7, 2.5.8, 3.1.1, 3.1.2, 3.2.1 to 3.2.4 and 3.2.6. That includes colour contrast (1.4.3) and text alternatives for images (1.1.1). A person checks all of them.
- **8 criteria can only be left to a person:** 1.2.1 to 1.2.5, 2.2.1, 2.3.1 and 3.3.4. Flashing (2.3.1) has a rule, and it shows both ways. On `fx-01` the run recorded the page, saw nothing change, and read "needs a person". On `fx-45`, a page that flashes, the run found 1 confirmed failure, and 2.3.1 read "flagged only".
- **Two "not tested" numbers can disagree.** The one-line message first counts "criteria were not tested" against an older list of 18 criteria, then counts "not tested in this run" against all 55. On `fx-01` it says 4 and 3. On `fx-16` it says 10 and 9. The ledger's number is the one that adds up to 55. This is a known gap with an open card.
- **The reason doesn't name a CAPTCHA.** On `fx-16` every untested row says "Not tested in this run: no rule for it ran." It doesn't say a CAPTCHA stopped the run. The same card covers it.
- **"Settled" is never "passed".** The reason line is the same for every criterion that was tested and found clean. It doesn't say how many elements were checked.
- **One window size.** Every run on this page used one desktop window, so every tested row reads "tested on desktop only".
- **Site reports aren't covered here.** `npm run site` has a known problem today, described in the product tour.

---

How it was decided: [0041](../decisions/0041-criteria-ledger-report.md) (the ledger), [0054](../decisions/0054-no-pass-criteria.md) (a clean check on a flag-only criterion never reads pass) and [0057](../decisions/0057-ledger-states.md) (the "Tested in" column).
