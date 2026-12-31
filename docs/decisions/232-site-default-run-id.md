# A site run's default id has no run of six digits, and a run that tests no page it found exits 1

Date: 2026-12-31 · Status: Agent-decided (engineer, issue #232; the exit code by pm on the card)

**Decision.**

1. A site run that is given no run id takes `site-` and the UTC time to the second with its parts split by dashes: `site-2026-12-31-14-30-05` (`defaultRunId` in `packages/site/src/run.ts`). `npm run site` makes one such id, passes it to `runSite` and names its default folder after it (`runs/site-2026-12-31-14-30-05/`). A run id the caller passes is used as given.
2. `validatePlan`'s secret check (`SECRET_PATTERN`, any six digits in a row) stays as it is, for plan ids too.
3. `npm run site` exits 1 (`EXIT.untested`) when the run found at least one page and tested none, after the same summary line ("0 of N pages tested") and one line on stderr. A run that tested a page, or found none, exits 0 as before; a refusal still exits 2.

**Why.** The old default, `site-` and 14 digits, went into every plan id (`plan_<run id>_page-001`), and the secret check refused every plan, so the documented command tested no page and still exited 0. The dashed time keeps what the old id had: one id per second, the same order when sorted as text, and a time a person can read. Its longest run of digits is the year's four, at any time of day, and it holds only the letters, digits and dashes a run id may hold. Base 36 would also have worked, but it can't be read and can still hold six digits by chance. The check is not loosened, because a plan id built from page text could carry a real code. A run that tested nothing it found didn't do its job, so a script that calls it must be able to tell; a site with no page found is a different case and keeps its code.
