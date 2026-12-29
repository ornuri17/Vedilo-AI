# 0055 — `ally-ai watch`: the output and exit codes

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #137, feature #27 card 2; technical plan on #27, choices 6-8 and "Card 2"). Builds on decision 0052 (`watchRuns`), decision 0025 (`compare`'s exit codes) and decision 0026 (page text kept inert in the PR text). Nothing protected changes: no fixture, rule, spec, workflow or benchmark file, and no new dependency.

**Decision.** `npm run ally-ai -- watch <runs-folder> [--last <n>]` reads each folder directly inside `<runs-folder>` as one run, a copy of one night's `ally-ai-report/`. It reads the last `n` of them by name (7 by default) with the existing `readReports`, calls `watchRuns`, and prints Markdown on stdout (`packages/audit/src/watch-text.ts`). It writes nothing, and has no `--out` and no `--json`. As with `compare`, a format is added when a reader needs one.

## Exit codes (as `compare`)

- **0:** nothing new is confirmed, or there is no baseline yet.
- **1:** a new confirmed finding, when a run before the latest in the window held a report. A flaky finding never sets it, even when it is confirmed and present tonight.
- **2:** bad input. That covers a runs folder that is missing, is a file or holds no folder, and a usage mistake (another flag, `--json`, two folders, a `--last` that isn't a whole number of at least 1, or `--last` on `check` or `compare`). It also covers a latest run that can't be read: no `report.json` in any of its folders, a `report.json` that isn't valid, or a run that is itself one report folder (see below). The latest run is what the night is about, so the command stops and stdout stays empty, as `compare` does for `<new>`.

## The output

- **Quiet night:** nothing new or fixed, with a baseline. The output is exactly one line: ``Nothing new or fixed since `<run>`: N still open, M flaky, K not checked.``
  - `<run>` is the last run before the latest that held a report, the one tonight is measured against. A gap in between isn't named there, since it says nothing.
  - The run name is set in inline code like every other value (below), so the line has backticks around the name.
- **Any other night:**
  - a heading (`### Ally AI watch: <n new confirmed findings | no new confirmed finding> in <latest>`);
  - `Since <run>, over the last <n> runs.`, or the no-baseline line `No baseline yet; all findings are shown as new.`;
  - a count line;
  - then, each only when it has items: **New**, **Fixed**, **Not checked, so not counted as fixed** (with the reason), **Flaky, so it sets no exit code** (with "found in x of the y runs that checked it"), and **Runs that couldn't be read, so not counted** (with the reason);
  - then the trend table and the standing line.
- **Still open** is a count, not a list. On most nights it is most findings, and the report folder holds them.
- **First run:** with no baseline the output is never the quiet line, even when nothing was found. "Nothing new since" would name a run that doesn't exist.
- **Finding lines** are the PR text's (`findingLine` from `pr-text.ts`, now exported): verdict (with `was` on a change of verdict), rule id and version, criteria, role, name and tree path, folder and call. So a finding reads the same in the PR comment and the nightly summary.
- **The trend table** has one column per run of the window and one row per criterion. A gap shows as `–`, never `0`, and the legend says so. It prints only on a night that isn't quiet. A quiet night is one line by the card's rule.

## Bad and missing runs

- **An older run that can't be read** is a gap: `readReports` refused it, it holds no report, or it is a single report folder. The gap is named twice:
  - on stderr, as one `warning:` line per gap, as `check` prints its warnings;
  - in the Markdown, in its own section, when the night isn't quiet.

  On a quiet night only stderr names it, because the card holds the quiet output to one line. The trend shows the run's column as gaps. One bad night never blocks the nights after it.
- **A run that is itself a report folder** (its own `report.json`, not folders of them) is refused. Its one report would be named after the run, so its findings could never match another night's. Each night would read as all new and all fixed.
- **Only folders are runs.** Files beside them (a saved summary, for example) are ignored. Runs outside the `--last` window are not read at all, so a bad one there never shows.
- Runs are ordered by name with numeric collation. `compareNames` is exported from `packages/reporting/src/watch.ts` so the CLI cuts the same window `watchRuns` does.

## Page text stays inert

Every value from a report or the disk goes through `inert()` from `pr-text.ts`: rule ids, criteria, roles, names, tree paths, folders, calls, run names and reasons. It is scrubbed, folded to one line, has no backtick, has `<` and `@` replaced by full-width lookalikes, is capped, and is set in inline code. A table cell also escapes `|`, so a value can't add a column. The whole text then gets `scrubDocument` once more. The secrets canary uses the same made-up secrets as the PR text (`packages/audit/test/secrets.ts`).

## Limits

- The text has no length cap. A night with thousands of new findings could pass the 1 MiB that GitHub takes in a job summary. The sample workflow (card 3) tees the text to a file as well, so nothing is lost. A cap like `capText` in the PR text is added when a real run comes close.
- A fix seen the night after two sightings that followed a clean night reads as flaky, not fixed (decision 0052's trade-off). The browser test shows this, and shows the fix with `--last 2`.

## How it is tested

- `packages/audit/test/watch.test.ts`: exit codes 0, 1 and 2 on report folders written for the test, the one-line quiet output, a first run with and without findings, flaky never failing, a blocked latest run as not checked, an older invalid or empty run shown as a gap (stderr, section and trend), a gap outside the window not read, numeric order and the default window of 7, files beside the runs, and `--last` and a relative folder through `main`.
- `packages/audit/test/watch-text.test.ts`: the quiet line, the sections in order, the finding lines, the trend's gaps, no baseline, hostile page text (no mention, HTML, link, image, heading or extra table column), and the secrets canary.
- `packages/audit/test/cli.test.ts`: the usage text, and the usage mistakes for `watch` and `--last`.
- `packages/audit/test/watch.browser.test.ts`: real audits of `fixtures/fx-01` and a temp copy with the email label removed, in 6 nights (clean, broken, broken, clean, broken, clean), through `npm run ally-ai -- watch` after each night. It checks no baseline, new (exit 1) with the trend, still open, flaky on nights 4 to 6 (exit 0), fixed and the trend with `--last 2`, and that the fixture's hash is unchanged.
