// The 2.1.4 check (decision #197) on hand-built character-keys results. Its rule isn't in kb/rules yet,
// so the test defines it here, and the check is kept out of CHECKS.

import { describe, expect, it } from "vitest";
import type { CharacterKeysProbe, Observation, Rule } from "@ally-ai/shared";
import { CHECKS } from "../src/index.ts";
import { characterKeyShortcuts, describeChange, SHORTCUT_CHECKS, untestedReasons } from "../src/checks/shortcuts.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.keyboard.character-key-shortcuts", version: 1, wcag: ["2.1.4"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["a single character key changes the page with focus on the body"], pass: ["no single character key changes the page"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["not every key was pressed"], limitations: ["test rule"], minEvidenceStrength: "browser_interaction",
};

const EVIDENCE = [{ kind: "trace_step" as const, ref: "run_test/trace_step/f1-s1-character-keys.json" }];
const KEYS = ["a", "g", "s", "/"];

function probe(overrides: Partial<CharacterKeysProbe> = {}): CharacterKeysProbe {
  return { kind: "character-keys", stopped: "done", pressed: KEYS, notPressed: [], shortcuts: [], unconfirmed: [], changesAlone: false, ownChanges: [], evidence: EVIDENCE, ...overrides };
}
function observe(...probes: CharacterKeysProbe[]): Observation {
  return fakeObservation({ scenario: "initial-state", after: fakeSnapshot([{ key: "h1", role: "heading", name: "Shop" }]), probes });
}
const run = (...observations: Observation[]) => characterKeyShortcuts.run(observations, RULE);

describe("each change in words", () => {
  it("says what each kind of change did", () => {
    expect(describeChange({ kind: "navigation", sameOrigin: true, newDocument: true })).toBe("loaded another page of the same site");
    expect(describeChange({ kind: "navigation", sameOrigin: false, newDocument: true })).toBe("loaded a page of another site");
    expect(describeChange({ kind: "navigation", sameOrigin: true, newDocument: false })).toBe("changed the page's address in place");
    expect(describeChange({ kind: "popup" })).toBe("opened a new page or popup");
    expect(describeChange({ kind: "native-dialog", type: "confirm", message: "Leave?" })).toBe('opened a browser confirm "Leave?"');
    expect(describeChange({ kind: "native-dialog", type: "beforeunload", message: "" })).toBe("tried to leave the page (the browser asked whether to leave)");
    expect(describeChange({ kind: "dialog", role: "dialog", name: "Search" })).toBe('opened a dialog "Search"');
    expect(describeChange({ kind: "dialog", role: "alertdialog", name: "Delete?" })).toBe('opened an alert dialog "Delete?"');
    expect(describeChange({ kind: "focus", role: "searchbox", name: "Search", field: true })).toBe('moved focus to the field, searchbox "Search"');
    expect(describeChange({ kind: "focus", role: "link", name: "Next", field: false })).toBe('moved focus to link "Next"');
    expect(describeChange({ kind: "content", added: 3, removed: 0, changed: 1 })).toBe("changed the page's content (3 added, 0 removed and 1 changed in the tree)");
  });

  it("cuts a long name at 80 characters", () => {
    expect(describeChange({ kind: "dialog", role: "dialog", name: "x".repeat(100) })).toBe(`opened a dialog "${"x".repeat(80)}…"`);
  });
});

describe("rule.keyboard.character-key-shortcuts", () => {
  it("reports s opening a search dialog, and g navigating, each as suspected, page-wide, with the probe's record", () => {
    const results = run(observe(probe({
      shortcuts: [
        { key: "s", changes: [{ kind: "dialog", role: "dialog", name: "Search" }, { kind: "focus", role: "searchbox", name: "Query", field: true }] },
        { key: "g", changes: [{ kind: "navigation", sameOrigin: true, newDocument: true }] },
      ],
    })));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure", "suspected_failure"]);
    expect(results[0]!.observed).toBe('with focus on the body, the single character key "s" opened a dialog "Search", and moved focus to the field, searchbox "Query"; it did so again when pressed on the page loaded again');
    expect(results[1]!.observed).toBe('with focus on the body, the single character key "g" loaded another page of the same site; it did so again when pressed on the page loaded again');
    for (const entry of results) {
      expect(entry).toMatchObject({ ruleId: "rule.keyboard.character-key-shortcuts", ruleVersion: 1, criteria: ["2.1.4"], strength: "browser_interaction", confidence: 0.7, evidence: EVIDENCE });
      expect(entry.element).toBeUndefined();
      expect(entry.assumptions).toEqual(["Whether the shortcut can be turned off or remapped to a key with Ctrl or Alt isn't tested: a setting that does either isn't looked for."]);
    }
  });

  it("gives nothing when every key was pressed and none changed the page: no pass either", () => {
    expect(run(observe(probe()))).toEqual([]);
    // A shortcut with Ctrl or Alt, or one that works only in its field, leaves the probe's result like this.
  });

  it("gives nothing for a run without the probe", () => {
    expect(run(fakeObservation({ scenario: "initial-state", after: fakeSnapshot([{ key: "h1", role: "heading", name: "Shop" }]) }))).toEqual([]);
  });

  it("reports a shortcut only, with no inconclusive, when the probe also stopped early", () => {
    const results = run(observe(probe({ stopped: "change-limit", pressed: ["a", "g"], notPressed: ["s", "/"], shortcuts: [{ key: "a", changes: [{ kind: "popup" }] }], unconfirmed: ["g"] })));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure"]);
  });
});

describe("inconclusive when the probe couldn't rule a shortcut out", () => {
  const only = (overrides: Partial<CharacterKeysProbe>) => {
    const results = run(observe(probe(overrides)));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ verdict: "inconclusive", confidence: 0.5, evidence: EVIDENCE });
    return results[0]!.observed;
  };

  it("when the step's view isn't the page the opener loads", () => {
    expect(only({ stopped: "other-page", pressed: [], notPressed: KEYS })).toBe("no single character key was seen to change the page, but the probe presses keys in a fresh load of the page the flow starts on, and this step's view is another page, so no key was pressed");
  });

  it("when the body takes text", () => {
    expect(only({ stopped: "editable-body", pressed: [], notPressed: KEYS, changesAlone: true })).toBe("no single character key was seen to change the page, but the page's body takes text (contenteditable or designMode), so no key was pressed: each would have typed into the page");
  });

  it("when focus was on an element, saying where and how many keys weren't pressed", () => {
    expect(only({ stopped: "focus-off-body", pressed: [], notPressed: KEYS, focusedOn: { role: "textbox", name: "Email" } })).toBe('no single character key was seen to change the page, but focus was on the textbox "Email" rather than the body, so 4 of the 4 keys weren\'t pressed');
    expect(only({ stopped: "focus-off-body", pressed: ["a", "g", "s"], notPressed: ["/"] })).toMatch(/focus was on an element rather than the body, so 1 of the 4 keys wasn't pressed$/);
  });

  it("when the probe stopped at its most changes, all unconfirmed", () => {
    expect(only({ stopped: "change-limit", pressed: ["a", "g"], notPressed: ["s", "/"], unconfirmed: ["a", "g"] })).toBe('no single character key was seen to change the page, but 2 keys changed the page, the most the probe follows up, so 2 keys weren\'t pressed; and "a", "g" changed the page once, but not again when pressed on the page loaded again, or only as the page did with no key');
  });

  it("when the page didn't settle after a load", () => {
    expect(only({ stopped: "unsettled", pressed: ["a"], notPressed: ["g", "s", "/"] })).toBe("no single character key was seen to change the page, but after it loaded, the page loaded another document by itself, or kept opening a popup or a dialog by itself, so 3 keys weren't pressed");
  });

  it("when a change didn't happen again", () => {
    expect(only({ unconfirmed: ["s"] })).toBe('no single character key was seen to change the page, but "s" changed the page once, but not again when pressed on the page loaded again, or only as the page did with no key');
  });

  it("when the page's content changes by itself", () => {
    expect(only({ changesAlone: true })).toBe("no single character key was seen to change the page, but the page's content changes by itself, so a key that changes only content couldn't be told apart");
  });

  it("when the page made another change by itself, saying which", () => {
    expect(only({ ownChanges: [{ kind: "dialog", role: "dialog", name: "Cookies" }, { kind: "navigation", sameOrigin: true, newDocument: false }] })).toBe('no single character key was seen to change the page, but with no key pressed, the page opened a dialog "Cookies", and changed the page\'s address in place, so a key that did only the same couldn\'t be told apart');
    expect(untestedReasons(probe({ stopped: "other-page", pressed: [], notPressed: KEYS, ownChanges: [{ kind: "popup" }] }))).toHaveLength(1);
  });

  it("gives one per probe, whatever the number of reasons", () => {
    expect(untestedReasons(probe({ stopped: "focus-off-body", pressed: ["a"], notPressed: ["g", "s", "/"], unconfirmed: ["a"], changesAlone: true }))).toHaveLength(3);
    expect(run(observe(probe({ unconfirmed: ["a"], changesAlone: true })), observe(probe({ changesAlone: true })))).toHaveLength(2);
  });
});

describe("registration", () => {
  it("is exported and is not in CHECKS", () => {
    expect(SHORTCUT_CHECKS).toEqual([characterKeyShortcuts]);
    expect(CHECKS).not.toContain(characterKeyShortcuts);
    expect(CHECKS.map((check) => check.ruleId)).not.toContain(characterKeyShortcuts.ruleId);
  });
});
