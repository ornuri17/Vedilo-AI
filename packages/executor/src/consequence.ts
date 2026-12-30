// Consequence tagging (decision #104, 3.3.4 Error Prevention): on each view, the controls that would
// pay or delete and the forms that take card details. It reads the view's snapshot, and asks capture
// for aria-haspopup on the tagged controls only. Nothing is pressed or focused: the risk guard stops
// every step that would activate one, and this changes nothing about that.

import type { Page } from "playwright";
import { popupStates, scrubText, type CapturedTree } from "@ally-ai/capture";
import { submitControl } from "@ally-ai/discovery";
import type { Guards } from "@ally-ai/kb";
import type { A11yNode, A11ySnapshot, ConsequenceControl, ConsequenceForm, LayoutItem, ProbeResult } from "@ally-ai/shared";

export type ConsequenceProbe = Extract<ProbeResult, { kind: "consequence" }>;

const MAX_NAME = 80;
const isVisible = (node: A11yNode) => node.bounds !== undefined && node.bounds.width > 0 && node.bounds.height > 0;
const isForm = (node: A11yNode) => node.role === "form" || node.dom?.tag === "form";
/** An autocomplete attribute with a card token: `cc-number`, `billing cc-exp`, `section-a cc-csc`. */
const hasCardToken = (node: A11yNode) => (node.dom?.attributes.autocomplete ?? "").toLowerCase().split(/\s+/).some((token) => token.startsWith("cc-"));

const item = (node: A11yNode): LayoutItem => ({ key: node.key, role: node.role, name: scrubText(node.name || node.text || "").slice(0, MAX_NAME).trim() });

function formOf(snapshot: A11ySnapshot, key: string): string | undefined {
  for (let current = snapshot.nodes[key]?.parent; current; current = snapshot.nodes[current]?.parent) {
    if (isForm(snapshot.nodes[current]!)) return current;
  }
  return undefined;
}

/**
 * The view's tags with aria-haspopup still unread (null), or undefined when nothing is tagged.
 * Pure: it reads the snapshot and the risk guard's patterns only.
 */
export function consequenceTags(snapshot: A11ySnapshot, risk: Guards["risk"]): ConsequenceProbe | undefined {
  const controls = new Map<string, ConsequenceControl>();
  const formKeys = new Set<string>();
  const add = (node: A11yNode, tagged: Pick<ConsequenceControl, "risk" | "via">) => {
    if (controls.has(node.key)) return; // tagged by its name first: the name says more than the form
    const formKey = formOf(snapshot, node.key);
    if (formKey) formKeys.add(formKey);
    controls.set(node.key, { ...item(node), ...tagged, ...(formKey ? { formKey } : {}), hasPopup: null });
  };

  for (const key of snapshot.order) {
    const node = snapshot.nodes[key]!;
    if (!isVisible(node)) continue;
    const floor = risk.floorFor(node.role, node.name || node.text || "");
    if (floor === "pay" || floor === "delete") add(node, { risk: floor, via: "name" });
  }
  for (const key of snapshot.order) {
    const node = snapshot.nodes[key]!;
    if (!isForm(node) || !isVisible(node)) continue;
    const hasCard = snapshot.order.some((field) => hasCardToken(snapshot.nodes[field]!) && formOf(snapshot, field) === key);
    if (!hasCard) continue;
    formKeys.add(key);
    const submit = submitControl(snapshot, key);
    if (submit) add(snapshot.nodes[submit]!, { risk: "pay", via: "card-form" });
  }
  if (controls.size === 0 && formKeys.size === 0) return undefined;

  const forms: ConsequenceForm[] = snapshot.order.filter((key) => formKeys.has(key)).map((formKey) => {
    const inForm = snapshot.order.filter((key) => formOf(snapshot, key) === formKey).map((key) => snapshot.nodes[key]!).filter(isVisible);
    return {
      ...item(snapshot.nodes[formKey]!),
      cardFields: inForm.filter(hasCardToken).map(item),
      checkboxes: inForm.filter((node) => node.role === "checkbox" || node.role === "switch").map(item),
    };
  });
  return { kind: "consequence", controls: [...controls.values()], forms };
}

/**
 * The consequence probe of a step's view, with aria-haspopup read on its controls; undefined when
 * nothing is tagged. `view` is the observation's view, which judgment reads; `tree` is the page as
 * the step left it, which a probe that put the page back may have read again. Semantic keys stay the
 * same across the two, and a control the page no longer holds is read as null.
 */
export async function tagConsequences(page: Page, tree: CapturedTree, risk: Guards["risk"], view: A11ySnapshot = tree.snapshot): Promise<ConsequenceProbe | undefined> {
  const probe = consequenceTags(view, risk);
  if (!probe || probe.controls.length === 0) return probe;
  const popups = await popupStates(page, tree, probe.controls.map((control) => control.key));
  for (const control of probe.controls) control.hasPopup = popups.get(control.key) ?? null;
  return probe;
}
