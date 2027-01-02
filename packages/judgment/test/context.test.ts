// The 3.2.1 and 3.2.2 checks on hand-built tab sequences and input-change probes (decision #96).
// The unit tests judge with rules defined here, so a later rule version doesn't move them; the
// registration test reads kb/rules (#203).

import { describe, expect, it } from "vitest";
import type { ContextChange, InputChange, ProbeResult, Rule } from "@vedilo/shared";
import { CHECKS, judge } from "../src/index.ts";
import { CONTEXT_CHECKS, onFocus, onInput } from "../src/checks/context.ts";
import { fakeObservation, fakeSnapshot, rules, severity } from "./fakes.ts";

const rule = (id: string, wcag: string): Rule => ({
  id,
  version: 1,
  wcag: [wcag],
  appliesWhen: ["any view with controls"],
  preconditions: ["the probe ran"],
  requiredEvidence: {
    suspected_failure: ["a change of context on focus or on input"],
    pass: ["no change of context"],
  },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: ["not every control was tested"],
  limitations: ["test rule"],
  minEvidenceStrength: "browser_interaction",
});
const ON_FOCUS = rule("rule.context.on-focus", "3.2.1");
const ON_INPUT = rule("rule.context.on-input", "3.2.2");

type TabSequence = Extract<ProbeResult, { kind: "tab-sequence" }>;
type InputProbe = Extract<ProbeResult, { kind: "input-change" }>;
const VIEW = fakeSnapshot([
  { key: "name", role: "textbox", name: "Name" },
  { key: "email", role: "textbox", name: "Email" },
  { key: "sort", role: "combobox", name: "Sort by" },
  { key: "news", role: "checkbox", name: "News" },
  { key: "frame", role: "Iframe", name: "Map" },
  { key: "guard", role: "generic" },
  { key: "note", role: "generic", text: "Read more" },
]);
const EVIDENCE = [{ kind: "tree_diff" as const, ref: "run/tree_diff/f-s1-input-change-1.json" }];
const tabs = (over: Partial<TabSequence> = {}): TabSequence => ({ kind: "tab-sequence", stops: [{ key: "name" }, { key: "email" }], cycled: true, maxStopsReached: false, ...over });
const inputs = (over: Partial<InputProbe> = {}): InputProbe => ({ kind: "input-change", changes: [change()], skipped: [], evidence: [], ...over });
function change(over: Partial<InputChange> = {}): InputChange {
  return { key: "sort", role: "combobox", name: "Sort by", control: "select", press: "ArrowDown", changed: true, described: false, ...over };
}
const observe = (...probes: ProbeResult[]) => fakeObservation({ scenario: "keyboard-traversal", after: VIEW, probes });
const focusRun = (probe: TabSequence) => onFocus.run([observe(probe)], ON_FOCUS);
const inputRun = (probe: InputProbe) => onInput.run([observe(probe)], ON_INPUT);
const verdicts = (results: ReturnType<typeof focusRun>) => results.map((entry) => [entry.verdict, entry.element?.key ?? null, entry.observed]);

describe("the context checks", () => {
  it("are in CHECKS, each with its rule in kb/rules for the same criterion, and judge a real observation with it (#203)", () => {
    expect(CONTEXT_CHECKS.map((check) => check.ruleId)).toEqual(["rule.context.on-focus", "rule.context.on-input"]);
    for (const [check, test] of [[onFocus, ON_FOCUS], [onInput, ON_INPUT]] as const) {
      expect(CHECKS).toContain(check);
      expect(rules.latest(check.ruleId)).toMatchObject({ version: check.ruleVersion, wcag: test.wcag, minEvidenceStrength: "browser_interaction" });
      // Capped at suspected (docs/poc-spec.md): the rule defines no confirmed evidence.
      expect(rules.latest(check.ruleId)!.requiredEvidence.confirmed_failure).toBeUndefined();
    }
    const observation = observe(
      tabs({ stops: [{ key: "name", contextChange: { newPages: 1 } }, { key: "email" }] }),
      inputs({ changes: [change({ contextChange: { url: { sameOrigin: true, newDocument: true } } })], navigated: true }),
    );
    const judged = judge({ runId: "run_context", observations: [observation], checks: CONTEXT_CHECKS, rules, severity });
    expect(judged.findings.map((finding) => [finding.rule.id, finding.verdict, finding.wcag, finding.element?.name, finding.severity])).toEqual([
      ["rule.context.on-focus", "suspected_failure", ["3.2.1"], "Name", "serious"],
      ["rule.context.on-input", "suspected_failure", ["3.2.2"], "Sort by", "serious"],
    ]);
  });

  it("never emit more than suspected, and read only their own probe", () => {
    for (const check of CONTEXT_CHECKS) expect(check.emits).toEqual(["suspected_failure", "inconclusive", "pass"]);
    expect(onFocus.run([observe(inputs())], ON_FOCUS)).toEqual([]);
    expect(onInput.run([observe(tabs())], ON_INPUT)).toEqual([]);
  });
});

describe("rule.context.on-focus check (3.2.1)", () => {
  it("passes a walk where focus only landed", () => {
    expect(verdicts(focusRun(tabs()))).toEqual([["pass", null, "focus on each of the page's 2 stops changed no context: focus stayed, no page opened or loaded, no form was sent"]]);
  });

  it("reports each change of context on the element focus landed on", () => {
    const cases: [ContextChange, string][] = [
      [{ focus: { from: "name", to: "email" } }, 'when Tab put focus on textbox "Name", focus moved on to textbox "Email" without a key press'],
      [{ focus: { from: "name", to: "root" } }, 'when Tab put focus on textbox "Name", focus moved on to the page itself without a key press'],
      [{ focus: { from: "name", to: null } }, 'when Tab put focus on textbox "Name", focus moved on to an element not in the view without a key press'],
      [{ newPages: 1 }, 'when Tab put focus on textbox "Name", 1 new page opened'],
      [{ url: { sameOrigin: false, newDocument: true } }, 'when Tab put focus on textbox "Name", a new page loaded on another site'],
      [{ submitted: true, url: { sameOrigin: true, newDocument: true } }, 'when Tab put focus on textbox "Name", a form was sent, a new page loaded on the same site'],
    ];
    for (const [contextChange, observed] of cases) {
      expect(verdicts(focusRun(tabs({ stops: [{ key: "name", contextChange }, { key: "email" }] })))).toEqual([["suspected_failure", "name", observed]]);
    }
  });

  it("names the element Tab put focus on when the move happened inside the press, not the stop it ended on", () => {
    const results = focusRun(tabs({ stops: [{ key: "email", contextChange: { focus: { from: "name", to: "email" } } }] }));
    expect(verdicts(results)).toEqual([["suspected_failure", "name", 'when Tab put focus on textbox "Name", focus moved on to textbox "Email" without a key press']]);
  });

  it("reports a Tab that loaded a new document before focus could be read, for the page", () => {
    const results = focusRun(tabs({ stops: [{ key: "name" }], cycled: false, lastPressChange: { url: { sameOrigin: true, newDocument: true } } }));
    expect(verdicts(results)).toEqual([["suspected_failure", null, 'a Tab press after the one on textbox "Name" ended the walk: a new page loaded on the same site, before the probe could read where focus went']]);
  });

  it("is inconclusive for a URL changed with no new document", () => {
    expect(verdicts(focusRun(tabs({ stops: [{ key: "name", contextChange: { url: { sameOrigin: true, newDocument: false } } }] })))).toEqual([
      ["inconclusive", "name", 'when Tab put focus on textbox "Name", the URL changed with no new page loaded; the probe can\'t tell whether the page\'s meaning changed with it'],
    ]);
  });

  it("is inconclusive, never a pass, when not every stop was watched", () => {
    const cases: [Partial<TabSequence>, string][] = [
      [{ stops: [] }, "Tab put focus on nothing in the page"],
      [{ maxStopsReached: true, cycled: false }, "the walk stopped at its cap of 2 stops, so later controls weren't focused"],
      [{ contextNotWatched: true }, "the watch couldn't listen in the page, so focus moved inside a key press and submits weren't seen"],
      [{ stops: [{ key: "name" }, { key: "frame" }] }, "focus went into 1 frame, whose controls the watch doesn't see"],
    ];
    for (const [over, reason] of cases) expect(verdicts(focusRun(tabs(over)))).toEqual([["inconclusive", null, `no stop of the Tab walk changed the context, but ${reason}`]]);
  });

  it("leaves out a focus guard, which only passes focus on, and says so", () => {
    const guarded = [{ key: "name", contextChange: { focus: { from: "guard", to: "name" } } }, { key: "email" }, { key: "name", contextChange: { focus: { from: "guard", to: "name" } } }];
    expect(verdicts(focusRun(tabs({ stops: guarded })))).toEqual([
      ["pass", null, "focus on each of the page's 3 stops changed no context: focus stayed, no page opened or loaded, no form was sent; 1 focus guard (an element with no role, name or text that only passed focus on) was left out, since a guard isn't a control"],
    ]);
    expect(verdicts(focusRun(tabs({ stops: guarded, maxStopsReached: true, cycled: false })))).toEqual([
      ["inconclusive", null, "no stop of the Tab walk changed the context, but the walk stopped at its cap of 3 stops, so later controls weren't focused; 1 focus guard (an element with no role, name or text that only passed focus on) was left out, since a guard isn't a control"],
    ]);
  });

  it("still reports a plain element that does more than pass focus on, or that has text", () => {
    const cases: [string, ContextChange, string][] = [
      ["guard", { focus: { from: "guard", to: "name" }, newPages: 1 }, 'when Tab put focus on generic "", focus moved on to textbox "Name" without a key press, 1 new page opened'],
      ["note", { focus: { from: "note", to: "name" } }, 'when Tab put focus on generic "Read more", focus moved on to textbox "Name" without a key press'],
    ];
    for (const [key, contextChange, observed] of cases) {
      expect(verdicts(focusRun(tabs({ stops: [{ key: "name", contextChange }] })))).toEqual([["suspected_failure", key, observed]]);
    }
  });

  it("gives one result per element, however often a walk that wraps visits it", () => {
    const visit = { key: "email", contextChange: { focus: { from: "name", to: "email" } } };
    const results = focusRun(tabs({ stops: [visit, { key: "email" }, visit, visit], maxStopsReached: true, cycled: false }));
    expect(verdicts(results)).toEqual([["suspected_failure", "name", 'when Tab put focus on textbox "Name", focus moved on to textbox "Email" without a key press']]);
  });

  it("is inconclusive for a change the probe couldn't tie to the focus, such as a page timer's", () => {
    const cases: [NonNullable<ContextChange["unconfirmed"]>, string][] = [
      ["not-reproduced", "it didn't happen again when the probe made the same Tab press again, so something else, such as a page timer, may have done it"],
      ["page-acts-alone", "the page also changed the context by itself while no key was pressed, so it can't be tied to this control"],
      ["not-replayed", "the probe couldn't make the same Tab press again to tie it to this control"],
    ];
    for (const [unconfirmed, reason] of cases) {
      for (const [contextChange, words] of [
        [{ focus: { from: "name", to: "email" }, unconfirmed }, 'focus moved on to textbox "Email" without a key press'],
        [{ newPages: 1, unconfirmed }, "1 new page opened"],
      ] as [ContextChange, string][]) {
        expect(verdicts(focusRun(tabs({ stops: [{ key: "name", contextChange }, { key: "email" }] })))).toEqual([["inconclusive", "name", `when Tab put focus on textbox "Name", ${words}; ${reason}`]]);
      }
    }
  });

  it("cites the observation and its evidence strength", () => {
    const [entry] = focusRun(tabs({ stops: [{ key: "name", contextChange: { newPages: 1 } }] }));
    expect(entry).toMatchObject({ ruleId: "rule.context.on-focus", ruleVersion: 1, criteria: ["3.2.1"], strength: "browser_interaction" });
    expect(entry!.observation.browser.evidence.length).toBeGreaterThan(0);
  });
});

describe("rule.context.on-input check (3.2.2)", () => {
  it("passes when every control was changed and none changed the context", () => {
    expect(verdicts(inputRun(inputs({ changes: [change(), change({ key: "news", role: "checkbox", name: "News", control: "checkbox", press: "Space" })] })))).toEqual([
      ["pass", null, "changing each of the view's 2 controls by keyboard changed no context: focus stayed, no page opened or loaded, no form was sent"],
    ]);
  });

  it("reports a control whose change submitted the form, loaded a page, opened one or moved focus, with the probe's evidence", () => {
    const cases: [ContextChange, string][] = [
      [{ submitted: true }, "a form was sent"],
      [{ url: { sameOrigin: true, newDocument: true } }, "a new page loaded on the same site"],
      [{ newPages: 2 }, "2 new pages opened"],
      [{ focus: { from: "sort", to: "email" } }, 'focus moved on to textbox "Email" without a key press'],
    ];
    for (const [contextChange, words] of cases) {
      const results = inputRun(inputs({ changes: [change({ contextChange })], evidence: EVIDENCE }));
      expect(verdicts(results)).toEqual([["suspected_failure", "sort", `changing combobox "Sort by" with ArrowDown: ${words}, with no description on the control to warn of it`]]);
      expect(results[0]!.evidence).toEqual(EVIDENCE);
    }
  });

  it("is inconclusive for a change on a control whose description may warn of it, and for a URL changed with no new document", () => {
    expect(verdicts(inputRun(inputs({ changes: [change({ described: true, contextChange: { submitted: true } })] })))).toEqual([
      ["inconclusive", "sort", 'changing combobox "Sort by" with ArrowDown: a form was sent, and the control has a description, which may warn of it; the check can\'t read what it says'],
    ]);
    expect(verdicts(inputRun(inputs({ changes: [change({ contextChange: { url: { sameOrigin: true, newDocument: false } } })] })))).toEqual([
      ["inconclusive", "sort", 'changing combobox "Sort by" with ArrowDown: the URL changed with no new page loaded; the probe can\'t tell whether the page\'s meaning changed with it'],
    ]);
  });

  it("is inconclusive for a change the probe couldn't tie to the key, such as a page timer's", () => {
    const cases: [NonNullable<ContextChange["unconfirmed"]>, string][] = [
      ["not-reproduced", "it didn't happen again when the probe made the same key again, so something else, such as a page timer, may have done it"],
      ["page-acts-alone", "the page also changed the context by itself while no key was pressed, so it can't be tied to this control"],
      ["not-replayed", "the probe couldn't make the same key again to tie it to this control"],
    ];
    for (const [unconfirmed, reason] of cases) {
      expect(verdicts(inputRun(inputs({ changes: [change({ contextChange: { focus: { from: "sort", to: "email" }, unconfirmed } })] })))).toEqual([
        ["inconclusive", "sort", `changing combobox "Sort by" with ArrowDown: focus moved on to textbox "Email" without a key press; ${reason}`],
      ]);
    }
  });

  it("is inconclusive, never a pass, when a control wasn't changed or the watch wasn't whole", () => {
    const skipped = (reason: InputProbe["skipped"][number]["reason"]) => ({ key: "news", role: "checkbox", name: "News", control: "checkbox" as const, reason });
    const cases: [Partial<InputProbe>, string][] = [
      [{ changes: [change({ changed: false })] }, "no control was changed, but the key changed nothing on 1 control"],
      [{ skipped: [skipped("not-reached")] }, "changing 1 control changed no context, but 1 control wasn't changed (Tab didn't reach it)"],
      [{ skipped: [skipped("cannot-put-back")] }, "changing 1 control changed no context, but 1 control wasn't changed (no key could put its value back)"],
      [{ skipped: [skipped("cap"), skipped("cap")] }, "changing 1 control changed no context, but 2 controls weren't changed (past the probe's cap)"],
      [{ contextNotWatched: true }, "changing 1 control changed no context, but the watch couldn't listen in the page, so focus moved inside a key press and submits weren't seen"],
    ];
    for (const [over, observed] of cases) expect(verdicts(inputRun(inputs(over)))).toEqual([["inconclusive", null, observed]]);
    expect(verdicts(inputRun(inputs({ changes: [], navigated: true, skipped: [skipped("stopped")] })))).toEqual([
      ["inconclusive", null, "a new page loaded while the probe moved focus to a control, before any change it could tie it to"],
    ]);
  });

  it("says nothing for a view with no select, radio group or checkbox, where it doesn't apply", () => {
    expect(inputRun(inputs({ changes: [] }))).toEqual([]);
  });
});

describe("the review of PR 302: cancelled submits and native modal dialogs", () => {
  it("is inconclusive, never suspected, in both checks on a submit the page cancelled and handled in place", () => {
    const words = "a form's submit was cancelled and handled by the page itself, with no form sent; the probe can't tell whether the page's meaning changed with it";
    expect(verdicts(focusRun(tabs({ stops: [{ key: "name", contextChange: { submitHandled: true } }, { key: "email" }] })))).toEqual([
      ["inconclusive", "name", `when Tab put focus on textbox "Name", ${words}`],
    ]);
    expect(verdicts(inputRun(inputs({ changes: [change({ contextChange: { submitHandled: true } })] })))).toEqual([
      ["inconclusive", "sort", `changing combobox "Sort by" with ArrowDown: ${words}`],
    ]);
  });

  it("never passes a walk that ended with a modal dialog the page opened still open, and says it was cut short", () => {
    expect(verdicts(focusRun(tabs({ endedInModal: true })))).toEqual([
      ["inconclusive", null, "no stop of the Tab walk changed the context, but the walk was cut short after 2 stops: it ended with a modal dialog open that the page opened during it, which makes the page behind it inert, so the controls there weren't all focused"],
    ]);
  });

  it("cites a stop behind a modal dialog in the view from before it opened", () => {
    const behind = fakeSnapshot([{ key: "opens", role: "textbox", name: "Opens" }]);
    const results = focusRun(tabs({ stops: [{ key: "name" }, { key: "close", contextChange: { focus: { from: "opens", to: "email" } } }], behindModal: behind, endedInModal: true }));
    expect(verdicts(results)).toEqual([["suspected_failure", "opens", 'when Tab put focus on textbox "Opens", focus moved on to textbox "Email" without a key press']]);
    expect(results[0]!.element!.snapshot).toBe(behind);
  });
});
