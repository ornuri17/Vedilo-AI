// The character-keys probe (2.1.4 Character Key Shortcuts; decision #190, wave 2 card 6; decision
// #197). A shortcut made of one character key fires when a speech-input user says a word, or a
// keyboard user misses a field, so the probe presses single letters, digits and punctuation with
// focus on the body and records what each one changed:
// - the top frame navigated (a navigation request of the main frame, or a URL changed in place);
// - a page or popup opened (closed at once), or a browser alert, confirm, prompt or leave dialog (dismissed);
// - a dialog or alertdialog appeared in the tree;
// - focus left the body for an element (a field, when it takes text);
// - the tree changed otherwise (nodes added, removed or changed), unless the page changes its
//   content by itself: then a change of content can't be told apart.
//
// What the page does by itself is never a key's. After every load the probe waits for the page to
// settle (at least CONTEXT_TIMING.idleMs old, then quiet for a while) before a key, so a banner a
// timer shows a moment after the load is part of the page the keys meet. Once, after the first load,
// the page is watched with no key for CONTEXT_TIMING.idleMs: a change of content in that watch (a
// countdown, a carousel) makes every change of content no key's (`changesAlone`), and any other
// change in it (`ownChanges`) isn't a key's when a key makes it the same way. A key that changed
// something is pressed once more on the page loaded again, at another age of the page than the first
// press, and the probe watches the page with no key until then. A change counts only when the same
// change happens again and wasn't seen with no key: a one-shot timer, at whatever delay, can't do
// both. After each change the page is loaded again, so every key meets the page as it loaded.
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
import type { A11ySnapshot, CharacterKeyChange, CharacterKeyShortcut, CharacterKeysProbe, CharacterKeysStop } from "@vedilo/shared";
import { cdpSession, watchOpenedPages, type OpenedPages } from "./cdp.ts";
import { originOf, withoutFragment, type FreshPage, type OpenFreshPage } from "./clock.ts";
import { CONTEXT_TIMING, sleep } from "./context.ts";
import { diffSnapshots, hasStateChange } from "./diff.ts";
import { focusedBackendId } from "./focus.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { scrubText } from "./scrub.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { DIALOG_ROLES, isWithin, visible } from "./tree.ts";

/** The keys pressed, in order: the lowercase letters, the digits, and the punctuation keys of a US layout that need no Shift, and `?`. */
export const CHARACTER_KEYS: readonly string[] = [..."abcdefghijklmnopqrstuvwxyz", ..."0123456789", "/", "?", ".", ",", ";", "'", "[", "]", "-", "=", "`", "\\"];

export const CHARACTER_KEY_DEFAULTS = {
  /** How long the page gets to respond to each key, as for the other key probes. */
  waitMs: CONTEXT_TIMING.dwellMs,
  /** How old a loaded page is, at least, before a key: what a timer shows by then is the page's. */
  settleMs: CONTEXT_TIMING.idleMs,
  /** How long the page is quiet, with no key, before a key. */
  quietMs: 2 * CONTEXT_TIMING.dwellMs,
  /** How long the probe waits, at most, for a loaded page to be quiet. */
  maxSettleMs: 2 * CONTEXT_TIMING.idleMs,
  /**
   * How long the page is watched with no key once, after its first load settled. What it changes by
   * itself then is never a key's: a repeating timer with a period up to this long ticks in it.
   */
  watchMs: CONTEXT_TIMING.idleMs,
  /** Keys that changed the page, at most, that the probe follows up (two loads each); the rest aren't pressed. */
  maxChanges: 8,
} as const;

export interface CharacterKeyOptions {
  /** The keys to press, in order; CHARACTER_KEYS by default. */
  keys?: readonly string[];
  waitMs?: number;
  settleMs?: number;
  quietMs?: number;
  maxSettleMs?: number;
  watchMs?: number;
  maxChanges?: number;
}

const NAME_CAP = 200;
const TEXT_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

/** Whitespace collapsed, cut at `cap` characters, then scrubbed. */
function capped(text: string, cap = NAME_CAP): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return scrubText(flat.length > cap ? `${flat.slice(0, cap)}…` : flat);
}

/** Two changes are the same when all they keep is the same; a change of content by its kind alone (its counts can differ). */
const sameAs = (change: CharacterKeyChange) => (change.kind === "content" ? "content" : JSON.stringify(change));

// Reads only: whether the body itself takes text.
const EDITABLE_BODY = "Boolean(document.body && document.body.isContentEditable) || document.designMode === 'on'";

/**
 * What the page did besides its tree, logged by Playwright's events and, for pages opened,
 * `watchOpenedPages` (no in-page listener), and taken window by window with `read`.
 *
 * On a busy machine Playwright's popup event can come after the key's wait, in a later window,
 * where the popup would read as the page's own or as another key's (decision #266). `read` makes a
 * call to the page (`flush`) before it reads the count, so a page opened in a window is counted in it.
 *
 * Each read starts where the last one ended (decision #278). What the probe awaits after a read (a
 * focus read, a tree read, a key's press) is in the next read: every event the page sends is in
 * exactly one read, none falls between two windows and none is in two.
 */
export class PageEvents {
  private readonly navigations: { sameOrigin: boolean }[] = [];
  private readonly natives: CharacterKeyChange[] = [];
  /** While the probe loads the page again: a leave dialog then is the probe's own, and is accepted. */
  reloading = false;
  private readonly onRequest: (request: Request) => void;
  private readonly onDialog: (dialog: Dialog) => void;
  private readonly page: Page;
  private readonly pages: OpenedPages;
  private readonly origin: string | undefined;
  /** Where the last read ended: the next one starts there. */
  private last: Mark;

  private constructor(page: Page, pages: OpenedPages, origin: string | undefined) {
    this.page = page;
    this.pages = pages;
    this.origin = origin;
    this.onRequest = (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) this.navigations.push({ sameOrigin: originOf(request.url()) === origin });
    };
    this.onDialog = (dialog) => {
      if (this.reloading && dialog.type() === "beforeunload") {
        dialog.accept().catch(() => undefined);
        return;
      }
      this.natives.push({ kind: "native-dialog", type: dialog.type() as "alert" | "confirm" | "prompt" | "beforeunload", message: capped(dialog.message()) });
      dialog.dismiss().catch(() => undefined);
    };
    page.on("request", this.onRequest);
    page.on("dialog", this.onDialog);
    this.last = this.mark();
  }

  static async start(page: Page, origin: string | undefined): Promise<PageEvents> {
    const pages = await watchOpenedPages(page, await cdpSession(page));
    return new PageEvents(page, pages, origin);
  }

  /**
   * The changes the page made since the last read: a navigation, a popup, a browser dialog. Taken
   * after a flush, so every event the page sent before now is in, and the next read starts here.
   */
  async read(): Promise<CharacterKeyChange[]> {
    await this.pages.flush();
    // From here on no await: nothing comes in between the end of this read and the start of the next.
    const from = this.last;
    const to = this.mark();
    this.last = to;
    const out: CharacterKeyChange[] = [];
    const requested = this.navigations.slice(from.navigations, to.navigations);
    if (requested.length > 0) out.push({ kind: "navigation", sameOrigin: requested.every((entry) => entry.sameOrigin), newDocument: true });
    else if (to.url !== from.url) out.push({ kind: "navigation", sameOrigin: originOf(to.url) === this.origin, newDocument: withoutFragment(to.url) !== withoutFragment(from.url) });
    if (to.opened > from.opened) out.push({ kind: "popup" });
    out.push(...this.natives.slice(from.natives, to.natives));
    return out;
  }

  /**
   * After the probe's own load of the page: its navigation and the address it loaded are the
   * probe's, not the page's, so the next read starts from them. Pages opened and browser dialogs
   * since the last read stay in the next one.
   */
  loaded(): void {
    this.last = { ...this.last, navigations: this.navigations.length, url: this.page.url() };
  }

  stop() {
    this.page.off("request", this.onRequest);
    this.page.off("dialog", this.onDialog);
    this.pages.stop();
  }

  private mark(): Mark {
    return { navigations: this.navigations.length, opened: this.pages.opened(), natives: this.natives.length, url: this.page.url() };
  }
}
interface Mark {
  navigations: number;
  opened: number;
  natives: number;
  url: string;
}

/** A navigation that took the document away. */
const leftDocument = (change: CharacterKeyChange) => change.kind === "navigation" && change.newDocument;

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

interface Seen {
  changes: CharacterKeyChange[];
  /** With a key: what the page did with no key between the last window and the press. */
  beforeKey: CharacterKeyChange[];
  /** The tree at the end of the window, when the document is still there. */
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
  const { waitMs, settleMs, quietMs, maxSettleMs, watchMs, maxChanges } = { ...CHARACTER_KEY_DEFAULTS, ...definedOnly(options) };
  const pressed: string[] = [];
  const shortcuts: CharacterKeyShortcut[] = [];
  const unconfirmed: string[] = [];
  let changesAlone = false;
  /**
   * Changes other than content that the page made by itself with no key once it settled (in the watch
   * with no key, or between a key's window and the next press), and what makes them the same.
   */
  const ownChanges: CharacterKeyChange[] = [];
  const own = new Set<string>();
  let focusedOn: CharacterKeysProbe["focusedOn"];
  const finish = (stopped: CharacterKeysStop): CharacterKeysRun => ({
    kind: "character-keys",
    stopped,
    pressed,
    notPressed: keys.filter((key) => !pressed.includes(key)),
    shortcuts,
    unconfirmed,
    changesAlone,
    ownChanges,
    ...(focusedOn ? { focusedOn } : {}),
  });

  const fresh: FreshPage = await open();
  /** When the page in the fresh page was last loaded: its age decides when a key is pressed. */
  let loadedAt = Date.now();
  try {
    const { page } = fresh;
    const loadedUrl = page.url();
    if (options.pageUrl !== undefined && withoutFragment(loadedUrl) !== withoutFragment(options.pageUrl)) return finish("other-page");
    if (await page.evaluate(EDITABLE_BODY)) return finish("editable-body");
    const origin = originOf(loadedUrl);
    const events = await PageEvents.start(page, origin);
    const age = () => Date.now() - loadedAt;
    try {
      /**
       * Presses `key`, or no key, waits `ms` and reads what changed, against `before`. The window
       * starts where the last one's read ended. With a key, what came in from there up to the press
       * is read first, into `beforeKey`: the page did it with no key.
       */
      const watch = async (before: CapturedTree, ms: number, key?: string): Promise<Seen> => {
        let beforeKey: CharacterKeyChange[] = [];
        if (key !== undefined) {
          beforeKey = await events.read();
          await page.keyboard.press(key);
        }
        await sleep(ms);
        let after: CapturedTree | undefined;
        let unread: unknown;
        try {
          after = await captureTree(page);
        } catch (error) {
          unread = error;
        }
        // Read after the tree, so a navigation that started while the tree was read is seen too.
        const seen = await events.read();
        // A new document: its tree is no diff of the old one. A navigation can also take the document
        // away while the tree is read.
        if (seen.some((change) => change.kind === "navigation" && (change.newDocument || !after))) return { changes: seen, beforeKey };
        if (!after) throw unread;
        const changes = [...seen];
        const diff = diffSnapshots(before.snapshot, after.snapshot);
        changes.push(...addedDialogs(after.snapshot, diff.added));
        const focus = await focusedNode(page, after);
        if (focus) changes.push({ kind: "focus", ...focus });
        if (hasStateChange(diff)) {
          changes.push({ kind: "content", added: diff.added.length, removed: diff.removed.length, changed: diff.changed.length + diff.liveRegionChanges.length });
        }
        return { changes, after, beforeKey };
      };
      /** A change the page makes by itself: content on a page whose content changes by itself, or one of its own changes. */
      const byItself = (change: CharacterKeyChange) => (change.kind === "content" ? changesAlone : own.has(sameAs(change)));
      /** Keeps what the page changed with no key, after it settled: content makes every change of content no key's. */
      const addOwn = (changes: CharacterKeyChange[]) => {
        for (const change of changes) {
          if (change.kind === "content") changesAlone = true;
          else if (change.kind !== "focus" && !own.has(sameAs(change))) {
            own.add(sameAs(change));
            ownChanges.push(change);
          }
        }
      };
      /** A key's changes, without those the page makes by itself. */
      const keyed = (seen: Seen) => seen.changes.filter((change) => !byItself(change));

      /**
       * Waits with no key until the page is at least `settleMs` old and nothing but focus, and what the
       * page is known to change by itself, changed for `quietMs`. Past `maxSettleMs`, a page whose content alone still changes is `changesAlone`; one
       * that still opens a popup or a dialog or changes its address, or that loaded a document by itself, gives null.
       */
      const settle = async (): Promise<CapturedTree | null> => {
        let tree = await captureTree(page);
        let contentAt = loadedAt;
        let otherAt = loadedAt;
        for (;;) {
          const due = Math.max(loadedAt + settleMs, Math.max(contentAt, otherAt) + quietMs);
          const now = Date.now();
          if (now >= due) return tree;
          if (now >= loadedAt + maxSettleMs) {
            if (now - otherAt < quietMs) return null;
            changesAlone = true;
            return tree;
          }
          const seen = await watch(tree, Math.min(waitMs, due - now));
          const at = Date.now();
          // The page loaded a document by itself: the keys would meet another page than the one loaded.
          if (!seen.after) return null;
          tree = seen.after;
          for (const change of seen.changes) {
            if (change.kind === "focus" || byItself(change)) continue;
            if (change.kind === "content") contentAt = at;
            else otherAt = at;
          }
        }
      };
      /** Loads the page again, as the opener did, and waits for it to settle: a key's change is never carried to the next key. */
      const reload = async (): Promise<CapturedTree | null> => {
        events.reloading = true;
        try {
          await page.goto(loadedUrl);
        } finally {
          events.reloading = false;
        }
        events.loaded();
        loadedAt = Date.now();
        return settle();
      };
      /** Stops when focus isn't on the body, saying where it is. */
      const offBody = async (tree: CapturedTree): Promise<boolean> => {
        const focus = await focusedNode(page, tree);
        if (focus) focusedOn = { role: focus.role, name: focus.name };
        return focus !== null;
      };
      /**
       * Presses `key` once more on the page loaded again, and keeps the changes of `first` that came
       * back and weren't seen with no key. The second press is two key waits or more away from the
       * age the first was made at, and the page is watched with no key from its settling up to the
       * press, so a change a timer made in the first press's wait is seen with no key.
       */
      const confirm = async (key: string, firstAge: number, first: CharacterKeyChange[]): Promise<CharacterKeysStop | { changes: CharacterKeyChange[]; again?: Seen }> => {
        let tree = await reload();
        if (!tree) return "unsettled";
        if (await offBody(tree)) return "focus-off-body";
        const settledAge = age();
        const due = firstAge >= settledAge + 2 * waitMs ? settledAge : firstAge + 2 * waitMs;
        const alone = new Set<string>();
        while (age() < due) {
          const seen = await watch(tree, Math.min(waitMs, due - age()));
          for (const change of seen.changes) alone.add(sameAs(change));
          // The page loaded a document by itself: there is no page left to press on.
          if (!seen.after) return { changes: [] };
          tree = seen.after;
        }
        if (await offBody(tree)) return "focus-off-body";
        const again = await watch(tree, waitMs, key);
        for (const change of again.beforeKey) alone.add(sameAs(change));
        if (again.beforeKey.some(leftDocument)) return { changes: [] };
        const came = new Set(keyed(again).map(sameAs));
        return { changes: first.filter((change) => came.has(sameAs(change)) && !alone.has(sameAs(change))), again };
      };

      const settled = await settle();
      if (!settled) return finish("unsettled");
      let before = settled;
      // Once, a long watch with no key: what the page changes by itself in it, a tick of a countdown
      // or a carousel included, is never a key's, and sends no key to be followed up.
      const watchEnd = Date.now() + watchMs;
      while (Date.now() < watchEnd) {
        const seen = await watch(before, Math.min(waitMs, watchEnd - Date.now()));
        if (!seen.after) return finish("unsettled");
        before = seen.after;
        addOwn(seen.changes);
      }
      for (const key of keys) {
        if (shortcuts.length + unconfirmed.length >= maxChanges) return finish("change-limit");
        if (await offBody(before)) return finish("focus-off-body");
        pressed.push(key);
        const firstAge = age();
        const first = await watch(before, waitMs, key);
        // What came in after the last window and before the press is the page's own, as in the watch;
        // a document it loaded by itself then leaves no page to credit the key on.
        addOwn(first.beforeKey);
        if (first.beforeKey.some(leftDocument)) return finish("unsettled");
        const changes = keyed(first);
        if (changes.length === 0) {
          before = first.after ?? before;
          continue;
        }
        const confirmed = await confirm(key, firstAge, changes);
        if (typeof confirmed === "string") {
          unconfirmed.push(key);
          return finish(confirmed);
        }
        if (confirmed.changes.length > 0) shortcuts.push({ key, changes: confirmed.changes });
        else unconfirmed.push(key);
        const { again } = confirmed;
        if (again?.after && keyed(again).length === 0) {
          before = again.after;
          continue;
        }
        const next = await reload();
        if (!next) return finish("unsettled");
        before = next;
      }
      return finish("done");
    } finally {
      events.stop();
    }
  } finally {
    await fresh.close();
  }
}

/** The options given, without those left undefined, so they don't hide a default. */
function definedOnly<T extends object>(options: T): Partial<T> {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as Partial<T>;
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
