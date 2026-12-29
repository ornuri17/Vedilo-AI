// The dialog-focus probe (decision 0054), for 2.4.3 Focus Order on dialogs. From the step's target
// (the opener) it opens a dialog by keyboard, the open step: Tab onto the opener, then Enter. Once
// the page settles it records whether focus is inside the dialog. Then it presses Escape where
// focus is, and once the page settles again records whether the dialog closed and whether focus is
// back on the opener. It presses nothing else, so a dialog Escape doesn't close stays open, and
// where focus would return on close is then not known.
//
// Input is trusted only: page.keyboard. Page functions only read.

import type { Page } from "playwright";
import type { A11ySnapshot, Observation, ProbeResult } from "@ally-ai/shared";
import type { EvidenceStore } from "./evidence.ts";
import { focusByKeyboard } from "./focus.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed, type SettleBudgets } from "./observe.ts";
import { captureStep } from "./provider.ts";
import { targetRefFor } from "./resolve.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";

export type DialogFocusProbe = Extract<ProbeResult, { kind: "dialog-focus" }>;

const DIALOG_ROLES = new Set(["dialog", "alertdialog"]);

const visible = (snapshot: A11ySnapshot, key: string) => {
  const bounds = snapshot.nodes[key]?.bounds;
  return bounds !== undefined && bounds.width > 0 && bounds.height > 0;
};

function isWithin(snapshot: A11ySnapshot, key: string, container: string): boolean {
  for (let current: string | undefined = key; current; current = snapshot.nodes[current]?.parent) if (current === container) return true;
  return false;
}

/** The dialog a step added: a visible node with a dialog role or a modal state, modal ones first, outermost first. */
export function addedDialog(before: A11ySnapshot, after: A11ySnapshot): string | undefined {
  const added = new Set(after.order.filter((key) => !before.nodes[key] || !visible(before, key)));
  const dialogs = after.order.filter((key) => added.has(key) && visible(after, key) && (DIALOG_ROLES.has(after.nodes[key]!.role) || after.nodes[key]!.states.modal === true));
  const outermost = dialogs.filter((key) => !dialogs.some((other) => other !== key && isWithin(after, key, other)));
  return outermost.find((key) => after.nodes[key]!.states.modal === true) ?? outermost[0];
}

export interface DialogFocusRun {
  probe: DialogFocusProbe;
  /** The tree as the probe found it, before the opener was reached. */
  baseline: CapturedTree;
  /** The tree with the dialog open. */
  open: CapturedTree;
  /** The tree after Escape. */
  closed: CapturedTree;
}

/**
 * Runs the probe on `openerKey`. Returns null when Tab can't reach the opener or Enter opened no
 * dialog: nothing is known about a dialog then, so nothing is recorded.
 */
export async function dialogFocusProbe(
  page: Page,
  openerKey: string,
  { tree, settle = {}, evidence, prefix }: { tree?: CapturedTree; settle?: SettleBudgets; evidence?: EvidenceStore; prefix?: string } = {},
): Promise<DialogFocusRun | null> {
  const baseline = tree ?? (await captureTree(page));
  const attempt = await focusByKeyboard(page, openerKey, baseline);
  if (!attempt.reached) return null;
  const opening = await captureStep(page, () => page.keyboard.press("Enter"), { ...settle, before: attempt.tree });
  const open = opening.after;
  const dialogKey = addedDialog(attempt.tree.snapshot, open.snapshot);
  if (!dialogKey) return null;
  const focusAfterOpen = open.snapshot.focusedKey;
  const focusInside = isWithin(open.snapshot, focusAfterOpen, dialogKey);
  const closing = await captureStep(page, () => page.keyboard.press("Escape"), { ...settle, before: open });
  const closed = closing.after;
  const closedByEscape = !visible(closed.snapshot, dialogKey);
  const focusAfterClose = closed.snapshot.focusedKey;
  const named = (name: string) => `${prefix ? `${prefix}-` : ""}${name}.json`;
  const refs = evidence ? [await evidence.putSnapshot(named("dialog-open"), open.snapshot), await evidence.putSnapshot(named("dialog-closed"), closed.snapshot)] : [];
  const probe: DialogFocusProbe = {
    kind: "dialog-focus",
    openerKey,
    dialogKey,
    modal: open.snapshot.nodes[dialogKey]!.states.modal === true,
    focusAfterOpen,
    focusInside,
    closedByEscape,
    focusAfterClose,
    focusReturned: closedByEscape ? focusAfterClose === openerKey : null,
    evidence: refs,
  };
  return { probe, baseline, open, closed };
}

/**
 * Runs the dialog-focus probe on `openerKey` as one step, or returns null when no dialog opened.
 * Its observation's view is the page as the probe found it: the dialog is only in the probe's
 * evidence, so no check that reads the view (and no model check) is fed it. The tree it returns is
 * the page after Escape, for the next step.
 */
export async function observeDialogFocus(page: Page, context: ObserveContext, openerKey: string, tree?: CapturedTree, settle: SettleBudgets = {}): Promise<Observed | null> {
  const stepId = `s${context.steps + 1}`;
  const run = await dialogFocusProbe(page, openerKey, { tree, settle, evidence: context.evidence, prefix: `${context.flowId}-${stepId}` });
  if (!run) return null;
  nextStepId(context);
  const evidence = [await context.evidence.putSnapshot(`${context.flowId}-${stepId}-after.json`, run.baseline.snapshot)];
  const browser: Observation["browser"] = { after: run.baseline.snapshot, probes: [run.probe], evidence };
  const observation = stepObservation(context, stepId, "open the dialog by keyboard, then close it with Escape", browser, { type: "keyboard", keys: ["Enter", "Escape"] }, targetRefFor(run.baseline.snapshot, openerKey));
  return { observation, tree: run.closed };
}
