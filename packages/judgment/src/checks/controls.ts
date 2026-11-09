// Checks for the controls rules (4.1.2). Comments map the rules' requiredEvidence lines to code.

import type { A11yNode, A11ySnapshot } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { ancestors, descendants, describe, firstSightings, INTERACTIVE_ROLES, isVisible, NATIVE_INTERACTIVE_TAGS, result } from "./util.ts";

/** rule.controls.accessible-name v1. Only interactive roles: a generic element presented as a control is role-exposed's concern. */
export const accessibleName: Check = {
  ruleId: "rule.controls.accessible-name",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, snapshot, node } of firstSightings(observations)) {
      // appliesWhen: an interactive element; preconditions: visible and enabled.
      if (!INTERACTIVE_ROLES.has(node.role) || !isVisible(node) || node.states.disabled) continue;
      const element = { key: node.key, snapshot };
      if (node.name.trim() === "") {
        // confirmed: the computed accessible name is empty or only whitespace.
        out.push(result(this, rule, { observation, element, verdict: "confirmed_failure", strength: "dom", observed: `${node.role} at ${node.treePath} has no accessible name` }));
      } else {
        // pass: the computed name isn't empty (placeholder and title are accepted sources).
        out.push(result(this, rule, { observation, element, verdict: "pass", strength: "dom", observed: `${describe(node)} has an accessible name (from ${node.nameSource})` }));
      }
    }
    return out;
  },
};

const NON_INTERACTIVE_ROLES = new Set(["generic", "none", "presentation", "paragraph", "image", "img", "group", "listitem", "cell", "row"]);

/**
 * Elements presented as controls without an interactive role: a non-interactive role with click
 * handling or a pointer cursor, outside any native control, and containing no controls itself (an
 * element holding controls is a container that delegates events, such as a framework's root).
 * The harness probes these with the real pointer.
 */
export function roleExposedCandidates(snapshot: A11ySnapshot): A11yNode[] {
  return snapshot.order
    .map((key) => snapshot.nodes[key]!)
    .filter((node) => {
      if (!NON_INTERACTIVE_ROLES.has(node.role) || !node.dom || !isVisible(node)) return false;
      if (node.dom.clickSignals.length === 0 && !node.dom.pointerCursor) return false;
      if (ancestors(snapshot, node.key).some((ancestor) => INTERACTIVE_ROLES.has(ancestor.role) || NATIVE_INTERACTIVE_TAGS.has(ancestor.dom?.tag ?? ""))) return false;
      return !descendants(snapshot, node.key).some((child) => INTERACTIVE_ROLES.has(child.role) || child.states.focusable);
    });
}

/** rule.controls.role-exposed v1. */
export const roleExposed: Check = {
  ruleId: "rule.controls.role-exposed",
  ruleVersion: 1,
  emits: ["confirmed_failure", "suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    const pointerProbes = observations.flatMap((observation) => probesOf(observation, "pointer").map((probe) => ({ observation, probe })));
    for (const { observation, snapshot, node } of firstSightings(observations)) {
      const signals = node.dom?.clickSignals ?? [];
      if (INTERACTIVE_ROLES.has(node.role)) {
        // pass: the element exposes an interactive role that matches its click handling.
        if (signals.length > 0 && isVisible(node)) {
          out.push(result(this, rule, { observation, element: { key: node.key, snapshot }, verdict: "pass", strength: "dom", observed: `${describe(node)} handles clicks (${signals.join(", ")}) and exposes the ${node.role} role` }));
        }
        continue;
      }
      if (!roleExposedCandidates(snapshot).some((candidate) => candidate.key === node.key)) continue;
      const element = { key: node.key, snapshot };
      const how = signals.length > 0 ? `handles clicks (${signals.join(", ")})` : "shows a pointer cursor";
      const probed = pointerProbes.find(({ probe }) => probe.key === node.key);
      const assumptions = [`${describe(node)} is presented as a control: it ${how}`];
      if (!probed) {
        if (signals.length > 0) out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "dom", assumptions, observed: `${describe(node)} ${how}, but was never activated with the pointer` }));
        continue;
      }
      if (probed.probe.stateChanged) {
        // confirmed: a non-interactive role, and pointer activation changes the page state.
        out.push(result(this, rule, { observation: probed.observation, element, verdict: "confirmed_failure", strength: "browser_interaction", confidence: signals.length > 0 ? 0.95 : 0.8, assumptions, observed: `${describe(node)} has the ${node.role} role, and clicking it changed the page` }));
      } else if (signals.length > 0) {
        // suspected: a non-interactive role and a click handler, but activation produced no observable change.
        out.push(result(this, rule, { observation: probed.observation, element, verdict: "suspected_failure", strength: "browser_interaction", confidence: 0.6, assumptions, observed: `${describe(node)} has the ${node.role} role and ${how}, but clicking it changed nothing observable` }));
      }
    }
    return out;
  },
};

export const CONTROLS_CHECKS: Check[] = [accessibleName, roleExposed];
