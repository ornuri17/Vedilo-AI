# Benchmark-First POC Specification

Oct 24, 2026 · @Or Nuri

## Purpose

The POC passes when the agent's findings meet the thresholds below on the fixtures and on the sign-up flow of a real site, the live run, while running inside the security limits below. Claude Code builds milestone 1 of the [Architecture Brief](architecture-brief.md) from this spec.

The core invariant applies throughout: the agent decides where and when to test, but what counts as a failure comes only from versioned rules. Threshold values marked *proposed* are starting points for you to adjust.

## WCAG scope

Phase 1 covers 39 WCAG 2.2 AA criteria: the 16 chosen for sign-up flows, 1.4.13 (issue #145), the first added toward every A and AA criterion, 2.3.1 (issue #173), the first that Vedilo can only flag, 1.2.1 to 1.2.5 (issue #179), media alternatives, captions and descriptions, 2.2.1 (issue #180), time limits, 3.3.4 (issue #181), steps that pay or delete, which Vedilo can only flag too, 1.4.10 and 1.3.4 (issue #187), reflow at 320 px and orientation, measured on the page's own boxes, and 1.4.4 and 1.4.12 (issue #188), text at 200% zoom and with the 1.4.12 spacing, measured on the page's own boxes too, and 2.4.2, 3.1.1, 1.4.2, 2.5.3 and 2.4.1 (issue #201), the page's title, its language, sound that plays on its own, labels in names and a way past a block of links, read from the view's facts, and 1.4.3, 1.4.11 and 2.5.8 (issue #202), the contrast of text and of fields' boundaries and the size of targets, read from the view's facts too, and 3.2.1 and 3.2.2 (issue #203), a change of context when focus lands on an element or when a control's value changes, watched during the Tab walk and the input-change probe. Each one has a cap on the strongest verdict tree evidence can support, and anything above that cap needs a person or phase 2. A criterion marked *flagged only* never reads pass: a clean check on it reads not tested, with what was checked, and a person decides (decision 0054).

| Criterion | Level | Phase 1 method | Highest phase 1 verdict |
| --- | --- | --- | --- |
| 1.2.1 Audio-only and Video-only (Prerecorded) | A | Each audio and video element read from the page: prerecorded audio-only or video-only content with no link, button, ARIA reference or text track near it that may lead to an alternative; confirmed, for the part played, only for audio whose speech the speech check heard with no transcript or text alternative anywhere on the page | Confirmed for the part played, only for speech with no transcript anywhere on the page; otherwise Suspected. Flagged only: whether a transcript or alternative says the same is a person's |
| 1.2.2 Captions (Prerecorded) | A | Each prerecorded video with sound read from the page: no captions track, and nothing near it that may lead to captions; confirmed, for the part played, only when the speech check heard speech in it and the model sees no captions burned into frames sampled over that speech | Confirmed for the part played, only for speech with no captions track and no captions in the sampled frames; otherwise Suspected. Flagged only: whether captions are accurate, name the speakers and include the sounds is a person's |
| 1.2.3 Audio Description or Media Alternative (Prerecorded) | A | Each prerecorded video with sound read from the page: no descriptions track, and nothing near it that may lead to a description or an alternative; the model's flag for information shown in its frames and never said is noted, never raising the verdict | Suspected, flagged only: whether a description or alternative carries what is shown is a person's; the frames' shown, never said flag is noted and never raises the verdict |
| 1.2.4 Captions (Live) | AA | Each live stream with sound and a picture read from the page: no captions track, and nothing near it that may turn captions on | Suspected, flagged only: live captions can only be judged during the event |
| 1.2.5 Audio Description (Prerecorded) | AA | Each prerecorded video with sound read from the page: no descriptions track, and nothing near it, or only text tied by an ARIA reference; the model's flag for information shown in its frames and never said is noted, never raising the verdict | Suspected, flagged only: whether a description is good enough is a person's; the frames' shown, never said flag is noted and never raises the verdict |
| 1.3.1 Info and Relationships | A | Labels, groups and error associations exposed in the tree | Confirmed |
| 1.3.2 Meaningful Sequence | A | Reading stream compared with visual order | Suspected |
| 1.3.4 Orientation | AA | The view put in the other orientation (the desktop size turned on its side) and compared with the run's own layout: a quarter turn the page gives itself there, and content it shows in its own orientation and not in the other | Confirmed; whether a locked orientation is essential is a person's |
| 1.3.5 Identify Input Purpose | AA | `autocomplete` tokens on fields matching a listed purpose | Confirmed |
| 1.4.2 Audio Control | A | Each audio and video element read from the page, and read again 3 s later while it plays with sound: sound that plays on its own for more than 3 s, or on a loop, with no browser controls and no control on the page whose name says it pauses, stops or mutes sound | Confirmed; a control of the page's own reads inconclusive |
| 1.4.3 Contrast (Minimum) | AA | Each visible text's colour, with its opacities, read from computed styles against its background worked out over its ancestors: under 4.5:1, or under 3:1 for large text (24 px, or 18.67 px bold); text in a disabled control is exempt, and text over an image, a gradient or anything else computed styles can't show is inconclusive, once per page | Confirmed, over a background computed styles show; text over an image or a gradient is inconclusive |
| 1.4.4 Resize Text | AA | The view put at 200% browser zoom in the run's own window and its text compared with the run's own layout: text a box or the view's edge cuts off, and texts that overlap, there and not at 100% | Suspected: the probe measures boxes, not what a reader can still read; zoom is full-page browser zoom, not text-only zoom |
| 1.4.10 Reflow | AA | The view put at 320 CSS px wide and compared with the run's own layout: text past the page's edge with the page scrolling sideways, outside tables, images, maps and toolbars, and content shown at the run's size and not at 320 | Confirmed for text past the edge; Suspected for controls, code, a box of its own that scrolls sideways and content lost at 320 |
| 1.4.11 Non-text Contrast | AA | Each visible field's and icon-only button's border sides, outline and fill read from computed styles against the background around it: none has 3:1; a browser-drawn checkbox or radio and a button that shows text get no verdict, and a background computed styles can't show, a box shadow or an icon-only button with no 3:1 boundary is inconclusive, once per page | Suspected: a wrapper, a pseudo-element or an image next to the field may draw its boundary |
| 1.4.12 Text Spacing | AA | The 1.4.12 text spacing applied to every element of the view and its text compared with the page's own spacing: text a box or the view's edge cuts off, and texts that overlap, there and not without it | Suspected: the probe measures boxes, not what a reader can still read |
| 1.4.13 Content on Hover or Focus | AA | Pointer moved onto elements and Tab through the view; content that appears is tested for persistent, hoverable and dismissible by Escape | Suspected |
| 2.1.1 Keyboard | A | Flow completed with keyboard only | Confirmed |
| 2.1.2 No Keyboard Trap | A | Focus can leave every component by standard keys | Confirmed |
| 2.2.1 Timing Adjustable | A | The view's meta refresh read from the page (W3C failures F40 and F41), and the page loaded again with a fake clock whose own timers are moved forward up to 20 hours: a navigation, or a dialog the model reads as out of time with no way to extend | Confirmed for a meta refresh, Suspected for a page timer; flagged only: server timers aren't seen, and whether a limit is essential or real-time is a person's |
| 2.3.1 Three Flashes or Below Threshold | A | The view recorded for up to 10 s; flashes counted per second against the general and red flash thresholds over a 341 by 256 px field | Confirmed, flagged only: a clean recording covers only what was played |
| 2.4.1 Bypass Blocks | A | The reading stream and the page's in-page links: a block of 5 or more links before the content, with no main landmark, no heading and no skip link to an element that exists | Suspected: one page can't show that the links repeat on other pages |
| 2.4.2 Page Titled | A | The page's title read from the document: a missing or blank title | Confirmed, for a missing or blank title only; whether a title describes the page is a person's |
| 2.4.3 Focus Order | A | Tab sequence and focus after actions, judged against the rule | Suspected |
| 2.4.6 Headings and Labels | AA | LLM judges whether labels describe purpose | Suspected |
| 2.4.7 Focus Visible | AA | Computed focus styles plus screenshot | Suspected |
| 2.4.11 Focus Not Obscured (Minimum) | AA | Focused element's box compared with overlay boxes | Confirmed |
| 2.5.3 Label in Name | A | Each control's visible label, read from its own text or label element, compared with its accessible name: the name doesn't contain the label's text as whole words, case, punctuation and symbols aside | Confirmed |
| 2.5.8 Target Size (Minimum) | AA | Each target's box in the view's tree: under 24 by 24 CSS px, and a 24 px circle centred on it meets another target or another small target's circle; a target in a sentence or sized by the browser is exempt, and one that may be essential, have an equivalent or take clicks outside its box is inconclusive, once per page | Suspected: an equivalent with another name, or a hit area widened by other means, isn't seen |
| 3.1.1 Language of Page | A | The `lang` attribute of `<html>` read from the page: missing, empty, or not a well-formed language tag whose language the platform knows | Confirmed, for a missing or invalid `lang` only; whether it is the language the page is written in is a person's |
| 3.2.1 On Focus | A | The tab walk's change-of-context watch at each stop when focus lands there: focus moved on without a key press, a new page or window opened, a form sent or a new document loaded; a change that keeps the document counts only when the same Tab makes it again (after Escape closes a modal dialog it opened) and the page makes none by itself with no key pressed, and a URL changed in place, a submit the page handles in place, a change not made again, a frame, or a walk at its cap or ended with a modal dialog the page opened still open is inconclusive | Suspected: the probe can't tell whether the user was told of the change beforehand, and a new document can't be made again to tie it to the press |
| 3.2.2 On Input | A | Each select, radio group and checkbox changed with one key and put back, with the same watch: a change of context its change makes, counting only when the same change makes it again and the page makes none by itself with no key pressed; a control with a description that may warn of it, a URL changed in place, a submit the page handles in place, or a control not changed is inconclusive | Suspected: the probe can't read a warning the page gives in its own text, so a control with a description reads inconclusive |
| 3.3.1 Error Identification | A | Error described in text and names the field | Confirmed |
| 3.3.2 Labels or Instructions | A | Label or instruction present for each input | Confirmed |
| 3.3.3 Error Suggestion | AA | LLM judges whether the error says how to fix it | Suspected |
| 3.3.4 Error Prevention (Legal, Financial, Data) | AA | The controls on each view whose name would pay or delete, and the submit of a form with card fields, tagged and never pressed; code clears one that opens a popup or sits in a form with a checkbox, and the LLM judges from the view's names whether the rest commit with no review, confirmation or undo shown | Suspected, flagged only: a confirmation after the press isn't seen, and whether a submission is reversible is the site owner's to say |
| 3.3.7 Redundant Entry | A | Same information requested twice in one flow | Suspected |
| 3.3.8 Accessible Authentication (Minimum) | AA | Paste and password managers allowed; CAPTCHA assessed separately | Suspected |
| 4.1.2 Name, Role, Value | A | Every interactive element exposes name, role and state | Confirmed |
| 4.1.3 Status Messages | AA | Role or live region on genuine status messages | Suspected |

**Out of phase 1:** criteria your existing static tools already cover, plus anything that needs assistive-technology evidence to decide.

## Rule format

Every check is a rule file like this one. A verdict is allowed only when the rule's required evidence for it is present; otherwise the result is inconclusive.

```yaml
id: rule.forms.error-described-in-text
version: 1
wcag: ["3.3.1"]
appliesWhen:
  - a submit attempt left a specific field in an error state
preconditions:
  - the field resolves to exactly one element by role and accessible name
requiredEvidence:
  confirmed_failure:
    - the field is marked as in error (visually or by aria-invalid)
    - and no text anywhere on the page describes the error
  suspected_failure:
    - error text exists but does not say which field it refers to
  pass:
    - error text describes the error and identifies the field
acceptedImplementations:
  - inline text next to the field
  - an error summary that names the field
  - text inside the field's label or description
notThisRule:
  - programmatic association of the error with the field (rule.forms.error-associated, 1.3.1)
  - whether the text says how to fix it (rule.forms.error-suggestion, 3.3.3)
inconclusiveWhen:
  - no error state is observed within settleBudgetMs, even after the retry
limitations:
  - says nothing about what NVDA announced; phase 2 adds speech evidence
minEvidenceStrength: browser_interaction
```

The `notThisRule` list keeps rules narrow, so one defect never produces two findings under different criteria.

Rule files hold judgment only, so a published version never has to change. Which fixtures exercise a rule is derived from the fixtures' `expected.json` into `kb/rules/coverage.json`. That file is committed, and `validate` checks that it is current and that every rule is exercised by at least one fixture ([decision 0004](decisions/0004-benchmark-scoring.md)).

## Verdict and evidence schema

These types live in `packages/shared` and are the contract between judgment, reporting and the benchmark.

```ts
type Verdict =
  | "pass"
  | "confirmed_failure"
  | "suspected_failure"
  | "inconclusive";

type EvidenceStrength =            // weakest to strongest
  | "dom"
  | "browser_interaction"
  | "human_reproduced"
  | "at_verified";

interface EvidenceRef {
  kind: "tree_diff" | "screenshot" | "computed_style" | "reading_stream" | "trace_step" | "speech";
  ref: string;                     // storage key of the scrubbed artifact
}

interface Finding {
  id: string;
  runId: string; flowId: string; stepId: string;
  rule: { id: string; version: number };
  wcag: string[];
  verdict: Exclude<Verdict, "pass">;
  evidenceStrength: EvidenceStrength;
  ruleApplicationConfidence: number; // 0..1, how sure the rule applies here
  element?: { role: string; name: string; semanticKey: string; treePath: string;
              text?: string };       // text content; required when name is empty
  expected: string;
  observed: string;
  evidence: EvidenceRef[];
  assumptions: string[];           // what the verdict relies on
  limitations: string[];           // copied from the rule
  severity: "critical" | "serious" | "moderate" | "minor";
  suggestedFix?: string;
}

interface TestFailure {             // never counted as a product finding
  runId: string; flowId: string; stepId: string;
  reason: "captcha" | "sso" | "ambiguous_target" | "target_not_found" | "budget_exceeded"
        | "blocked_risk_class" | "site_changed" | "environment_error";
  detail: string;
  evidence: EvidenceRef[];
}

interface CoverageEntry {
  wcag: string;
  ruleId: string;
  scenario: string;                // flow and step
  outcome: Verdict | "not_tested";
  findingIds: string[];
}
```

**Enforced in code, not prompts**

- A `confirmed_failure` is rejected unless `evidenceStrength` meets the rule's `minEvidenceStrength` and the criterion's phase 1 cap.
- Every `Finding` must reference at least one `EvidenceRef` and a rule version that exists.
- `target_not_found` is a test failure; the missing accessible name it may point to is judged separately by `accessible-name`.
- An `element` with an empty `name` must record its `text`, so the benchmark can identify it by role and text content ([decision 0004](decisions/0004-benchmark-scoring.md)).

## Fixtures

Twenty sign-up pages, each seeded with known issues or deliberately correct. Every in-scope criterion has at least one failing fixture, and five fixtures are correct alternatives that must not be flagged.

| Fixture | What it contains | Expected result |
| --- | --- | --- |
| fx-01 | Fully accessible baseline sign-up | All pass |
| fx-02 | Placeholder-only inputs, no labels | Confirmed: 1.3.1, 3.3.2, 4.1.2 |
| fx-03 | Error shown by red border only, no text | Confirmed: 3.3.1 |
| fx-04 | Error text present but not tied to its field | Confirmed: 1.3.1; 3.3.1 passes |
| fx-05 | Correct alternative: error summary with links, no aria-describedby | All pass |
| fx-06 | Sign-up "button" is a div with a click handler | Confirmed: 2.1.1, 4.1.2 |
| fx-07 | Terms modal traps focus with no way out | Confirmed: 2.1.2 |
| fx-08 | "Check your email" success message with no status role | Suspected: 4.1.3 |
| fx-09 | Correct alternative: focus moves to the first invalid field, no live region | All pass |
| fx-10 | CSS reorders fields, so instructions read after the submit button | Suspected: 1.3.2 |
| fx-11 | Focus outline removed with no replacement | Suspected: 2.4.7 |
| fx-12 | Correct alternative: custom box-shadow focus style | All pass |
| fx-13 | Sticky cookie banner covers the focused field | Confirmed: 2.4.11 |
| fx-14 | Paste blocked on password; autocomplete off on email | Confirmed: 1.3.5; suspected: 3.3.8 |
| fx-15 | Correct but slow: server validation takes 2.5 s, then announces | All pass after the settle retry |
| fx-16 | CAPTCHA before submit | Test failure (captcha); no product finding |
| fx-17 | Two buttons both named "Continue" | Test failure (ambiguous target); suspected: 2.4.6 |
| fx-18 | Positive tabindex sends focus to the footer before the form | Suspected: 2.4.3 |
| fx-19 | Every error just says "Invalid input" | Suspected: 3.3.3 |
| fx-20 | Two-step sign-up asks for the email again on step 2 | Suspected: 3.3.7 |
| fx-33 | An app bar shown only below 600 px covers the focused controls (run states, issue #146) | Confirmed: 2.4.11 at small-320; 2.4.11 passes at the desktop sizes |
| fx-34 | Sign-up form in a same-origin frame; its full name field has only a placeholder | Confirmed: 1.3.1, 3.3.2 |
| fx-35 | Correct alternative: the same frame with every field labelled | All pass |

Fixtures after fx-20 are listed in `fixtures/README.md`. A fixture is scored in the run states its `expected.json` declares (`states`, by default `desktop-1280` and `desktop-1440`), and an entry in its fixture's states unless it lists its own.

Each fixture is a static page under `fixtures/` with an `expected.json` listing every expected verdict by rule and element. Fixtures are frozen once the benchmark baseline is recorded; new ones are added, never edited.

**Results file.** A benchmark run writes one results file, which the runner scores against every `expected.json` (scoring rules in [decision 0004](decisions/0004-benchmark-scoring.md)). Each fixture's entry declares the flows the run executed, so a page-level defect can be matched on criterion and scenario, and flow completion can be measured.

```ts
type Scenario =                     // fixed vocabulary of generic sign-up intents
  | "initial-state" | "keyboard-traversal" | "fill-form" | "empty-submit"
  | "invalid-submit" | "valid-submit" | "open-dialog" | "next-step";

interface FlowRecord {
  flowId: string;                   // what findings and test failures cite
  scenario: Scenario;
  status: "completed" | "test_failure" | "parked";  // completed: reached its stop condition, even if a finding stopped it
}

interface BenchmarkResults {
  format: "ally-ai.benchmark-results/v1";
  runId: string;
  state?: RunStateId;               // the harness's --state; absent: a desktop run from before states
  fixtures: {
    fixture: string;                // fx-NN
    flows: FlowRecord[];
    findings: Finding[];
    testFailures: TestFailure[];
    coverage: CoverageEntry[];
  }[];
}
```

## Security limits

These are enforced by the worker's network policy and tool layer, and a run refuses to start without an authorization record. Numbers are *proposed*.

```yaml
authorization:                      # required before any live run
  required: [target, test_accounts, data_collected, traffic_window, side_effects]

egress:
  allow: ["<target origins>", "<approved redirect origins>"]   # from the authorization record
  deny: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8",
         "169.254.0.0/16", "::1/128", "fc00::/7", "fe80::/10"]  # private, loopback, cloud metadata
  downloads: blocked

actions:
  allowed: [read, type, submit]
  needsPlanApproval: [account_change, outbound_message]
  never: [delete, pay]              # account cleanup uses the customer-agreed path, not the agent

quotas:
  newIdentitiesPerHour: 10
  concurrentFlowsPerTarget: 3
  maxStepsPerFlow: 60
  maxMinutesPerFlow: 15
  maxLlmCallsPerFlow: 80

untrustedContent:
  toModel: quoted_data_only         # page text, names, screenshots, emails
  modelTools: plan_actions_only

data:
  scrub: [otp, password, token, cookie, email]
  retentionDays:
    rawScreenshots: 14
    sanitizedTraces: 90
  findings: kept for the engagement
```

## Pass criteria

The bar is set highest where a wrong answer costs most: a confirmed finding must almost never be wrong, and a correct page must never be flagged. All targets are *proposed*.

| Metric | Proposed target | Measured on |
| --- | --- | --- |
| Precision of confirmed failures | ≥ 95% | Fixtures and adjudicated live-run findings |
| Precision of suspected failures | ≥ 70% | Same |
| Recall of seeded defects | ≥ 90% overall, ≥ 80% for every criterion (criteria with at least 3 seeded defects; see [decision 0004](decisions/0004-benchmark-scoring.md)) | Fixtures |
| Recall of critical and serious defects | ≥ 95% | Fixtures |
| False positives on correct fixtures | 0 confirmed, ≤ 2 suspected across the suite | fx-01, 05, 09, 12, 15 |
| Verdict stability | Same verdict in ≥ 95% of checks across 5 runs | Repeatability runs |
| Reproducibility | ≥ 95% of failures reproduce on rerun | Fixtures and the live run |
| Inconclusive rate | ≤ 10% of executed checks | All runs |
| Flow completion | ≥ 90% of approved flows complete or end in the correct test failure | All runs |
| Human interventions | ≤ 2 per live run, not counting plan approval | The live run |
| Recall against the vendor | ≥ 80% of adjudicated, in-scope vendor issues | The live run |
| Cost and duration | ≤ $5 in model cost and ≤ 30 minutes per sign-up run | The live run |
| Regressions from a rule change | 0 on the fixture suite | Every rule PR |

Confirmed precision matters more than recall early on. A tool that misses issues still saves vendor time, but one that reports false failures loses developers' trust quickly.

## Adjudication protocol

The vendor is the company whose people audited the same flow. Every disagreement between the agent and the vendor report is judged blind by two people, so neither side is treated as ground truth.

1. **Collect.** List every agent-only finding, every in-scope vendor-only issue, and every issue both report with different verdicts.
2. **Strip the source.** Adjudicators see the issue, its evidence and the rule, but not who reported it.
3. **Judge.** Two adjudicators: an experienced NVDA user (ideally the vendor's tester) and an accessibility engineer, ideally from the site's own team. A third breaks ties.
4. **Record one outcome.** Valid extra finding, false positive, missed issue, or out of scope.
5. **Feed back.** Outcomes update the benchmark metrics and go to the knowledge base as typed feedback.

## Run protocol

The live run is gated on two consecutive nightly runs that pass every fixture-based target.

- **On every PR** to rules, judgment or discovery: the full fixture suite, once. Any regression blocks the merge.
- **Every fixture's initial state** runs the `hover-content` probe step after reading the view: the pointer onto up to 20 elements and Tab through up to 20 stops, testing content that appears for 1.4.13. It adds about 10 seconds a page, and a page it can't put back ends that flow in `environment_error`, never in a finding.
- **Then the `flash-record` probe step** records the view for 2.3.1: 1 second when nothing changes on screen, otherwise 10 seconds and the time to measure the frames.
- **Then the `view-facts` and `clock-advance` probe steps** read the view's facts (its media and its meta refresh, for 1.2.1 to 1.2.5 and 2.2.1; its title, the `lang` of `<html>`, its media's play state, its in-page links and its controls' visible labels, for 2.4.2, 3.1.1, 1.4.2, 2.4.1 and 2.5.3; the colours of its text and of its fields' and buttons' boundaries, and its controls' boxes, for 1.4.3, 1.4.11 and 2.5.8), then load the page again in a context of its own with a fake clock and move its own timers forward up to 20 hours (2.2.1). The clock step takes about 7 seconds on a page with no timer.
- **Then the `reflow` and `orientation` probe steps** put the page at 320 CSS px wide (1.4.10), then in the other orientation and at that orientation's width in the run's own orientation (1.3.4), compare each with the run's own layout, and put the page back at its size. Only what differs between the two same-width views counts for 1.3.4, so content a page shows or hides by width doesn't. They send no input and take about 4 seconds together. A state the page can't enter is inconclusive, and a page the probe can't put back ends that flow in `environment_error`, never in a finding.
- **Then the `text-resize` and `text-spacing` probe steps** put the page at 200% zoom in its own window (1.4.4), then give every element the 1.4.12 spacing (1.4.12), compare the page's text there with its own layout, and put the page back. Text a box or the view's edge cuts off, or texts that overlap, there and not in the page's own layout, count; the probe measures boxes, so a finding is at most Suspected. They send no input. A state the page can't enter (its own `!important` spacing, a zoom that doesn't take) is inconclusive, and a page the probe can't put back ends that flow in `environment_error`, never in a finding.
- **A flow of its own, `initial-state-media`, runs the `speech-check` and `media-frames` probe steps** on a fresh page (decisions #275, #285, 286-speech-rules and 286-speech-flow-budget). The time it waits for and runs whisper-cli, one file at a time in the process, isn't counted against the flow's wall budget; the transcriber's own caps bound it. The steps start each audio and video element of the view by keyboard (Space on its own controls, or on a button named Play near it; at most 3 elements, each played at most 8 s), transcribe its audio on the machine with whisper-cli (the first 60 s) to tell whether it holds speech, and sample up to 8 still frames of each video over that speech, which go to the model in memory only for two questions: captions burned into the picture, and information only the picture shows. CI replays the recorded transcripts (`packages/capture/speech-cassettes/`) and answers, and runs neither whisper-cli nor the model. No media byte, frame or transcript word is stored. A confirmed 1.2.1 or 1.2.2 failure is about the part played; a partial play, a replay miss, frames not over the speech or a candidate alternative is never confirmed.
- **The keyboard traversal's Tab walk** watches each stop for a change of context when focus lands there (3.2.1): it checks each stop at least 250 ms after focus landed, makes each change it sees again from the same element, and waits 2.5 s once with no key pressed, so a page timer isn't blamed on an element. A modal dialog the page opens (`showModal`), which Tab can't leave, counts at once when it opened while focus landing on the element was still being handled; otherwise it is closed with Escape, focus is taken off the element with Shift+Tab, and the change is made again with the dialog closed. The `input-change` probe closes such a dialog with Escape before it puts a value back. The wait adds about 0.2 s a stop. **The fill-form flow then runs the `input-change` probe step** after filling the fields (3.2.2): each select, radio group and checkbox is reached with Tab, changed with one key, made again when it changed the context, and put back. A change that loads a new document ends that flow, with the change recorded; a page the probe can't put back ends it in `environment_error`, never in a finding.
- **Run states:** CI runs the suite once per state, side by side: `desktop-1280`, `desktop-1440` and `small-320` (320 by 568 px, as 1280 px at 400% zoom). Each run takes only the fixtures that declare its state (`npm run bench -- states-for <state>`), so a frozen fixture is never scored at a state it wasn't made for. A page the harness can't put into its state is an `environment_error` test failure, never a finding. Stability and reproducibility compare only runs that repeat each other: the two desktop sizes, or two runs of one other state.
- **Nightly:** the suite five times under varied conditions: no added latency, 200 ms added latency and a slow-3G profile; viewports of 1280×800 and 1440×900; random timing jitter on page scripts.
- **Report:** a per-criterion table of precision, recall, inconclusive rate and stability, compared with the previous night.
- **Baseline:** recorded from the first full nightly run, and every later report is compared with it.
- **Live gate:** after two passing nights and the site owner's recorded authorization, run the site's sign-up flow, then adjudicate.

## Open decisions

Four decisions are needed before milestone 1 starts; the rest can wait for the live run.

- [ ] Confirm or adjust the proposed pass targets.
- [ ] Confirm the 16 criteria in scope, or add and remove some.
- [ ] Name the two adjudicators and whether the vendor will take that role.
- [ ] Confirm the proposed quotas and retention periods, or set others.
- [ ] Before the live run: which site, its owner's authorization, test accounts and bot-defense allowlisting.
