// The check for rule.flash.three-flashes v1 (2.3.1 Three Flashes or Below Threshold), over the
// flash-record probe (decision #102). It is exported as FLASH_CHECKS but not in CHECKS: judge()
// throws for a check whose rule isn't loaded, and the rule file lands in its own card.
//
// A recording breaches the threshold when more than three general flashes, or more than three red
// flashes, happen in one second over more than a quarter of a 341 by 256 CSS px field. That is
// measured on the screen's own pixels, so a breach is confirmed. A recording under it is a pass
// for what was recorded only: the result says how long and how many flashes, and the criterion's
// no-pass row (its own card) shows it as not tested with that reason, never as a pass.

import { MAX_FLASH_AREA, MAX_FLASHES_PER_SECOND } from "@ally-ai/capture";
import type { FlashSummary, ProbeResult } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { result } from "./util.ts";

type FlashesProbe = Extract<ProbeResult, { kind: "flashes" }>;

const percent = (share: number) => `${Math.round(share * 100)}%`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** What one kind of flash did, in words: "5 general flashes in one second, over 100% of a field, 1.2 s in". */
function described(summary: FlashSummary, kind: "general" | "red"): string {
  const at = summary.peakAtMs !== undefined ? `, ${seconds(summary.peakAtMs)} in` : "";
  return `${summary.worstPerSecond} ${kind} flash${summary.worstPerSecond === 1 ? "" : "es"} in one second${summary.area > 0 ? `, over ${percent(summary.area)} of a 341 by 256 px field` : ""}${at}`;
}

/** True when this kind of flash breaches the threshold: more than three in a second over more than a quarter of a field. */
export function breaches(summary: FlashSummary): boolean {
  return summary.worstPerSecond > MAX_FLASHES_PER_SECOND && summary.area > MAX_FLASH_AREA;
}

function recordedFor(probe: FlashesProbe): string {
  return probe.stopped === "static"
    ? `nothing on screen changed in the first ${seconds(probe.windowMs)} of recording the view`
    : `recorded the view for ${seconds(probe.windowMs)} (${probe.frames} frames)`;
}

/** rule.flash.three-flashes v1 (2.3.1). */
export const threeFlashes: Check = {
  ruleId: "rule.flash.three-flashes",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const probe of probesOf(observation, "flashes")) {
        const base = { observation, evidence: probe.evidence, strength: "browser_interaction" as const };
        const over = (["general", "red"] as const).filter((kind) => breaches(probe[kind]));
        if (over.length > 0) {
          out.push(result(this, rule, { ...base, verdict: "confirmed_failure", observed: `${recordedFor(probe)}: ${over.map((kind) => described(probe[kind], kind)).join("; ")}` }));
          continue;
        }
        // Under the threshold, for the recorded window only. A count over three is said with its
        // area, since the area is why it passes.
        const { general, red } = probe;
        const small = (["general", "red"] as const).filter((kind) => probe[kind].worstPerSecond > MAX_FLASHES_PER_SECOND).map((kind) => `${kind} flashes covered at most ${percent(probe[kind].area)} of a 341 by 256 px field`);
        const counts = `at most ${general.worstPerSecond} general and ${red.worstPerSecond} red flashes in any one second`;
        out.push(result(this, rule, { ...base, verdict: "pass", observed: `${recordedFor(probe)}: ${[counts, ...small].join("; ")}` }));
      }
    }
    return out;
  },
};

export const FLASH_CHECKS: Check[] = [threeFlashes];
