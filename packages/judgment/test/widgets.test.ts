// The widget checks (decision 0059) on hand-built probe results and views. Their rules aren't in
// kb/rules yet, so the tests define them here, and the checks are exported but kept out of CHECKS.

import { describe, expect, it } from "vitest";
import { createRegistry, type SeverityMap } from "@ally-ai/kb";
import type { ProbeResult, Rule } from "@ally-ai/shared";
import { CHECKS, judge } from "../src/index.ts";
import { dialogFocus, stateExposed, tableStructure, WIDGET_CHECKS, widgetKeys } from "../src/checks/widgets.ts";
import { fakeObservation, fakeSnapshot, rules } from "./fakes.ts";

const rule = (id: string, wcag: string, failure: "suspected_failure" | "confirmed_failure"): Rule => ({
  id,
  version: 1,
  wcag: [wcag],
  appliesWhen: ["test rule"],
  preconditions: [],
  requiredEvidence: { [failure]: ["the probe or the tree shows the defect"], pass: ["the probe or the tree shows it is met"] },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: ["a condition couldn't be tested"],
  limitations: ["test rule"],
  minEvidenceStrength: failure === "confirmed_failure" ? "dom" : "browser_interaction",
});
const KEYS_RULE = rule("rule.keyboard.widget-keys", "2.1.1", "suspected_failure");
const DIALOG_RULE = rule("rule.focus.dialog", "2.4.3", "suspected_failure");
const STATE_RULE = rule("rule.controls.state-exposed", "4.1.2", "suspected_failure");
const TABLE_RULE = rule("rule.tables.structure", "1.3.1", "confirmed_failure");

type WidgetKeysProbe = Extract<ProbeResult, { kind: "widget-keys" }>;
type DialogFocusProbe = Extract<ProbeResult, { kind: "dialog-focus" }>;
const EVIDENCE = [{ kind: "tree_diff" as const, ref: "run/tree_diff/f-s1-widget-keys-1.json" }];

const view = fakeSnapshot([
  { key: "tabs", role: "tablist", name: "Plans" },
  { key: "t1", role: "tab", name: "Monthly", parent: "tabs" },
  { key: "t2", role: "tab", name: "Yearly", parent: "tabs" },
  { key: "t3", role: "tab", name: "Team", parent: "tabs" },
  { key: "menu", role: "button", name: "Actions", states: { focusable: true, expanded: false } },
  { key: "combo", role: "combobox", name: "Country", states: { focusable: true, expanded: false } },
  { key: "open", role: "button", name: "Terms", states: { focusable: true } },
]);
const tablist = (over: Partial<WidgetKeysProbe> = {}): WidgetKeysProbe => ({
  kind: "widget-keys", key: "tabs", widget: "tablist", items: ["t1", "t2", "t3"], tabReached: ["t1"], tabComplete: true, entered: true,
  keyReached: ["t2", "t3"], restyled: ["t1", "t2", "t3"], presses: [{ press: "ArrowRight", focus: "t2", selected: ["t2"] }, { press: "Home", focus: "t1", selected: ["t1"] }],
  evidence: [], ...over,
});
const menu = (over: Partial<WidgetKeysProbe> = {}): WidgetKeysProbe => ({
  kind: "widget-keys", key: "menu", widget: "menu-button", items: ["m1", "m2"], tabReached: ["menu"], tabComplete: true, entered: true,
  keyReached: ["m1", "m2"], restyled: ["m1", "m2"],
  presses: [{ press: "Enter", focus: "m1", selected: [], expanded: true }, { press: "ArrowDown", focus: "m2", selected: [], expanded: true }, { press: "Escape", focus: "menu", selected: [], expanded: false }],
  popup: { opened: true, openedWith: "Enter", keys: ["popup"], expandedBefore: false, expandedOpen: true, expandedClosed: false, closedWithEscape: true },
  evidence: EVIDENCE, ...over,
});
const combo = (over: Partial<WidgetKeysProbe> = {}): WidgetKeysProbe => ({
  ...menu(), key: "combo", widget: "combobox", items: ["o1", "o2", "o3"], tabReached: ["combo"], keyReached: ["o1", "o2", "o3"], restyled: ["o1", "o2", "o3"],
  presses: [{ press: "Alt+ArrowDown", focus: "combo", selected: [], expanded: true }, { press: "ArrowDown", focus: "combo", activeDescendant: "o1", selected: [], expanded: true }],
  popup: { opened: true, openedWith: "Alt+ArrowDown", keys: ["list"], expandedBefore: false, expandedOpen: true, expandedClosed: false, closedWithEscape: true },
  ...over,
});
const dialog = (over: Partial<DialogFocusProbe> = {}): DialogFocusProbe => ({
  kind: "dialog-focus", openerKey: "open", dialogKey: "dlg", modal: true, focusAfterOpen: "close", focusInside: true, closedByEscape: true,
  focusAfterClose: "open", focusReturned: true, evidence: EVIDENCE, ...over,
});
const observe = (...probes: ProbeResult[]) => fakeObservation({ scenario: "initial-state", after: view, probes });
const verdictsOf = (check: typeof widgetKeys, theRule: Rule, ...probes: ProbeResult[]) => check.run([observe(...probes)], theRule).map((result) => result.verdict);

describe("rule.keyboard.widget-keys check (2.1.1)", () => {
  const verdicts = (...probes: ProbeResult[]) => verdictsOf(widgetKeys, KEYS_RULE, ...probes);

  it("passes a tab list whose tabs are reached by Tab and arrows, a menu and a combobox the arrows go through", () => {
    expect(verdicts(tablist(), menu(), combo())).toEqual(["pass", "pass", "pass"]);
  });

  it("passes a tab list where every tab is in the Tab order but the arrows do nothing: 2.1.1 is reach, not the pattern", () => {
    const [result] = widgetKeys.run([observe(tablist({ tabReached: ["t1", "t2", "t3"], keyReached: [], restyled: [] }))], KEYS_RULE);
    expect(result).toMatchObject({ verdict: "pass", criteria: ["2.1.1"], element: { key: "tabs" } });
  });

  it("suspects a tab list whose other tabs neither Tab nor the arrows reach", () => {
    const [result] = widgetKeys.run([observe(tablist({ keyReached: [], restyled: [] }))], KEYS_RULE);
    expect(result).toMatchObject({ verdict: "suspected_failure", strength: "browser_interaction" });
    expect(result!.observed).toMatch(/2 tabs of the 3 of tablist "Plans" can't be reached: Tab skips them/);
  });

  it("suspects a menu item no key reaches, and a menu the arrows don't enter at all", () => {
    expect(verdicts(menu({ keyReached: ["m1"], restyled: ["m1"] }))).toEqual(["suspected_failure"]);
    expect(verdicts(menu({ keyReached: [], restyled: [] }))).toEqual(["suspected_failure"]);
  });

  it("suspects a widget Tab never reaches once the walk went round the page", () => {
    const [result] = widgetKeys.run([observe(tablist({ tabReached: [], entered: false, keyReached: [], restyled: [] }))], KEYS_RULE);
    expect(result!.verdict).toBe("suspected_failure");
    expect(result!.observed).toMatch(/without reaching tablist "Plans" or any of its 3 tabs/);
  });

  it("counts an item the keys only highlight as reached: whether it is exposed is 4.1.2's question", () => {
    expect(verdicts(combo({ keyReached: [] }))).toEqual(["pass"]);
  });

  it("is inconclusive on every edge it can't settle, never a pass", () => {
    expect(verdicts(tablist({ tabReached: [], tabComplete: false, entered: false }))).toEqual(["inconclusive"]); // the walk hit its cap
    expect(verdicts(tablist({ keyReached: [], restyled: [], tabComplete: false }))).toEqual(["inconclusive"]); // a missed tab may lie past the cap
    expect(verdicts(tablist({ entered: false }))).toEqual(["inconclusive"]); // focus couldn't be put back on it
    expect(verdicts(menu({ items: [], keyReached: [], restyled: [], popup: { ...menu().popup!, opened: false } }))).toEqual(["inconclusive"]); // nothing opened
    expect(verdicts(combo({ keyReached: [], restyled: [] }))).toEqual(["inconclusive"]); // options may be reached by typing
  });

  it("suspects a combobox whose arrows skip some options", () => {
    expect(verdicts(combo({ keyReached: ["o1"], restyled: ["o1"] }))).toEqual(["suspected_failure"]);
  });

  it("says nothing about a widget the view doesn't hold, or a popup with no items", () => {
    expect(verdicts(tablist({ key: "gone" }), menu({ items: [], keyReached: [], restyled: [] }))).toEqual([]);
  });
});

describe("rule.focus.dialog check (2.4.3)", () => {
  const verdicts = (...probes: ProbeResult[]) => verdictsOf(dialogFocus, DIALOG_RULE, ...probes);

  it("passes a modal that takes focus and gives it back to the opener on close", () => {
    const [result] = dialogFocus.run([observe(dialog())], DIALOG_RULE);
    expect(result).toMatchObject({ verdict: "pass", criteria: ["2.4.3"], element: { key: "open" }, evidence: EVIDENCE });
  });

  it("suspects focus not moved into the modal, and focus not returned on close", () => {
    const [outside] = dialogFocus.run([observe(dialog({ focusInside: false, focusAfterOpen: "open" }))], DIALOG_RULE);
    expect(outside!.verdict).toBe("suspected_failure");
    expect(outside!.observed).toMatch(/focus stayed outside it/);
    const [lost] = dialogFocus.run([observe(dialog({ focusReturned: false, focusAfterClose: "root" }))], DIALOG_RULE);
    expect(lost!.verdict).toBe("suspected_failure");
    expect(lost!.observed).toMatch(/focus didn't go back to the opener/);
  });

  it("is inconclusive for a dialog that isn't modal, and when Escape didn't close it", () => {
    expect(verdicts(dialog({ modal: false, focusInside: false }))).toEqual(["inconclusive"]);
    expect(verdicts(dialog({ closedByEscape: false, focusReturned: null }))).toEqual(["inconclusive"]);
  });

  it("still suspects focus outside a modal Escape didn't close", () => {
    expect(verdicts(dialog({ focusInside: false, closedByEscape: false, focusReturned: null }))).toEqual(["suspected_failure"]);
  });

  it("says nothing about an opener the view doesn't hold", () => {
    expect(verdicts(dialog({ openerKey: "gone" }))).toEqual([]);
  });
});

describe("rule.controls.state-exposed check (4.1.2)", () => {
  const verdicts = (...probes: ProbeResult[]) => verdictsOf(stateExposed, STATE_RULE, ...probes);

  it("passes a menu and a combobox that expose expanded and the current item", () => {
    expect(verdicts(menu(), combo())).toEqual(["pass", "pass"]);
  });

  it("suspects a popup that opened while expanded never changed", () => {
    const [result] = stateExposed.run([observe(menu({ popup: { ...menu().popup!, expandedBefore: false, expandedOpen: false } }))], STATE_RULE);
    expect(result).toMatchObject({ verdict: "suspected_failure", criteria: ["4.1.2"], element: { key: "menu" } });
    expect(result!.observed).toMatch(/still exposes expanded false/);
    expect(verdicts(combo({ popup: { ...combo().popup!, expandedBefore: null, expandedOpen: null, expandedClosed: null } }))).toEqual(["suspected_failure"]);
  });

  it("suspects expanded left true once Escape closed the popup", () => {
    expect(verdicts(menu({ popup: { ...menu().popup!, expandedClosed: true } }))).toEqual(["suspected_failure"]);
  });

  it("suspects options the arrows highlight that none of focus, aria-activedescendant or aria-selected exposes", () => {
    const [result] = stateExposed.run([observe(combo({ keyReached: [] }))], STATE_RULE);
    expect(result!.verdict).toBe("suspected_failure");
    expect(result!.observed).toMatch(/no option became focused, aria-activedescendant or aria-selected/);
  });

  it("is inconclusive when the keys changed nothing at all, and silent where nothing opened or for a tab list", () => {
    expect(verdicts(combo({ keyReached: [], restyled: [] }))).toEqual(["inconclusive"]);
    expect(verdicts(menu({ items: [], keyReached: [], restyled: [], popup: { ...menu().popup!, opened: false } }), tablist())).toEqual([]);
  });
});

describe("rule.tables.structure check (1.3.1)", () => {
  const table = (cellRole: string | undefined, tableRole = "table") => fakeSnapshot([
    { key: "tbl", role: tableRole, name: "Plans", dom: { tag: "div", attributes: { role: tableRole }, pointerCursor: false, clickSignals: [], fixedOrSticky: false } },
    { key: "r1", role: "row", name: "", parent: "tbl" },
    ...(cellRole
      ? [{ key: "c1", role: cellRole, name: "Name", parent: "r1" }, { key: "x1", role: "StaticText", name: "Name", parent: "c1" }]
      : [{ key: "x1", role: "StaticText", name: "Name", parent: "r1" }]),
    { key: "r2", role: "row", name: "", parent: "tbl" },
    { key: "c2", role: tableRole === "grid" ? "gridcell" : "cell", name: "Ann", parent: "r2" },
    { key: "x2", role: "StaticText", name: "Ann", parent: "c2" },
  ]);
  const verdicts = (snapshot: ReturnType<typeof fakeSnapshot>) => tableStructure.run([fakeObservation({ scenario: "initial-state", after: snapshot })], TABLE_RULE);

  it("passes ARIA table and grid rows whose content is in cell and header roles", () => {
    expect(verdicts(table("columnheader")).map((result) => result.verdict)).toEqual(["pass"]);
    expect(verdicts(table("gridcell", "grid")).map((result) => result.verdict)).toEqual(["pass"]);
  });

  it("confirms ARIA table rows with no cell roles", () => {
    const [result] = verdicts(table(undefined));
    expect(result).toMatchObject({ verdict: "confirmed_failure", criteria: ["1.3.1"], strength: "dom", element: { key: "tbl" } });
    expect(result!.observed).toMatch(/1 row of the 2 in table "Plans" hold content outside any cell or header role \(the first: StaticText "Name"\)/);
  });

  it("leaves native tables to the browser, and is inconclusive for an ARIA table with no rows", () => {
    const native = table(undefined);
    native.nodes.tbl!.dom = { tag: "table", attributes: {}, pointerCursor: false, clickSignals: [], fixedOrSticky: false };
    expect(verdicts(native)).toEqual([]);
    const empty = fakeSnapshot([{ key: "tbl", role: "grid", name: "Empty", dom: { tag: "div", attributes: { role: "grid" }, pointerCursor: false, clickSignals: [], fixedOrSticky: false } }]);
    expect(verdicts(empty).map((result) => result.verdict)).toEqual(["inconclusive"]);
  });

  it("judges each table once per run, and a nested table's rows only in that table", () => {
    const nested = table("cell");
    Object.assign(nested.nodes, {
      inner: { ...nested.nodes.tbl!, key: "inner", name: "Inner", parent: "c2", children: ["ir"] },
      ir: { ...nested.nodes.r1!, key: "ir", parent: "inner", children: ["it"] },
      it: { ...nested.nodes.x1!, key: "it", parent: "ir", children: [] },
    });
    nested.nodes.c2!.children.push("inner");
    nested.order.push("inner", "ir", "it");
    const results = tableStructure.run([fakeObservation({ scenario: "initial-state", after: nested }), fakeObservation({ scenario: "initial-state", after: nested })], TABLE_RULE);
    expect(results.map((result) => [result.element!.key, result.verdict])).toEqual([["tbl", "pass"], ["inner", "confirmed_failure"]]);
  });
});

describe("registration", () => {
  const RULES = [KEYS_RULE, DIALOG_RULE, STATE_RULE, TABLE_RULE];

  it("WIDGET_CHECKS holds the four checks, none of them in CHECKS, and kb/rules has none of their rules", () => {
    expect(WIDGET_CHECKS.map((check) => check.ruleId)).toEqual(RULES.map((theRule) => theRule.id));
    for (const check of WIDGET_CHECKS) {
      expect(CHECKS).not.toContain(check);
      expect(rules.has(check.ruleId)).toBe(false);
    }
    expect(() => judge({ runId: "run_widgets", observations: [], checks: WIDGET_CHECKS, rules, severity: { version: 1, severityFor: () => "moderate" } })).toThrow(/the rule doesn't exist/);
  });

  it("keeps judge()'s contract with the rules loaded: every failure is a valid finding", () => {
    const registry = createRegistry([...rules.all(), ...RULES]);
    const severity: SeverityMap = { version: 1, severityFor: () => "moderate" };
    const broken = fakeSnapshot([
      { key: "tbl", role: "table", name: "Plans", dom: { tag: "div", attributes: { role: "table" }, pointerCursor: false, clickSignals: [], fixedOrSticky: false } },
      { key: "r1", role: "row", name: "", parent: "tbl" },
      { key: "x1", role: "StaticText", name: "Name", parent: "r1" },
    ]);
    const observations = [
      observe(tablist({ keyReached: [], restyled: [] }), dialog({ focusInside: false }), menu({ popup: { ...menu().popup!, expandedOpen: false } })),
      fakeObservation({ scenario: "initial-state", after: broken }),
    ];
    const judgment = judge({ runId: "run_widgets", observations, checks: WIDGET_CHECKS, rules: registry, severity });
    expect(judgment.findings.map((finding) => [finding.rule.id, finding.verdict])).toEqual(expect.arrayContaining([
      ["rule.keyboard.widget-keys", "suspected_failure"],
      ["rule.focus.dialog", "suspected_failure"],
      ["rule.controls.state-exposed", "suspected_failure"],
      ["rule.tables.structure", "confirmed_failure"],
    ]));
    for (const finding of judgment.findings) expect(finding.evidence.length).toBeGreaterThan(0);
  });
});
