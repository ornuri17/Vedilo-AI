// Checks for the forms rules. Each check's comments map the rule's requiredEvidence lines to code.

import type { A11yNode, A11ySnapshot } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { autocompleteToken, declaredPurpose, inferPurpose, PURPOSE_TOKENS } from "./purpose.ts";
import {
  addedTexts,
  describe,
  erroredFields,
  errorTextFor,
  FIELD_ROLES,
  firstSightings,
  isVisible,
  isWithin,
  normalize,
  result,
  submitAttempts,
} from "./util.ts";

const LABELLABLE = new Set(["textbox", "searchbox", "combobox", "listbox", "checkbox", "radio"]);

/** The visible text just before and just after a node in document order, outside the node itself. */
function adjacentTexts(snapshot: A11ySnapshot, key: string): string[] {
  const index = snapshot.order.indexOf(key);
  const isText = (candidate: string) => {
    const node = snapshot.nodes[candidate]!;
    return node.role === "StaticText" && node.name.trim() !== "" && isVisible(node) && !isWithin(snapshot, candidate, key);
  };
  const before = snapshot.order.slice(0, index).reverse().find(isText);
  const after = snapshot.order.slice(index + 1).find(isText);
  return [before, after].flatMap((candidate) => (candidate ? [normalize(snapshot.nodes[candidate]!.name)] : []));
}
const TEXT_ENTRY = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

/** rule.forms.label-present v1 (1.3.1, 3.3.2). */
export const labelPresent: Check = {
  ruleId: "rule.forms.label-present",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, snapshot, node } of firstSightings(observations)) {
      // appliesWhen: an input that accepts user input; preconditions: visible, enabled (aria-hidden nodes aren't in the tree).
      if (!LABELLABLE.has(node.role) || !isVisible(node) || node.states.disabled) continue;
      const element = { key: node.key, snapshot };
      if (node.nameSource === "none" || node.nameSource === "placeholder" || node.nameSource === "title") {
        // confirmed: no label element, aria-labelledby or aria-label, and any name comes only from placeholder or title.
        out.push(result(this, rule, { observation, element, verdict: "confirmed_failure", strength: "dom", observed: `${describe(node)} has no programmatic label; its name comes from ${node.nameSource === "none" ? "nothing" : `its ${node.nameSource}`}` }));
      } else if (node.nameSource === "label" || node.nameSource === "labelledby") {
        // pass: a programmatic label whose text is visible next to the input.
        out.push(result(this, rule, { observation, element, verdict: "pass", strength: "dom", observed: `${describe(node)} is labelled by ${node.nameSource === "label" ? "a label element" : "aria-labelledby"}` }));
      } else if (node.nameSource === "aria-label") {
        // accepted: aria-label that repeats visible text next to the input. The neighbours are read
        // from the tree, since the reading stream merges a label read just before its control.
        const verdict = adjacentTexts(snapshot, node.key).includes(normalize(node.name)) ? "pass" : "inconclusive";
        out.push(result(this, rule, { observation, element, verdict, strength: "dom", observed: verdict === "pass" ? `${describe(node)} has an aria-label repeating the visible text next to it` : `${describe(node)} has an aria-label with no matching visible text next to it` }));
      } else {
        out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "dom", observed: `the source of the name of ${describe(node)} can't be determined` }));
      }
    }
    return out;
  },
};

/** rule.forms.instructions-reachable v1 (1.3.1, 3.3.2). Unassociated text can't be attributed to an input deterministically, so the rule doesn't apply to it here. */
export const instructionsReachable: Check = {
  ruleId: "rule.forms.instructions-reachable",
  ruleVersion: 1,
  emits: ["pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, snapshot, node } of firstSightings(observations)) {
      if (!FIELD_ROLES.has(node.role) || !isVisible(node) || node.relations.describedBy.length === 0) continue;
      // pass: the instruction text is part of the input's accessible description.
      out.push(result(this, rule, { observation, element: { key: node.key, snapshot }, verdict: "pass", strength: "dom", observed: `${describe(node)} is described by "${node.description}"` }));
    }
    return out;
  },
};

const VISUAL_ASSUMPTION =
  "the field is marked in error visually: its border or background changed during the submit and it is invalid by its own constraints";

/** rule.forms.error-described-in-text v1 (3.3.1). */
export const errorDescribedInText: Check = {
  ruleId: "rule.forms.error-described-in-text",
  ruleVersion: 1,
  emits: ["confirmed_failure", "suspected_failure", "pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of submitAttempts(observations)) {
      const after = observation.browser.after;
      const fields = after.order.filter((key) => FIELD_ROLES.has(after.nodes[key]!.role));
      const added = addedTexts(observation);
      const links = new Map(
        (observation.browser.diff?.added ?? [])
          .map((key) => after.nodes[key]!)
          .filter((node) => node.role === "link" && node.dom?.attributes.href?.startsWith("#"))
          .map((node) => [node.dom!.attributes.href!.slice(1), node]),
      );
      const changed = new Map((observation.browser.diff?.changed ?? []).map((change) => [change.key, change.fields]));
      // appliesWhen: a submit attempt left a specific field in an error state.
      for (const { key, via } of erroredFields(observation)) {
        const node = after.nodes[key]!;
        const element = { key, snapshot: after };
        const confidence = via === "aria-invalid" ? 0.95 : 0.7;
        const assumptions = via === "visual" ? [VISUAL_ASSUMPTION] : [];
        const fieldChanges = changed.get(key) ?? [];
        // pass: text describes the error and identifies the field. Identified by the field's
        // description or label changing, text placed right after it, text naming it, or a summary link to it.
        const describedNow = fieldChanges.includes("description") || fieldChanges.includes("relations.errorMessage") || fieldChanges.includes("name");
        const placed = errorTextFor(observation, key, fields);
        const summary = node.dom?.attributes.id ? links.get(node.dom.attributes.id) : undefined;
        if (describedNow || placed.length > 0 || summary) {
          const how = describedNow ? `its description now reads "${node.description}"` : placed.length > 0 ? `"${placed[0]!.name}" appears next to it or names it` : `the summary link "${summary!.name}" points to it`;
          out.push(result(this, rule, { observation, element, verdict: "pass", strength: "browser_interaction", confidence, assumptions, observed: `${describe(node)} is in error and ${how}` }));
        } else if (added.length === 0) {
          // confirmed: the field is marked as in error, and no text anywhere on the page describes the error.
          out.push(result(this, rule, { observation, element, verdict: "confirmed_failure", strength: "browser_interaction", confidence, assumptions, observed: `${describe(node)} is marked in error (${via === "aria-invalid" ? "aria-invalid" : "visually"}) and the submit added no text at all` }));
        } else {
          // suspected: error text exists but does not say which field it refers to.
          out.push(result(this, rule, { observation, element, verdict: "suspected_failure", strength: "browser_interaction", confidence, assumptions, observed: `${describe(node)} is in error; the submit added text ("${added[0]!.name}") but none of it identifies this field` }));
        }
      }
    }
    return out;
  },
};

/** rule.forms.error-associated v1 (1.3.1). */
export const errorAssociated: Check = {
  ruleId: "rule.forms.error-associated",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of submitAttempts(observations)) {
      const after = observation.browser.after;
      const fields = after.order.filter((key) => FIELD_ROLES.has(after.nodes[key]!.role));
      const added = addedTexts(observation);
      const summaryProbes = probesOf(observation, "summary-link");
      for (const { key, via } of erroredFields(observation)) {
        const node = after.nodes[key]!;
        const element = { key, snapshot: after };
        const assumptions = via === "visual" ? [VISUAL_ASSUMPTION] : [];
        // appliesWhen: visible error text for the field is shown; preconditions: it is attributed to that field.
        const candidates = errorTextFor(observation, key, fields);
        if (candidates.length === 0) {
          if (added.length > 0) {
            out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "browser_interaction", assumptions, observed: `${describe(node)} is in error, but the text the submit added can't be attributed to it` }));
          }
          continue;
        }
        const description = normalize(node.description);
        const errorMessages = node.relations.errorMessage.map((target) => normalize(target.text ?? ""));
        const associated = candidates.filter((text) => description.includes(normalize(text.name)) || errorMessages.some((message) => message.includes(normalize(text.name))));
        const linked = summaryProbes.find((probe) => probe.targetKey === key && probe.focusedTarget);
        // A summary link to the field that wasn't followed (the probe was off) may move focus to it:
        // the check isn't run for this field, so no verdict at all rather than a confirmed failure.
        if (associated.length === 0 && !linked && summaryProbes.some((probe) => probe.targetKey === key && probe.skipped)) continue;
        if (associated.length > 0 || linked) {
          // pass: the error text is part of the field's description or errormessage, or a summary link moves focus to it.
          const how = associated.length > 0 ? `its description includes "${associated[0]!.name}"` : "an error summary link moves focus to it";
          out.push(result(this, rule, { observation, element, verdict: "pass", strength: "browser_interaction", assumptions, observed: `${describe(node)}: ${how}` }));
        } else {
          // confirmed: the text is visible, not in the field's name or description, not its errormessage, and no summary link moves focus to it.
          out.push(result(this, rule, { observation, element, verdict: "confirmed_failure", strength: "browser_interaction", assumptions, observed: `"${candidates[0]!.name}" is shown for ${describe(node)} but isn't part of its name, description or errormessage, and no summary link moves focus to it` }));
        }
      }
    }
    return out;
  },
};

/** rule.forms.input-purpose v1 (1.3.5). */
export const inputPurpose: Check = {
  ruleId: "rule.forms.input-purpose",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, snapshot, node } of firstSightings(observations)) {
      if (!TEXT_ENTRY.has(node.role) || !isVisible(node) || node.states.disabled) continue;
      const element = { key: node.key, snapshot };
      const inferred = inferPurpose(node);
      if (inferred.kind === "unknown") continue; // appliesWhen: no listed purpose is recognisable
      if (inferred.kind === "conflict") {
        // inconclusiveWhen: the purpose can't be identified from the label and type.
        out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "dom", observed: `${describe(node)}: its type suggests ${inferred.byType} but its label suggests ${inferred.byLabel}` }));
        continue;
      }
      const token = autocompleteToken(node);
      const accepted = PURPOSE_TOKENS[inferred.purpose]!;
      const confidence = inferred.from === "label" ? 0.8 : 0.95;
      const assumptions = [`the field collects the user's own ${inferred.purpose}, inferred from its ${inferred.from}`];
      if (token && accepted.includes(token)) {
        out.push(result(this, rule, { observation, element, verdict: "pass", strength: "dom", confidence, assumptions, observed: `${describe(node)} has autocomplete="${node.dom!.attributes.autocomplete}"` }));
      } else {
        // confirmed: no autocomplete attribute, autocomplete="off", or a token that doesn't match the purpose.
        const found = token === undefined ? "no autocomplete attribute" : `autocomplete="${node.dom!.attributes.autocomplete}"`;
        out.push(result(this, rule, { observation, element, verdict: "confirmed_failure", strength: "dom", confidence, assumptions, expected: `autocomplete holds ${accepted.join(" or ")}`, observed: `${describe(node)} has ${found}` }));
      }
    }
    return out;
  },
};

/** rule.forms.redundant-entry v1 (3.3.7). */
export const redundantEntry: Check = {
  ruleId: "rule.forms.redundant-entry",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const before = observation.browser.before;
      const diff = observation.browser.diff;
      if (!before || !diff) continue;
      const after = observation.browser.after;
      const isField = (node: A11yNode) => FIELD_ROLES.has(node.role) && node.role !== "checkbox" && node.role !== "radio";
      const filled = (node: A11yNode) => (node.value ?? "") !== "";
      const removedFilled = diff.removed.map((key) => before.nodes[key]!).filter((node) => isField(node) && filled(node));
      const addedFields = diff.added.map((key) => after.nodes[key]!).filter((node) => isField(node) && isVisible(node));
      // A field of the next step with the same label in the same place keeps its semantic key, so it
      // shows up as the earlier field's value being emptied rather than as a new field.
      const emptied = diff.changed
        .filter((change) => change.fields.includes("value"))
        .flatMap((change) => {
          const earlierNode = before.nodes[change.key];
          const laterNode = after.nodes[change.key];
          return earlierNode && laterNode && isField(laterNode) && isVisible(laterNode) && filled(earlierNode) && !filled(laterNode) ? [{ earlierNode, laterNode }] : [];
        });
      // appliesWhen: a later step of the same process asks for information already entered. A later
      // step is one that removed or added fields; a submit that only changes values isn't one.
      if (removedFilled.length === 0 && addedFields.length === 0) continue;
      const earlier = [...removedFilled, ...emptied.map((entry) => entry.earlierNode)];
      const later = [...addedFields, ...emptied.map((entry) => entry.laterNode)];
      if (earlier.length === 0 || later.length === 0) continue;
      const purposeOf = (node: A11yNode) => declaredPurpose(node) ?? (() => {
        const inferred = inferPurpose(node);
        return inferred.kind === "purpose" ? inferred.purpose : undefined;
      })();
      const given = new Map(earlier.map((node) => [purposeOf(node), node] as const).filter(([purpose]) => purpose && purpose !== "password"));
      const offered = diff.added.some((key) => /same as|use (my |the )?(same|previous)|copy from/i.test(after.nodes[key]!.name));
      let repeated = false;
      for (const node of later) {
        const purpose = purposeOf(node);
        const first = purpose ? given.get(purpose) : undefined;
        if (!first) continue;
        repeated = true;
        const element = { key: node.key, snapshot: after };
        if (filled(node) || offered) {
          out.push(result(this, rule, { observation, element, verdict: "pass", strength: "browser_interaction", observed: `${describe(node)} asks for ${purpose} again but offers the earlier value` }));
        } else {
          // suspected: the later input is empty and the earlier value isn't offered for selection.
          out.push(result(this, rule, { observation, element, verdict: "suspected_failure", strength: "browser_interaction", assumptions: [`${describe(first)} and ${describe(node)} both ask for the user's ${purpose}`], observed: `${describe(node)} asks again for the ${purpose} already given in ${describe(first)}, and is empty` }));
        }
      }
      if (!repeated) {
        // pass: the information is not requested again.
        out.push(result(this, rule, { observation, verdict: "pass", strength: "browser_interaction", observed: "the next step asks only for information not given earlier" }));
      }
    }
    return out;
  },
};

export const FORMS_CHECKS: Check[] = [labelPresent, instructionsReachable, errorDescribedInText, errorAssociated, inputPurpose, redundantEntry];
