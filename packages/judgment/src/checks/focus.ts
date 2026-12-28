// Checks for the focus rules (2.4.3, 2.4.7, 2.4.11). Comments map requiredEvidence lines to code.

import type { A11ySnapshot } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { actedKey, ancestors, describe, erroredFields, isVisible, isWithin, result, SUBMIT_SCENARIOS } from "./util.ts";

const LANDMARK_ROLES = new Set(["banner", "navigation", "main", "contentinfo", "complementary", "search"]);

/** The outermost landmark around a node, or undefined when it sits outside every landmark. */
function landmarkOf(snapshot: A11ySnapshot, key: string): string | undefined {
  const chain = [snapshot.nodes[key]!, ...ancestors(snapshot, key)];
  return chain.filter((node) => LANDMARK_ROLES.has(node.role)).at(-1)?.key;
}

const positiveTabindex = (snapshot: A11ySnapshot, key: string) => Number.parseInt(snapshot.nodes[key]?.dom?.attributes.tabindex ?? "", 10) > 0;

/** Departures of a tab sequence from document order that the rule names. Empty when there are none. */
function sequenceDepartures(snapshot: A11ySnapshot, stops: string[]): string[] {
  const out: string[] = [];
  const position = new Map(snapshot.order.map((key, index) => [key, index]));
  // positive tabindex values move focus ahead of the main content: a positive-tabindex stop is
  // reached before a stop that comes earlier in the document.
  for (const [index, key] of stops.entries()) {
    if (!positiveTabindex(snapshot, key)) continue;
    const overtaken = stops.slice(index + 1).find((later) => (position.get(later) ?? -1) < (position.get(key) ?? -1));
    if (overtaken) {
      out.push(`${describe(snapshot.nodes[key]!)} has tabindex ${snapshot.nodes[key]!.dom!.attributes.tabindex} and is reached before ${describe(snapshot.nodes[overtaken]!)}, which comes earlier in the page`);
      break;
    }
  }
  // the sequence separates related content, such as reaching the footer before the form: the
  // order in which landmarks are first reached differs from their order in the page.
  const reached: string[] = [];
  for (const key of stops) {
    const landmark = landmarkOf(snapshot, key);
    if (landmark && !reached.includes(landmark)) reached.push(landmark);
  }
  const documentOrder = [...reached].sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
  if (reached.some((key, index) => key !== documentOrder[index])) {
    out.push(`landmarks are reached in the order ${reached.map((key) => snapshot.nodes[key]!.role).join(", ")}, but appear in the page as ${documentOrder.map((key) => snapshot.nodes[key]!.role).join(", ")}`);
  }
  return out;
}

/** rule.focus.order v1 (2.4.3). Page-wide results: the evidence is a sequence or a focus move, not one element. */
export const focusOrder: Check = {
  ruleId: "rule.focus.order",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.after;
      // appliesWhen (first half): the flow moves focus sequentially through the view.
      for (const sequence of probesOf(observation, "tab-sequence")) {
        const stops = sequence.stops.map((stop) => stop.key).filter((key) => snapshot.nodes[key]);
        if (stops.length === 0) continue;
        const departures = sequenceDepartures(snapshot, stops);
        if (departures.length > 0) {
          out.push(result(this, rule, { observation, verdict: "suspected_failure", strength: "browser_interaction", confidence: 0.8, observed: departures.join("; ") }));
        } else if (sequence.stops.some((stop) => !stop.bounds)) {
          // inconclusiveWhen: on-screen positions can't be recorded for the focusable elements.
          out.push(result(this, rule, { observation, verdict: "inconclusive", strength: "browser_interaction", observed: "some stops in the tab sequence have no on-screen position" }));
        } else {
          out.push(result(this, rule, { observation, verdict: "pass", strength: "browser_interaction", observed: `the ${stops.length} stops of the tab sequence follow the page's order, with no positive tabindex jumps` }));
        }
      }
      // appliesWhen (second half): an action moves focus. Pointer activations are left out: where a
      // click leaves focus is the pointer's doing, not the page's. So is a team step not declared
      // as keyboard (via external): actedKey is undefined for both. A team step is a submit scenario.
      const acted = actedKey(observation);
      const { before, diff } = observation.browser;
      if (!acted || !before || !diff || (!SUBMIT_SCENARIOS.has(observation.context.scenario) && observation.context.scenario !== "open-dialog")) continue;
      const { to } = diff.focus;
      if (to === snapshot.rootKey) {
        if (diff.removed.includes(acted) || !snapshot.nodes[acted]) {
          // suspected: focus lands on the document because the focused element was removed.
          const gone = before.nodes[acted];
          out.push(result(this, rule, { observation, verdict: "suspected_failure", strength: "browser_interaction", confidence: 0.8, observed: `the action removed ${gone ? describe(gone) : "the element"}, which had focus, and focus fell to the document` }));
        } else {
          out.push(result(this, rule, { observation, verdict: "inconclusive", strength: "browser_interaction", observed: "focus fell to the document after the action, though the element that had focus is still in the page" }));
        }
        continue;
      }
      const target = snapshot.nodes[to];
      if (!target) continue;
      // pass: focus stays on the control that was acted on.
      if (to === acted) {
        out.push(result(this, rule, { observation, verdict: "pass", strength: "browser_interaction", observed: `focus stayed on ${describe(target)}, the control acted on` }));
        continue;
      }
      // pass: focus moves to the first invalid field (accepted implementation).
      const errored = erroredFields(observation).map((field) => field.key);
      if (errored[0] === to) {
        out.push(result(this, rule, { observation, verdict: "pass", strength: "browser_interaction", observed: `focus moved to ${describe(target)}, the first field in error` }));
        continue;
      }
      // pass: focus moves to the action's result, such as an error summary or a dialog the action added.
      const added = diff.added.filter((key) => snapshot.nodes[key]);
      if (added.some((key) => isWithin(snapshot, to, key) || isWithin(snapshot, key, to))) {
        out.push(result(this, rule, { observation, verdict: "pass", strength: "browser_interaction", observed: `focus moved to ${describe(target)}, content the action added` }));
        continue;
      }
      // Whether another destination is "unrelated to the action and its result" is semantic.
      const origin = before.nodes[acted] ?? snapshot.nodes[acted];
      out.push(result(this, rule, { observation, verdict: "inconclusive", strength: "browser_interaction", observed: `focus moved from ${origin ? describe(origin) : "the control acted on"} to ${describe(target)}, which is neither that control, the first field in error, nor content the action added` }));
    }
    return out;
  },
};

/** rule.focus.visible v1 (2.4.7). */
export const focusVisible: Check = {
  ruleId: "rule.focus.visible",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.after;
      for (const probe of probesOf(observation, "focus-style")) {
        const node = snapshot.nodes[probe.key];
        const element = node ? { key: node.key, snapshot } : undefined;
        const label = node ? describe(node) : "a focused element";
        const base = { observation, element, strength: "browser_interaction" as const, evidence: probe.evidence };
        if (probe.screenshotChanged === null) {
          // inconclusiveWhen: screenshots are not captured in both states. A comparison that couldn't
          // be made (different scroll or size) is no evidence either way, never a pass.
          out.push(result(this, rule, { ...base, verdict: "inconclusive", observed: `the focused and unfocused screenshots of ${label} couldn't be compared` }));
        } else if (!probe.styleChanged && !probe.screenshotChanged) {
          // suspected: same computed outline, box-shadow, border and background, and the screenshots don't differ.
          out.push(result(this, rule, { ...base, verdict: "suspected_failure", confidence: 0.9, observed: `${label} looks the same focused and unfocused: no computed style or pixel in its box or outline area changed` }));
        } else if (probe.styleChanged && probe.screenshotChanged) {
          // pass: a computed style differs and the screenshots differ.
          out.push(result(this, rule, { ...base, verdict: "pass", observed: `${label}'s computed style and screenshot both change when it is focused` }));
        } else {
          // Mixed: one signal changed and the other didn't. The rule needs both for either verdict.
          const which = probe.styleChanged ? "its computed style changes but its screenshot doesn't" : "its screenshot changes but no computed style does";
          out.push(result(this, rule, { ...base, verdict: "inconclusive", observed: `when ${label} is focused, ${which}` }));
        }
      }
    }
    return out;
  },
};

/** rule.focus.not-obscured v1 (2.4.11). */
export const focusNotObscured: Check = {
  ruleId: "rule.focus.not-obscured",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.after;
      // appliesWhen: fixed or sticky author content is shown. The probes come from the traversal of a
      // freshly loaded view, so no overlay was opened by the user (precondition).
      const overlays = snapshot.order.filter((key) => snapshot.nodes[key]!.dom?.fixedOrSticky && isVisible(snapshot.nodes[key]!));
      if (overlays.length === 0) continue;
      for (const probe of probesOf(observation, "obscured")) {
        if (probe.sampledPoints === 0 || overlays.some((overlay) => isWithin(snapshot, probe.key, overlay))) continue;
        const node = snapshot.nodes[probe.key];
        const element = node ? { key: node.key, snapshot } : undefined;
        const label = node ? describe(node) : "a focused element";
        const covers = probe.coveredBy.map((key) => (snapshot.nodes[key] ? describe(snapshot.nodes[key]!) : key)).join(", ");
        if (!probe.fullyCovered) {
          // pass: at least part of the focused element's box isn't covered.
          out.push(result(this, rule, { observation, element, verdict: "pass", strength: "browser_interaction", observed: `${probe.sampledPoints - probe.coveredPoints} of ${probe.sampledPoints} sampled points of ${label} are not covered` }));
        } else if (!probe.opaque) {
          // inconclusiveWhen: the overlay's opacity can't be established as opaque.
          out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "browser_interaction", observed: `${label} is fully covered by ${covers}, but the cover is translucent` }));
        } else {
          // confirmed: every point of the box is covered by opaque overlay content painted above it (hit testing).
          out.push(result(this, rule, { observation, element, verdict: "confirmed_failure", strength: "browser_interaction", observed: `all ${probe.sampledPoints} sampled points of ${label} are covered by ${covers}, which is opaque` }));
        }
      }
    }
    return out;
  },
};

export const FOCUS_CHECKS: Check[] = [focusOrder, focusVisible, focusNotObscured];
