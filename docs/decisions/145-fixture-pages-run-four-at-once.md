# Fixture pages run four at a time

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #145, PR #158)

**Decision.** `npm run fixtures:run` and the cassette-coverage browser test run the benchmark pages four at a time (`fixtures/harness/src/pool.ts`), each in its own browser context. `--jobs <n>` changes the number, and `--jobs 1` gives the old one-at-a-time run. The results file still lists the pages in fixture order. What a page is tested with doesn't change: the plan, the probes and their waits are the same.

**Why.** The hover-content step that this issue adds to every plan waits 400 ms after each pointer move and Tab stop, which comes to about 8 s on a page that shows nothing. One page at a time, the suite at one viewport went from 1 m 46 s to 6 m 54 s, and the CI `test` job, which runs it at two viewports and runs the cassette test over the same pages again, passed its 30-minute limit. Cutting the waits would test less, and the time is mostly idle waiting, so pages share it instead. Separate contexts keep pointer, focus and clipboard apart. Results from four at once, at both viewports side by side, matched the serial run (PR #158).
