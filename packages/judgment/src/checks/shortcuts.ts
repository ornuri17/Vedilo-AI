// 2.1.4 Character Key Shortcuts (decision #197; wave 2 card 6 of #70), over the character-keys probe.
// The probe pressed single letters, digits and punctuation with focus on the body of a fresh page, and
// pressed again, on the page loaded again, each key that changed something. A key whose change
// happened both times is a shortcut made of one character key, and is reported. Whether it can be
// turned off or remapped, or is active only when a component has focus, isn't tested: the probe
// can't find such a setting, so the verdict stays Suspected.
//
// When the probe found none but couldn't press every key with focus on the body, or saw a change that
// didn't happen again, or couldn't tell a change of content from the page's own, the page gets ONE
// inconclusive with the reasons. A page where every key was pressed and none changed anything gives
// nothing, not a pass: only keys of one layout, without Shift, were pressed. The check is exported as
// SHORTCUT_CHECKS but is not in CHECKS: its rule lands with its own card.

import type { CharacterKeyChange, CharacterKeysProbe } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { result } from "./util.ts";

const quoted = (text: string) => JSON.stringify(text.length > 80 ? `${text.slice(0, 80)}…` : text);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const keyList = (keys: string[]) => keys.map((key) => JSON.stringify(key)).join(", ");
const notPressed = (count: number) => `${plural(count, "key")} ${count === 1 ? "wasn't" : "weren't"} pressed`;

/** What a change did, in words. */
export function describeChange(change: CharacterKeyChange): string {
  switch (change.kind) {
    case "navigation":
      if (!change.newDocument) return "changed the page's address in place";
      return change.sameOrigin ? "loaded another page of the same site" : "loaded a page of another site";
    case "popup":
      return "opened a new page or popup";
    case "native-dialog":
      if (change.type === "beforeunload") return "tried to leave the page (the browser asked whether to leave)";
      return `opened a browser ${change.type} ${quoted(change.message)}`;
    case "dialog":
      return `opened ${change.role === "dialog" ? "a dialog" : "an alert dialog"} ${quoted(change.name)}`;
    case "focus":
      return `moved focus to ${change.field ? "the field, " : ""}${change.role} ${quoted(change.name)}`;
    case "content":
      return `changed the page's content (${change.added} added, ${change.removed} removed and ${change.changed} changed in the tree)`;
  }
}

/** Why the probe couldn't rule out a shortcut, in words; empty when every key was pressed and none changed the page. */
export function untestedReasons(probe: CharacterKeysProbe): string[] {
  const reasons: string[] = [];
  const left = probe.notPressed.length;
  switch (probe.stopped) {
    case "other-page":
      reasons.push("the probe presses keys in a fresh load of the page the flow starts on, and this step's view is another page, so no key was pressed");
      break;
    case "editable-body":
      reasons.push("the page's body takes text (contenteditable or designMode), so no key was pressed: each would have typed into the page");
      break;
    case "focus-off-body": {
      const where = probe.focusedOn ? `the ${probe.focusedOn.role} ${quoted(probe.focusedOn.name)}` : "an element";
      reasons.push(`focus was on ${where} rather than the body, so ${left} of the ${probe.pressed.length + left} keys ${left === 1 ? "wasn't" : "weren't"} pressed`);
      break;
    }
    case "change-limit":
      reasons.push(`${plural(probe.shortcuts.length + probe.unconfirmed.length, "key")} changed the page, the most the probe follows up, so ${notPressed(left)}`);
      break;
    case "unsettled":
      reasons.push(`after it loaded, the page loaded another document by itself, or kept opening a popup or a dialog by itself, so ${notPressed(left)}`);
      break;
    case "done":
      break;
  }
  if (probe.unconfirmed.length > 0) reasons.push(`${keyList(probe.unconfirmed)} changed the page once, but not again when pressed on the page loaded again, or only as the page did with no key`);
  const pressedAny = probe.stopped !== "other-page" && probe.stopped !== "editable-body";
  if (probe.changesAlone && pressedAny) {
    reasons.push("the page's content changes by itself, so a key that changes only content couldn't be told apart");
  }
  if (probe.ownChanges.length > 0 && pressedAny) {
    reasons.push(`with no key pressed, the page ${probe.ownChanges.map(describeChange).join(", and ")}, so a key that did only the same couldn't be told apart`);
  }
  return reasons;
}

/**
 * rule.keyboard.character-key-shortcuts v1 (2.1.4): no single character key changes the page with
 * focus on the body, unless the shortcut can be turned off, remapped, or works only when its
 * component has focus. A failure is at most suspected.
 */
export const characterKeyShortcuts: Check = {
  ruleId: "rule.keyboard.character-key-shortcuts",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const probe of probesOf(observation, "character-keys")) {
        const base = { observation, evidence: probe.evidence, strength: "browser_interaction" as const };
        for (const shortcut of probe.shortcuts) {
          const did = shortcut.changes.map(describeChange).join(", and ");
          out.push(result(this, rule, {
            ...base,
            verdict: "suspected_failure",
            confidence: 0.7,
            observed: `with focus on the body, the single character key ${JSON.stringify(shortcut.key)} ${did}; it did so again when pressed on the page loaded again`,
            assumptions: ["Whether the shortcut can be turned off or remapped to a key with Ctrl or Alt isn't tested: a setting that does either isn't looked for."],
          }));
        }
        if (probe.shortcuts.length > 0) continue;
        const reasons = untestedReasons(probe);
        if (reasons.length === 0) continue;
        out.push(result(this, rule, {
          ...base,
          verdict: "inconclusive",
          confidence: 0.5,
          observed: `no single character key was seen to change the page, but ${reasons.join("; and ")}`,
        }));
      }
    }
    return out;
  },
};

export const SHORTCUT_CHECKS: Check[] = [characterKeyShortcuts];
