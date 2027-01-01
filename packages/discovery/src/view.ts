// View discovery: what a flow acts on in the current view, found from the accessibility snapshot
// alone. Nothing here knows which page it is looking at; every page gets the same rules. The
// reference planner uses it to build plans, and the executor uses it to resolve view-level steps
// (fill-view, submit-view) on views that appear only after an earlier step.

import type { A11yNode, A11ySnapshot, TargetRef } from "@vedilo/shared";
import { mediaElementOf, targetRefFor } from "@vedilo/capture";
import { roleExposedCandidates } from "@vedilo/judgment";

const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "checkbox", "radio"]);
const TEXT_ENTRY_ROLES = new Set(["textbox", "searchbox"]);

const isVisible = (node: A11yNode) => node.bounds !== undefined && node.bounds.width > 0 && node.bounds.height > 0;

function isWithin(snapshot: A11ySnapshot, key: string, containerKey: string): boolean {
  for (let current: string | undefined = key; current; current = snapshot.nodes[current]?.parent) {
    if (current === containerKey) return true;
  }
  return false;
}

/** Visible, enabled form fields under a container, in document order. */
export function fieldsIn(snapshot: A11ySnapshot, containerKey: string): string[] {
  return snapshot.order.filter((key) => {
    const node = snapshot.nodes[key]!;
    return FIELD_ROLES.has(node.role) && isVisible(node) && !node.states.disabled && isWithin(snapshot, key, containerKey);
  });
}

/**
 * The container the flow works in: the visible form holding the most fields; with no form, the
 * main landmark; otherwise the whole page.
 */
export function primaryContainer(snapshot: A11ySnapshot): string {
  const forms = snapshot.order.filter((key) => {
    const node = snapshot.nodes[key]!;
    return (node.role === "form" || node.dom?.tag === "form") && isVisible(node);
  });
  const best = forms
    .map((key) => ({ key, fields: fieldsIn(snapshot, key).length }))
    .filter((form) => form.fields > 0)
    .sort((a, b) => b.fields - a.fields)[0];
  if (best) return best.key;
  return snapshot.order.find((key) => snapshot.nodes[key]!.role === "main") ?? snapshot.rootKey;
}

const isSubmitButton = (node: A11yNode) => {
  const type = node.dom?.attributes.type?.toLowerCase();
  if (node.dom?.tag === "button") return type === undefined || type === "submit";
  return node.dom?.tag === "input" && (type === "submit" || type === "image");
};

/**
 * The control that submits the container: its last submit button; otherwise its last activatable
 * element in document order, a button or an element presented as one (PR B plan, harness step 4).
 * Only controls inside the container count, so with a form, nothing outside the form is ever
 * chosen: a form with nothing activatable inside has no submit control (a target_not_found test
 * failure). A button outside its form that names it with the form attribute isn't seen, since
 * capture doesn't record that attribute. Disabled controls count: resolving one reports it as
 * disabled rather than missing.
 */
export function submitControl(snapshot: A11ySnapshot, containerKey: string): string | undefined {
  const inside = (key: string) => isWithin(snapshot, key, containerKey) && isVisible(snapshot.nodes[key]!);
  const buttons = snapshot.order.filter((key) => snapshot.nodes[key]!.role === "button" && inside(key));
  const submit = buttons.filter((key) => isSubmitButton(snapshot.nodes[key]!)).at(-1);
  if (submit) return submit;
  const presented = new Set(roleExposedCandidates(snapshot).map((node) => node.key).filter(inside));
  return snapshot.order.filter((key) => buttons.includes(key) || presented.has(key)).at(-1);
}

/** The field Enter is pressed in when the submit control can't be reached: the container's last text field. */
export function implicitSubmitField(snapshot: A11ySnapshot, containerKey: string): string | undefined {
  return fieldsIn(snapshot, containerKey).filter((key) => TEXT_ENTRY_ROLES.has(snapshot.nodes[key]!.role)).at(-1);
}

/**
 * Buttons other than the submit control, each one that resolves uniquely by role and name. The
 * buttons of a native media player (play, mute, "show more media controls") are the browser's own,
 * open no dialog of the page, and are built a moment after load, so they are left out (#289).
 */
export function dialogOpeners(snapshot: A11ySnapshot, submitKey: string | undefined): TargetRef[] {
  const submitName = submitKey ? snapshot.nodes[submitKey]!.name : undefined;
  return snapshot.order
    .map((key) => snapshot.nodes[key]!)
    .filter((node) => node.role === "button" && node.key !== submitKey && node.name.trim() !== "" && node.name !== submitName && isVisible(node) && !node.states.disabled
      && !mediaElementOf(snapshot, node.key))
    .map((node) => targetRefFor(snapshot, node.key));
}

/**
 * True when a step moved the flow to another view of fields: the container's fields after the
 * step include ones that weren't there before, or fields from before are gone.
 */
export function replacedFields(before: A11ySnapshot, after: A11ySnapshot): boolean {
  const earlier = new Set(fieldsIn(before, primaryContainer(before)));
  const later = fieldsIn(after, primaryContainer(after));
  if (later.length === 0) return false;
  return later.some((key) => !earlier.has(key)) || [...earlier].some((key) => !after.nodes[key] || !isVisible(after.nodes[key]!));
}
