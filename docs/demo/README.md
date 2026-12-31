# The demo

A page that replays real runs of Vedilo on the repo's own test pages, for someone who knows nothing about it. Everything on it comes from a run or from `kb/`, so it can't promise what the product doesn't do.

| File | What it is |
| --- | --- |
| `pages.json` | The pages shown, with their words and what each run must find |
| `record.ts` | Runs Vedilo on each page and records what happened |
| `index.html` | The page. One file, no build step. The product's name is one line in its script |
| `serve.ts` | Opens the page on this machine |
| `benchmark.json` | The last full benchmark, in the numbers the page shows |
| `data/` | The recordings. Not in git: `record.ts` makes them. Each page's `run.json` holds the report's ledger, which the page shows under the findings |

## See it

```sh
npx tsx docs/demo/record.ts
npx tsx docs/demo/serve.ts
```

Then open the address it prints. Recording needs `ffmpeg` and Playwright's Chromium, and takes about a minute for all the pages. Pick a page and scroll to “What the report says about every criterion”: it shows that run's ledger, and each status is a button that lists its criteria with the report's reason. The CAPTCHA page and the clean page are the two to compare. `--only fx-06` records one page and leaves the others.

## Add a feature

1. **Pick the test page** that shows it. A new rule already comes with one (`fixtures/`).
2. **Add an entry to `pages.json`:**

   | Field | What to write |
   | --- | --- |
   | `fixture` | The test page's id |
   | `name` | Two to five words a stranger understands, for its button |
   | `story` | What is wrong with the page, in one or two sentences |
   | `means` | What it does to a person using it, in one sentence |
   | `show` | The id of the test that shows it best, from the plan |
   | `expect` | How many confirmed and suspected findings the run must give, and `stopped` with the reason if a guard stops it |

3. **Record it:** `npx tsx docs/demo/record.ts --only <fixture>`, then look at it on a desktop and a phone width.
4. **If people will see something new,** update [product-tour.md](../product-tour.md) and its picture. If a run works differently, update [architecture.md](../architecture.md).

A recording fails when a run finds something other than what `expect` says. Look at the change first, and at the demo's words second.

**The benchmark numbers:** after a full run of every state, `npm run bench -- score <results.json>... --out scorecard.json`, then `npx tsx docs/demo/record.ts --only <fixture> --scorecard scorecard.json`.

## What may go in

- Only the made-up pages in `fixtures/`. Never a customer's page, name, finding or screenshot.
- A recording holds only what the page shows: no rule text, no plan and no model cost.
