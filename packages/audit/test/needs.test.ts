// The needs table decides which rules a view audit runs. Every rule in kb/rules has an entry, so a
// new rule forces a decision here instead of being run or skipped silently.

import { describe, expect, it } from "vitest";
import { CHECKS } from "@ally-ai/judgment";
import { knowledge, NEED_REASONS, NEEDS, selectChecks, unmetNeed } from "../src/index.ts";

const { rules } = knowledge();
const VIEW = new Set(["view"] as const);

describe("needs.ts", () => {
  it("has an entry for every rule in the loaded registry", () => {
    const missing = rules.ids().filter((id) => !(id in NEEDS));
    expect(missing, `add these rules to packages/audit/src/needs.ts: ${missing.join(", ")}`).toEqual([]);
  });

  it("has no entry for a rule that doesn't exist", () => {
    expect(Object.keys(NEEDS).filter((id) => !rules.has(id))).toEqual([]);
  });

  it("gives every rule at least one need, and every need a reason", () => {
    for (const [id, needs] of Object.entries(NEEDS)) expect(needs.length, id).toBeGreaterThan(0);
    for (const reason of Object.values(NEED_REASONS)) expect(reason.trim()).not.toBe("");
  });

  it("refuses a rule it has no entry for", () => {
    expect(() => unmetNeed("rule.unknown.rule", VIEW)).toThrow(/no entry in packages\/audit\/src\/needs\.ts/);
  });
});

describe("selectChecks for one view", () => {
  const { run, notTested } = selectChecks(rules, VIEW);

  it("runs the six one-view rules and nothing that asks a model", () => {
    expect(run.map((check) => check.ruleId).sort()).toEqual([
      "rule.controls.accessible-name",
      "rule.forms.input-purpose",
      "rule.forms.instructions-reachable",
      "rule.forms.label-present",
      "rule.reading.meaningful-sequence",
      "rule.tables.structure",
    ]);
    expect(run.some((check) => check.usesModel)).toBe(false);
  });

  it("lists every other rule once as not tested, with its reason and criteria", () => {
    const ran = new Set(run.map((check) => check.ruleId));
    expect(notTested.map((entry) => entry.ruleId).sort()).toEqual(rules.ids().filter((id) => !ran.has(id)).sort());
    for (const entry of notTested) {
      expect(entry.criteria).toEqual(rules.get(entry.ruleId, entry.ruleVersion)!.wcag);
      expect(entry.reason.trim()).not.toBe("");
    }
    const reason = (id: string) => notTested.find((entry) => entry.ruleId === id)?.reason;
    expect(reason("rule.controls.role-exposed")).toMatch(/^needs a pointer click/);
    expect(reason("rule.forms.error-described-in-text")).toBe(NEED_REASONS.step);
    expect(reason("rule.forms.error-suggestion")).toBe(NEED_REASONS.step);
    expect(reason("rule.labels.descriptive")).toBe(NEED_REASONS.model);
    expect(reason("rule.auth.paste-allowed")).toBe(NEED_REASONS.paste);
    expect(reason("rule.focus.visible")).toBe(NEED_REASONS.keyboard);
    expect(reason("rule.focus.order")).toBe(NEED_REASONS["keyboard-focus"]);
    expect(reason("rule.keyboard.operable")).toBe(NEED_REASONS["tab-reach"]);
    expect(reason("rule.keyboard.widget-keys")).toBe(NEED_REASONS.widgets);
    expect(reason("rule.controls.state-exposed")).toBe(NEED_REASONS.widgets);
    expect(reason("rule.focus.dialog")).toBe(NEED_REASONS.dialog);
  });

  it("reports a check that asks a model as not tested even when its table entry is met", () => {
    const modelCheck = CHECKS.find((check) => check.usesModel)!;
    const everything = new Set(["view", "step", "keyboard", "paste", "pointer"] as const);
    const result = selectChecks(rules, everything);
    expect(result.run).not.toContain(modelCheck);
    expect(result.notTested.find((entry) => entry.ruleId === modelCheck.ruleId)?.reason).toBe(NEED_REASONS.model);
  });

  it("reports a rule with no check as not tested even when its needs are met", () => {
    const result = selectChecks(rules, new Set(["view", "step", "keyboard", "paste", "pointer", "model"] as const));
    const checked = new Set(CHECKS.map((check) => check.ruleId));
    for (const id of rules.ids().filter((ruleId) => !checked.has(ruleId))) {
      expect(result.notTested.find((entry) => entry.ruleId === id)?.reason).toBe("no check covers this rule yet");
    }
  });
});
