// The check for rule.flash.three-flashes v1 (2.3.1 Three Flashes or Below Threshold), over the
// flash-record probe (decision #102). It is in CHECKS since its rule landed (decision 173-flash-rule).
//
// A recording breaches the threshold when more than three general flashes, or more than three red
// flashes, happen in one second over more than a quarter of a 341 by 256 CSS px field, and the
// flashing parts flash together: their mean brightness (or colour) flashes too. That is measured on
// the screen's own pixels, so it is confirmed. When the parts flash that often over that much of a
// field but out of step, it is what moving content does (scrolling text, a pan, a marquee), and it
// may still be a flash the measure can't tell apart from the motion around it: inconclusive, for a
// person to watch, never a guess either way. So is a recording whose frames came too late or too far
// apart to count (stopped `unclear`, decision #222). A recording under the
// threshold is a pass for what was recorded only: the result says how long and how many flashes, and
// the criterion's no-pass row in PHASE1_CRITERIA shows it as not tested with that reason, never as
// a pass.

import { FLASH_RECORD_MAX_MS, FLASH_RECORD_STILL_MS, MAX_FLASH_AREA, MAX_FLASHES_PER_SECOND } from "@ally-ai/capture";
import type { FlashSummary, ProbeResult } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { result } from "./util.ts";

type FlashesProbe = Extract<ProbeResult, { kind: "flashes" }>;
type Kind = "general" | "red";
const KINDS = ["general", "red"] as const;

const percent = (share: number) => `${Math.round(share * 100)}%`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const wholeSeconds = (ms: number) => `${Math.round(ms / 1000)} s`;
const flashes = (count: number, kind: Kind) => `${count} ${kind} flash${count === 1 ? "" : "es"}`;
const at = (summary: FlashSummary) => (summary.peakAtMs !== undefined ? `, ${seconds(summary.peakAtMs)} in` : "");

/** More than three in a second over more than a quarter of a field. */
const over = (perSecond: number, area: number) => perSecond > MAX_FLASHES_PER_SECOND && area > MAX_FLASH_AREA;

/** True when this kind of flash breaches the threshold: more than three in a second, together, over more than a quarter of a field. */
export function breaches(summary: FlashSummary): boolean {
  return over(summary.together.perSecond, summary.together.area);
}

/** True when the parts of the view flash that often over that much of a field, but not together: motion, or a flash among it. */
export function breachesApart(summary: FlashSummary): boolean {
  return !breaches(summary) && over(summary.worstPerSecond, summary.area);
}

/**
 * What was recorded, in the probe's own lengths, not the measured window or frame count: those
 * depend on how busy the machine was, and two runs of one page must give the same text (decision
 * 241-flash-reason-text). A still view stops STILL_MS after its first frame, anything else records
 * for MAX_MS, `unclear` included. The measured window and frames stay on the probe.
 */
function recordedFor(probe: FlashesProbe): string {
  if (probe.frames === 0) return `no frame of the view came in ${wholeSeconds(FLASH_RECORD_MAX_MS)} of recording`;
  // A recording that stopped `unclear` (decision #222) wasn't still: it ran to the limit.
  if (probe.stopped === "static") return `nothing on screen changed in the ${seconds(FLASH_RECORD_STILL_MS)} after the first frame of recording the view`;
  return `recorded the view for ${wholeSeconds(FLASH_RECORD_MAX_MS)}`;
}

/** rule.flash.three-flashes v1 (2.3.1). */
export const threeFlashes: Check = {
  ruleId: "rule.flash.three-flashes",
  ruleVersion: 1,
  emits: ["confirmed_failure", "inconclusive", "pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const probe of probesOf(observation, "flashes")) {
        const base = { observation, evidence: probe.evidence, strength: "browser_interaction" as const };
        const together = KINDS.filter((kind) => breaches(probe[kind]));
        if (together.length > 0) {
          const said = together.map((kind) => `${flashes(probe[kind].together.perSecond, kind)} in one second, together over ${percent(probe[kind].together.area)} of a 341 by 256 px field${at(probe[kind])}`);
          out.push(result(this, rule, { ...base, verdict: "confirmed_failure", observed: `${recordedFor(probe)}: ${said.join("; ")}` }));
          continue;
        }
        const apart = KINDS.filter((kind) => breachesApart(probe[kind]));
        if (apart.length > 0) {
          const said = apart.map((kind) => `parts of the view had up to ${flashes(probe[kind].worstPerSecond, kind)} in one second, over ${percent(probe[kind].area)} of a 341 by 256 px field${at(probe[kind])}, but not together`);
          const reason = "the screen's brightness over that area didn't flash with them, which is what moving content such as scrolling text or a pan does; whether a flash hides in it needs a person to watch the page";
          out.push(result(this, rule, { ...base, verdict: "inconclusive", observed: `${recordedFor(probe)}: ${said.join("; ")}; ${reason}` }));
          continue;
        }
        // Frames too late or too far apart to count (decision #222): the counts
        // may be below the page's, so they pass nothing.
        if (probe.stopped === "unclear") {
          const reason = "the browser sent its frames too late or too far apart to tell whether any one second had more than three flashes, so the counts may be below the page's; a person needs to watch the page, or it can be recorded again on a less busy machine";
          out.push(result(this, rule, { ...base, verdict: "inconclusive", observed: `${recordedFor(probe)}: counted at most ${probe.general.worstPerSecond} general and ${probe.red.worstPerSecond} red flashes in any one second, but ${reason}` }));
          continue;
        }
        // Under the threshold, for the recorded window only. A count over three is said with its
        // area, since the area is why it passes.
        const { general, red } = probe;
        const small = KINDS.filter((kind) => probe[kind].worstPerSecond > MAX_FLASHES_PER_SECOND).map((kind) => `${kind} flashes covered at most ${percent(probe[kind].area)} of a 341 by 256 px field`);
        const counts = `at most ${general.worstPerSecond} general and ${red.worstPerSecond} red flashes in any one second`;
        out.push(result(this, rule, { ...base, verdict: "pass", observed: `${recordedFor(probe)}: ${[counts, ...small].join("; ")}` }));
      }
    }
    return out;
  },
};

export const FLASH_CHECKS: Check[] = [threeFlashes];
