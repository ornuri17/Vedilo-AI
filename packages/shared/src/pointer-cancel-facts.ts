// The pointer-cancel probe's result, for 2.5.2 Pointer Cancellation (decision #196, wave 2 card 7 of
// #70). The probe in capture/src/pointer-cancel.ts presses the real pointer down on each target and
// captures the page, then moves the pointer off the target, releases it there and captures again.

import type { EvidenceRef } from "./types.ts";
import type { LayoutItem } from "./observation.ts";

/**
 * A change a press made to the page, besides focus and what hovering does:
 * - content: the tree changed (nodes added or removed, a name, value or state changed);
 * - url: the top page's URL changed in place (a fragment, the history API);
 * - new-document: a navigation of the main frame was requested;
 * - new-page: a new page or popup opened;
 * - submitted: a form was submitted.
 */
export type PointerChange = "content" | "url" | "new-document" | "new-page" | "submitted";

/** One target the pointer was pressed on. */
export interface PointerCancelTarget extends LayoutItem {
  /** What pressing the pointer down did, before release, against the page with the pointer resting on the target. Empty when nothing changed. */
  onPress: PointerChange[];
  /**
   * What was still changed once the pointer moved off the target and was released there, against the
   * page before the pointer came onto it. Empty when the page was as it was.
   */
  afterRelease: PointerChange[];
  /**
   * Set when the press changed something that stayed changed after release. The control is the same
   * hover and moves with no press, made at the press's page age on the page put back. Both `onPress`
   * and `afterRelease` then leave out a place the press left in a state the control also shows there
   * with the pointer in the same position: a hover menu on its own delay, or content a timer shows
   * after load. The press was then made again, after the control and so at a later page age, and
   * `repeated` says whether it changed something again, before and after release, that the control
   * doesn't show. False when the reload didn't bring the page back, since no control can be made then.
   */
  repeated?: boolean;
  /** Snapshots of the page right after the first press and after its release, when the press changed something. */
  evidence: EvidenceRef[];
}

/**
 * Why a target wasn't pressed:
 * - consequence: the step's guards tag it as one that would pay or delete (executor consequence.ts);
 * - no-point: no point of it in the viewport is on top, so the pointer can't land on it;
 * - no-rest-point: no point off it where releasing hits nothing interactive;
 * - frame: it is inside a frame, whose nodes the probe can't measure (decision 0051);
 * - gone: it was no longer in the page when its turn came.
 * Fields, selects, list boxes and sliders are never targets, so never skipped: the pointer sets them.
 */
export type PointerCancelSkipReason = "consequence" | "no-point" | "no-rest-point" | "frame" | "gone";

export interface PointerCancelSkip extends LayoutItem {
  reason: PointerCancelSkipReason;
}

/** The pointer-cancel probe (2.5.2): what pressing the pointer down did before release, and whether moving off undid it. */
export interface PointerCancelProbe {
  kind: "pointer-cancel";
  /** The step's target: the target itself when it is one, else the container whose targets were pressed. */
  key: string;
  /** The targets pressed, in document order. */
  targets: PointerCancelTarget[];
  skipped: PointerCancelSkip[];
  /** Targets past the probe's limit, not pressed. */
  notTried: number;
  /**
   * The page changed by itself in the wait before the first press, with no input: how many nodes
   * changed, and whether the context changed too (a URL, a page, a submit, a navigation). Then no
   * change of context counts as a press's. What changes in that wait, and in the same wait after
   * each reload, is left out of every comparison.
   */
  changedAlone: { nodes: number; context: boolean };
  /** Every target's evidence, in target order. */
  evidence: EvidenceRef[];
}
