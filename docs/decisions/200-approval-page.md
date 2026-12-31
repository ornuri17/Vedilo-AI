# The approval page: approve.html, built by `plan`, exporting answers.json

Date: 2026-12-30 · Status: Agent-decided (designer, project manager and engineer, issue #200; #68, Card 8)

**Decision.** `packages/approval/src/page.ts` builds `approve.html` from a `proposal.json`. It is one self-contained file: inline CSS, the screenshot as a `data:` image, and one inline script (`page-script.ts`) that the Content-Security-Policy allows by its hash. It makes no request. A plan proposal gets the match question, the flows, the candidates and an export of `answers.json`. The export holds exactly `{ match, flows, missing, goal }`, which is what `parseAnswers` accepts. A question or reason proposal gets the same frame with no form, no script and no export, and shows the `run` command that writes the "not tested" report. The layout, copy, states, colours and keyboard rules come from the designer's UX spec on #68 (comment 8236712397).

## The designer's choices (from the spec, logged here as the card asks)

1. One page, read top to bottom: the view, the match question, the flows, the candidates, then export. There are no steps or tabs.
2. It looks like `report.html` and the blind review page (#26): the system font, the same tokens, radio rows and error box.
3. v1 always asks. It never says "proceeding unless you object".
4. Every flow is ticked by default. The person can remove flows but can't edit or reorder them.
5. Each flow says in words what it does to the site. "Submits the form" and "May change the page" are amber.
6. A name is required before export, so the approval says who gave it.
7. No `localStorage`.
8. The page computes no hash and writes only `answers.json` (the tech lead's decision 7).

## The project manager's choice

- **`plan` writes `approve.html` into the run folder, next to `proposal.json`,** so the person gets the page at once. It is written with the exclusive flag, like the rest of the folder.

## The defaults for the spec's three questions to the PM (from the card)

1. Missing flows stay only in `examples.json`, where `approve` saves them. The hint doesn't promise that the report lists them.
2. For a view Vedilo can't classify, the page only shows the question. No goal is recorded.
3. Kind names come from a small table keyed by the two seed ids (`pattern.forms.signup` is "sign-up form", `pattern.forms.login` is "login form"). Any other id is shown as itself, in `code`.

## The engineer's choices

- **A plan proposal now also holds `held` and `patternVersion`.** These are the matched entry's signals that held on the view, and the entry's version. The spec's "What Vedilo saw" list and "Pattern `{id}`, version {v}" need them, and discovery's plan answer has neither (only a question carries `scores`). `proposalFor` computes them with `scorePattern`. The fields are added, nothing else changes, so the format stays `ally-ai.proposal/v1`. Both are optional when read: a proposal written before this change still renders, without the list or the version.
- **The answer limits (`MAX_ANSWER_TEXT`, `MAX_MISSING_FLOWS`) moved to `limits.ts`,** and `approve.ts` re-exports them. The page uses them too. Importing them from `approve.ts` would have made a cycle (approve → plan → page → approve), and the limits would not yet exist when the page script's messages are built.
- **The export lists the kept flows in plan order,** as the spec says. The page shows them in groups, and that order differs: a pointer flow comes after the form flows. Each checkbox carries its plan index, and the script sorts by it. The first test run caught the difference.
- **A dialog-focus flow (decision #161) gets its own copy:** "Open "{name}" and follow focus", "Presses the button. If a dialog opens, checks where focus goes, then closes it with Escape.", tagged "May change the page". The spec's table has one open-dialog row. Every opener gives two flows, and the trap row's words would be wrong for the second one. The flow kind is read from the step's probe, never from the flow id.
- **Copy the spec's tables don't cover:** a skipped open-dialog intent is titled "Open a dialog and leave by keyboard", because there is no target to name. A skipped next-step intent is "Fill in the form's next step". A `no-flows` reason reads "The view matches a kind Vedilo knows, but none of its flows can be planned here.", because a reason proposal doesn't name the pattern it matched. A reason page's intro reads "Vedilo has no tests to propose for this view, so there is nothing to approve. It says why instead of guessing." The pointer case of `noTargets` can't happen: initial-state always plans its main flow. So it has no sentence.
- **A hint comes after its field** (label, field, hint) for the missing flows, the goal and the name, as decision 0034 found was needed for `rule.reading.meaningful-sequence`.
- **Focus on a row:** the control keeps its own 3 px ring above the label overlay, and the row's border turns the accent colour while focus is in it. Decision 0034 found that a ring drawn on the row alone fails `rule.focus.visible`.
- **The "What is this view?" section sits right after "The view"** and before the flows. That way it comes right after the match question in reading order, and no announcement is needed.
- **Answering No ignores the missing-flows field.** The export is `missing: []`, as the spec gives, and that field's faults don't block it.
- **The error box's "Choose at least one flow" links to the first flow checkbox.** Each link focuses its control with script, because a fragment link doesn't move focus to an input. The missing-flows field gets `aria-invalid` with its message, like the name field.
- **Alt text when some candidates are outside the screenshot:** the screenshot is the viewport, but a candidate can be lower on the page. Then the alt adds "{d} of the {m} are in this part of the view." Only the boxes in view are drawn. The list still numbers every candidate.
- **The commands quote as the spec says.** A value that starts with "-" is also joined as `--by=<value>`, so `parseArgs` doesn't read it as an option. `shellWord` in page.ts and `quote` in the script do the same, and the tests check both. In the `pre`, each `--option` sits in a `white-space: nowrap` span. A browser may break a line after a hyphen, and the screenshot showed `-` and `-by` on two lines. The copied text doesn't change, and a long path still wraps (`overflow-wrap: break-word`), which the long-content test checks after an export.
- **A question or reason page has no script, no `noscript` box and no `script-src`.** It needs no JavaScript.
- **The browser test runs the product's own checks** (observeView, observeTraversal and judge, counting suspected failures) on six states: fresh, export blocked, exported, answered No, question and reason. Each runs in light, dark and forced colours, at 1280 and 320 px, so 36 runs. Every disclosure is opened first. A control case removes the focus rings and must fail.

**Why.** The person reviews a plan in about a minute, and only a reviewed plan runs. The page must show everything discovery decided, in words, without leaving a flow out in silence. It must also export only what `approve` accepts, and stay usable by keyboard and screen reader under the product's own checks.
