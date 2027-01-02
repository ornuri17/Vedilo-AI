// The needs table decides which rules a view audit runs. Every rule in kb/rules has an entry, so a
// new rule forces a decision here instead of being run or skipped silently.

import { describe, expect, it } from "vitest";
import { CHECKS, TIMING_CHECKS } from "@vedilo/judgment";
import { createRegistry } from "@vedilo/kb";
import { knowledge, NEED_REASONS, NEEDS, NOT_OFFERED, PROBE_REASONS, selectChecks, unmetNeed } from "../src/index.ts";

const { rules } = knowledge();
const VIEW = new Set(["view"] as const);

describe("needs.ts", () => {
  it("has an entry for every rule in the loaded registry", () => {
    // A rule whose probe audit never offers (NOT_OFFERED) needs no entry.
    const missing = rules.ids().filter((id) => !(id in NEEDS) && !(id in NOT_OFFERED));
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

  it("runs the twenty one-view rules, and none that may ask a model about what a view records", () => {
    expect(run.map((check) => check.ruleId).sort()).toEqual([
      "rule.contrast.non-text",
      "rule.contrast.text-minimum",
      "rule.controls.accessible-name",
      "rule.controls.label-in-name",
      "rule.forms.input-purpose",
      "rule.forms.instructions-reachable",
      "rule.forms.label-present",
      "rule.media.alternative-present",
      "rule.media.audio-control",
      "rule.media.audio-description",
      "rule.media.captions-present",
      "rule.media.description-or-alternative",
      "rule.media.live-captions",
      "rule.page.bypass-blocks",
      "rule.page.language",
      "rule.page.title",
      "rule.reading.meaningful-sequence",
      "rule.tables.structure",
      "rule.targets.minimum-size",
      "rule.timing.meta-refresh",
    ]);
    // The 1.2.2, 1.2.3 and 1.2.5 checks use the model only over media-frames results, which audit never records (decision #286).
    expect(run.filter((check) => check.usesModel).map((check) => [check.ruleId, check.modelOver])).toEqual([
      ["rule.media.captions-present", ["media-frames"]],
      ["rule.media.description-or-alternative", ["media-frames"]],
      ["rule.media.audio-description", ["media-frames"]],
    ]);
    expect(notTested.find((entry) => entry.ruleId === "rule.media.speech-text")?.reason).toBe(PROBE_REASONS.speechNeedsPlannedRun);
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
    // Issue #187: the window resized or turned, which no probe option offers.
    expect(reason("rule.layout.reflow")).toBe(NEED_REASONS.layout);
    expect(reason("rule.layout.orientation")).toBe(NEED_REASONS.layout);
    // Issue #188: the page zoomed or respaced, which no probe option offers either.
    expect(reason("rule.text.resize")).toBe(NEED_REASONS["text-states"]);
    expect(reason("rule.text.spacing")).toBe(NEED_REASONS["text-states"]);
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

describe("a probe audit doesn't offer (decision #103)", () => {
  // The 2.2.1 rule is in kb/rules since issue #180.
  const registry = rules;
  const everything = new Set(["view", "step", "keyboard", "keyboard-focus", "tab-reach", "paste", "hover", "widgets", "inputs", "pointer", "model"] as const);

  it("lists the clock-advance rule as not tested, with the reason, whatever the call offers and with or without its check", () => {
    for (const checks of [CHECKS, CHECKS.filter((check) => !TIMING_CHECKS.includes(check))]) {
      for (const met of [VIEW, everything]) {
        const result = selectChecks(registry, met, checks);
        expect(result.run.map((check) => check.ruleId)).not.toContain("rule.timing.page-timer");
        expect(result.notTested.filter((entry) => entry.ruleId === "rule.timing.page-timer")).toEqual([
          { ruleId: "rule.timing.page-timer", ruleVersion: 1, criteria: ["2.2.1"], reason: PROBE_REASONS.clockNeedsFreshLoad },
        ]);
      }
    }
    expect(PROBE_REASONS.clockNeedsFreshLoad).toMatch(/fake clock/);
  });

  it("lists the error prevention rule as not tested, with the reason, whatever the call offers (issue #181)", () => {
    for (const met of [VIEW, everything]) {
      const result = selectChecks(registry, met);
      expect(result.run.map((check) => check.ruleId)).not.toContain("rule.forms.error-prevention");
      expect(result.notTested.filter((entry) => entry.ruleId === "rule.forms.error-prevention")).toEqual([
        { ruleId: "rule.forms.error-prevention", ruleVersion: 1, criteria: ["3.3.4"], reason: PROBE_REASONS.consequenceNeedsPlannedRun },
      ]);
    }
    expect(PROBE_REASONS.consequenceNeedsPlannedRun).toMatch(/pay or delete/);
  });

  it("changes nothing while the rule isn't loaded", () => {
    const without = createRegistry(rules.all().filter((rule) => rule.id !== "rule.timing.page-timer"));
    expect(selectChecks(without, VIEW, CHECKS.filter((check) => !TIMING_CHECKS.includes(check))).notTested.some((entry) => entry.ruleId === "rule.timing.page-timer")).toBe(false);
  });
});
