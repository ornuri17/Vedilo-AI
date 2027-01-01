// The widget-keys probe (decision 0059): can a keyboard user reach the items of a tab list, a
// listbox, a combobox's popup and a menu button's menu? It walks the page with Tab once, then
// reaches each widget with Tab and presses only navigation keys in it: arrows, Home, End and
// Escape, and on a combobox or menu button the key that opens its popup (Alt+ArrowDown or
// ArrowDown on a combobox, Enter or ArrowDown on a menu button). After each key it records where
// focus is, what aria-activedescendant points to, which items are aria-selected, the opener's
// expanded state, and which items changed their look. It never presses Enter or Space on an item,
// so no menu item or option is activated, and it never types.
//
// Afterwards it puts the page back: a tab list or listbox whose selection moved goes back to the
// item that was selected, with Home and the arrow that moved it; every popup it opened is closed
// with Escape; focus goes back by Tab and the scroll position is restored. Then it checks focus,
// scroll, viewport, the fields' values, each widget's selection and expanded state, and that no
// popup it opened is still showing. A page that isn't back is an error, which the executor records
// as a TestFailure (environment_error).
//
// Input is trusted only: page.keyboard. Page functions only read.

import type { Page } from "playwright";
import type { A11ySnapshot, EvidenceRef, ProbeResult, WidgetKind, WidgetPopup, WidgetPress } from "@vedilo/shared";
import { callWithObjects, cdpSession, release, resolveNodes } from "./cdp.ts";
import { diffSnapshots } from "./diff.ts";
import type { EvidenceStore } from "./evidence.ts";
import { focusByKeyboard, focusedBackendId, returnFocus } from "./focus.ts";
import { mediaElementOf } from "./players.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { fieldValueFacts, scrollTo } from "./probes.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { isWithin, visible } from "./tree.ts";

export type WidgetKeysProbe = Extract<ProbeResult, { kind: "widget-keys" }>;

export interface WidgetOptions {
  /** Widgets tried, at most, in document order. */
  maxWidgets?: number;
  /** Stops of the Tab walk, at most. */
  maxTab?: number;
  /** Items of one widget pressed through, at most. */
  maxItems?: number;
  /** How long the page gets to respond to each key. */
  waitMs?: number;
  /** Where the snapshots of opened popups go; none are stored without it. */
  evidence?: EvidenceStore;
  /** Prefix of the evidence file names. */
  prefix?: string;
}

export const WIDGET_DEFAULTS = { maxWidgets: 10, maxTab: 60, maxItems: 20, waitMs: 150 } as const;

/** What the probe did to the page, and whether each part of it was put back. */
export interface WidgetRestore {
  focus: boolean;
  scroll: boolean;
  viewport: boolean;
  /** Every field has the value, or checked state, it had before. */
  fields: boolean;
  /** Every tab list and listbox has the items selected that it had before. */
  selection: boolean;
  /** Every combobox and menu button exposes the expanded state it had before. */
  expanded: boolean;
  /** No popup the probe opened is still showing. */
  popups: boolean;
}

export interface WidgetRun {
  /** The tree as the probe found it. */
  baseline: CapturedTree;
  /** The tree once the page was put back. */
  final: CapturedTree;
  results: WidgetKeysProbe[];
  /** Stops of the Tab walk. */
  tabStops: number;
  restore: WidgetRestore;
}

/** A widget found in the view, before any key. */
interface Widget {
  key: string;
  kind: WidgetKind;
  /** Tabs or options in the view; empty for a combobox or menu button, whose items appear in a popup. */
  items: string[];
}

const ITEM_ROLES: Record<WidgetKind, Set<string>> = {
  tablist: new Set(["tab"]),
  listbox: new Set(["option"]),
  combobox: new Set(["option"]),
  "menu-button": new Set(["menuitem", "menuitemcheckbox", "menuitemradio"]),
};
/** The keys that move forward through each widget's items; the first that moves anything is used to put a selection back. */
const FORWARD: Record<WidgetKind, string[]> = {
  tablist: ["ArrowRight", "ArrowDown"],
  listbox: ["ArrowDown", "ArrowRight"],
  combobox: ["ArrowDown"],
  "menu-button": ["ArrowDown"],
};
const BACK = "ArrowUp";
const MENU_POPUP = new Set(["true", "menu"]);

/** The facts the probe reads from one element: aria-selected, aria-haspopup, whether Enter on it is unsafe, and its look. */
interface NodeFacts {
  selected: boolean;
  haspopup: string | null;
  /** Enter would follow a link or submit a form. */
  enterUnsafe: boolean;
  look: string;
}

// Reads only. The look is what moves when a widget highlights its current item: classes, inline
// style and the painted colours, outline and weight.
const FACTS_FN = `function () {
  return Array.from(arguments).map((element) => {
    if (!element || !element.isConnected || element.nodeType !== 1) return null;
    const style = getComputedStyle(element);
    const tag = element.tagName.toLowerCase();
    const type = (element.getAttribute("type") || "").toLowerCase();
    const submits = (tag === "button" && (type === "" || type === "submit") && element.form) || (tag === "input" && (type === "submit" || type === "image"));
    const follows = tag === "a" && element.hasAttribute("href");
    return {
      selected: element.getAttribute("aria-selected") === "true",
      haspopup: element.getAttribute("aria-haspopup"),
      enterUnsafe: Boolean(submits || follows),
      look: [element.className && typeof element.className === "string" ? element.className : "", element.getAttribute("style") || "",
        style.backgroundColor, style.color, style.outlineStyle, style.outlineColor, style.borderColor, style.fontWeight, style.textDecorationLine].join("|"),
    };
  });
}`;

// The element the focused element's aria-activedescendant names, or null. Reads only.
const ACTIVE_DESCENDANT = `(() => {
  const active = document.activeElement;
  const id = active && active.getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
})()`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The enabled, visible descendants of `key` with one of `roles`, in document order. */
function itemsWithin(snapshot: A11ySnapshot, key: string, roles: Set<string>): string[] {
  return snapshot.order.filter((candidate) => candidate !== key && roles.has(snapshot.nodes[candidate]!.role) && !snapshot.nodes[candidate]!.states.disabled && visible(snapshot, candidate) && isWithin(snapshot, candidate, key));
}

/** The facts of each of `keys` in `tree`; a key that is gone or unreadable is absent. */
async function factsOf(page: Page, tree: CapturedTree, keys: string[]): Promise<Map<string, NodeFacts>> {
  const present = keys.filter((key) => tree.backendIdForKey.has(key));
  const out = new Map<string, NodeFacts>();
  if (present.length === 0) return out;
  const cdp = await cdpSession(page);
  const group = `vedilo-widgets-${Math.random().toString(36).slice(2)}`;
  try {
    const objects = await resolveNodes(cdp, present.map((key) => tree.backendIdForKey.get(key)!), group);
    const usable = objects.flatMap((objectId, index) => (objectId ? [{ objectId, key: present[index]! }] : []));
    if (usable.length === 0) return out;
    const facts = await callWithObjects<(NodeFacts | null)[]>(cdp, FACTS_FN, usable.map((entry) => entry.objectId));
    usable.forEach((entry, index) => {
      const value = facts[index];
      if (value) out.set(entry.key, value);
    });
    return out;
  } finally {
    await release(cdp, group);
  }
}

/** The key of the element aria-activedescendant points to, when it is in `tree`'s top document. */
async function activeDescendantKey(page: Page, tree: CapturedTree): Promise<string | undefined> {
  const cdp = await cdpSession(page);
  const group = `vedilo-active-${Math.random().toString(36).slice(2)}`;
  try {
    const { result } = await cdp.send("Runtime.evaluate", { expression: ACTIVE_DESCENDANT, objectGroup: group });
    if (!result.objectId) return undefined;
    const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
    return tree.keyForBackendId.get(node.backendNodeId);
  } catch {
    return undefined;
  } finally {
    await release(cdp, group);
  }
}

/**
 * The widgets in the view, in document order: tab lists and listboxes with items, ARIA comboboxes
 * (a native select or an input with a datalist is the browser's own and is left out), and buttons
 * whose aria-haspopup says they open a menu. The controls of a native media player are the
 * browser's own too (its "show more media controls" menu button), and Tab can't confirm focus on one:
 * focus reads as the media element, so they are left out (#289). A listbox a combobox controls, or one inside it, is
 * the combobox's popup and is tried through it.
 */
async function findWidgets(page: Page, tree: CapturedTree, limit: number): Promise<Widget[]> {
  const { nodes, order } = tree.snapshot;
  const usable = (key: string) => tree.backendIdForKey.has(key) && visible(tree.snapshot, key) && !nodes[key]!.states.disabled && !mediaElementOf(tree.snapshot, key);
  const comboboxes = order.filter((key) => nodes[key]!.role === "combobox" && nodes[key]!.dom?.attributes.role === "combobox" && usable(key));
  const popupOfCombobox = (key: string) => comboboxes.some((combobox) => isWithin(tree.snapshot, key, combobox) || nodes[combobox]!.relations.controls.some((target) => target.key === key));
  const buttons = order.filter((key) => nodes[key]!.role === "button" && usable(key));
  const facts = await factsOf(page, tree, buttons);
  const menuButtons = new Set(buttons.filter((key) => MENU_POPUP.has(facts.get(key)?.haspopup ?? "")));
  const out: Widget[] = [];
  for (const key of order) {
    const node = nodes[key]!;
    if (!usable(key)) continue;
    if (node.role === "tablist" || (node.role === "listbox" && node.dom?.tag !== "select" && !popupOfCombobox(key))) {
      const kind: WidgetKind = node.role === "tablist" ? "tablist" : "listbox";
      const items = itemsWithin(tree.snapshot, key, ITEM_ROLES[kind]);
      if (items.length > 0) out.push({ key, kind, items });
    } else if (comboboxes.includes(key)) out.push({ key, kind: "combobox", items: [] });
    else if (menuButtons.has(key)) out.push({ key, kind: "menu-button", items: [] });
  }
  return out.slice(0, limit);
}

/**
 * Runs the probe from the page as it is. It never throws for a page that isn't put back: `restore`
 * says what is back, and observeWidgetKeys turns anything that isn't into an error.
 */
export async function widgetKeysProbe(page: Page, options: WidgetOptions = {}): Promise<WidgetRun> {
  const { maxWidgets, maxTab, maxItems, waitMs } = { ...WIDGET_DEFAULTS, ...options };
  const baseline = await captureTree(page);
  const { snapshot } = baseline;
  const startFocus = await focusedBackendId(page);
  const startScroll: [number, number] = await page.evaluate(() => [scrollX, scrollY] as [number, number]);
  const startViewport: [number, number] = await page.evaluate(() => [innerWidth, innerHeight] as [number, number]);
  const fields = snapshot.order.filter((key) => snapshot.nodes[key]!.states.editable || ["checkbox", "radio"].includes(snapshot.nodes[key]!.role));
  const valuesBefore = await fieldValueFacts(page, baseline, fields);
  const widgets = await findWidgets(page, baseline, maxWidgets);
  const results: WidgetKeysProbe[] = [];
  const opened = new Set<string>();
  const focusable = Object.values(snapshot.nodes).filter((node) => node.states.focusable).length;
  const selectedAt = async (tree: CapturedTree, items: string[]) => {
    const facts = await factsOf(page, tree, items);
    return items.filter((key) => facts.get(key)?.selected);
  };
  const selectionBefore = new Map<string, string[]>();
  for (const widget of widgets) if (widget.items.length > 0) selectionBefore.set(widget.key, await selectedAt(baseline, widget.items));

  // The Tab walk: once all the way round the page, from wherever focus starts. Focus leaving the
  // page is the way from the last stop back to the first, so a walk that starts mid-page passes
  // through it once. The walk is complete when Tab comes back to the start or to a stop it already
  // took, or leaves the page a second time; else it ends at the cap.
  const walked = new Set<string>();
  let tabComplete = widgets.length === 0;
  let tabStops = 0;
  if (widgets.length > 0) {
    const startKey = snapshot.focusedKey;
    let leftPage = startKey === snapshot.rootKey;
    for (let presses = 0; presses < maxTab && !tabComplete; presses++) {
      await page.keyboard.press("Tab");
      const { snapshot: now } = await captureTree(page);
      const key = now.focusedKey;
      if (key === now.rootKey) {
        tabComplete = leftPage;
        leftPage = true;
      } else if (walked.has(key)) tabComplete = true;
      else {
        walked.add(key);
        tabStops += 1;
        tabComplete = key === startKey;
      }
    }
  }

  let stored = 0;
  /** Reaches one widget with Tab and presses its keys. */
  const tryWidget = async (widget: Widget): Promise<WidgetKeysProbe> => {
    const opener = widget.kind === "combobox" || widget.kind === "menu-button";
    // For an opener, the stop inside it Tab reached (the textbox inside an ARIA 1.1 combobox) counts as the opener.
    const openerStop = opener ? [...walked].find((key) => isWithin(snapshot, key, widget.key)) : undefined;
    const tabReached = opener
      ? (openerStop ? [widget.key] : [])
      : widget.items.filter((key) => walked.has(key)).concat(widget.kind === "listbox" && walked.has(widget.key) ? [widget.key] : []);
    const result: WidgetKeysProbe = {
      kind: "widget-keys", key: widget.key, widget: widget.kind, items: [...widget.items], tabReached, tabComplete, entered: false,
      keyReached: [], restyled: [], presses: [], evidence: [],
    };
    const entry = opener ? openerStop : tabReached[0];
    if (!entry) return result;
    const attempt = await focusByKeyboard(page, entry, undefined, 2 * focusable + 10);
    if (!attempt.reached) return result;
    result.entered = true;

    let current = await captureTree(page);
    let items = [...widget.items];
    let looks = await factsOf(page, current, items);
    const keyReached = new Set<string>();
    const restyled = new Set<string>();
    const expandedOf = (tree: CapturedTree) => (opener ? (tree.snapshot.nodes[widget.key]?.states.expanded ?? null) : undefined);
    /** Presses `press`, records what the page exposes after it, and says whether anything moved. */
    const press = async (key: string): Promise<boolean> => {
      const selectedBefore = new Set(await selectedAt(current, items));
      const focusBefore = current.snapshot.focusedKey;
      const activeBefore = await activeDescendantKey(page, current);
      await page.keyboard.press(key);
      await sleep(waitMs);
      current = await captureTree(page);
      const facts = await factsOf(page, current, items);
      const activeDescendant = await activeDescendantKey(page, current);
      const selected = items.filter((item) => facts.get(item)?.selected);
      const focus = current.snapshot.focusedKey;
      const changedLook = items.filter((item) => facts.get(item) && looks.get(item) && facts.get(item)!.look !== looks.get(item)!.look);
      looks = facts;
      const record: WidgetPress = { press: key, focus, selected };
      if (activeDescendant) record.activeDescendant = activeDescendant;
      if (opener) record.expanded = expandedOf(current);
      const previous = result.presses.at(-1);
      result.presses.push(record);
      for (const item of changedLook) restyled.add(item);
      // Only what this key moved counts: the item focus was already on when Tab entered isn't reached by a key.
      if (focus !== focusBefore && items.includes(focus)) keyReached.add(focus);
      if (activeDescendant && activeDescendant !== activeBefore && items.includes(activeDescendant)) keyReached.add(activeDescendant);
      for (const item of selected) if (!selectedBefore.has(item)) keyReached.add(item);
      const same = previous !== undefined && previous.focus === record.focus && previous.activeDescendant === record.activeDescendant
        && previous.selected.join() === record.selected.join();
      return !same || changedLook.length > 0;
    };
    /** Presses `key` until nothing moves, at most once per item and once more. */
    const run = async (key: string): Promise<boolean> => {
      let moved = false;
      for (let presses = 0; presses <= Math.min(items.length, maxItems); presses++) {
        if (!(await press(key))) break;
        moved = true;
      }
      return moved;
    };
    const navigate = async () => {
      let forward: string | undefined;
      for (const key of FORWARD[widget.kind]) if ((await run(key)) && !forward) forward = key;
      await press("Home");
      await press("End");
      await run(BACK);
      return forward;
    };

    if (!opener) {
      const forward = await navigate();
      // Put a moved selection back: Home, then the arrow that moved it, until it is the one before.
      const before = selectionBefore.get(widget.key) ?? [];
      if ((await selectedAt(current, items)).join() !== before.join() && before.length === 1) {
        await press("Home");
        for (let presses = 0; presses < items.length && (await selectedAt(current, items)).join() !== before.join(); presses++) await press(forward ?? FORWARD[widget.kind][0]!);
      }
    } else {
      const expandedBefore = snapshot.nodes[widget.key]!.states.expanded ?? null;
      const popup: WidgetPopup = { opened: false, keys: [], expandedBefore, expandedOpen: null, expandedClosed: null, closedWithEscape: false };
      result.popup = popup;
      const enterUnsafe = (await factsOf(page, current, [widget.key])).get(widget.key)?.enterUnsafe !== false;
      const openKeys = widget.kind === "combobox" ? ["Alt+ArrowDown", "ArrowDown"] : enterUnsafe ? ["ArrowDown"] : ["Enter", "ArrowDown"];
      for (const key of openKeys) {
        const before = current;
        // The items aren't known until the popup opens: they are read from the tree the key leaves.
        await page.keyboard.press(key);
        await sleep(waitMs);
        current = await captureTree(page);
        const added = new Set(diffSnapshots(before.snapshot, current.snapshot).added.filter((added) => visible(current.snapshot, added)));
        const roots = [...added].filter((node) => {
          for (let parent = current.snapshot.nodes[node]!.parent; parent; parent = current.snapshot.nodes[parent]?.parent) if (added.has(parent)) return false;
          return true;
        });
        const found = current.snapshot.order.filter((node) => added.has(node) && ITEM_ROLES[widget.kind].has(current.snapshot.nodes[node]!.role) && !current.snapshot.nodes[node]!.states.disabled);
        if (found.length === 0) {
          // Nothing opened: a key that did something else must not count as navigation.
          if (current.snapshot.focusedKey !== before.snapshot.focusedKey) break;
          continue;
        }
        popup.opened = true;
        popup.openedWith = key;
        popup.keys = roots.filter((root) => found.some((item) => isWithin(current.snapshot, item, root)));
        popup.expandedOpen = expandedOf(current) ?? null;
        items = found;
        result.items = [...found];
        for (const item of found) opened.add(item);
        looks = await factsOf(page, current, items);
        const record: WidgetPress = { press: key, focus: current.snapshot.focusedKey, selected: await selectedAt(current, items), expanded: popup.expandedOpen };
        const activeDescendant = await activeDescendantKey(page, current);
        if (activeDescendant) record.activeDescendant = activeDescendant;
        result.presses.push(record);
        if (items.includes(record.focus)) keyReached.add(record.focus);
        if (activeDescendant && items.includes(activeDescendant)) keyReached.add(activeDescendant);
        if (options.evidence) result.evidence.push(await options.evidence.putSnapshot(`${options.prefix ? `${options.prefix}-` : ""}widget-keys-${(stored += 1)}.json`, current.snapshot));
        break;
      }
      if (popup.opened) {
        await navigate();
        // One Escape only: a second one could close a dialog the widget sits in. A popup still open
        // leaves the page not put back, and the step fails.
        await press("Escape");
        popup.closedWithEscape = !items.some((item) => visible(current.snapshot, item));
        popup.expandedClosed = expandedOf(current) ?? null;
      }
    }
    result.keyReached = items.filter((item) => keyReached.has(item));
    result.restyled = items.filter((item) => restyled.has(item));
    return result;
  };
  for (const widget of widgets) results.push(await tryWidget(widget));

  // Put the page back: focus by Tab only, scroll as it was; then check every part.
  await returnFocus(page, startFocus, 2 * focusable + 10);
  await scrollTo(page, startScroll);
  const final = await captureTree(page);
  const nowScroll: [number, number] = await page.evaluate(() => [scrollX, scrollY] as [number, number]);
  const nowViewport: [number, number] = await page.evaluate(() => [innerWidth, innerHeight] as [number, number]);
  const valuesAfter = await fieldValueFacts(page, final, fields);
  let selection = true;
  for (const [key, before] of selectionBefore) {
    const widget = widgets.find((candidate) => candidate.key === key)!;
    if ((await selectedAt(final, widget.items)).join() !== before.join()) selection = false;
  }
  const restore: WidgetRestore = {
    focus: (await focusedBackendId(page)) === startFocus,
    scroll: nowScroll[0] === startScroll[0] && nowScroll[1] === startScroll[1],
    viewport: nowViewport[0] === startViewport[0] && nowViewport[1] === startViewport[1],
    fields: [...valuesBefore].every(([key, before]) => valuesAfter.get(key)?.digest === before.digest),
    selection,
    expanded: widgets.filter((widget) => widget.kind === "combobox" || widget.kind === "menu-button")
      .every((widget) => (final.snapshot.nodes[widget.key]?.states.expanded ?? null) === (snapshot.nodes[widget.key]!.states.expanded ?? null)),
    popups: ![...opened].some((key) => visible(final.snapshot, key)),
  };
  return { baseline, final, results, tabStops, restore };
}

/** The parts of the page a widget run couldn't put back, in words; empty when it is all back. */
export function widgetsNotRestored(restore: WidgetRestore): string[] {
  const words: Record<keyof WidgetRestore, string> = {
    focus: "focus", scroll: "the scroll position", viewport: "the viewport", fields: "the fields' values",
    selection: "the selected tab or option", expanded: "an opener's expanded state", popups: "a popup it opened, which is still showing",
  };
  return (Object.keys(words) as (keyof WidgetRestore)[]).filter((part) => !restore[part]).map((part) => words[part]);
}

/**
 * Runs the widget-keys probe as one step. Its observation's view is the page as the probe found it:
 * the popups it opened are only in the probe results' evidence, so no check that reads the view (and
 * no model check) is fed them. Throws when the page isn't put back.
 */
export async function observeWidgetKeys(page: Page, context: ObserveContext, options: Omit<WidgetOptions, "evidence" | "prefix"> = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const run = await widgetKeysProbe(page, { ...options, evidence: context.evidence, prefix: `${context.flowId}-${stepId}` });
  const left = widgetsNotRestored(run.restore);
  if (left.length > 0) throw new Error(`the widget-keys probe couldn't put the page back: ${left.join(", ")}`);
  const evidence = [await context.evidence.putSnapshot(`${context.flowId}-${stepId}-after.json`, run.baseline.snapshot)];
  const intent = `reach ${run.results.length} widget(s) with Tab and press only navigation keys in them`;
  return { observation: stepObservation(context, stepId, intent, { after: run.baseline.snapshot, probes: run.results, evidence }), tree: run.final };
}
