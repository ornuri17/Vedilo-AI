// The 2.5.4 Motion Actuation check over the listener facts and the device-motion probe (decision
// #198, wave 2 card 8), and the candidates for 2.5.1 Pointer Gestures and 2.5.7 Dragging Movements.
// Exported but not in CHECKS: judge() throws for a check whose rule isn't loaded, and the rule file
// lands with its rule card.
//
// Code can see whether the page listens for device motion and whether an emulated shake and tilt
// changes it. It can't see whether the same function has a control, or whether responding to motion
// can be turned off, so the check never fails. Per page:
// - neither the window nor any of its frames' windows has a device motion or orientation listener,
//   and every frame's window was read: pass;
// - the window has none, but a frame's window does, or one couldn't be read: inconclusive (the
//   motion is sent only when the top window listens);
// - the emulated motion changed the page: inconclusive, for a person to check for another way to do
//   it and a way to turn it off;
// - the page listens but the motion changed nothing the tree shows, didn't reach it, or wasn't sent
//   (no probe, or a fresh load that failed): inconclusive.
// The candidates give no verdict: whether a one-pointer way, or a way without dragging, exists is
// for a person or the model.

import type { FrameMotionListeners, GestureEventType, ListenerNode, ListenersFacts, MotionEventType, MotionListenerCounts, ProbeResult } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { factsPagesOf, result } from "./util.ts";

type DeviceMotionProbe = Extract<ProbeResult, { kind: "device-motion" }>;

const ASK_A_PERSON = "a person checks that the same function can be done with a control, and that responding to the motion can be turned off";

/** "1 devicemotion and 2 deviceorientation listeners". */
function listenerWords(counts: MotionListenerCounts): string {
  const parts = (Object.entries(counts) as [MotionEventType, number][]).filter(([, count]) => count > 0).map(([type, count]) => `${count} ${type}`);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]!;
  return `${joined} listener${total === 1 ? "" : "s"}`;
}

const listening = (counts: MotionListenerCounts) => Object.values(counts).some((count) => count > 0);

function changeWords(probe: DeviceMotionProbe): string {
  const changes = probe.changes!;
  const parts = [
    ...(changes.navigated ? ["the page navigated"] : []),
    ...(changes.added > 0 ? [`${changes.added} node(s) appeared`] : []),
    ...(changes.removed > 0 ? [`${changes.removed} node(s) went away`] : []),
    ...(changes.changed > 0 ? [`${changes.changed} node(s) changed`] : []),
    ...(changes.liveRegions > 0 ? [`${changes.liveRegions} live region(s) spoke`] : []),
    ...(changes.focusMoved ? ["focus moved"] : []),
  ];
  return parts.join(", ");
}

const NO_LISTENER = "the window has no devicemotion, deviceorientation or deviceorientationabsolute listener";

/** A window with no motion listener: pass only when every frame's window was read and none listens. */
function withoutTopListener(frames: FrameMotionListeners): { verdict: "pass" | "inconclusive"; observed: string } {
  const untested = [
    ...(listening(frames.motion) ? [`the windows of its frames have ${listenerWords(frames.motion)}, and no motion was sent to them`] : []),
    ...(frames.read < frames.frames ? [`${frames.frames - frames.read} of its ${frames.frames} frame(s) couldn't be read, so whether their windows listen isn't known`] : []),
  ];
  if (untested.length > 0) return { verdict: "inconclusive", observed: `${NO_LISTENER}, but ${untested.join("; ")}` };
  return { verdict: "pass", observed: frames.frames > 0 ? `${NO_LISTENER}, nor do the windows of its ${frames.frames} frame(s)` : NO_LISTENER };
}

/** What the probe found, as a verdict and its observed text. */
function fromProbe(probe: DeviceMotionProbe): { verdict: "pass" | "inconclusive"; observed: string } {
  const heard = listening(probe.listeners) ? `the window has ${listenerWords(probe.listeners)}` : "";
  switch (probe.outcome) {
    case "no-listener":
      return withoutTopListener(probe.frameMotion);
    case "changed":
      return { verdict: "inconclusive", observed: `${heard}, and shaking and tilting the device through the browser's motion sensors changed the page (in a fresh tab at its URL: ${changeWords(probe)}, past what changed by itself while still); ${ASK_A_PERSON}` };
    case "unchanged":
      return { verdict: "inconclusive", observed: `${heard}, but shaking and tilting the device through the browser's motion sensors changed nothing the tree shows; another motion, or one after some input, may still operate something` };
    case "not-delivered":
      return { verdict: "inconclusive", observed: `${heard}, but the page loaded again at its URL started no motion sensor, so the motion couldn't be sent (a listener added after some input isn't there on load)` };
    case "not-loaded":
      return { verdict: "inconclusive", observed: `${heard}, but the page couldn't be loaded again at its URL in a fresh tab, so no motion was sent` };
  }
}

/** What a pass can't see (decision #198). */
const PASS_ASSUMPTIONS = [
  "motion read through the Generic Sensor API (an Accelerometer or Gyroscope object), or user motion seen by a camera, isn't seen",
  "a one-time ({ once: true }) motion listener that the browser's first, empty motion event used up before the read isn't seen, nor a listener the page adds only once a reading comes",
];

/** rule.input.motion-actuation v1 (2.5.4): a page that responds to device motion is left to a person; one that doesn't listen passes. */
export const motionActuation: Check = {
  ruleId: "rule.input.motion-actuation",
  ruleVersion: 1,
  emits: ["pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    const probed = new Set<string>();
    for (const observation of observations) {
      const url = observation.browser.after.url;
      const probe = probesOf(observation, "device-motion")[0];
      if (!probe || probed.has(url)) continue;
      probed.add(url);
      const { verdict, observed } = fromProbe(probe);
      const assumptions = verdict === "pass" ? PASS_ASSUMPTIONS : [];
      out.push(result(this, rule, { observation, strength: "browser_interaction", verdict, observed, assumptions, evidence: probe.evidence }));
    }
    // A page with view facts and no probe: the facts say whether it listens.
    for (const { observation, facts } of factsPagesOf(observations, "listeners")) {
      if (probed.has(observation.browser.after.url)) continue;
      if (listening(facts.motion)) {
        out.push(result(this, rule, { observation, strength: "dom", verdict: "inconclusive", observed: `the window has ${listenerWords(facts.motion)}, and no device-motion probe ran on this page to see what motion does` }));
      } else {
        const { verdict, observed } = withoutTopListener(facts.frameMotion);
        out.push(result(this, rule, { observation, strength: "dom", verdict, observed, assumptions: verdict === "pass" ? PASS_ASSUMPTIONS : [] }));
      }
    }
    return out;
  },
};

export const GESTURE_CHECKS: Check[] = [motionActuation];

/** A node with listeners that a person or the model should look at for 2.5.1 or 2.5.7. A candidate is not a verdict. */
export interface ListenerCandidate<R extends string> {
  /** Its place in `ListenersFacts.nodes`; absent for the window. */
  index?: number;
  target: "window" | ListenerNode["target"];
  key?: string;
  near?: string;
  role?: string;
  reasons: R[];
}

/**
 * Why a node may take a multipoint or path gesture (2.5.1):
 * - touch: touch listeners, whose handlers can read several fingers;
 * - gesture-events: Safari's gesturestart, gesturechange or gestureend (pinch and rotate);
 * - path: a move listener with a down listener beside it (touchstart and touchmove, or pointerdown
 *   and pointermove), as a swipe or a drawn path needs.
 */
export type GestureReason = "touch" | "gesture-events" | "path";

/**
 * Why a node may be dragged (2.5.7):
 * - draggable: `draggable="true"`;
 * - drag-events: drag and drop listeners (dragstart, drag, dragend, dragenter, dragover, dragleave, drop);
 * - pointer-move: pointermove, mousemove or touchmove listeners, which custom drag code uses.
 */
export type DraggingReason = "draggable" | "drag-events" | "pointer-move";

export const MAX_LISTENER_CANDIDATES = 20;

const has = (types: readonly GestureEventType[], ...wanted: GestureEventType[]) => wanted.some((type) => types.includes(type));

function gestureReasons(types: readonly GestureEventType[]): GestureReason[] {
  return [
    ...(has(types, "touchstart", "touchmove", "touchend", "touchcancel") ? (["touch"] as const) : []),
    ...(has(types, "gesturestart", "gesturechange", "gestureend") ? (["gesture-events"] as const) : []),
    ...((has(types, "touchmove") && has(types, "touchstart")) || (has(types, "pointermove") && has(types, "pointerdown")) ? (["path"] as const) : []),
  ];
}

function draggingReasons(types: readonly GestureEventType[], draggable: boolean): DraggingReason[] {
  return [
    ...(draggable ? (["draggable"] as const) : []),
    ...(has(types, "dragstart", "drag", "dragend", "dragenter", "dragover", "dragleave", "drop") ? (["drag-events"] as const) : []),
    ...(has(types, "pointermove", "mousemove", "touchmove") ? (["pointer-move"] as const) : []),
  ];
}

/**
 * The candidates of one kind: the window, then each node, with the reasons `reasonsOf` gives. An
 * element comes before the document, body and window, which hold the listeners of a whole app that
 * delegates them; then more reasons first, then tree order. Cut to `max`.
 */
function candidates<R extends string>(facts: ListenersFacts, reasonsOf: (types: readonly GestureEventType[], draggable: boolean) => R[], max: number): ListenerCandidate<R>[] {
  const out: ListenerCandidate<R>[] = [];
  const windowReasons = reasonsOf(facts.windowTypes, false);
  if (windowReasons.length > 0) out.push({ target: "window", reasons: windowReasons });
  facts.nodes.forEach((node, index) => {
    const reasons = reasonsOf(node.types, node.draggable);
    if (reasons.length === 0) return;
    out.push({ index, target: node.target, ...(node.key ? { key: node.key } : {}), ...(node.near ? { near: node.near } : {}), ...(node.role ? { role: node.role } : {}), reasons });
  });
  const rank = (candidate: ListenerCandidate<R>) => (candidate.target === "element" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || b.reasons.length - a.reasons.length || (a.index ?? -1) - (b.index ?? -1)).slice(0, max);
}

/** The nodes that may take a multipoint or path gesture, for 2.5.1. Gives no verdict. */
export function gestureCandidates(facts: ListenersFacts, max = MAX_LISTENER_CANDIDATES): ListenerCandidate<GestureReason>[] {
  return candidates(facts, (types) => gestureReasons(types), max);
}

/** The nodes that may be dragged, for 2.5.7. Gives no verdict. */
export function draggingCandidates(facts: ListenersFacts, max = MAX_LISTENER_CANDIDATES): ListenerCandidate<DraggingReason>[] {
  return candidates(facts, draggingReasons, max);
}
