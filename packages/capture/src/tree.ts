// Small reads of a captured tree that several probes share.

import type { A11ySnapshot } from "@ally-ai/shared";

/** The roles that make a node a dialog. */
export const DIALOG_ROLES = new Set(["dialog", "alertdialog"]);

/** True when `key` is in the snapshot with a box of some size. */
export function visible(snapshot: A11ySnapshot, key: string): boolean {
  const bounds = snapshot.nodes[key]?.bounds;
  return bounds !== undefined && bounds.width > 0 && bounds.height > 0;
}

/** True when `key` is `container` or one of its descendants. */
export function isWithin(snapshot: A11ySnapshot, key: string, container: string): boolean {
  for (let current: string | undefined = key; current; current = snapshot.nodes[current]?.parent) if (current === container) return true;
  return false;
}
