# 0026 — The pull-request comment and job summary for a comparison

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #55, feature #25 card 2; technical plan on #25, "Card 2")

**Decision.** `prText(comparison)` in `packages/audit/src/pr-text.ts` turns a comparison of two runs (`compareReports`, decision 0025) into the Markdown of one pull-request comment. `publish(text, { token, env, fetch })` in `packages/audit/src/github.ts` posts it as the pull request's one Ally AI comment and updates that comment on each later run. When it can't write the comment, it writes the same text to the job summary. Both stay inside the package: card 3's `action.ts` imports them from there, so nothing is added to `src/index.ts`.

## Choices

The tech lead's plan on #25 decided the section order, the marker and author, the fork and 403 fallback, inert page text, the size limit and the scrub at the sink. The engineer's choices:

- **The text starts with a heading that counts the new confirmed findings** ("### Ally AI: 2 new confirmed findings", or "no new confirmed finding"). The first of those findings is the next line. When there is no baseline, the no-baseline sentence goes in that heading, so nothing comes between the heading and the first finding.
- **Each finding is one list line.** It gives the verdict in bold, then the rule id and version, the WCAG criteria, the element (role, name, tree path), the report folder and the call. A new finding's line ends with the path of its first stored evidence file, `<report folder>/<folder>/evidence/<call>/<ref>`, as `ally-ai.findings/v1` builds it (decision 0023). The report folder defaults to `ally-ai-report` and can be changed with `reportFolder`. When no evidence was stored, the line says "evidence not stored" with the run's note. When a ref or call would point out of the folder, the line says "evidence outside the report folder". A verdict that rose is shown as "(was suspected)".
- **Fixed, not checked and no longer run lines have no evidence path.** Their evidence is in the base run's folder, which the reader of the pull request doesn't have. A not checked line ends with its reason.
- **Unchanged findings aren't listed.** One line counts them. A comment about a pull request lists what the pull request changed.
- **The rename note is shown when there is a baseline and at least one new or fixed finding.** It isn't shown when nothing moved, or with no baseline, where nothing can be fixed.
- **"Nothing changed" has its own line** ("No finding is new, fixed, not checked or no longer run."), so an empty comment doesn't read as broken.
- **The closing lines** are the "and N more" line, the unchanged count, the rename note and the standing line, each its own paragraph. The marker is the last line.
- **How page text is made inert.** Every value that comes from `report.json` (tree path, name, role, rule and criterion ids, folder, call, evidence path, reason) goes through `inert()`, in this order:
  1. It gets the folder's scrub (`scrubDocument`, so the parameter mask too). This comes first because a replaced `@` would hide an email from the scrubber, and a cap could cut a token below the 32 characters it is caught at. The canary test checks both.
  2. Control characters, zero-width characters and bidirectional overrides become spaces, and whitespace is folded to one line.
  3. Backticks are stripped. `<` becomes `＜` and `@` becomes `＠`, full-width lookalikes. Inside a code span an HTML entity would show as `&lt;` word for word, so a lookalike reads better. The comment's own text is then the only source of `<` and `@`.
  4. The value is capped at 120 characters (400 for an evidence path, 300 for a reason) and ends with `…` when cut.
  5. It goes into inline code, where GitHub renders no link, image, heading or mention. An empty value is written `(empty)`, outside code.
- **Size.** The lists stop once the next line would pass 60,000 characters, counting the lines that close the section, so a cut `<details>` is still closed. Every finding not shown is counted in "…and N more, not shown here. Every finding is in the report folder `ally-ai-report`." A section that would start after the cut isn't opened. As a last guard, `capText` cuts the finished text at a line end under 65,536 characters and keeps the marker, both in `prText` and in `publish`.
- **The scrub runs three times.** It runs on each page value, on the whole text at the end of `prText`, and again in `publish`, the sink where the text leaves the machine. The scrub changes nothing the second time, so the text that is published is the text that was rendered.
- **An evidence path is scrubbed with the rest of the text.** Decision 0023 adds paths after the scrub so that they resolve. Here the card asks for the whole comment to be scrubbed, and that is the safe side. The cost: a run id whose random part happens to be all digits (about 2 runs in 100) shows that part as `[code]` in the path. The folder and the call stay readable, so the file can still be found.
- **Finding our comment.** It is the first comment whose author's `user.login` is `github-actions[bot]` and whose body holds `<!-- ally-ai:pr -->`. The search reads the pull request's issue comments 100 at a time, up to 30 pages. A comment with the marker from anyone else, or another comment from the bot, is never edited.
- **A fork's pull request** is one whose head repository's `full_name` differs from the base's, or whose head repository is gone (`null`). No API call is made for it.
- **The job summary is the fallback for every failure, not only a 403.** It is used for a fork, a 403, any other API status, a network error, a missing token, and an event that isn't a pull request. The check's result comes from the comparison, so a comment that can't be written should still leave the text in the job, not crash the step. The result says where the text went and why (`{ where: "summary", reason }`). `publish` throws only when the summary can't be written either (`GITHUB_STEP_SUMMARY` unset). The text is appended to the summary file, as GitHub expects.
- **Only the HTTP status of a failed call is kept,** never the response body, which is GitHub's text and may echo the request.
- **The token is passed in, not read from the environment.** Card 3 decides where it comes from (the action's `github-token` input), and the test step never sees it.
- **The API.** `GITHUB_API_URL` defaults to `https://api.github.com`. Requests send `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, a generic `User-Agent: ally-ai` and a 30-second timeout. The repository name from the event must look like `owner/name` before it goes into a URL.
- **The canary secrets moved into `packages/audit/test/secrets.ts`.** `write.browser.test.ts`, `pr-text.test.ts` and `github.test.ts` all import them, so every sink is held to the same list.

## How it is tested

- `packages/audit/test/pr-text.test.ts` covers:
  - the heading, then the new confirmed finding as the first line, with its rule id and evidence path;
  - suspected and inconclusive findings inside `<details>`, after a blank line, each with a rule id and evidence path;
  - the order of every section and closing line, and the standing line and the marker once each, also when nothing changed;
  - the no-baseline heading, a verdict that rose, evidence not stored, a path that leaves the folder, and a custom report folder;
  - hostile page text holding `@user`, backticks, `<!-- ally-ai:pr -->`, an `<img>`, a link, an image and a heading. No mention, no stray backtick, one `<!--`, no tag outside code, and no link outside code;
  - control and bidirectional characters, and the value cap;
  - the length cap: at most 65,536 characters, "and N more" with the right count near 60,000, and a cut `<details>` still closed;
  - the scrub canary with the secrets of `write.browser.test.ts`, checked after the lookalikes are turned back, and with a long token past the value cap. The masks are checked too, so the test can't pass on empty text.
- `packages/audit/test/github.test.ts` runs against an in-memory GitHub that answers in the REST API's shapes. It covers:
  - create, then update the same comment, with the exact requests;
  - a marker comment by another author, and by a user named `github-actions`, both ignored;
  - the bot's other comments ignored, and its own comment found on the second page;
  - a fork, and a head repository that is gone, sent to the summary with no API call;
  - a 403 sent to the summary, and so are a 502, a network error, no token and a push event;
  - a throw when the summary can't be written either;
  - the default API host, and event parsing;
  - the canary for the comment sent and for the summary written.
- The scrubs, the order of scrub and cap, and the author check were each removed once by hand, and the tests failed each time.
