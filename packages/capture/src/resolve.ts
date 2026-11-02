// Unique target resolution (architecture brief, "Step loop", step 1). A target is named by role
// and accessible name, or by role and text when it has no name, never by a CSS selector. It must
// match exactly one visible, enabled element. No match is target_not_found and more than one is
// ambiguous_target: both are test failures, never product findings.

import type { A11ySnapshot, TargetRef } from "@ally-ai/shared";
import { normalizeLabel } from "./keys.ts";

export type Resolution =
  | { ok: true; key: string }
  | { ok: false; reason: "target_not_found" | "ambiguous_target"; matches: string[] }
  /** Matches exist but none is enabled: the step can't run, though nothing is missing or ambiguous. */
  | { ok: false; reason: "target_disabled"; matches: string[] };

export function targetMatches(snapshot: A11ySnapshot, target: TargetRef): string[] {
  const role = target.role.trim().toLowerCase();
  const name = normalizeLabel(target.name);
  return snapshot.order.filter((key) => {
    const node = snapshot.nodes[key]!;
    if (node.role.toLowerCase() !== role) return false;
    if (normalizeLabel(node.name) !== name) return false;
    if (name) return true;
    return node.text !== undefined && normalizeLabel(node.text) === normalizeLabel(target.text ?? "");
  });
}

export function resolveTarget(snapshot: A11ySnapshot, target: TargetRef): Resolution {
  const matches = targetMatches(snapshot, target).filter((key) => {
    const bounds = snapshot.nodes[key]!.bounds;
    return bounds !== undefined && bounds.width > 0 && bounds.height > 0;
  });
  const enabled = matches.filter((key) => !snapshot.nodes[key]!.states.disabled);
  if (enabled.length === 1) return { ok: true, key: enabled[0]! };
  if (enabled.length > 1) return { ok: false, reason: "ambiguous_target", matches: enabled };
  if (matches.length > 0) return { ok: false, reason: "target_disabled", matches };
  return { ok: false, reason: "target_not_found", matches: [] };
}

/** The reference a plan or a finding uses for a node: role and name, or role and text when unnamed. */
export function targetRefFor(snapshot: A11ySnapshot, key: string): TargetRef {
  const node = snapshot.nodes[key]!;
  const ref: TargetRef = { role: node.role, name: node.name };
  if (!node.name.trim()) ref.text = node.text ?? "";
  return ref;
}
