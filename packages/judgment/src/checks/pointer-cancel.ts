// 2.5.2 Pointer Cancellation (decision #196; wave 2 card 7 of #70), over the pointer-cancel probe. A
// target whose press did something before release that was still done once the pointer moved off it
// and was released there acts on the down event and can't be cancelled (failure F101): it is
// reported, once the same press did it again from the page put back and the page changed nothing by
// itself. A press that did nothing before release, or whose release undid it (up reversal), passes.
// What changed only after a release off the target, a change that didn't happen again, a page that
// changes by itself, and targets the probe couldn't press are inconclusive, never a pass. It is
// exported as POINTER_CANCEL_CHECKS but is not in CHECKS: its rule lands with its own card, which
// also sets its cap.

import type { PointerCancelProbe, PointerCancelSkipReason, PointerCancelTarget, PointerChange } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { result } from "./util.ts";

const CHANGE_WORDS: Record<PointerChange, string> = {
  content: "the page's content",
  url: "the URL",
  "new-document": "a new page load",
  "new-page": "a new window",
  submitted: "a form submission",
};
const SKIP_WORDS: Record<PointerCancelSkipReason, string> = {
  consequence: "would pay or delete, so it wasn't pressed",
  "no-point": "had no point on top where the pointer could land",
  "no-rest-point": "had nowhere off it to release the pointer over nothing interactive",
  frame: "is inside a frame, which the probe doesn't press in",
  gone: "was gone from the page when its turn came",
};

const words = (changes: PointerChange[]) => changes.map((change) => CHANGE_WORDS[change]).join(", ");
const named = (target: { role: string; name: string }) => `${target.role} "${target.name}"`;

type TargetVerdict = { verdict: "pass" } | { verdict: "suspected_failure" | "inconclusive"; observed: string };

/** The verdict on one target the probe pressed, given whether the page changed by itself before the first press. */
export function targetVerdict(target: PointerCancelTarget, changedAlone: PointerCancelProbe["changedAlone"]): TargetVerdict {
  const { onPress, afterRelease } = target;
  if (afterRelease.length === 0) return { verdict: "pass" };
  if (onPress.length === 0) {
    return { verdict: "inconclusive", observed: `after the pointer was pressed on ${named(target)} and released off it, ${words(afterRelease)} had changed, but nothing changed on the press itself: the page may act on a release away from the target, or by itself` };
  }
  const kept = `pressing the pointer down on ${named(target)} changed ${words(onPress)} before release, and ${words(afterRelease)} stayed changed once the pointer moved off it and was released there`;
  if (changedAlone.nodes > 0 || changedAlone.context) return { verdict: "inconclusive", observed: `${kept}; but the page also changed by itself with no input, so the change can't be tied to the press` };
  if (target.repeated !== true) return { verdict: "inconclusive", observed: `${kept}; but the same press, made again from the page put back, didn't do it again` };
  return { verdict: "suspected_failure", observed: `${kept}: the action runs on the down event and moving off doesn't cancel it` };
}

/**
 * rule.pointer.cancellation v1 (2.5.2): what a single pointer press does runs on release, and moving
 * off the target before release cancels it, or the release undoes what the press did. A failure is
 * at most suspected: the press may be essential (2.5.2's exception), and undoing it by other means
 * isn't tested.
 */
export const pointerCancellation: Check = {
  ruleId: "rule.pointer.cancellation",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.after;
      for (const probe of probesOf(observation, "pointer-cancel")) {
        let passed = 0;
        for (const target of probe.targets) {
          const judged = targetVerdict(target, probe.changedAlone);
          if (judged.verdict === "pass") {
            passed++;
            continue;
          }
          out.push(result(this, rule, {
            observation,
            strength: "browser_interaction",
            verdict: judged.verdict,
            observed: judged.observed,
            evidence: target.evidence,
            ...(snapshot.nodes[target.key] ? { element: { key: target.key, snapshot } } : {}),
            ...(judged.verdict === "suspected_failure" ? { assumptions: ["The press isn't essential to the function, and what it does can't be undone by other means; neither is tested."] } : {}),
          }));
        }
        if (probe.skipped.length > 0 || probe.notTried > 0) {
          const parts = [
            ...probe.skipped.map((skip) => `${named(skip)} ${SKIP_WORDS[skip.reason]}`),
            ...(probe.notTried > 0 ? [`${probe.notTried} target(s) past the probe's limit weren't pressed`] : []),
          ];
          out.push(result(this, rule, { observation, strength: "browser_interaction", verdict: "inconclusive", observed: `not tested: ${parts.join("; ")}` }));
        }
        if (passed > 0) {
          out.push(result(this, rule, { observation, strength: "browser_interaction", verdict: "pass", observed: `${passed} target(s) did nothing on the pointer's press that stayed once it moved off and was released there` }));
        }
      }
    }
    return out;
  },
};

export const POINTER_CANCEL_CHECKS: Check[] = [pointerCancellation];
