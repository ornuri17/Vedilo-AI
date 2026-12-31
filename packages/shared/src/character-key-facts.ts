// The character-keys probe's result, for 2.1.4 Character Key Shortcuts (decision #190, wave 2 card 6;
// decision #197). Written by capture/src/character-keys.ts, which presses single character keys with
// focus on the body in a page of its own and records what each one changed. Only the key, kinds of
// change, counts, roles and scrubbed names or messages are kept: never a URL or the page's text.

import type { EvidenceRef } from "./types.ts";

/** What one key changed on the page, with focus on the body. */
export type CharacterKeyChange =
  /** The top frame navigated: a new document, or a URL changed in place (a fragment, the history API). No URL is kept. */
  | { kind: "navigation"; sameOrigin: boolean; newDocument: boolean }
  /** A new page or popup opened; the probe closed it. */
  | { kind: "popup" }
  /**
   * The page opened a browser alert, confirm or prompt, or the leave dialog of its beforeunload handler
   * (the key tried to leave the page); the probe dismissed it. Its message is scrubbed and capped.
   */
  | { kind: "native-dialog"; type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string }
  /** A dialog or alertdialog appeared in the tree. Its name is scrubbed and capped. */
  | { kind: "dialog"; role: "dialog" | "alertdialog"; name: string }
  /** Focus left the body for an element: `field` when it is one that takes text (a textbox, a searchbox, a combobox, an editable element). */
  | { kind: "focus"; role: string; name: string; field: boolean }
  /** The tree changed otherwise: how many nodes were added, removed or changed (live-region changes count as changed). */
  | { kind: "content"; added: number; removed: number; changed: number };

/** A key whose change happened again when it was pressed once more on the page loaded again. */
export interface CharacterKeyShortcut {
  /** The key as Playwright names it: a lowercase letter, a digit or a punctuation character. */
  key: string;
  /** What the first press changed that the second press changed the same way, and the page didn't with no key. */
  changes: CharacterKeyChange[];
}

/**
 * Why the probe stopped:
 * - done: every key of the set was pressed, or kept back for a reason listed in `notPressed`;
 * - other-page: the fresh page isn't the page under test (the flow moved on), so nothing was pressed;
 * - focus-off-body: focus was on an element when a key was to be pressed (`focusedOn`), so that key
 *   and the rest weren't pressed: one of them might have typed into a field or driven a widget;
 * - editable-body: the body takes text itself (contenteditable or designMode), so no key was pressed;
 * - change-limit: as many keys changed the page as the probe follows up, so the rest weren't pressed;
 * - unsettled: after a load, the page loaded another document by itself, or kept opening a popup or a
 *   dialog or changing its address by itself past the probe's wait for it to settle, so the rest
 *   weren't pressed.
 */
export type CharacterKeysStop = "done" | "other-page" | "focus-off-body" | "editable-body" | "change-limit" | "unsettled";

/** The character-keys probe (2.1.4): single character keys pressed with focus on the body, and what each changed. */
export interface CharacterKeysProbe {
  kind: "character-keys";
  stopped: CharacterKeysStop;
  /** Keys pressed with focus on the body, in order. */
  pressed: string[];
  /** Keys of the set that weren't pressed, in order (the stop says why). */
  notPressed: string[];
  /** Keys whose change happened again on the page loaded again. */
  shortcuts: CharacterKeyShortcut[];
  /**
   * Keys that changed the page once, but not again when pressed once more on the page loaded again,
   * or only as the page also changed with no key.
   */
  unconfirmed: string[];
  /**
   * The page changed its content by itself, with no key pressed: in the probe's watch after the first
   * load (a countdown, a carousel), or past its wait for a load to settle. A change of content alone
   * can't be told from the page's own, so no `content` change is recorded for any key.
   */
  changesAlone: boolean;
  /**
   * Changes other than content that the page made by itself in that watch (a dialog a timer shows, an
   * address changed in place). A key's change that is the same as one of them isn't recorded.
   */
  ownChanges: CharacterKeyChange[];
  /** Where focus was when the probe stopped with focus-off-body: the element's role and scrubbed name. */
  focusedOn?: { role: string; name: string };
  evidence: EvidenceRef[];
}
