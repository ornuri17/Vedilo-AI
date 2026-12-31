# Two pages say what exists, and the demo is recorded from real runs

Date: 2026-12-31 · Status: Agent-decided (Or asked for documentation and a demo he can show, 30 December 2026)

**Decision.**

- `docs/product-tour.md` says what a person does with Vedilo today, and `docs/architecture.md` how it works today. The architecture brief stays the design.
- `docs/demo` replays recorded runs. `pages.json` says what each run must find, and recording fails when a run finds something else.
- Recordings are not in git. They are made again from the code in about two minutes, and every new version of a video would stay in the repo's history.

**Why.** The brief mixes what is built with what is planned, and a demo drawn by hand can promise what the product doesn't do.

**Consequences.** A finished feature updates these pages and, when there is something to see, adds an entry to `pages.json`. CI doesn't record the demo, so a change in what a page's run finds shows the next time someone records.
