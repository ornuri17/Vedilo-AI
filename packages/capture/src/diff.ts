// Compares two snapshots by semantic key. Because keys survive re-renders, a page that rebuilds
// its whole DOM still diffs as "these errors appeared", not "everything was replaced".

import type { A11yNode, A11ySnapshot, TreeDiff } from "@ally-ai/shared";

const STATE_NAMES = ["focused", "focusable", "disabled", "invalid", "required", "checked", "expanded", "busy", "modal", "editable", "readonly"] as const;

/** The text a node's subtree reads out: its static text descendants, in document order. */
export function subtreeText(snapshot: A11ySnapshot, key: string): string {
  const parts: string[] = [];
  const visit = (current: string) => {
    const node = snapshot.nodes[current];
    if (!node) return;
    if (node.role === "StaticText") parts.push(node.name);
    for (const child of node.children) visit(child);
  };
  visit(key);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

const relationText = (node: A11yNode, kind: keyof A11yNode["relations"]) =>
  node.relations[kind].map((target) => target.key ?? target.text ?? "").join(" ");

function changedFields(before: A11yNode, after: A11yNode): string[] {
  const fields: string[] = [];
  if (before.name !== after.name) fields.push("name");
  if (before.description !== after.description) fields.push("description");
  if (before.text !== after.text) fields.push("text");
  if (before.value !== after.value) fields.push("value");
  for (const state of STATE_NAMES) {
    if (state === "focused") continue; // reported once, as diff.focus
    if (before.states[state] !== after.states[state]) fields.push(`states.${state}`);
  }
  for (const kind of ["describedBy", "errorMessage", "labelledBy"] as const) {
    if (relationText(before, kind) !== relationText(after, kind)) fields.push(`relations.${kind}`);
  }
  return fields;
}

export function diffSnapshots(before: A11ySnapshot, after: A11ySnapshot): TreeDiff {
  const added = after.order.filter((key) => !before.nodes[key]);
  const removed = before.order.filter((key) => !after.nodes[key]);
  const changed: TreeDiff["changed"] = [];
  for (const key of after.order) {
    const previous = before.nodes[key];
    if (!previous) continue;
    const fields = changedFields(previous, after.nodes[key]!);
    if (fields.length > 0) changed.push({ key, fields });
  }
  const liveRegionChanges: TreeDiff["liveRegionChanges"] = [];
  for (const key of after.order) {
    if (!after.nodes[key]!.live) continue;
    const text = subtreeText(after, key);
    const previous = before.nodes[key] ? subtreeText(before, key) : "";
    if (text && text !== previous) liveRegionChanges.push({ root: key, text });
  }
  return { added, removed, changed, focus: { from: before.focusedKey, to: after.focusedKey }, liveRegionChanges };
}

/** True when the diff shows any change beyond focus moving. */
export function hasStateChange(diff: TreeDiff): boolean {
  return diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0 || diff.liveRegionChanges.length > 0;
}
