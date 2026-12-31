// Gesture, drag and device-motion listeners, for 2.5.4 and the 2.5.1 and 2.5.7 candidates, and the
// device-motion probe's result (decision #190, wave 2 card 8; decision #198). The reader is in
// capture/src/listeners.ts, the probe in capture/src/device-motion.ts.

import type { TreeDiff } from "./observation.ts";
import type { EvidenceRef } from "./types.ts";

/**
 * The listener types the reader reads on nodes, in this order. Touch, pointer (and mousemove, which
 * mouse-only drag code listens for), Safari's gesture events, drag and drop, and wheel.
 */
export const GESTURE_EVENT_TYPES = [
  "touchstart", "touchmove", "touchend", "touchcancel",
  "pointerdown", "pointermove", "pointerup", "pointercancel", "mousemove",
  "gesturestart", "gesturechange", "gestureend",
  "dragstart", "drag", "dragend", "dragenter", "dragover", "dragleave", "drop",
  "wheel",
] as const;
export type GestureEventType = (typeof GESTURE_EVENT_TYPES)[number];

/** The listener types for device motion and orientation, which fire on the window only. */
export const MOTION_EVENT_TYPES = ["devicemotion", "deviceorientation", "deviceorientationabsolute"] as const;
export type MotionEventType = (typeof MOTION_EVENT_TYPES)[number];

/** How many listeners the window has for each device motion and orientation event. */
export type MotionListenerCounts = Record<MotionEventType, number>;

/**
 * The device motion and orientation listeners of the windows of the page's frames, at every depth,
 * same-process and out-of-process (decision #198):
 * - frames: how many frames the page has;
 * - read: how many of their windows were read; the other `frames - read` are unknown;
 * - motion: the read windows' listeners, summed.
 */
export interface FrameMotionListeners {
  frames: number;
  read: number;
  motion: MotionListenerCounts;
}

/**
 * One node that listens for a gesture event or is marked draggable:
 * - target: the document, its body or another element (`element`). The window is in `windowTypes`;
 * - key and role: its node in the tree. Absent for the document, and for an element the tree leaves
 *   out (a plain div), which is still listed so nothing is dropped;
 * - near: for an element the tree leaves out, its first child in the tree, else its nearest ancestor
 *   in the tree, so a person can find it. Absent when it has neither;
 * - types: the gesture events it listens for, in GESTURE_EVENT_TYPES order, each once;
 * - draggable: it has `draggable="true"` (not the default draggability of links and images).
 */
export interface ListenerNode {
  target: "document" | "body" | "element";
  key?: string;
  role?: string;
  near?: string;
  types: GestureEventType[];
  draggable: boolean;
}

/**
 * The listeners of the view that 2.5.1, 2.5.4 and 2.5.7 ask about, in the top document and its open
 * shadow roots (decision #198). Only event types, keys and roles are kept, never a handler's source.
 * - motion: the window's device motion and orientation listeners;
 * - frameMotion: those of the windows of the page's frames;
 * - windowTypes: the gesture events the window listens for;
 * - nodes: the document, the body and the elements, in tree order (an element the tree leaves out
 *   just after its `near` node), at most MAX_LISTENER_NODES (500);
 * - nodesNotRead: how many nodes with listeners (or draggable) were past the limit and not kept,
 *   whatever the page's size;
 * - nodesInFrames: how many of them are in a frame's document, which isn't read.
 */
export interface ListenersFacts {
  motion: MotionListenerCounts;
  frameMotion: FrameMotionListeners;
  windowTypes: GestureEventType[];
  nodes: ListenerNode[];
  nodesNotRead: number;
  nodesInFrames: number;
}

/** The browser's virtual sensors the device-motion probe drives (Chromium feeds the events from them). */
export const MOTION_SENSORS = ["accelerometer", "linear-acceleration", "gyroscope", "relative-orientation", "absolute-orientation"] as const;
export type MotionSensor = (typeof MOTION_SENSORS)[number];

/**
 * What the device-motion probe saw:
 * - no-listener: the window doesn't listen for device motion or orientation, so nothing was emulated;
 * - changed: the emulated motion changed the page (beyond what it changed by itself while still);
 * - unchanged: the page listened, the motion was sent, and the tree showed no change;
 * - not-delivered: the fresh page started none of the sensors, so no reading reached it;
 * - not-loaded: the fresh page didn't load at the page's URL.
 */
export type DeviceMotionOutcome = "no-listener" | "changed" | "unchanged" | "not-delivered" | "not-loaded";

/** The device-motion probe's changes from the motion, past the still control. Counts and keys only. */
export interface DeviceMotionChanges {
  added: number;
  removed: number;
  changed: number;
  liveRegions: number;
  focusMoved: boolean;
  /** The fresh page's URL changed (no URL is kept). */
  navigated: boolean;
}

/**
 * The device-motion probe (2.5.4, decision #198): the browser's device motion and orientation set
 * through CDP virtual sensors (the browser sends the events, not a page script), in a fresh tab of the
 * run's own browser context loaded at the page's URL, since Chromium connects a page to its sensors
 * only when it starts listening. The page under test is only read.
 * - listeners: the page under test's window listeners for each motion event;
 * - frameMotion: those of its frames' windows. The motion is sent when the top window listens; a
 *   frame that listens is left to a person;
 * - outcome: see DeviceMotionOutcome;
 * - sensorsUsed: the sensors the fresh page started (its listeners asked for readings);
 * - changes and diff: what the motion changed, past what changed by itself in an equal still window
 *   before it (scrubbed). Only on `changed`;
 * The probe throws when a reading isn't cleared afterwards (the browser is asked), and when the
 * sensor permissions aren't put back as they were (read where page script can't change them).
 */
export interface DeviceMotionProbe {
  kind: "device-motion";
  listeners: MotionListenerCounts;
  frameMotion: FrameMotionListeners;
  outcome: DeviceMotionOutcome;
  sensorsUsed: MotionSensor[];
  changes?: DeviceMotionChanges;
  diff?: TreeDiff;
  evidence: EvidenceRef[];
}
