// The checks for rule.text.resize v1 (1.4.4 Resize Text) and rule.text.spacing v1 (1.4.12 Text
// Spacing), over the text-resize and text-spacing probes (decision #144), in CHECKS since their
// rules landed (issue #188). Every result carries the state it was reached in (zoom-200 or
// text-spacing), so coverage says where it was tested.
//
// - Text cut off in the state and not in the run's layout: suspected. A box or the view's edge
//   hides part of it, but the probe can't tell what a person loses: a line, or only a descender.
// - Texts that overlap in the state and not in the run's layout: suspected, for the same reason.
// - A state the page didn't get into: inconclusive, with why.
// - 200% zoom in a window so narrow that the page is laid out under 320 CSS px wide (a small-320
//   run): inconclusive. WCAG asks no content to work below 320 CSS px (1.4.10), so text cut off
//   there is no 1.4.4 failure; 1.4.4 is tested in a desktop window (issue #188).
// - Nothing found, but text the probe couldn't compare (the page replaced it, or it is past the
//   cap), text shown in the run's layout and not in the state, or no text at all: inconclusive.
//   Nothing is passed that wasn't measured.
// - Otherwise a pass, for that state only.
// No result is stronger than suspected: the probe measures boxes, not what a reader can still read.

import type { Observation, Rule, TextComparison } from "@vedilo/shared";
import { describeState, RUN_STATES } from "@vedilo/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult, ResultVerdict } from "../types.ts";
import { result } from "./util.ts";

/** The narrowest layout WCAG asks content to work at: 320 CSS px (1.4.10), the small-320 state's width. */
export const MIN_LAYOUT_WIDTH = RUN_STATES["small-320"].viewport.width;

/** How many items an observed text names before it says how many more. */
const NAMED = 5;

const quoted = (role: string, name: string) => `${role} "${name}"`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function listed<T>(items: T[], say: (item: T) => string): string {
  const named = items.slice(0, NAMED).map(say).join(", ");
  return items.length > NAMED ? `${named} and ${items.length - NAMED} more` : named;
}

/** `where` says the state in words, `run` the run's own layout. */
function judgeText(check: Check, rule: Rule, observations: Observation[], kind: "text-resize" | "text-spacing", where: string, run: string): CheckResult[] {
  const out: CheckResult[] = [];
  for (const observation of observations) {
    for (const probe of probesOf(observation, kind)) {
      const emit = (verdict: ResultVerdict, observed: string, key?: string) => {
        const element = key !== undefined && observation.browser.after.nodes[key] ? { element: { key } } : {};
        out.push({ ...result(check, rule, { observation, verdict, observed, evidence: probe.evidence, strength: "browser_interaction", ...element }), state: probe.state });
      };
      const layoutWidth = Math.round(probe.state.viewport.width / (probe.state.zoom ?? 1));
      if (layoutWidth < MIN_LAYOUT_WIDTH) {
        emit("inconclusive", `${where} this ${probe.state.viewport.width} px window lays the page out ${layoutWidth} CSS px wide, narrower than the ${MIN_LAYOUT_WIDTH} CSS px WCAG asks content to work at (1.4.10), so what is cut off there isn't measured against the rule; it is tested in a desktop window`);
        continue;
      }
      if (!probe.reached) {
        emit("inconclusive", `the page couldn't be put in ${describeState(probe.state)}: ${probe.problems.join("; ") || "no reason given"}`);
        continue;
      }
      let found = false;
      if (probe.clipped.length > 0) {
        found = true;
        const words = (entry: TextComparison["clipped"][number]) => `${quoted(entry.role, entry.name)} (${Math.round(entry.hiddenShare * 100)}% hidden, by ${entry.by === "box" ? "a box that hides its overflow" : "the view's edge"})`;
        emit("suspected_failure", `${where} ${plural(probe.clipped.length, "text")} ${probe.clipped.length === 1 ? "is" : "are"} cut off that ${probe.clipped.length === 1 ? "is" : "are"} shown whole ${run}: ${listed(probe.clipped, words)}`, probe.clipped[0]!.key);
      }
      if (probe.overlaps.length > 0) {
        found = true;
        const words = (entry: TextComparison["overlaps"][number]) => `${quoted(entry.first.role, entry.first.name)} and ${quoted(entry.second.role, entry.second.name)} (${entry.area} square px)`;
        emit("suspected_failure", `${where} ${plural(probe.overlaps.length, "pair")} of texts overlap that don't ${run}: ${listed(probe.overlaps, words)}`, probe.overlaps[0]!.first.key);
      }
      if (found) continue;
      const untested: string[] = [];
      if (probe.compared === 0) untested.push("the page has no text the probe could measure");
      if (probe.notCompared > 0) untested.push(`${plural(probe.notCompared, "text")} couldn't be compared (the page replaced ${probe.notCompared === 1 ? "it" : "them"} during the probe, or ${probe.notCompared === 1 ? "it is" : "they are"} past the probe's cap)`);
      if (probe.hidden > 0) untested.push(`${plural(probe.hidden, "text")} shown ${run} ${probe.hidden === 1 ? "isn't" : "aren't"} shown ${where}, and the probe can't tell whether ${probe.hidden === 1 ? "it is" : "they are"} still reachable`);
      if (untested.length > 0) {
        emit("inconclusive", `${where} no text the probe compared is cut off or overlaps, but ${untested.join("; ")}`);
        continue;
      }
      const unsteady = probe.unsteady > 0 ? `; ${plural(probe.unsteady, "text")} that changed on ${probe.unsteady === 1 ? "its own wasn't" : "their own weren't"} counted` : "";
      emit("pass", `${where} none of the page's ${plural(probe.compared, "text")} is cut off or overlaps another${unsteady}`);
    }
  }
  return out;
}

/** rule.text.resize v1 (1.4.4). */
export const textResize: Check = {
  ruleId: "rule.text.resize",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive", "pass"],
  run(observations, rule) {
    return judgeText(this, rule, observations, "text-resize", "at 200% zoom", "at 100%");
  },
};

/** rule.text.spacing v1 (1.4.12). */
export const textSpacing: Check = {
  ruleId: "rule.text.spacing",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive", "pass"],
  run(observations, rule) {
    return judgeText(this, rule, observations, "text-spacing", "with the 1.4.12 text spacing", "with the page's own spacing");
  },
};

export const TEXT_CHECKS: Check[] = [textResize, textSpacing];
