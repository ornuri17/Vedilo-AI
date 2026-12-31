// The character-keys probe (2.1.4 Character Key Shortcuts; decision #190, wave 2 card 6; decision
// #197). A shortcut made of one character key fires when a speech-input user says a word, or a
// keyboard user misses a field, so the probe presses single letters, digits and punctuation with
// focus on the body and records what each one changed:
// - the top frame navigated (a navigation request of the main frame, or a URL changed in place);
// - a page or popup opened (closed at once), or a browser alert, confirm or prompt (dismissed);
// - a dialog or alertdialog appeared in the tree;
// - focus left the body for an element (a field, when it takes text);
// - the tree changed otherwise (nodes added, removed or changed), unless the tree changed by itself
//   in a wait as long as a key's with no key pressed: then a change of content can't be told apart.
// A key that changed something is pressed once more on the page loaded again, and counts only when
// a change of the same kind happens again (a one-shot timer, or a page that changes by chance, does
// not). After each change the page is loaded again, so every key meets the page as it loaded.
//
// Keys are pressed only while focus is on the body (document.activeElement is the body or nothing),
// and never when the body itself takes text: a key never types into a field or drives a widget. When
// focus is on an element where a key is to be pressed (an autofocus field, focus a key put there
// that a load didn't take away), the probe stops and says where focus was.
//
// The page under test is never touched: the keys are pressed in a fresh page from the run's own
// opener, like the clock-advance probe (decision #103), closed afterwards. When the step's view is
// another page than the one the opener loads (the flow moved on), nothing is pressed and the result
// says so (`other-page`). Input is trusted only: page.keyboard. Page functions only read.

import type { Dialog, Page, Request } from "playwright";
import type { A11ySnapshot, CharacterKeyChange, CharacterKeyShortcut, CharacterKeysProbe, CharacterKeysStop } from "@ally-ai/shared";
import type { FreshPage, OpenFreshPage } from "./clock.ts";
import { diffSnapshots, hasStateChange } from "./diff.ts";
import { focusedBackendId } from "./focus.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { scrubText } from "./scrub.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { DIALOG_ROLES, isWithin, visible } from "./tree.ts";

/** The keys pressed, in order: the lowercase letters, the digits, and the punctuation keys of a US layout that need no Shift, and `?`. */
export const CHARACTER_KEYS: readonly string[] = [..."abcdefghijklmnopqrstuvwxyz", ..."0123456789", "/", "?", ".", ",", ";", "'", "[", "]", "-", "=", "`", "\\"];

export const CHARACTER_KEY_DEFAULTS = {
  /** How long the page gets to respond to each key; also the wait with no key that tells a page changing by itself. */
  waitMs: 250,
  /** Keys that changed the page, at most, that the probe follows up (two loads each); the rest aren't pressed. */
  maxChanges: 8,
} as const;

export interface CharacterKeyOptions {
  /** The keys to press, in order; CHARACTER_KEYS by default. */
  keys?: readonly string[];
  waitMs?: number;
  maxChanges?: number;
}

const NAME_CAP = 200;
const TEXT_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whitespace collapsed, cut at `cap` characters, then scrubbed. */
function capped(text: string, cap = NAME_CAP): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return scrubText(flat.length > cap ? `${flat.slice(0, cap)}…` : flat);
}

const withoutFragment = (url: string) => (url.includes("#") ? url.slice(0, url.indexOf("#")) : url);

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

// Reads only: whether the body itself takes text.
const EDITABLE_BODY = "Boolean(document.body && document.body.isContentEditable) || document.designMode === 'on'";

/** What the page did besides its tree, logged by Playwright's events (no in-page listener). */
class PageEvents {
  navigations: { sameOrigin: boolean }[] = [];
  popups = 0;
  natives: CharacterKeyChange[] = [];
  private readonly onRequest: (request: Request) => void;
  private readonly onPopup: (popup: Page) => void;
  private readonly onDialog: (dialog: Dialog) => void;
  private readonly page: Page;

  constructor(page: Page, origin: string | undefined) {
    this.page = page;
    this.onRequest = (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) this.navigations.push({ sameOrigin: originOf(request.url()) === origin });
    };
    this.onPopup = (popup) => {
      this.popups += 1;
      popup.close().catch(() => undefined);
    };
    this.onDialog = (dialog) => {
      this.natives.push({ kind: "native-dialog", type: dialog.type() as "alert" | "confirm" | "prompt" | "beforeunload", message: capped(dialog.message()) });
      dialog.dismiss().catch(() => undefined);
    };
    page.on("request", this.onRequest);
    page.on("popup", this.onPopup);
    page.on("dialog", this.onDialog);
  }

  mark() {
    return { navigations: this.navigations.length, popups: this.popups, natives: this.natives.length, url: this.page.url() };
  }

  stop() {
    this.page.off("request", this.onRequest);
    this.page.off("popup", this.onPopup);
    this.page.off("dialog", this.onDialog);
  }
}

type Mark = ReturnType<PageEvents["mark"]>;

/** The changes Playwright saw since `mark`: a navigation, a popup, a browser dialog. */
function eventChanges(events: PageEvents, mark: Mark, page: Page, origin: string | undefined): CharacterKeyChange[] {
  const out: CharacterKeyChange[] = [];
  const requested = events.navigations.slice(mark.navigations);
  const url = page.url();
  if (requested.length > 0) out.push({ kind: "navigation", sameOrigin: requested.every((entry) => entry.sameOrigin), newDocument: true });
  else if (url !== mark.url) out.push({ kind: "navigation", sameOrigin: originOf(url) === origin, newDocument: withoutFragment(url) !== withoutFragment(mark.url) });
  if (events.popups > mark.popups) out.push({ kind: "popup" });
  out.push(...events.natives.slice(mark.natives));
  return out;
}

/** Dialogs and alertdialogs that appeared and show, the outermost ones only. */
function addedDialogs(after: A11ySnapshot, added: string[]): CharacterKeyChange[] {
  const roots = added.filter((key) => DIALOG_ROLES.has(after.nodes[key]!.role) && visible(after, key));
  return roots
    .filter((key) => !roots.some((other) => other !== key && isWithin(after, key, other)))
    .map((key) => ({ kind: "dialog", role: after.nodes[key]!.role as "dialog" | "alertdialog", name: capped(after.nodes[key]!.name) }));
}

/** The element focus is on, from `tree`, or null when it is on the body. */
async function focusedNode(page: Page, tree: CapturedTree): Promise<{ role: string; name: string; field: boolean } | null> {
  const backendId = await focusedBackendId(page);
  if (backendId === null) return null;
  const key = tree.keyForBackendId.get(backendId);
  const node = key === undefined ? undefined : tree.snapshot.nodes[key];
  if (!node) return { role: "unknown", name: "", field: false };
  return { role: node.role, name: capped(node.name), field: TEXT_ROLES.has(node.role) || node.states.editable === true };
}

interface Press {
  changes: CharacterKeyChange[];
  /** The tree after the key, when the document is still there. */
  after?: CapturedTree;
}

/** The single character keys pressed with focus on the body, in a fresh page, and what each one changed. */
export type CharacterKeysRun = Omit<CharacterKeysProbe, "evidence">;

/**
 * Presses each key with focus on the body of a fresh page from `open`, follows up each change on the
 * page loaded again, and closes the page whatever happens. Given `pageUrl` (the page under test's),
 * it presses nothing when the fresh page, once loaded, is at another URL (other than in its fragment).
 */
export async function pressCharacterKeys(open: OpenFreshPage, options: CharacterKeyOptions & { pageUrl?: string } = {}): Promise<CharacterKeysRun> {
  const keys = options.keys ?? CHARACTER_KEYS;
  const waitMs = options.waitMs ?? CHARACTER_KEY_DEFAULTS.waitMs;
  const maxChanges = options.maxChanges ?? CHARACTER_KEY_DEFAULTS.maxChanges;
  const pressed: string[] = [];
  const shortcuts: CharacterKeyShortcut[] = [];
  const unconfirmed: string[] = [];
  let changesAlone = false;
  let focusedOn: CharacterKeysProbe["focusedOn"];
  const finish = (stopped: CharacterKeysStop): CharacterKeysRun => ({
    kind: "character-keys",
    stopped,
    pressed,
    notPressed: keys.filter((key) => !pressed.includes(key)),
    shortcuts,
    unconfirmed,
    changesAlone,
    ...(focusedOn ? { focusedOn } : {}),
  });

  const fresh: FreshPage = await open();
  try {
    const { page } = fresh;
    const loadedUrl = page.url();
    if (options.pageUrl !== undefined && withoutFragment(loadedUrl) !== withoutFragment(options.pageUrl)) return finish("other-page");
    if (await page.evaluate(EDITABLE_BODY)) return finish("editable-body");
    const origin = originOf(loadedUrl);
    const events = new PageEvents(page, origin);
    try {
      /** Presses `key` and reads what changed, against `before`. */
      const press = async (key: string, before: CapturedTree): Promise<Press> => {
        const mark = events.mark();
        await page.keyboard.press(key);
        await sleep(waitMs);
        const seen = eventChanges(events, mark, page, origin);
        // A new document: its tree is no diff of the old one.
        if (seen.some((change) => change.kind === "navigation" && change.newDocument)) return { changes: seen };
        let after: CapturedTree;
        try {
          after = await captureTree(page);
        } catch (error) {
          // A navigation that started while the tree was read takes the document away.
          const late = eventChanges(events, mark, page, origin);
          if (!late.some((change) => change.kind === "navigation")) throw error;
          return { changes: late };
        }
        const changes = [...seen];
        const diff = diffSnapshots(before.snapshot, after.snapshot);
        changes.push(...addedDialogs(after.snapshot, diff.added));
        const focus = await focusedNode(page, after);
        if (focus) changes.push({ kind: "focus", ...focus });
        if (!changesAlone && hasStateChange(diff)) {
          changes.push({ kind: "content", added: diff.added.length, removed: diff.removed.length, changed: diff.changed.length + diff.liveRegionChanges.length });
        }
        return { changes, after };
      };
      /** Loads the page again, as the opener did: a key's change is never carried to the next key. */
      const reload = async (): Promise<CapturedTree> => {
        await page.goto(loadedUrl);
        return captureTree(page);
      };
      /** Stops when focus isn't on the body, saying where it is. */
      const offBody = async (tree: CapturedTree): Promise<boolean> => {
        const focus = await focusedNode(page, tree);
        if (focus) focusedOn = { role: focus.role, name: focus.name };
        return focus !== null;
      };

      let before = await captureTree(page);
      // The wait with no key: a tree that changes by itself makes a change of content no key's.
      await sleep(waitMs);
      const idle = await captureTree(page);
      changesAlone = hasStateChange(diffSnapshots(before.snapshot, idle.snapshot));
      before = idle;

      for (const key of keys) {
        if (shortcuts.length + unconfirmed.length >= maxChanges) return finish("change-limit");
        if (await offBody(before)) return finish("focus-off-body");
        pressed.push(key);
        const first = await press(key, before);
        if (first.changes.length === 0) {
          before = first.after ?? before;
          continue;
        }
        // Made again on the page loaded again: a change counts when one of its kind happens again.
        before = await reload();
        if (await offBody(before)) {
          unconfirmed.push(key);
          return finish("focus-off-body");
        }
        const again = await press(key, before);
        const kinds = new Set(again.changes.map((change) => change.kind));
        const repeated = first.changes.filter((change) => kinds.has(change.kind));
        if (repeated.length > 0) shortcuts.push({ key, changes: repeated });
        else unconfirmed.push(key);
        before = again.changes.length > 0 ? await reload() : (again.after ?? before);
      }
      return finish("done");
    } finally {
      events.stop();
    }
  } finally {
    await fresh.close();
  }
}

/**
 * The character-keys plan probe. The page under test is only read (its URL, and its tree for the
 * step's view); the keys are pressed in a fresh page from `open`. The probe's record is the step's
 * evidence.
 */
export async function observeCharacterKeys(page: Page, context: ObserveContext, open: OpenFreshPage, options: CharacterKeyOptions = {}): Promise<Observed> {
  const run = await pressCharacterKeys(open, { ...options, pageUrl: page.url() });
  const stepId = nextStepId(context);
  const prefix = `${context.flowId}-${stepId}`;
  const record = await context.evidence.putJson("trace_step", `${prefix}-character-keys.json`, run);
  const probe: CharacterKeysProbe = { ...run, evidence: [record] };
  const tree = await captureTree(page);
  const evidence = [await context.evidence.putSnapshot(`${prefix}-after.json`, tree.snapshot), record];
  const browser = { after: tree.snapshot, probes: [probe], evidence };
  return { observation: stepObservation(context, stepId, "press single character keys with focus on the body, in a page of its own", browser), tree };
}
