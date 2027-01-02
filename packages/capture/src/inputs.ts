// The input-change probe (decision #96, 3.2.2 On Input): does changing a select, a radio group or a
// checkbox change the context? Each one in the view is reached with Tab and changed with one key:
// Space on a checkbox, ArrowDown (or ArrowUp, on a select's last option) on a select or a radio
// group. The context-change watch (context.ts) records what the key did besides the value: a new URL
// or document, a popup, focus moved without a key press, a form submitted. Then the opposite key
// puts the value back, after reaching the control again by Tab when focus left it. A change of
// context the document survived is then made again from the value put back, and counts as the
// key's only when it happens again and the page doesn't change the context by itself in a wait with
// no key pressed (context.ts); the value is put back again.
//
// A control whose value no key can put back is never changed: a radio group with nothing checked
// (no key unchecks a radio), a select on a disabled option, on none, with more than one selected or
// with no other option to move to, and a checkbox in the mixed state. Each is listed in `skipped`.
//
// Afterwards focus goes back by Tab and the scroll position is restored. Then every field's value
// (a digest, never the value) and every control's checked state or selected options are checked
// against the start. A page that isn't back is an error, which the executor records as a
// TestFailure (environment_error). A change that loads a new document ends the probe there, since
// nothing can be put back on a page that is gone; the result says so (`navigated`).
//
// Input is trusted only: page.keyboard. Page functions only read; the watch's listeners only log.

import type { Page } from "playwright";
import type { A11ySnapshot, ContextChange, EvidenceRef, InputChange, InputControl, InputSkip, ProbeResult } from "@vedilo/shared";
import { callWithObjects, cdpSession, release, resolveNodes } from "./cdp.ts";
import { CONTEXT_TIMING, contextChangeIn, needsReplay, recurred, sleep, watchContext, type ContextWatch, type RawContextChange, type WatchMark } from "./context.ts";
import type { EvidenceStore } from "./evidence.ts";
import { focusByKeyboard, focusedBackendId, returnFocus } from "./focus.ts";
import { layoutItem } from "./layout.ts";
import { fieldKeys, nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { fieldValueFacts, scrollTo } from "./probes.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { visible } from "./tree.ts";

export type InputChangeProbe = Extract<ProbeResult, { kind: "input-change" }>;

export interface InputOptions {
  /** Controls (a radio group counts once) changed, at most, in document order. */
  maxControls?: number;
  /** How long the page gets to respond to each key. */
  waitMs?: number;
  /** The wait with no key pressed, once per probe, that tells a page changing the context by itself (context.ts). */
  idleMs?: number;
  /** Where the snapshots after a change of context go; none are stored without it. */
  evidence?: EvidenceStore;
  /** Prefix of the evidence file names. */
  prefix?: string;
}

export const INPUT_DEFAULTS = { maxControls: 20, waitMs: 300, idleMs: CONTEXT_TIMING.idleMs } as const;

/** What the probe did, and the trees it read. */
export interface InputRun {
  /** The tree as the probe found it. */
  baseline: CapturedTree;
  /** The tree once the page was put back (or, after a new document, as it is). */
  final: CapturedTree;
  result: Omit<InputChangeProbe, "evidence">;
  evidence: EvidenceRef[];
  /** The parts of the page not put back, in words; empty when it is all back, and after a new document. */
  notBack: string[];
}

/** What the probe reads from a control: its value (a checked state or the selected options' indexes, never text), and which keys can put it back. */
interface ControlFacts {
  value: string;
  putBack: boolean;
  /** A select has an enabled option after (next) or before (previous) the selected one. */
  next: boolean;
  previous: boolean;
  /** The radio group: name and form for a native radio, the radiogroup around an ARIA one; null when it is in none. */
  group: string | null;
}

// Reads only.
const FACTS_FN = `function () {
  const forms = Array.from(document.forms);
  const radiogroups = Array.from(document.querySelectorAll('[role="radiogroup"]'));
  return Array.from(arguments).map((element) => {
    if (!element || !element.isConnected || element.nodeType !== 1) return null;
    if (element.localName === "select") {
      const options = Array.from(element.options);
      const usable = (option) => Boolean(option) && !option.disabled && !(option.parentElement && option.parentElement.localName === "optgroup" && option.parentElement.disabled);
      const selected = options.flatMap((option, index) => (option.selected ? [index] : []));
      const index = element.selectedIndex;
      let next = false, previous = false;
      for (let i = index + 1; i < options.length && index >= 0; i++) if (usable(options[i])) { next = true; break; }
      for (let i = index - 1; i >= 0; i--) if (usable(options[i])) { previous = true; break; }
      return { value: selected.join(","), putBack: index >= 0 && selected.length === 1 && usable(options[index]), next, previous, group: null };
    }
    const native = element.localName === "input" && (element.type === "checkbox" || element.type === "radio");
    const value = native ? String(element.checked) : String(element.getAttribute("aria-checked") || "false");
    let group = null;
    if (native && element.type === "radio" && element.name) group = "n" + forms.indexOf(element.form) + ":" + element.name;
    if (!native) { const around = element.closest('[role="radiogroup"]'); if (around) group = "a" + radiogroups.indexOf(around); }
    return { value, putBack: !(native && element.indeterminate) && value !== "mixed", next: true, previous: true, group };
  });
}`;


/** What one key changes: a checkbox, a select, or a radio group (its radios, the one checked first). */
interface Target {
  control: InputControl;
  /** The element Tab is to reach: the checkbox, the select, or the radio checked in the group. */
  key: string;
  members: string[];
}

function controlOf(snapshot: A11ySnapshot, key: string): InputControl | undefined {
  const node = snapshot.nodes[key]!;
  if (node.dom?.tag === "select") return "select";
  if (node.role === "checkbox") return "checkbox";
  if (node.role === "radio") return "radio";
  return undefined;
}

/** The control's description, or that of the radio group or group around it, which may warn of what a change does. */
function described(snapshot: A11ySnapshot, key: string): boolean {
  for (let current: string | undefined = key; current; current = snapshot.nodes[current]?.parent) {
    const node = snapshot.nodes[current]!;
    if (node.description.trim() !== "") return true;
    if (current !== key && (node.role === "radiogroup" || node.role === "group")) return false;
  }
  return false;
}

async function readFacts(page: Page, tree: CapturedTree, keys: string[]): Promise<Map<string, ControlFacts>> {
  const out = new Map<string, ControlFacts>();
  const present = keys.filter((key) => tree.backendIdForKey.has(key));
  if (present.length === 0) return out;
  const cdp = await cdpSession(page);
  const group = `vedilo-inputs-${Math.random().toString(36).slice(2)}`;
  try {
    const objectIds = await resolveNodes(cdp, present.map((key) => tree.backendIdForKey.get(key)!), group);
    const usable = objectIds.flatMap((id, index) => (id ? [{ id, key: present[index]! }] : []));
    if (usable.length === 0) return out;
    const values = await callWithObjects<(ControlFacts | null)[]>(cdp, FACTS_FN, usable.map((entry) => entry.id));
    usable.forEach((entry, index) => {
      const value = values[index];
      if (value) out.set(entry.key, value);
    });
    return out;
  } finally {
    await release(cdp, group);
  }
}

/** The value of a target: its members' values, in order. Undefined when one can't be read. */
async function valueOf(page: Page, tree: CapturedTree, target: Target): Promise<string | undefined> {
  const facts = await readFacts(page, tree, target.members);
  const values = target.members.map((key) => facts.get(key)?.value);
  return values.every((value) => value !== undefined) ? values.join("|") : undefined;
}

/**
 * Runs the probe from the page as it is. It never throws for a page that isn't put back: `notBack`
 * says what is left. Only an error of the browser itself is thrown.
 */
export async function inputChangeProbe(page: Page, options: InputOptions = {}): Promise<InputRun> {
  const { maxControls, waitMs, idleMs } = { ...INPUT_DEFAULTS, ...options };
  const baseline = await captureTree(page);
  const { snapshot } = baseline;
  const startFocus = await focusedBackendId(page);
  const startScroll: [number, number] = [snapshot.scroll.x, snapshot.scroll.y];
  const fields = fieldKeys(baseline);
  const valuesBefore = await fieldValueFacts(page, baseline, fields);

  // The controls in the view: visible, enabled, in the top document (a key with a backend id).
  const keys = snapshot.order.filter((key) => controlOf(snapshot, key) !== undefined && visible(snapshot, key) && !snapshot.nodes[key]!.states.disabled && baseline.backendIdForKey.has(key));
  const facts = await readFacts(page, baseline, keys);
  const skipped: InputSkip[] = [];
  const skip = (control: InputControl, key: string, reason: InputSkip["reason"]) => skipped.push({ ...layoutItem(snapshot, key), control, reason });
  const targets: Target[] = [];
  const groups = new Map<string, string[]>();
  for (const key of keys) {
    const control = controlOf(snapshot, key)!;
    const fact = facts.get(key);
    if (!fact) continue;
    if (control === "radio" && fact.group !== null) {
      const members = groups.get(fact.group);
      if (members) {
        members.push(key);
        continue;
      }
      groups.set(fact.group, [key]);
    }
    targets.push({ control, key, members: control === "radio" && fact.group !== null ? groups.get(fact.group)! : [key] });
  }
  // A radio group is reached on the radio that is checked, which is where Tab puts focus.
  const ready: Target[] = [];
  for (const target of targets) {
    if (target.control === "radio") {
      const checked = target.members.find((key) => facts.get(key)!.value === "true");
      if (!checked) {
        skip("radio", target.key, "cannot-put-back");
        continue;
      }
      target.key = checked;
    }
    const fact = facts.get(target.key)!;
    if (!fact.putBack || (target.control === "select" && !fact.next && !fact.previous)) {
      skip(target.control, target.key, "cannot-put-back");
      continue;
    }
    ready.push(target);
  }
  for (const target of ready.splice(maxControls)) skip(target.control, target.key, "cap");

  const changes: InputChange[] = [];
  const evidence: EvidenceRef[] = [];
  const notPutBack: string[] = [];
  const watch: ContextWatch = await watchContext(page);
  const start: WatchMark = await watch.mark();
  let navigated = false;
  // Closes a modal dialog (showModal) the page opened since the probe started, which holds focus:
  // the page behind it is inert, so no key reaches a control. Escape, at most twice; the dialog
  // gives focus back to the element that had it when it opened (review of PR 302). False when one
  // still holds focus.
  const closeModal = async (): Promise<boolean> => {
    for (let round = 0; round < 2 && (await watch.inNewModal()); round++) {
      await page.keyboard.press("Escape");
      await sleep(waitMs);
    }
    return !(await watch.inNewModal());
  };
  try {
    for (const [index, target] of ready.entries()) {
      if (navigated) {
        skip(target.control, target.key, "stopped");
        continue;
      }
      try {
        await closeModal(); // one a page timer opened since the last control
        let tree = await captureTree(page);
        const reach = await focusByKeyboard(page, target.key, tree);
        tree = reach.tree;
        if (watch.navigatedSince(start)) {
          navigated = true; // moving focus on the way loaded a new document
          skip(target.control, target.key, "stopped");
          continue;
        }
        if (!reach.reached) {
          skip(target.control, target.key, "not-reached");
          continue;
        }
        const fact = (await readFacts(page, tree, [target.key])).get(target.key);
        const before = await valueOf(page, tree, target);
        const press = target.control === "checkbox" ? "Space" : target.control === "select" && fact && !fact.next ? "ArrowUp" : "ArrowDown";
        const back = press === "Space" ? "Space" : press === "ArrowDown" ? "ArrowUp" : "ArrowDown";
        // An arrow in a radio group moves focus to the radio it checks; Space and a select's arrows leave focus on the control.
        const radio = target.control === "radio";
        const mark = await watch.mark();
        await page.keyboard.press(press);
        const landed = radio ? await focusedBackendId(page) : (tree.backendIdForKey.get(target.key) ?? null);
        await sleep(waitMs);
        const raw = await watch.since(mark, landed, radio);
        const newDocument = raw?.url?.newDocument === true || watch.navigatedSince(mark);
        const change: InputChange = { ...layoutItem(snapshot, target.key), control: target.control, press, changed: false, described: described(snapshot, target.key) };
        if (newDocument) {
          // The page is going away: what the key did is all there is to record.
          change.changed = true;
          const { focus: _focus, ...gone } = raw ?? {};
          const context = await contextChangeIn(page, tree, gone);
          change.contextChange = context ?? { url: { sameOrigin: true, newDocument: true } };
          changes.push(change);
          navigated = true;
          continue;
        }
        // The change's keys are read in the tree from before the key, which has the control also
        // when a modal dialog the change opened has made it inert, and the page as the change left
        // it is the evidence. Then such a dialog is closed, so the value can be read and put back.
        const shown = await captureTree(page);
        const context: ContextChange | undefined = raw ? await contextChangeIn(page, tree, raw, shown) : undefined;
        if (context) {
          change.contextChange = context;
          if (options.evidence) evidence.push(await options.evidence.putSnapshot(`${options.prefix ?? "input"}-input-change-${index + 1}.json`, shown.snapshot));
        }
        tree = (await watch.inNewModal()) && (await closeModal()) ? await captureTree(page) : shown;
        const after = await valueOf(page, tree, target);
        change.changed = before !== undefined && after !== before;
        changes.push(change);
        const label = `${target.control} ${change.name ? `"${change.name}"` : target.key}`;

        // Puts the value back with the opposite key, on the control the key changed: for a radio
        // group, the radio it checked.
        const putBack = async (now: CapturedTree): Promise<"back" | "not-back" | "navigated"> => {
          const checkedNow = radio ? await readFacts(page, now, target.members) : undefined;
          const changedKey = radio ? target.members.find((key) => checkedNow!.get(key)?.value === "true") : target.key;
          if (changedKey === undefined) return "not-back";
          const again = await focusByKeyboard(page, changedKey, now);
          if (watch.navigatedSince(start)) return "navigated";
          if (!again.reached) return "not-back";
          const backMark = await watch.mark();
          await page.keyboard.press(back);
          await sleep(waitMs);
          if (watch.navigatedSince(backMark)) return "navigated"; // putting it back loaded a new document too
          if (!(await closeModal())) return "not-back"; // putting it back opened the dialog again
          // Read again: a page that replaced the control on the change has new elements.
          return (await valueOf(page, await captureTree(page), target)) === before ? "back" : "not-back";
        };
        // Makes the change again, from the value put back: undefined when the same change of
        // context happened again, else why it couldn't be tied to the key (a page timer can move
        // focus or open a popup in the wait after any key). Puts the value back again.
        const replay = async (first: RawContextChange): Promise<ContextChange["unconfirmed"] | "navigated"> => {
          const reach = await focusByKeyboard(page, target.key, await captureTree(page));
          if (watch.navigatedSince(start)) return "navigated";
          if (!reach.reached) return "not-replayed";
          if (await watch.actsAlone(idleMs, reach.tree.backendIdForKey.get(target.key) ?? null)) return "page-acts-alone";
          const replayMark = await watch.mark();
          await page.keyboard.press(press);
          const replayLanded = radio ? await focusedBackendId(page) : (reach.tree.backendIdForKey.get(target.key) ?? null);
          await sleep(waitMs);
          const again = await watch.since(replayMark, replayLanded, radio);
          if (watch.navigatedSince(replayMark)) return "navigated";
          await closeModal();
          const now = await captureTree(page);
          if ((await valueOf(page, now, target)) !== before) {
            const state = await putBack(now);
            if (state === "navigated") return state;
            if (state === "not-back") notPutBack.push(label);
          }
          return recurred(first, again) ? undefined : "not-reproduced";
        };

        if (change.changed) {
          const state = await putBack(tree);
          if (state === "navigated") {
            navigated = true;
            continue;
          }
          if (state === "not-back") {
            notPutBack.push(label);
            continue;
          }
        }
        if (raw && context && needsReplay(raw)) {
          const unconfirmed = await replay(raw);
          if (unconfirmed === "navigated") {
            navigated = true; // the page, put back or not, is gone
            context.unconfirmed = "not-replayed";
          } else if (unconfirmed) context.unconfirmed = unconfirmed;
        }
      } catch (error) {
        // A new document took the page's elements with it.
        if (!watch.navigatedSince(start)) throw error;
        navigated = true;
      }
    }
  } finally {
    await watch.stop();
  }

  const result: Omit<InputChangeProbe, "evidence"> = { kind: "input-change", changes, skipped };
  if (navigated) result.navigated = true;
  if (!watch.inPage) result.contextNotWatched = true;
  if (navigated) return { baseline, final: await captureTree(page).catch(() => baseline), result, evidence, notBack: [] };

  // Put the page back: focus by Tab only, scroll as it was; then check every part.
  await closeModal();
  const focusable = Object.values(snapshot.nodes).filter((node) => node.states.focusable).length;
  await returnFocus(page, startFocus, 2 * focusable + 10);
  await scrollTo(page, startScroll);
  const final = await captureTree(page);
  const notBack = [...notPutBack];
  const valuesAfter = await fieldValueFacts(page, final, fields);
  if (![...valuesBefore].every(([key, value]) => valuesAfter.get(key)?.digest === value.digest)) notBack.push("the fields' values");
  const factsAfter = await readFacts(page, final, keys);
  if (keys.some((key) => facts.get(key) && factsAfter.get(key)?.value !== facts.get(key)!.value)) notBack.push("a control's checked state or selected option");
  if ((await focusedBackendId(page)) !== startFocus) notBack.push("focus");
  const nowScroll = await page.evaluate(() => [scrollX, scrollY] as [number, number]);
  if (nowScroll[0] !== startScroll[0] || nowScroll[1] !== startScroll[1]) notBack.push("the scroll position");
  return { baseline, final, result, evidence, notBack: [...new Set(notBack)] };
}

/**
 * Runs the input-change probe as one step. Its observation's view is the page as the probe found
 * it; the page after each change of context is only in the probe result's evidence. Throws when the
 * page isn't put back, so the executor records environment_error.
 */
export async function observeInputChange(page: Page, context: ObserveContext, options: Omit<InputOptions, "evidence" | "prefix"> = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const run = await inputChangeProbe(page, { ...options, evidence: context.evidence, prefix: `${context.flowId}-${stepId}` });
  if (run.notBack.length > 0) throw new Error(`the input-change probe couldn't put the page back: ${run.notBack.join(", ")}`);
  const evidence = [await context.evidence.putSnapshot(`${context.flowId}-${stepId}-after.json`, run.baseline.snapshot)];
  const probe: InputChangeProbe = { ...run.result, evidence: run.evidence };
  const intent = `change ${run.result.changes.length} select(s), radio group(s) and checkbox(es) by keyboard and put each back`;
  return { observation: stepObservation(context, stepId, intent, { after: run.baseline.snapshot, probes: [probe], evidence }, { type: "keyboard" }), tree: run.final };
}
