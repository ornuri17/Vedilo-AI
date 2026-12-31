// Whether controls open a popup first (decision #104): aria-haspopup, read from the DOM for the few
// keys asked about, since the snapshot doesn't record it. Reads only: nothing is pressed, focused or
// changed, and no page code runs except the attribute read.

import type { Page } from "playwright";
import { callWithObjects, cdpSession, release, resolveNodes } from "./cdp.ts";
import type { CapturedTree } from "./snapshot.ts";

const HAS_POPUP_FN = `function () {
  return Array.from(arguments).map((element) => {
    if (!element || !element.isConnected || element.nodeType !== 1) return null;
    const value = (element.getAttribute("aria-haspopup") || "").trim().toLowerCase();
    return value !== "" && value !== "false";
  });
}`;

/**
 * For each key, true when its element has an aria-haspopup other than "false", false when it has
 * none, and null when the element couldn't be read (gone, or in a frame of its own process).
 */
export async function popupStates(page: Page, tree: CapturedTree, keys: string[]): Promise<Map<string, boolean | null>> {
  const out = new Map<string, boolean | null>(keys.map((key) => [key, null]));
  const wanted = keys.map((key) => ({ key, backendId: tree.backendIdForKey.get(key) })).filter((entry): entry is { key: string; backendId: number } => entry.backendId !== undefined);
  if (wanted.length === 0) return out;
  const cdp = await cdpSession(page);
  const group = `vedilo-popup-${Math.random().toString(36).slice(2)}`;
  try {
    const objectIds = await resolveNodes(cdp, wanted.map((entry) => entry.backendId), group);
    const resolved = wanted.map((entry, index) => ({ key: entry.key, objectId: objectIds[index] })).filter((entry): entry is { key: string; objectId: string } => entry.objectId !== undefined);
    if (resolved.length === 0) return out;
    const values = await callWithObjects<(boolean | null)[]>(cdp, HAS_POPUP_FN, resolved.map((entry) => entry.objectId));
    resolved.forEach((entry, index) => out.set(entry.key, values[index] ?? null));
    return out;
  } catch {
    return out; // the page went away mid-read: every answer stays unknown
  } finally {
    await release(cdp, group);
  }
}
