# 0007 — Changes to ground truth prompted by agent output

Date: 2026-11-09 · Status: accepted (set in review of PR B, #4)

**Decision.** The benchmark's ground truth is the fixtures' `expected.json` files. When agent output prompts a change to it, such as a finding scored as a false positive or a missed defect, these rules apply:

1. **An independent self-check is required.** The fixture self-checks (`fixtures/selfcheck/`) must establish the corrected fact from the page itself, through the browser's own APIs: trusted input, `elementFromPoint`, computed styles and the DOM. They must not use the agent's capture probes or judgment code to settle it. The agent's output can prompt the change, but it can never be the evidence for it.
2. **Each change gets an entry in the log below.** An entry gives:
   - the fixture and what changed
   - the agent output that prompted the change
   - the self-check that verifies it
   - who accepted it, and when
3. **After the lock, it means a new fixture.** Since the milestone 2 baseline (`benchmarks/m2/`), the fixtures are locked (`fixtures/fixtures.lock.json`): `validate` fails on any edit, and `bench -- lock` refuses to re-lock over one. A ground-truth problem found from now on is recorded in a new fixture whose `expected.json` holds the corrected truth, with its own independent self-check and log entry. The locked fixture is never edited. Its log entry says what is known to be wrong with it, so its scores can be read correctly.

**Why.** Correcting ground truth because of the agent's output risks circularity: the oracle would come to agree with the agent instead of with the page. An independent self-check puts the evidence in the page, a log entry makes every change reviewable, and the lock makes an edit after the baseline impossible, so scores stay comparable across milestones. Decision 0003 put the benchmark first for the same reason.

## Log

| Date | Fixture | Change | Prompted by | Independent self-check | Accepted |
| --- | --- | --- | --- | --- | --- |
| 2026-11-03 | fx-13 (before the lock) | Defect fx-13.d1 also lists the footer links Privacy, Help and Contact. Before, it listed only the form's last three controls. | Three confirmed 2.4.11 findings on those links, scored as false positives in the first milestone 2 measurement | `fx-13: … the banner fully covers each listed control when it gets focus` in `fixtures/selfcheck/fixtures.test.ts`, at 1280×800 and 1440×900. It tabs to each link with `page.keyboard`, then requires every sampled point of the link's box to hit the banner with `document.elementFromPoint`, after the page has scrolled. | Project owner, in review of #4 (2026-11-09) |
| 2026-12-28 | fx-27, fx-28, fx-29 (new, milestone 4) | New fixtures, no locked one changed. fx-27 seeds suspected 2.4.6 ("Field 1", "Click here"), fx-28 is a correct alternative for 2.4.6 and 3.3.3 (two Help links to the same place, reworded specific errors), and fx-29 seeds suspected 3.3.3 on the email only ("Invalid"). | Not agent output: written from the rule text of `rule.labels.descriptive` v1 and `rule.forms.error-suggestion` v1 before the agent ran on them (#40, milestone 4 card 6 in #12), so the 2.4.6 and 3.3.3 passes are measured on more than one defect each | `model rule fixtures (milestone 4)` in `fixtures/selfcheck/fixtures.test.ts`, at 1280×800 and 1440×900. It reads labels, link targets and error texts from the DOM and the CDP tree, submits with `page.keyboard` (empty, then malformed values), and checks each error is in its field's `aria-describedby`; for fx-29 it also submits an 8-character password with no number and requires success. | Pending: project owner, in review of the PR for #40 |
