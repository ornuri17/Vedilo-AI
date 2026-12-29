// What an approval binds to (decision 0057). The plan's hash (planHash in packages/shared, canonical
// JSON and SHA-256) binds the approval to one exact plan file, so an edited plan is refused by the
// executor. The target fingerprint binds it to the view: every step target with the semantic key it
// resolved to on the captured view, so the executor voids the approval when the live view changed.
// The keys are read at `plan` time from the live snapshot, because the snapshot written to the run
// folder is scrubbed and a scrubbed name could no longer resolve; `approve` keeps the entries of
// the flows the person chose. The approval page computes neither.

import { resolveTarget } from "@ally-ai/capture";
import type { A11ySnapshot, FingerprintEntry, Plan, TargetRef } from "@ally-ai/shared";

const targetId = (target: TargetRef) => JSON.stringify([target.role, target.name, target.text ?? null]);

/** The plan's step targets, each once, in plan order. */
export function stepTargets(plan: Pick<Plan, "flows">): TargetRef[] {
  const seen = new Set<string>();
  const targets: TargetRef[] = [];
  for (const flow of plan.flows) {
    for (const step of flow.steps) {
      if (!step.target || seen.has(targetId(step.target))) continue;
      seen.add(targetId(step.target));
      targets.push(step.target);
    }
  }
  return targets;
}

/** Every step target of the plan with the key it resolves to on `snapshot`; a target that doesn't resolve is left out. */
export function targetFingerprint(plan: Pick<Plan, "flows">, snapshot: A11ySnapshot): FingerprintEntry[] {
  return stepTargets(plan).flatMap((target) => {
    const resolution = resolveTarget(snapshot, target);
    return resolution.ok ? [{ target, key: resolution.key }] : [];
  });
}

/** The entries of `fingerprint` for targets the plan's steps use, in the plan's order. */
export function fingerprintFor(plan: Pick<Plan, "flows">, fingerprint: readonly FingerprintEntry[]): FingerprintEntry[] {
  const byTarget = new Map(fingerprint.map((entry) => [targetId(entry.target), entry]));
  return stepTargets(plan).flatMap((target) => {
    const entry = byTarget.get(targetId(target));
    return entry ? [{ target, key: entry.key }] : [];
  });
}
