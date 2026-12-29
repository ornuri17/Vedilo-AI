// The 2.5.8 Target Size (Minimum) check over the control facts (decision #95). It is exported as
// TARGET_CHECKS but is not in CHECKS: judge() throws for a check whose rule isn't loaded, and the rule
// file lands in its own card. It reads the first observation with control facts for each page (its
// URL) in the run, and each target's bounds from that observation's snapshot. A target that fails is
// reported per element; the targets it can't settle give the page ONE inconclusive, and the targets
// that meet the criterion one pass.

import type { A11yNode, A11ySnapshot, Bounds, ControlFacts, ControlsFacts, Observation } from "@ally-ai/shared";
import type { Check, CheckResult } from "../types.ts";
import { ancestors, normalize, result } from "./util.ts";

/** 2.5.8: a target is at least 24 by 24 CSS pixels, and the spacing exception draws 24 px circles. */
export const TARGET_MIN_PX = 24;
/** Layout works in 1/64 px, so a box laid out at 24 px can read a hair under it. */
const LAYOUT_UNIT = 1 / 64;
/** Only absorbs floating-point error: circles that just touch don't intersect. */
const EPSILON = 1e-9;

/** The first observation with control facts for each page of the run, in run order. */
export function controlPagesOf(observations: Observation[]): { observation: Observation; controls: ControlsFacts }[] {
  const seen = new Set<string>();
  const out: { observation: Observation; controls: ControlsFacts }[] = [];
  for (const observation of observations) {
    const controls = observation.browser.facts?.controls;
    const url = observation.browser.after.url;
    if (!controls || seen.has(url)) continue;
    seen.add(url);
    out.push({ observation, controls });
  }
  return out;
}

/** Under 24 px wide or high. */
export const undersized = (bounds: Bounds) => bounds.width < TARGET_MIN_PX - LAYOUT_UNIT || bounds.height < TARGET_MIN_PX - LAYOUT_UNIT;

const centre = (bounds: Bounds) => ({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });

/** Whether a circle of `radius` around `point` intersects the rectangle `bounds` (touching isn't intersecting). */
export function circleIntersectsRect(point: { x: number; y: number }, radius: number, bounds: Bounds): boolean {
  const dx = Math.max(bounds.x - point.x, 0, point.x - (bounds.x + bounds.width));
  const dy = Math.max(bounds.y - point.y, 0, point.y - (bounds.y + bounds.height));
  return Math.hypot(dx, dy) < radius - EPSILON;
}

/**
 * The spacing exception of 2.5.8, as geometry: a 24 px circle centred on the bounding box of the
 * undersized target at `index` must not intersect another target, nor the circle of another
 * undersized target. Returns the indexes of the targets it intersects. `skip(other)` leaves a target
 * out (a target nested in it, or the one it is nested in).
 */
export function spacingConflicts(targets: Bounds[], index: number, skip: (other: number) => boolean = () => false): number[] {
  const own = targets[index]!;
  const point = centre(own);
  const radius = TARGET_MIN_PX / 2;
  const out: number[] = [];
  targets.forEach((other, at) => {
    if (at === index || skip(at)) return;
    const theirs = centre(other);
    const circles = undersized(other) && Math.hypot(point.x - theirs.x, point.y - theirs.y) < TARGET_MIN_PX - EPSILON;
    if (circles || circleIntersectsRect(point, radius, other)) out.push(at);
  });
  return out;
}

const px = (value: number) => `${Math.round(value * 100) / 100}`;
const size = (bounds: Bounds) => `${px(bounds.width)} by ${px(bounds.height)} px`;
const named = (node: A11yNode) => `${node.role} "${node.name || node.text || ""}"`;

interface Target {
  node: A11yNode;
  facts: ControlFacts;
  bounds: Bounds;
}

/** Why an undersized target that fails the spacing test may still meet 2.5.8, or null when nothing says so. */
function unsettled(target: Target, targets: Target[], snapshot: A11ySnapshot): string | null {
  const { node, facts } = target;
  // Essential: an image map's area keeps the image's geography; an application region (a map, a canvas editor) draws its own.
  if (node.dom?.tag === "area" || ancestors(snapshot, node.key).some((each) => each.role === "application")) return "its size may be essential (an image map area or inside an application)";
  // Equivalent: another target with the same role and name that is 24 px may do the same thing.
  const name = normalize(node.name);
  if (name && targets.some((other) => other !== target && other.node.role === node.role && normalize(other.node.name) === name && !undersized(other.bounds))) return "a target of 24 px with the same role and name may be its equivalent";
  if (facts.pseudoHitArea) return "a positioned ::before or ::after may take clicks outside its box";
  if (facts.label?.from === "label" && facts.label.text !== "") return "its label element takes clicks too";
  return null;
}

/**
 * rule.targets.minimum-size v1 (2.5.8): each target is 24 by 24 CSS px, or spaced so a 24 px circle on
 * it meets no other target and no other undersized target's circle. A target in a sentence and one
 * the browser sizes are exempt. One whose size may be essential, that may have an equivalent, or whose
 * hit area may be larger than its box is inconclusive. A failure is at most suspected: an equivalent
 * with another name, or a hit area drawn by other means, isn't seen (decision #95).
 */
export const targetSize: Check = {
  ruleId: "rule.targets.minimum-size",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, controls } of controlPagesOf(observations)) {
      const snapshot = observation.browser.after;
      const targets: Target[] = controls.controls.flatMap((facts) => {
        const node = snapshot.nodes[facts.key];
        // A disabled control takes no pointer action, so it is no target.
        if (!node?.bounds || !facts.shown || node.states.disabled) return [];
        return [{ node, facts, bounds: node.bounds }];
      });
      const boxes = targets.map((target) => target.bounds);
      const nested = (one: Target, two: Target) => ancestors(snapshot, one.node.key).includes(two.node) || ancestors(snapshot, two.node.key).includes(one.node);
      let met = 0;
      let exempt = 0;
      const open: { target: Target; why: string }[] = [];
      targets.forEach((target, index) => {
        if (!undersized(target.bounds)) {
          met++;
          return;
        }
        // A native select's options are drawn by the browser, like the select.
        if (target.facts.inline || target.facts.sizedBy === "browser" || target.node.dom?.tag === "option") {
          exempt++;
          return;
        }
        const conflicts = spacingConflicts(boxes, index, (other) => nested(target, targets[other]!));
        if (conflicts.length === 0) {
          met++;
          return;
        }
        const why = unsettled(target, targets, snapshot);
        if (why) {
          open.push({ target, why });
          return;
        }
        const nearest = targets[conflicts[0]!]!.node;
        out.push(result(this, rule, {
          observation,
          strength: "dom",
          verdict: "suspected_failure",
          observed: `${named(target.node)} is ${size(target.bounds)}, under 24 by 24, and a 24 px circle on it meets ${conflicts.length} other target(s), the first ${named(nearest)}`,
          element: { key: target.node.key },
        }));
      });
      const notRead = controls.controlsNotRead;
      if (open.length > 0 || notRead > 0) {
        const parts = [
          ...(open.length > 0 ? [`${open.length} undersized target(s) too close to others may still meet 2.5.8; the first, ${named(open[0]!.target.node)} at ${size(open[0]!.target.bounds)}: ${open[0]!.why}`] : []),
          ...(notRead > 0 ? [`${notRead} control(s) past the probe's limit weren't read`] : []),
        ];
        out.push(result(this, rule, { observation, strength: "dom", verdict: "inconclusive", observed: parts.join("; ") }));
      }
      if (met > 0) out.push(result(this, rule, { observation, strength: "dom", verdict: "pass", observed: `${met} target(s) are 24 by 24 px or spaced so a 24 px circle meets no other${exempt > 0 ? `; ${exempt} in a sentence or sized by the browser are exempt` : ""}` }));
    }
    return out;
  },
};

export const TARGET_CHECKS: Check[] = [targetSize];
