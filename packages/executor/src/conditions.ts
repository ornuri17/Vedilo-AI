// Pre- and postconditions (milestone 3 plan, section 3): a closed vocabulary, each decided in code
// over snapshots. A condition that fails is recorded in the trace. It is never a finding.

import { resolveTarget } from "@ally-ai/capture";
import { fieldsIn, primaryContainer, replacedFields } from "@ally-ai/discovery";
import type { A11ySnapshot, Condition, ConditionResult } from "@ally-ai/shared";
import { originOf } from "./guards.ts";

export interface ConditionContext {
  /** The view before the step, for transitions such as fields-replaced. */
  before?: A11ySnapshot;
  view: A11ySnapshot;
  url: string;
  planOrigin: string;
}

export function holds(condition: Condition, context: ConditionContext): boolean {
  const { view } = context;
  switch (condition.kind) {
    case "target-resolves":
      return resolveTarget(view, condition.target).ok;
    case "view-has":
      return resolveTarget(view, condition.target).ok;
    case "focus-on": {
      const resolution = resolveTarget(view, condition.target);
      return resolution.ok && view.focusedKey === resolution.key;
    }
    case "value-set": {
      const resolution = resolveTarget(view, condition.target);
      return resolution.ok && (view.nodes[resolution.key]!.value ?? "") !== "";
    }
    case "fields-replaced":
      return context.before !== undefined && replacedFields(context.before, view);
    case "dialog-open":
      return view.order.some((key) => {
        const node = view.nodes[key]!;
        return (node.role === "dialog" || node.role === "alertdialog" || node.states.modal === true) && node.bounds !== undefined && node.bounds.width > 0;
      });
    case "same-origin":
      return originOf(context.url) === context.planOrigin;
  }
}

export function evaluate(conditions: Condition[], context: ConditionContext): ConditionResult[] {
  return conditions.map((condition) => ({ condition, held: holds(condition, context) }));
}

/** True when the view has no form fields left: the "no-fields" stop condition. */
export function noFields(view: A11ySnapshot): boolean {
  return fieldsIn(view, primaryContainer(view)).length === 0;
}
