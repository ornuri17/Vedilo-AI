# The frames parity test runs one test per benchmark size, with a 180 s limit each

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #244)

**Decision.** In `packages/capture/test/frames.browser.test.ts`, the comparison of the frame-free fixture pages with capture before frames is one `it.each` test per viewport (1280 x 800 and 1440 x 900), each with its own browser context and a 180 s limit. The check that the page ids cover every locked frame-free page is its own test. Every page keeps its three assertions (snapshot, `frames` undefined, `keyForBackendId`) at both sizes.

**Why.** Both sizes in one test took 33 to 36 s in full-suite runs and went over vitest's 60 s limit on a slower GitHub runner. Alone, each size takes about 4 s here, so 180 s leaves room for a runner far more than three times slower, and for new fixture pages. The id check needs no browser, so it doesn't belong to either size.
