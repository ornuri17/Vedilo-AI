// rule.forms.error-suggestion v1 (3.3.3). Whether error text gives a correction is a semantic
// question, so the model answers it, once per step, for every field whose error text code
// attributed to exactly that field. The model never decides what counts as a failure: the rule's
// pass and suspected lines are the question, and code maps the answer.

import { askStep, type ModelItem, type ModelStep } from "../model/check.ts";
import { runContext } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { describe, erroredFields, errorTextFor, FIELD_ROLES, submitAttempts } from "./util.ts";

/** Bump with any change to INSTRUCTIONS or QUESTION, then record the cassettes again (decision 0012). */
export const ERROR_SUGGESTION_PROMPT_VERSION = "error-suggestion-1";

const INSTRUCTIONS = [
  "You help judge WCAG 2.2 success criterion 3.3.3, Error Suggestion: when an input error is detected and a correction is known, the error text tells the user how to correct it.",
  "Each item in the data is one form field and the error text a page showed for it. For each item, decide whether the error text says what to enter or how to correct the value: a format, an example, an allowed range, a requirement, or an offered corrected value.",
  'Answer meets when the text gives a correction ("Enter an email address that includes an @", "Password needs at least 8 characters and a number", "Enter your full name").',
  'Answer does_not_meet when the text only says the value is wrong or something is missing and gives no correction, format, example or allowed range ("Invalid input", "Error", "Wrong value", "Required").',
  "Answer cannot_tell when the text and the field do not settle it. Judge only the wording of the error text for that field, never whether the error exists or is linked to the field.",
].join("\n");

const QUESTION = "Does this item's error text say what to enter or how to correct the value, beyond saying that it is wrong?";

const STEP: ModelStep = { promptVersion: ERROR_SUGGESTION_PROMPT_VERSION, instructions: INSTRUCTIONS, strength: "browser_interaction" };

/** rule.forms.error-suggestion v1 (3.3.3). */
export const errorSuggestion: Check = {
  ruleId: "rule.forms.error-suggestion",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  usesModel: true,
  run(observations, rule, context) {
    const out: CheckResult[] = [];
    for (const observation of submitAttempts(observations)) {
      const after = observation.browser.after;
      const fields = after.order.filter((key) => FIELD_ROLES.has(after.nodes[key]!.role));
      // appliesWhen: error text is shown for a field. preconditions: the text is attributed to exactly
      // that field; a field with no such text isn't asked about (the rule doesn't apply to it).
      const items: ModelItem[] = [];
      for (const { key } of erroredFields(observation)) {
        const texts = errorTextFor(observation, key, fields);
        if (texts.length === 0) continue;
        const node = after.nodes[key]!;
        items.push({
          id: `field-${items.length + 1}`,
          question: QUESTION,
          data: { field: { label: node.name, role: node.role, type: node.dom?.attributes["type"] ?? null, required: node.states.required === true }, errorText: texts.map((text) => text.name) },
          element: { key },
          observed: `${describe(node)} shows the error text ${texts.map((text) => JSON.stringify(text.name)).join(" and ")}`,
        });
      }
      // pass: the text says what to enter. suspected: it only says the value is wrong. One call per step.
      out.push(...askStep(this, rule, (context ?? runContext()).model(), STEP, observation, items));
    }
    return out;
  },
};

export const ERROR_SUGGESTION_CHECKS: Check[] = [errorSuggestion];
