// Checks for the keyboard rules (2.1.1, 2.1.2). Comments map requiredEvidence lines to code.

import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { descendants, describe, isNative, normalize, result } from "./util.ts";

/** rule.keyboard.operable v1 (2.1.1). */
export const keyboardOperable: Check = {
  ruleId: "rule.keyboard.operable",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.before ?? observation.browser.after;
      const activations = probesOf(observation, "activation");
      for (const reach of probesOf(observation, "keyboard-reach")) {
        const node = snapshot.nodes[reach.key] ?? observation.browser.after.nodes[reach.key];
        if (!node) continue;
        const element = { key: node.key, snapshot: snapshot.nodes[reach.key] ? snapshot : observation.browser.after };
        const mine = activations.filter((activation) => activation.key === reach.key);
        const byKeyboard = mine.find((activation) => activation.via === "keyboard");
        const implicit = mine.find((activation) => activation.via === "implicit-submit");
        const pointer = mine.find((activation) => activation.via === "pointer");
        if (reach.reached) {
          if (!isNative(node)) {
            // pass needs the keyboard and pointer results to match; a custom control isn't compared here.
            out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "browser_interaction", observed: `${describe(node)} was reached by keyboard, but as a custom control its keyboard activation wasn't compared with the pointer` }));
          } else if (!byKeyboard || byKeyboard.stateChanged) {
            // pass: reached by keyboard; native controls act the same for keyboard and pointer (accepted implementation).
            out.push(result(this, rule, { observation, element, verdict: "pass", strength: "browser_interaction", observed: `${describe(node)} was reached with Tab${byKeyboard ? " and activated with Enter" : ""}` }));
          } else {
            out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "browser_interaction", observed: `${describe(node)} was reached with Tab, but Enter changed nothing observable` }));
          }
          continue;
        }
        // appliesWhen: the target must be reached to complete the flow. If Enter in a field did the job, it needn't be.
        if (implicit?.stateChanged) continue;
        if (pointer) {
          if (pointer.stateChanged) {
            // confirmed: the target can't be reached with Tab, and pointer activation shows it performs the step.
            out.push(result(this, rule, { observation, element, verdict: "confirmed_failure", strength: "browser_interaction", blocksKeyboardCompletion: true, observed: `${describe(node)} can't be reached with Tab${implicit ? ", Enter in a field doesn't submit," : ""} and only the pointer performs the step` }));
          } else {
            // inconclusiveWhen: pointer activation itself produced no state change to compare against.
            out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "browser_interaction", observed: `${describe(node)} can't be reached with Tab, and the pointer didn't change the page either` }));
          }
        } else if (node.states.required) {
          // confirmed: a field the flow needs can't be reached with Tab.
          out.push(result(this, rule, { observation, element, verdict: "confirmed_failure", strength: "browser_interaction", blocksKeyboardCompletion: true, observed: `the required ${describe(node)} can't be reached with Tab` }));
        }
      }
    }
    return out;
  },
};

const EXIT_INSTRUCTION = /\b(press|use|hit)\b[^.]{0,40}\b(esc|escape|tab|f6|ctrl|control|alt|key)\b/i;

/** rule.keyboard.no-trap v1 (2.1.2). */
export const keyboardNoTrap: Check = {
  ruleId: "rule.keyboard.no-trap",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const trap of probesOf(observation, "trap")) {
        const snapshot = observation.browser.after;
        const container = snapshot.nodes[trap.containerKey];
        if (!container) continue;
        const element = { key: container.key, snapshot };
        if (trap.escaped) {
          // pass: a standard key, or Enter or Space on a control inside, moves focus out or closes it.
          out.push(result(this, rule, { observation, element, verdict: "pass", strength: "browser_interaction", observed: `focus left ${describe(container)} with ${trap.escapedWith}` }));
          continue;
        }
        if (trap.trail.length === 0) {
          // inconclusiveWhen: focus can't be confirmed inside the component before testing.
          out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "browser_interaction", observed: `focus wasn't inside ${describe(container)} when testing began` }));
          continue;
        }
        const text = descendants(snapshot, container.key).filter((node) => node.role === "StaticText").map((node) => node.name).join(" ");
        if (EXIT_INSTRUCTION.test(normalize(text))) {
          // the component names an exit key the probe doesn't try: not a confirmed trap.
          out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "browser_interaction", observed: `focus stayed in ${describe(container)}, which shows an instruction naming a key: "${text.slice(0, 80)}"` }));
          continue;
        }
        // confirmed: Tab, Shift+Tab and Escape never leave, no control inside closes it, and no visible instruction names another key.
        const tried = trap.controlsTried.length > 0 ? `; Enter and Space on ${trap.controlsTried.length} control(s) inside didn't close it` : "; it holds no control to close it with";
        out.push(result(this, rule, { observation, element, verdict: "confirmed_failure", strength: "browser_interaction", blocksKeyboardCompletion: true, observed: `focus never left ${describe(container)} after Tab, Shift+Tab and Escape${tried}` }));
      }
    }
    return out;
  },
};

export const KEYBOARD_CHECKS: Check[] = [keyboardOperable, keyboardNoTrap];
