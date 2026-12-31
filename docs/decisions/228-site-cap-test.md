# The site run's cap test runs one page for real and stubs the executor on the other 99

Date: 2026-12-31 · Status: Agent-decided (engineer, PR for issue #228)

**Decision.** The test that the site run never fetches the 101st page moves from `packages/site/test/run.browser.test.ts` to its own file, `packages/site/test/cap.browser.test.ts`, because it mocks a module for the whole file.

- **Run for real:** the crawl of all 102 pages (robots.txt, the cap, the order of the pages), the template grouping, the guard of every page's context, opening and capturing each of the 100 fetched pages, planning each one, judging and folding, and `validateSiteResults`. On the start page, the executor's `runPlan` and every model-free check run for real too. Its buttons ask for `/p101` (`location.href`) and `/p100` (`fetch`), and the test asserts that flows `open-dialog-1` and `open-dialog-2` ran and the server never saw either path.
- **Stubbed:** `runPlan` for the other 99 pages (`vi.mock("@ally-ai/executor")`). The stub returns each of the plan's flows as `completed`, with nothing observed. Those pages have no button and no script, so running their checks proved nothing about the cap. The test asserts that the real `runPlan` ran once, for the start page, and the stub once for each of the other 99, so the test can't pass with everything stubbed.
- **The site is a chain:** `/` links to `/p1`, each `/pN` to `/pN+1`, and `/p99` (the 100th page) to both `/p100` and `/p101`. That gives the same 102 pages found, 100 tested, one template, and `/p100` and `/p101` not fetched with reason `cap`. The start page now has one link instead of 101, so its real run is short. With 101 links, keyboard traversal and the probes alone took 67 s.

The assertions on `coverage` and the pages not fetched are the same as before. With `MAX_PAGES` set to 99, the test fails (`pagesFound: 100`), and with 101 it fails too (`pagesTested: 101`). With the guard's not-fetched check removed, it fails because `/p100` was requested.

**Why.** The old test ran every check on 100 pages and took 288 to 385 s on CI against a 400 s limit (#228), and it grew with each new check. Now the crawl and the stubbed pages take a fixed time, and only the start page's real run grows with the checks, by one page's worth instead of a hundred. `run.browser.test.ts` still runs every check for real on all its other sites, the 50-page fold test included.
