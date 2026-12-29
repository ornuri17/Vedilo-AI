// View facts: what code settles about a view from its snapshot alone, before any pattern is read.
// They answer the `requires` vocabulary of pattern intents and the `fact`, `purpose` and `fields`
// signals classification scores (decision 0040). Page text is read as data only, through the same
// view.ts and values.ts functions the reference planner uses; no model is called.

import type { A11ySnapshot, TargetRef } from "@ally-ai/shared";
import { resolveTarget, targetRefFor } from "@ally-ai/capture";
import { autocompleteToken, roleExposedCandidates } from "@ally-ai/judgment";
import { INPUT_PURPOSES, type InputPurpose, type ViewFact } from "@ally-ai/kb";
import { isAuthField, purposeOf } from "./values.ts";
import { dialogOpeners, fieldsIn, primaryContainer, submitControl } from "./view.ts";

export interface ViewFacts {
  /** The primary container's key: the form the flow works in, else main, else the root. */
  container: string;
  /** Visible, enabled fields of the container, in document order. */
  fields: string[];
  submit?: string;
  /** Fields that hold a password or a one-time code. */
  authFields: string[];
  dialogOpeners: TargetRef[];
  /** Elements presented as controls without a control's role, each one that resolves uniquely. */
  roleExposedCandidates: TargetRef[];
  /** The WCAG 2.2 input purposes the fields declare (autocomplete) or show (type and label). */
  purposes: InputPurpose[];
  /** Every word of the `requires` vocabulary, true when the view has it. */
  has: Record<ViewFact, boolean>;
}

const INPUT_PURPOSE_SET = new Set<string>(INPUT_PURPOSES);
const asInputPurpose = (value: string | undefined): InputPurpose | undefined => (value && INPUT_PURPOSE_SET.has(value) ? (value as InputPurpose) : undefined);

export function viewFacts(snapshot: A11ySnapshot): ViewFacts {
  const container = primaryContainer(snapshot);
  const fields = fieldsIn(snapshot, container);
  const submit = submitControl(snapshot, container);
  const authFields = fields.filter((key) => isAuthField(snapshot.nodes[key]!));
  const openers = dialogOpeners(snapshot, submit);
  const candidates = roleExposedCandidates(snapshot)
    .map((node) => targetRefFor(snapshot, node.key))
    .filter((target) => resolveTarget(snapshot, target).ok);
  // A field counts both the token it declares (new-password) and the purpose it shows (email), so
  // a signal can name either; a purpose outside the WCAG list (a bare "password") is not one.
  const purposes = new Set<InputPurpose>();
  for (const key of fields) {
    const node = snapshot.nodes[key]!;
    for (const purpose of [asInputPurpose(autocompleteToken(node)), asInputPurpose(purposeOf(node))]) if (purpose) purposes.add(purpose);
  }
  const has: Record<ViewFact, boolean> = {
    "has-fields": fields.length > 0,
    "has-submit": submit !== undefined,
    "has-auth-field": authFields.length > 0,
    "has-dialog-opener": openers.length > 0,
    "has-role-exposed-candidate": candidates.length > 0,
  };
  const facts: ViewFacts = { container, fields, authFields, dialogOpeners: openers, roleExposedCandidates: candidates, purposes: [...purposes], has };
  if (submit !== undefined) facts.submit = submit;
  return facts;
}

/** The words of `requires` the view doesn't have, in the order given; empty when the intent can be planned. */
export function missingFacts(facts: ViewFacts, requires: readonly ViewFact[]): ViewFact[] {
  return requires.filter((fact) => !facts.has[fact]);
}

