// The checks for rule.layout.reflow v1 (1.4.10 Reflow) and rule.layout.orientation v1 (1.3.4
// Orientation), over the reflow and orientation probes (decision #143). They are SCREEN_CHECKS, in
// CHECKS since their rules landed (issue #187). Every result carries the state it was reached in (small-320, or the
// other orientation), so coverage says where it was tested.
//
// Reflow (content that isn't painted, at opacity 0 or scale 0, is none of these):
// - Text past the page's edge at 320, with the page scrolling sideways to it, outside the regions
//   that may scroll in two dimensions: confirmed. It is measured on the page's own boxes.
// - Only controls or preformatted text past the page's edge, or content in a box of its own that
//   scrolls sideways: suspected. A person decides whether that content needs two dimensions (code, a
//   layout that is a diagram).
// - Content past the edge that can't be scrolled to (the root or the body clips it, or it is in a
//   box fixed to the view), and content shown in the run's layout and not shown at 320 (gone from
//   the tree, or parked outside the view): suspected when no new control appeared, inconclusive when
//   one did, because the probe doesn't open it to see what it reveals.
// Orientation, against the same width in the run's orientation too, so only what changes with the
// orientation counts (issue #187):
// - The root, the body or a child of the body holding most of the content turns itself a quarter
//   turn in the other orientation only: confirmed. It shows the run's orientation on a screen in
//   the other one.
// - Content shown in the run's layout and at the same width, and gone in the other orientation:
//   suspected or inconclusive, as for reflow.
// For both, a state the page didn't get into is inconclusive, and nothing found is a pass for that
// state only.

import type { A11yNode, LayoutComparison, LayoutOverflow, Observation, Rule } from "@vedilo/shared";
import { describeState } from "@vedilo/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult, ResultVerdict } from "../types.ts";
import { result } from "./util.ts";


/** A quarter turn, to within this many degrees, is a page turning itself; less than this from straight is not turned. */
const TURN_TOLERANCE = 10;
/** How many items an observed text names before it says how many more. */
const NAMED = 5;

const quoted = (role: string, name: string) => `${role} "${name}"`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function listed<T>(items: T[], say: (item: T) => string): string {
  const named = items.slice(0, NAMED).map(say).join(", ");
  return items.length > NAMED ? `${named} and ${items.length - NAMED} more` : named;
}

function nodeName(node: A11yNode | undefined, key: string): string {
  return node ? quoted(node.role, node.name || node.text || "") : key;
}

/** The view's node for `key`, as the result's element, when the view has it. */
function elementIn(observation: Observation, key: string | undefined): { key: string } | undefined {
  return key !== undefined && observation.browser.after.nodes[key] ? { key } : undefined;
}

type Emit = (verdict: ResultVerdict, observed: string, key?: string) => void;

function emitter(check: Check, rule: Rule, observation: Observation, probe: LayoutComparison, out: CheckResult[]): Emit {
  return (verdict, observed, key) => {
    const element = elementIn(observation, key);
    const made = result(check, rule, { observation, verdict, observed, evidence: probe.evidence, strength: "browser_interaction", ...(element ? { element } : {}) });
    out.push({ ...made, state: probe.state });
  };
}

/**
 * Content the user can't get to in the state: suspected when no new control appeared, inconclusive
 * when one did, since the probe doesn't open it to see what it shows.
 */
function emitUnreached(probe: LayoutComparison, observed: string, count: number, emit: Emit, key: string | undefined): void {
  const them = count === 1 ? "it" : "them";
  if (probe.addedControls.length === 0) {
    emit("suspected_failure", `${observed}; no new control appeared that could show ${them}`, key);
  } else {
    const added = listed(probe.addedControls, (entry) => quoted(entry.role, entry.name));
    emit("inconclusive", `${observed}; ${plural(probe.addedControls.length, "new control")} appeared (${added}), which may show ${them}, and the probe doesn't open ${probe.addedControls.length === 1 ? "it" : "them"}`, key);
  }
}

/**
 * The content the probe saw go, and what it can say about it, or nothing when none went.
 * `alsoShownAt` names the other view that showed it, when the probe compares with one.
 */
function judgeLost(observation: Observation, probe: LayoutComparison, where: string, emit: Emit, alsoShownAt = ""): boolean {
  if (probe.lost.length === 0) return false;
  const view = observation.browser.after;
  const lost = `${plural(probe.lost.length, "piece")} of content shown at ${probe.runLayout.width} by ${probe.runLayout.height} pixels${alsoShownAt} ${probe.lost.length === 1 ? "is" : "are"} gone from the page or out of view ${where}: ${listed(probe.lost, (key) => nodeName(view.nodes[key], key))}`;
  emitUnreached(probe, lost, probe.lost.length, emit, probe.lost[0]);
  return true;
}

function notReached(probe: LayoutComparison, emit: Emit): boolean {
  if (probe.reached) return false;
  emit("inconclusive", `the page couldn't be put in ${describeState(probe.state)}: ${probe.problems.join("; ") || "no reason given"}`);
  return true;
}

const overflowWords = (entry: LayoutOverflow) => `${quoted(entry.role, entry.name)} by ${entry.past} px`;

/** rule.layout.reflow v1 (1.4.10). */
export const reflow: Check = {
  ruleId: "rule.layout.reflow",
  ruleVersion: 1,
  emits: ["confirmed_failure", "suspected_failure", "inconclusive", "pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const probe of probesOf(observation, "reflow")) {
        const emit = emitter(this, rule, observation, probe, out);
        if (notReached(probe, emit)) continue;
        const at = `at ${probe.state.viewport.width} pixels wide`;
        let found = false;
        const page = probe.overflow.filter((entry) => entry.where === "page");
        if (page.length > 0) {
          found = true;
          const text = page.filter((entry) => entry.role === "StaticText" && !entry.preformatted);
          const observed = `${at} the page is ${probe.documentWidth} px wide in a ${probe.viewportWidth} px view and scrolls sideways; content past its edge: ${listed(page, overflowWords)}`;
          if (text.length > 0) emit("confirmed_failure", observed, text[0]!.key);
          else emit("suspected_failure", `${observed}; only controls or preformatted text, which may need two dimensions`, page[0]!.key);
        }
        const clipped = probe.overflow.filter((entry) => entry.where === "clipped");
        if (clipped.length > 0) {
          found = true;
          emitUnreached(probe, `${at} content is past the page's edge, where the page hides what overflows sideways, so it can't be scrolled to: ${listed(clipped, overflowWords)}`, clipped.length, emit, clipped[0]!.key);
        }
        const fixed = probe.overflow.filter((entry) => entry.where === "fixed");
        if (fixed.length > 0) {
          found = true;
          emitUnreached(probe, `${at} content is past the view's edge in a box fixed to the view, so it can't be scrolled to: ${listed(fixed, overflowWords)}`, fixed.length, emit, fixed[0]!.key);
        }
        const region = probe.overflow.filter((entry) => entry.where === "region");
        if (region.length > 0) {
          found = true;
          emit("suspected_failure", `${at} content scrolls sideways in a box of its own that isn't a table, image, map or toolbar: ${listed(region, overflowWords)}`, region[0]!.key);
        }
        if (judgeLost(observation, probe, at, emit)) found = true;
        if (!found) {
          const allowed = probe.allowedOverflow > 0 ? `; ${plural(probe.allowedOverflow, "piece")} of content past an edge ${probe.allowedOverflow === 1 ? "is" : "are"} in a table, image, map or toolbar` : "";
          // Content parked outside the view at 320 (a closed drawer) is no overflow.
          const parked = probe.offscreen > 0 ? `; ${plural(probe.offscreen, "piece")} of content ${probe.offscreen === 1 ? "is" : "are"} parked outside the view, as a closed drawer is, which is no overflow` : "";
          // A page wider than the view with no content past its edge scrolls sideways onto empty space only.
          const wider = probe.documentWidth > probe.viewportWidth + 1 ? `; the page is ${probe.documentWidth} px wide, but none of its text, controls or images is past the edge` : "";
          emit("pass", `${at} nothing is past the page's edge or lost from the page${allowed}${parked}${wider}`);
        }
      }
    }
    return out;
  },
};

/** rule.layout.orientation v1 (1.3.4). */
export const orientation: Check = {
  ruleId: "rule.layout.orientation",
  ruleVersion: 1,
  emits: ["confirmed_failure", "suspected_failure", "inconclusive", "pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const probe of probesOf(observation, "orientation")) {
        const emit = emitter(this, rule, observation, probe, out);
        if (notReached(probe, emit)) continue;
        const portrait = probe.state.viewport.height > probe.state.viewport.width;
        const where = `in ${portrait ? "portrait" : "landscape"} (${probe.state.viewport.width} by ${probe.state.viewport.height} pixels)`;
        let found = false;
        if (Math.abs(probe.rotation.to - 90) <= TURN_TOLERANCE && probe.rotation.from < TURN_TOLERANCE) {
          found = true;
          emit("confirmed_failure", `${where} the page turns itself ${probe.rotation.to} degrees, so it shows ${portrait ? "landscape" : "portrait"} on a ${portrait ? "portrait" : "landscape"} screen; in its own orientation it turns ${probe.rotation.from} degrees`);
        }
        const sameWidth = `${probe.sameWidth.width} by ${probe.sameWidth.height} pixels (the same width in its own orientation)`;
        if (judgeLost(observation, probe, where, emit, ` and at ${sameWidth}`)) found = true;
        if (!found) emit("pass", `${where} the page shows the content it shows at ${probe.runLayout.width} by ${probe.runLayout.height} pixels and at ${sameWidth}, and doesn't turn itself`);
      }
    }
    return out;
  },
};

export const SCREEN_CHECKS: Check[] = [reflow, orientation];

