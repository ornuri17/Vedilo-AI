// Generic observation builders: each performs one kind of step with trusted input and returns an
// Observation (the contract in packages/shared) with its evidence stored. They decide nothing about
// what to test or what counts as a failure; the harness (and later the executor) chooses targets,
// and judgment's checks read the observations.

import type { Page } from "playwright";
import type { EvidenceRef, Environment, Observation, ProbeResult, StepAction, TreeDiff } from "@ally-ai/shared";
import { diffSnapshots, hasStateChange } from "./diff.ts";
import type { EvidenceStore } from "./evidence.ts";
import { focusByKeyboard } from "./focus.ts";
import { fieldStates, fieldStyleProbes, type FieldState, keyboardTraversal, pasteProbe, pointerProbe, summaryLinkProbe, trapProbe } from "./probes.ts";
import { captureStep } from "./provider.ts";
import { targetRefFor } from "./resolve.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { readingStream } from "./walker.ts";

export interface ObserveContext {
  runId: string;
  flowId: string;
  scenario: string;
  evidence: EvidenceStore;
  environment: Environment;
  /** Steps taken so far in this flow; each builder advances it. */
  steps: number;
}

/** A step's settle budgets; the defaults are settle's own. */
export interface SettleBudgets {
  budgetMs?: number;
  retryBudgetMs?: number;
}

export interface Observed {
  observation: Observation;
  /** The tree after the step, for choosing the next target. */
  tree: CapturedTree;
}

const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "checkbox", "radio"]);

/** Advances the flow's step count and returns the new step's id. */
export function nextStepId(context: ObserveContext): string {
  context.steps += 1;
  return `s${context.steps}`;
}

/** An observation of one step, in the context's flow and scenario. */
export function stepObservation(context: ObserveContext, stepId: string, intent: string, browser: Observation["browser"], action?: StepAction, target?: Observation["context"]["target"]): Observation {
  const result: Observation = {
    context: { runId: context.runId, flowId: context.flowId, stepId, scenario: context.scenario, intent, timestamp: new Date().toISOString() },
    browser,
    assistiveTechnology: { utterances: [] },
    environment: context.environment,
  };
  if (action) result.context.action = action;
  if (target) result.context.target = target;
  return result;
}

async function storeStep(context: ObserveContext, stepId: string, before: CapturedTree | undefined, after: CapturedTree): Promise<EvidenceRef[]> {
  const prefix = `${context.flowId}-${stepId}`;
  const refs = [await context.evidence.putSnapshot(`${prefix}-after.json`, after.snapshot)];
  if (before) {
    refs.unshift(await context.evidence.putSnapshot(`${prefix}-before.json`, before.snapshot));
    refs.push(await context.evidence.putJson("tree_diff", `${prefix}-diff.json`, diffSnapshots(before.snapshot, after.snapshot)));
  }
  return refs;
}

/** Form fields in the tree, in document order. */
export function fieldKeys(tree: CapturedTree): string[] {
  return tree.snapshot.order.filter((key) => {
    const node = tree.snapshot.nodes[key]!;
    return FIELD_ROLES.has(node.role) && node.bounds !== undefined && !node.states.disabled;
  });
}

/** Inspects the view as it is: snapshot and reading stream. */
export async function observeView(page: Page, context: ObserveContext, intent = "inspect the view"): Promise<Observed> {
  const stepId = nextStepId(context);
  const tree = await captureTree(page);
  const reading = readingStream(tree.snapshot);
  const evidence = await storeStep(context, stepId, undefined, tree);
  evidence.push(await context.evidence.putJson("reading_stream", `${context.flowId}-${stepId}-reading.json`, reading));
  return { observation: stepObservation(context, stepId, intent, { after: tree.snapshot, reading, probes: [], evidence }), tree };
}

/** Tabs through the whole page: tab sequence, focus styles and obscured focus. */
export async function observeTraversal(page: Page, context: ObserveContext): Promise<Observed> {
  const stepId = nextStepId(context);
  const traversal = await keyboardTraversal(page, { evidence: context.evidence });
  const evidence = await storeStep(context, stepId, undefined, traversal.tree);
  const probes: ProbeResult[] = [traversal.sequence, ...traversal.focusStyles, ...traversal.obscured];
  return {
    observation: stepObservation(context, stepId, "move through the page with Tab", { after: traversal.tree.snapshot, probes, evidence }, { type: "keyboard", keys: ["Tab"] }),
    tree: traversal.tree,
  };
}

/** Reaches each field with Tab and types its value; paste is probed first on the fields listed. */
export async function observeFill(page: Page, context: ObserveContext, fields: { key: string; value: string }[], { pasteInto = [] as string[] } = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  let tree = await captureTree(page);
  const before = tree;
  const probes: ProbeResult[] = [];
  for (const field of fields) {
    if (pasteInto.includes(field.key)) {
      probes.push(await pasteProbe(page, tree, field.key));
      tree = await captureTree(page);
    }
    const attempt = await focusByKeyboard(page, field.key, tree);
    tree = attempt.tree;
    probes.push({ kind: "keyboard-reach", key: field.key, reached: attempt.reached, presses: attempt.presses });
    if (!attempt.reached) continue;
    const node = tree.snapshot.nodes[field.key];
    if (node?.role === "checkbox" || node?.role === "radio") {
      if (field.value && !node.states.checked) await page.keyboard.press("Space");
    } else {
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Backspace");
      if (field.value) await page.keyboard.type(field.value);
    }
  }
  const after = await captureTree(page);
  const evidence = await storeStep(context, stepId, before, after);
  const browser: Observation["browser"] = { before: before.snapshot, after: after.snapshot, diff: diffSnapshots(before.snapshot, after.snapshot), probes, evidence };
  return { observation: stepObservation(context, stepId, "fill the form by keyboard", browser, { type: "type" }), tree: after };
}

/**
 * Activates `targetKey`. It is reached with Tab and pressed with Enter. When Tab can't reach it,
 * Enter in `implicitFrom` (a form field) is tried, and the pointer only after that. Records the
 * reach, how the activation happened, the fields' appearance and validity around it, and any
 * error-summary links that point at fields.
 */
export async function observeActivation(
  page: Page,
  context: ObserveContext,
  targetKey: string,
  {
    tree: given,
    implicitFrom,
    intent = "activate the control",
    settle: budgets = {},
    pointerFallback = true,
  }: { tree?: CapturedTree; implicitFrom?: string; intent?: string; settle?: SettleBudgets; pointerFallback?: boolean } = {},
): Promise<Observed> {
  const stepId = nextStepId(context);
  const before = given ?? (await captureTree(page));
  const fields = fieldKeys(before);
  const statesBefore = await fieldStates(page, before, fields);
  const target = targetRefFor(before.snapshot, targetKey);
  const probes: ProbeResult[] = [];
  const attempt = await focusByKeyboard(page, targetKey, before);
  probes.push({ kind: "keyboard-reach", key: targetKey, reached: attempt.reached, presses: attempt.presses });

  let after: CapturedTree;
  let action: StepAction;
  let settle: Observation["browser"]["settle"];
  if (attempt.reached) {
    const step = await captureStep(page, () => page.keyboard.press("Enter"), { ...budgets, before: attempt.tree });
    probes.push({ kind: "activation", key: targetKey, via: "keyboard", stateChanged: hasStateChange(step.diff) });
    ({ after, settle } = step);
    action = { type: "keyboard", keys: ["Enter"] };
  } else {
    let changed = false;
    after = attempt.tree;
    action = { type: "keyboard", keys: ["Enter"] };
    if (implicitFrom) {
      const field = await focusByKeyboard(page, implicitFrom, attempt.tree);
      if (field.reached) {
        const step = await captureStep(page, () => page.keyboard.press("Enter"), { ...budgets, before: field.tree });
        changed = hasStateChange(step.diff);
        probes.push({ kind: "activation", key: targetKey, via: "implicit-submit", stateChanged: changed, field: implicitFrom });
        ({ after, settle } = step);
      }
    }
    if (!changed && pointerFallback) {
      const pointer = await pointerProbe(page, after, targetKey);
      probes.push({ kind: "pointer", key: targetKey, stateChanged: pointer.stateChanged, diff: pointer.diff });
      probes.push({ kind: "activation", key: targetKey, via: "pointer", stateChanged: pointer.stateChanged });
      after = pointer.after;
      action = { type: "pointer" };
    }
  }
  probes.push(...(await respondedFields(page, after, fields, statesBefore, probes)));

  const evidence = await storeStep(context, stepId, before, after);
  const diff = diffSnapshots(before.snapshot, after.snapshot);
  const browser: Observation["browser"] = { before: before.snapshot, after: after.snapshot, diff, probes, evidence };
  if (settle) browser.settle = settle;
  const observed = stepObservation(context, stepId, intent, browser, action, target);
  // Activating error-summary links changes the page, so it happens after the step's own evidence is recorded.
  for (const link of summaryLinks(after, diff, fields)) probes.push(await summaryLinkProbe(page, after, link.linkKey, link.fieldKey));
  return { observation: observed, tree: after };
}

/** How the caller says it performed a step: by keyboard, on the element that had focus, or with the pointer. */
export type StepVia = "keyboard" | "pointer";

export interface StepOptions {
  /** Unknown by default: the step then records no keyboard fact. */
  via?: StepVia;
  /**
   * Press Enter on each error-summary link the step added, to see where it moves focus. That changes
   * the page, so it is off by default and each link is recorded as skipped instead.
   */
  followSummaryLinks?: boolean;
  intent?: string;
  settle?: SettleBudgets;
}

/**
 * Records a step the caller performs with `act`: the view before, the view after once the step
 * settles, their diff, the fields' appearance and validity around it, and the error-summary links it
 * added. `act` runs once. When it throws, its error is rethrown unchanged and nothing is recorded:
 * `contextFor` is called only after `act` returns, so a failed step takes no step id.
 *
 * The activation is recorded on the element that had focus before `act`: via keyboard when `via` is
 * "keyboard" and something had focus (the caller vouches it acted there), else via external, which
 * judgment treats like the pointer and never reads as a keyboard fact.
 */
export async function observeStep(
  page: Page,
  act: () => unknown,
  contextFor: () => ObserveContext,
  { via, followSummaryLinks = false, intent = "perform the step of the test", settle: budgets = {} }: StepOptions = {},
): Promise<Observed> {
  const before = await captureTree(page);
  const fields = fieldKeys(before);
  const statesBefore = await fieldStates(page, before, fields);
  const focused = before.snapshot.focusedKey;
  const byKeyboard = via === "keyboard" && focused !== before.snapshot.rootKey;
  const { after, diff, settle } = await captureStep(page, async () => {
    await act();
  }, { ...budgets, before });

  const context = contextFor();
  const stepId = nextStepId(context);
  const probes: ProbeResult[] = [{ kind: "activation", key: focused, via: byKeyboard ? "keyboard" : "external", stateChanged: hasStateChange(diff) }];
  probes.push(...(await respondedFields(page, after, fields, statesBefore, probes)));
  const evidence = await storeStep(context, stepId, before, after);
  const browser: Observation["browser"] = { before: before.snapshot, after: after.snapshot, diff, settle, probes, evidence };
  const action: StepAction | undefined = byKeyboard ? { type: "keyboard" } : via === "pointer" ? { type: "pointer" } : undefined;
  const observed = stepObservation(context, stepId, intent, browser, action, byKeyboard ? targetRefFor(before.snapshot, focused) : undefined);
  for (const { linkKey, fieldKey } of summaryLinks(after, diff, fields)) {
    probes.push(followSummaryLinks ? await summaryLinkProbe(page, after, linkKey, fieldKey) : { kind: "summary-link", linkKey, targetKey: fieldKey, reached: false, focusedTarget: false, skipped: true });
  }
  return { observation: observed, tree: after };
}

/**
 * The fields' appearance and validity after a step, against `statesBefore`. A field whose appearance
 * changed is a response too, even when the tree didn't change (an error shown only by a border): it
 * counts as a state change for the last activation in `probes`, the one that caused it.
 */
async function respondedFields(page: Page, after: CapturedTree, fields: string[], statesBefore: Map<string, FieldState>, probes: ProbeResult[]): Promise<ProbeResult[]> {
  const styles = fieldStyleProbes(statesBefore, await fieldStates(page, after, fields));
  const restyled = styles.some((probe) => (Object.keys(probe.before) as (keyof typeof probe.before)[]).some((name) => probe.before[name] !== probe.after[name]) && !probe.focusedBefore && !probe.focusedAfter);
  const last = probes.filter((probe) => probe.kind === "activation").at(-1);
  if (restyled && last?.kind === "activation") last.stateChanged = true;
  return styles;
}

/** Error-summary links: links the step added whose #fragment names one of `fields`. */
function summaryLinks(after: CapturedTree, diff: TreeDiff, fields: string[]): { linkKey: string; fieldKey: string }[] {
  const fieldById = new Map(fields.map((key) => [after.snapshot.nodes[key]?.dom?.attributes.id, key] as const).filter(([id]) => id));
  return diff.added.flatMap((linkKey) => {
    const node = after.snapshot.nodes[linkKey]!;
    const fragment = node.role === "link" ? node.dom?.attributes.href : undefined;
    const fieldKey = fragment?.startsWith("#") ? fieldById.get(fragment.slice(1)) : undefined;
    return fieldKey ? [{ linkKey, fieldKey }] : [];
  });
}

/** Clicks a candidate with the real pointer in the current state and records what changed. */
export async function observePointer(page: Page, context: ObserveContext, key: string, tree?: CapturedTree): Promise<Observed> {
  const stepId = nextStepId(context);
  const before = tree ?? (await captureTree(page));
  const pointer = await pointerProbe(page, before, key);
  const evidence = await storeStep(context, stepId, before, pointer.after);
  const browser: Observation["browser"] = {
    before: before.snapshot,
    after: pointer.after.snapshot,
    diff: pointer.diff,
    probes: [{ kind: "pointer", key, stateChanged: pointer.stateChanged, diff: pointer.diff }],
    evidence,
  };
  return { observation: stepObservation(context, stepId, "activate the element with the pointer", browser, { type: "pointer" }, targetRefFor(before.snapshot, key)), tree: pointer.after };
}

const DIALOG_ROLES = new Set(["dialog", "alertdialog"]);

/**
 * Activates `openerKey` by keyboard. If a dialog opened, tries to leave it with the trap probe.
 * Returns null when no dialog appeared, so nothing is recorded for buttons that open nothing.
 */
export async function observeDialog(page: Page, context: ObserveContext, openerKey: string, tree?: CapturedTree, budgets: SettleBudgets = {}): Promise<Observed | null> {
  const before = tree ?? (await captureTree(page));
  const attempt = await focusByKeyboard(page, openerKey, before);
  if (!attempt.reached) return null;
  const step = await captureStep(page, () => page.keyboard.press("Enter"), { ...budgets, before: attempt.tree });
  const dialogKey = step.diff.added.find((key) => DIALOG_ROLES.has(step.after.snapshot.nodes[key]!.role) || step.after.snapshot.nodes[key]!.states.modal);
  if (!dialogKey) return null;
  const stepId = nextStepId(context);
  const evidence = await storeStep(context, stepId, before, step.after);
  const trap = await trapProbe(page, step.after, dialogKey);
  const browser: Observation["browser"] = {
    before: before.snapshot,
    after: step.after.snapshot,
    diff: step.diff,
    settle: step.settle,
    probes: [{ kind: "activation", key: openerKey, via: "keyboard", stateChanged: true }, trap],
    evidence,
  };
  return { observation: stepObservation(context, stepId, "open the dialog and try to leave it", browser, { type: "keyboard", keys: ["Enter"] }, targetRefFor(before.snapshot, openerKey)), tree: step.after };
}

/** Modal dialogs open and on screen in the tree, outermost first. */
export function openModalDialogs(tree: CapturedTree): string[] {
  const { nodes } = tree.snapshot;
  const modal = (key: string) => {
    const node = nodes[key]!;
    return DIALOG_ROLES.has(node.role) && node.states.modal === true && node.bounds !== undefined && node.bounds.width > 0 && node.bounds.height > 0;
  };
  const isInside = (key: string, container: string) => {
    for (let parent = nodes[key]!.parent; parent; parent = nodes[parent]?.parent) if (parent === container) return true;
    return false;
  };
  const dialogs = tree.snapshot.order.filter(modal);
  return dialogs.filter((key) => !dialogs.some((other) => other !== key && isInside(key, other)));
}

/**
 * Tries to leave a dialog that is already open with the trap probe: Tab, Shift+Tab and Escape, then
 * Enter and Space on the controls reached inside. If focus isn't inside the dialog, it is first
 * moved to the dialog's first control with Tab. The probe can change the page: Escape may close the
 * dialog, and Enter or Space may press a control in it. As in observeDialog, the observation's view
 * is the dialog as the probe found it, so the dialog is still in it when the probe closed it.
 */
export async function observeOpenDialog(page: Page, context: ObserveContext, dialogKey: string, tree?: CapturedTree): Promise<Observed> {
  const stepId = nextStepId(context);
  let open = tree ?? (await captureTree(page));
  const { nodes } = open.snapshot;
  const inside = (key: string) => {
    for (let current: string | undefined = key; current; current = nodes[current]?.parent) if (current === dialogKey) return true;
    return false;
  };
  if (!inside(open.snapshot.focusedKey)) {
    const first = open.snapshot.order.find((key) => key !== dialogKey && inside(key) && nodes[key]!.states.focusable && !nodes[key]!.states.disabled);
    if (first) open = (await focusByKeyboard(page, first, open)).tree;
  }
  const trap = await trapProbe(page, open, dialogKey);
  const evidence = await storeStep(context, stepId, undefined, open);
  const browser: Observation["browser"] = { after: open.snapshot, probes: [trap], evidence };
  return { observation: stepObservation(context, stepId, "try to leave the open dialog by keyboard", browser, { type: "keyboard" }, targetRefFor(open.snapshot, dialogKey)), tree: await captureTree(page) };
}

/**
 * Probes paste in each of `keys`: writes known text to the clipboard, reaches the field with Tab and
 * pastes with the shortcut (pasteProbe), then empties the field again with Ctrl+A and Backspace.
 * pasteProbe itself clears the field before pasting, so it is meant for fields that are empty; the
 * caller chooses them. The clipboard keeps the probe's text.
 */
export async function observePaste(page: Page, context: ObserveContext, keys: string[], tree?: CapturedTree): Promise<Observed> {
  const stepId = nextStepId(context);
  const before = tree ?? (await captureTree(page));
  let current = before;
  const probes: ProbeResult[] = [];
  for (const key of keys) {
    const probe = await pasteProbe(page, current, key);
    probes.push(probe);
    current = await captureTree(page);
    // Empty the field again, only once focus is confirmed on it.
    if (probe.clipboardAvailable && current.snapshot.focusedKey === key) {
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Backspace");
      current = await captureTree(page);
    }
  }
  const evidence = await storeStep(context, stepId, before, current);
  const browser: Observation["browser"] = { before: before.snapshot, after: current.snapshot, diff: diffSnapshots(before.snapshot, current.snapshot), probes, evidence };
  return { observation: stepObservation(context, stepId, "paste into the fields by keyboard", browser, { type: "keyboard", keys: ["ControlOrMeta+V"] }), tree: current };
}
