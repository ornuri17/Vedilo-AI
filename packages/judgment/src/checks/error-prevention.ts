// The check for rule.forms.error-prevention v1 (3.3.4 Error Prevention: Legal, Financial, Data),
// over the executor's consequence tags (decision #104). In CHECKS since its rule is in kb/rules
// (issue #181).
//
// Nothing that pays or deletes is ever pressed (the spec's `never: [delete, pay]`), so the check
// judges the view before the press, from names alone.
// - Code settles what it can. A tagged control that opens a popup first (aria-haspopup), or that
//   sits in a form with a checkbox, may well lead to a confirmation, so it isn't asked about. With
//   no control left, nothing is asked, and the view is a pass that says why (issue #181).
// - Whether pressing the rest commits money, a legal agreement or a change to stored data, and
//   whether the view shows a review, a confirmation checkbox or an undo, is a semantic question, so
//   the model answers it, once per tagged view, on the view's names and roles passed as quoted data.
// - "does not meet" (it commits, and none of those is shown) is Suspected, cited on the first control
//   whose aria-haspopup was read as absent; when it couldn't be read on any, it is inconclusive.
//   "meets" is a pass with the model's reason; "cannot tell" and a replay miss are inconclusive.
// 3.3.4 is a no-pass criterion, so judge() reports either pass as not tested, needing a person, with
// what was seen as the reason (decision 0054): nothing was pressed, so a confirmation after the press
// is never ruled out.

import type { A11yNode, A11ySnapshot, ConsequenceControl, ProbeResult } from "@vedilo/shared";
import { probesOf, runContext } from "../judge.ts";
import { askStep, type ModelItem, type ModelStep } from "../model/check.ts";
import type { Check, CheckResult } from "../types.ts";
import { INTERACTIVE_ROLES, isVisible, result } from "./util.ts";

type ConsequenceProbe = Extract<ProbeResult, { kind: "consequence" }>;

/** Bump with any change to INSTRUCTIONS, QUESTION or the item data, then record the cassettes again (decision 0012). */
export const ERROR_PREVENTION_PROMPT_VERSION = "error-prevention-1";

const INSTRUCTIONS = [
  "You help judge WCAG 2.2 success criterion 3.3.4, Error Prevention (Legal, Financial, Data): when a page causes a legal commitment or a financial transaction, changes or deletes data the user controls on a server, or submits test answers, the submission is reversible, checked for errors with a chance to correct them, or confirmed: the user can review, confirm and correct the information before finalizing it.",
  "Each item in the data is one view of a page, given only as names and roles. `controls` are the controls in it whose name suggests they pay or delete, or that submit a form with card fields; none of them was pressed. `forms` are the forms they are in, with their card fields and checkboxes (forms are numbered in the view). `headings` and `otherControls` are the view's other headings and named controls.",
  'Answer does_not_meet when pressing one of the controls would itself commit money, a purchase or subscription, a legal agreement, or delete or change data stored for the user ("Pay now", "Place order", "Delete account"), and the view shows no step to review the details before finalizing (such as a heading or control naming a review, a summary of the order or a step before the last), no checkbox to confirm, and no way to undo or cancel it afterwards.',
  'Answer meets when the controls don\'t commit anything by themselves (removing an item from a basket before checkout, deleting a draft field, "Buy" that opens a product page, a "Subscribe" to a free newsletter), or when the view shows a review step, a confirmation checkbox or an undo.',
  "Answer cannot_tell when the names do not settle it. Judge only from the names and roles given, never from what you guess the page does after the press.",
].join("\n");

const QUESTION = "Would pressing one of these controls commit money, a legal agreement or a change to stored data, with no review, no confirmation checkbox and no undo shown in the view? Answer does_not_meet only when both are true.";

const STEP: ModelStep = { promptVersion: ERROR_PREVENTION_PROMPT_VERSION, instructions: INSTRUCTIONS, strength: "dom" };

/** Caps on the view's context sent with the tagged controls, so the call stays within its input limit. */
const MAX_HEADINGS = 20;
const MAX_OTHER_CONTROLS = 40;
const MAX_NAME = 80;

const nameOf = (node: A11yNode) => (node.name || node.text || "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);

/** Why code clears a control (it opens a popup, or its form has a checkbox), or undefined when it can't. */
function clearedBecause(probe: ConsequenceProbe, control: ConsequenceControl): string | undefined {
  if (control.hasPopup === true) return "opens a popup first (aria-haspopup)";
  const form = control.formKey ? probe.forms.find((entry) => entry.key === control.formKey) : undefined;
  return form && form.checkboxes.length > 0 ? "is in a form with a checkbox" : undefined;
}

const described = (control: ConsequenceControl) => `${control.role} ${JSON.stringify(control.name)}`;

function itemFor(probe: ConsequenceProbe, asked: ConsequenceControl[], view: A11ySnapshot): ModelItem {
  const formNumber = new Map(probe.forms.map((form, index) => [form.key, index + 1] as const));
  const formsAsked = probe.forms.filter((form) => asked.some((control) => control.formKey === form.key));
  const tagged = new Set(probe.controls.map((control) => control.key));
  const visible = view.order.map((key) => view.nodes[key]!).filter((node) => isVisible(node) && nameOf(node) !== "");
  const data = {
    controls: asked.map((control) => ({ role: control.role, name: control.name, form: control.formKey ? formNumber.get(control.formKey)! : null })),
    forms: formsAsked.map((form) => ({ number: formNumber.get(form.key)!, name: form.name, cardFields: form.cardFields.map(({ role, name }) => ({ role, name })), checkboxes: form.checkboxes.length })),
    headings: visible.filter((node) => node.role === "heading").slice(0, MAX_HEADINGS).map(nameOf),
    otherControls: visible.filter((node) => INTERACTIVE_ROLES.has(node.role) && !tagged.has(node.key)).slice(0, MAX_OTHER_CONTROLS).map((node) => ({ role: node.role, name: nameOf(node) })),
  };
  const names = asked.map(described).join(", ");
  const anchor = asked.find((control) => control.hasPopup === false) ?? asked[0]!;
  return {
    id: "view",
    question: QUESTION,
    data,
    element: { key: anchor.key, snapshot: view },
    observed: `${names} on the view, not pressed, in no form with a checkbox, ${asked.every((control) => control.hasPopup === false) ? "with no aria-haspopup" : "with aria-haspopup unread on some"}`,
  };
}

/** rule.forms.error-prevention v1 (3.3.4). */
export const errorPrevention: Check = {
  ruleId: "rule.forms.error-prevention",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive", "pass"],
  usesModel: true,
  run(observations, rule, context) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const probe of probesOf(observation, "consequence")) {
        // A card form with no control that submits it has nothing to judge.
        if (probe.controls.length === 0) continue;
        const asked = probe.controls.filter((control) => clearedBecause(probe, control) === undefined);
        if (asked.length === 0) {
          // Every control may lead to a confirmation: nothing to ask, and a person checks what it leads to.
          const cleared = probe.controls.map((control) => `${described(control)} ${clearedBecause(probe, control)}`).join("; ");
          const view = observation.browser.after;
          out.push(result(this, rule, { observation, element: { key: probe.controls[0]!.key, snapshot: view }, verdict: "pass", strength: "dom", observed: `${cleared}, which may lead to a confirmation; not pressed, so what it leads to wasn't seen` }));
          continue;
        }
        // One call per tagged view; "meets" (nothing committed, or a review, checkbox or undo shown) is a pass with the model's reason.
        const [answer] = askStep(this, rule, (context ?? runContext()).model(), STEP, observation, [itemFor(probe, asked, observation.browser.after)]);
        if (!answer) continue;
        if (answer.verdict === "suspected_failure" && !asked.some((control) => control.hasPopup === false)) {
          out.push({ ...answer, verdict: "inconclusive", observed: `${answer.observed}; aria-haspopup couldn't be read on any of them, so a popup that asks first isn't ruled out` });
          continue;
        }
        out.push(answer);
      }
    }
    return out;
  },
};

export const ERROR_PREVENTION_CHECKS: Check[] = [errorPrevention];
