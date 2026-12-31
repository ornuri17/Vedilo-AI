# The criteria ledger joins the demo as a section of each run, with its own page

Date: 2026-12-31 · Status: Agent-decided (docs, issue #231)

**Decision.**

- The ledger gets its own page, `docs/features/criteria-ledger.md`, because it needs more than a screen. The product tour keeps a short line, a picture and a link.
- The demo shows a run's ledger under its findings. `record.ts` writes the report's own ledger into each page's `run.json` (summary line, counts, and each criterion's status, reason and where it was tested). The page doesn't work anything out: it draws what the report said.
- One more test page joins the demo, `fx-45` (a flashing panel), because it is the only page that shows the fifth status, "flagged only".
- The film is built from a copy of the demo in `.agentd/design/` and is not committed. The page's own code has no film mode.

**Why.** The ledger is the answer to "no findings, so is it fine?". The clean page and the CAPTCHA page show that best, in the product's own words. A status shown only by colour would fail the people the product is for, so each tile also says its status in words and has its own pattern.

**What the page says about two gaps.** The one-line message counts "not tested" on two bases, and the reasons on a CAPTCHA-stopped run don't name the stop. The PM filed a card for both. The page and the demo describe today's behaviour and say so under "What it doesn't do yet", and do not hide the numbers.

**Environment note.** The download host for Playwright's browser was blocked when the demo was first recorded, so that recording used the image's own Chromium. After Or allowed the host, the demo was recorded again with the browser Playwright 1.63 asks for, and every page gave the same result.
