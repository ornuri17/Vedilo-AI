# 0038 — The 55-criteria list, the `validate` check and the ledger in the scorecard

Date: 2026-12-28 · Status: Agent-decided (engineer, issue #90; plan by the tech lead on #73, card B). Feature I, second of the criteria-ledger cards. Or merges it, because it changes `kb/` and `packages/benchmark/`.

**Decision.** `kb/criteria/wcag-2.2-a-aa.yaml` lists the 55 WCAG 2.2 level A and AA success criteria (31 A, 24 AA; 4.1.1 is not in WCAG 2.2) in the format of decision 0037. `npm run bench -- validate` loads it and fails on any `checkCriteria` problem. The benchmark scorecard records the ledger's four counts and, against a baseline that has them, prints how the settled count moved. Today: **16 settled, 0 flagged only, 8 need a person, 31 not built yet.**

The list still decides nothing about what counts as a failure. A criterion is settled only when a rule in `kb/rules/` names it. No target changed, and the ledger counts set none.

## What the file holds

- **The 16 criteria with a rule** are `allyCan: settle`, and each lists every rule whose latest version names it. 1.3.1 lists three rules, 3.3.2 and 4.1.2 two each.
- **Feature L's 8 criteria** (#76: 1.2.1 to 1.2.5, 2.2.1, 2.3.1, 3.3.4) are `allyCan: flag` with no rules. Their `personReason` is the one-line limit from #76, word for word. #76 has no `lookAt` lines, so **the engineer wrote them**: each names the elements or steps a person should open, such as "Each live audio or video stream, and its caption control or caption track."
- **The other 31** are `allyCan: settle, rules: []`, so they read "not built yet". This says Ally should be able to settle them once a rule exists. It is not a promise about any of them. A later card that finds one can only be flagged changes it to `flag`, with a reason, and bumps `version`.
- **Titles and levels** are WCAG 2.2's. For the 16 phase 1 criteria, `checkCriteria` confirms they match `PHASE1_CRITERIA`.
- **URLs** are the W3C Understanding pages, `https://www.w3.org/WAI/WCAG22/Understanding/<slug>`. The test checks their shape and that no two are the same; it does not go online, so CI needs no network.
- **Checked against WCAG 2.2 itself (28 December 2026),** once Or allowed www.w3.org. The file was compared, by a one-off script that is not committed, with the Recommendation at `https://www.w3.org/TR/WCAG22/`. It has the same 55 A and AA criteria, with the same titles, levels and Understanding slugs. Of the 87 criteria there, 4.1.1 is the only one without a level ("Obsolete and removed"). All 55 Understanding pages answer 200, and each page title names the same number and title.
- **Order** is WCAG's (1.4.10 comes after 1.4.5), and the test holds the file to it, so a reader can find a criterion and a diff stays small.

## The engineer's choices

- **`validate` prints the list's problems among the rule problems,** each line prefixed `kb/criteria/wcag-2.2-a-aa.yaml:`. When the file itself fails to load, its load issues are printed instead, because `checkCriteria` needs a loaded list. On success it prints one more line: `Criteria list: 55 criteria, 16 settled, 0 flagged only, 8 need a person, 31 not built yet.`
- **`--criteria <dir>`** overrides `kb/criteria`, as `--rules` overrides `kb/rules`. The tests use it to load a list with a criterion listed twice.
- **`score` exits 2 when the list is invalid,** as it does for invalid rules or fixtures, so a scorecard never records counts from a list that disagrees with the rules. `coverage` and `lock` don't read the list.
- **The scorecard has two new fields.** `ledger` holds the four counts, or `null` when `score()` is called without them (the existing unit tests). `baselineLedger` holds the baseline's counts, `"not recorded"` when the baseline has none (as in `benchmarks/m4`), or `null` with no baseline. The baseline schema reads `ledger` as optional, so `benchmarks/m4/scorecard.json` is read unchanged and is not edited.
- **The printout** adds a "Criteria ledger (kb/criteria, WCAG 2.2 A and AA)" section after the targets table: the counts with the total, then `settled criteria: A to B` against a baseline with a ledger, or `baseline has no ledger`. The line prints even when A equals B, so its absence never means "no change". It has no PASS or FAIL: settling more criteria is progress, but a lower number isn't a regression to block on, because removing a rule already fails `validate`.
- **`score()` takes the counts as a fifth, optional argument** instead of loading the list itself. The CLI already holds the rules, and the existing unit tests and callers stay unchanged.
- **`kb/rules/README.md`** says that a new rule's PR also edits the list and bumps its `version`. `checkCriteria` makes that hard to forget, because the rule's `wcag` names a criterion that doesn't list it.
