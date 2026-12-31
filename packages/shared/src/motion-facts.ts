// The motion-watch probe's result, for 2.2.2 Pause, Stop, Hide (decision #195, wave 2 card 5; the type
// was declared by decision #190). capture/src/motion.ts watches the view for 5.5 s with no input and
// keeps what moved or updated by itself the whole time: animations, marquees and text that changed in
// a region. Every text is scrubbed and cut to 80 characters; no source or URL is kept.

import type { EvidenceRef } from "./types.ts";

/**
 * Where a moving thing sits and what could stop it there: its section is the nearest ancestor in the
 * tree (itself included) that is a sectioning element (`figure`, `section`, `article`, `aside`, `nav`,
 * `main`, `header`, `footer`, `details`, `dialog`) or has a landmark, region, article, figure or dialog
 * role, or the page when there is none. Whether a control there pauses the content can't be told.
 */
export interface MotionSection {
  /** Its section's tag (`section`, `figure`...), `role=<role>` for a role, or `body` for the page. A page-chosen tag name is never kept. */
  section: string;
  /** How many shown links, buttons, checkboxes, switches, radios, tabs and menu items are in its section, itself included. */
  controls: number;
}

/** What made an animation: a CSS animation, a CSS transition, or the page's own `element.animate()` or `new Animation()`. */
export type MotionAnimationType = "css-animation" | "css-transition" | "web-animation";

/** Why a moving thing isn't drawn: no box with an area, `visibility`, outside the page's scrollable area, transparent, or clipped away. */
export type MotionHiddenBy = "no-box" | "visibility" | "outside-page" | "opacity" | "clip";

/** Whether a moving thing is drawn at the end of the watch. */
export interface MotionDrawn {
  /**
   * It is drawn: it has a box with an area inside the page's scrollable area, isn't `visibility:
   * hidden`, isn't made transparent (`opacity: 0`) by itself or an ancestor, and isn't fully clipped
   * by an ancestor's `overflow` or by its own or an ancestor's `clip` or `clip-path: inset()`. An
   * opacity that a running animation changes isn't counted as transparent: a 0↔1 blink is drawn.
   */
  visible: boolean;
  /** Why it isn't drawn, when `visible` is false. */
  hiddenBy?: MotionHiddenBy;
  /** Set when a `clip-path` other than `inset()` is on it or an ancestor: whether it is drawn is then unknown. */
  clipUnread?: true;
}

/**
 * An animation on the document's timeline that was running at the start of the watch and was infinite
 * or due to end more than 5 s later. Scroll-driven animations aren't read: they move only when the user scrolls.
 */
export interface MotionAnimation extends MotionSection, MotionDrawn {
  /** Its target's node in the tree, or the nearest ancestor's; absent when none is in the tree. */
  key?: string;
  type: MotionAnimationType;
  /** The CSS animation's name, the transition's property or the Web Animation's id, scrubbed and cut; "" when it has none. */
  name: string;
  /** Set when it animates a pseudo-element of its target: `::before`, `::after`, `::marker`... */
  pseudoElement?: string;
  /** The properties its keyframes animate, at most 10, scrubbed (a custom property's name is the page's). Empty keyframes animate none. */
  properties: string[];
  /** It repeats forever. */
  infinite: boolean;
  /** Milliseconds of it left at the start of the watch at its playback rate; null when infinite. */
  remainingMs: number | null;
  /** At the end of the watch it was still running and its time had moved on. */
  stillRunning: boolean;
}

/** A `<marquee>` element. Its motion lives in the browser's own shadow tree, which `document.getAnimations()` doesn't list, so it is measured from where its text is drawn. */
export interface MotionMarquee extends MotionSection, MotionDrawn {
  /** Its node in the tree (role marquee), or the nearest ancestor's; absent when none is in the tree. */
  key?: string;
  /** Its text was drawn somewhere else at the end of the watch than 1 s before. */
  moving: boolean;
  /** Its text moved between some two reads of the watch. */
  moved: boolean;
}

/**
 * A node of the tree whose text changed by itself during the watch. It is the same DOM node in both
 * reads, its own content (its texts and which nodes are its children) changed, and so did the text of
 * all it holds. A text's key comes from its text, so a region is told by its DOM node, not its key:
 * changing one of several identical texts moves the others' keys but not their nodes.
 */
export interface MotionRegion extends MotionSection {
  /** Its key in the last read in which it changed. */
  key: string;
  role: string;
  /** Its accessible name, scrubbed and cut. */
  name: string;
  /** In how many of the watch's read intervals (every 0.5 s) its text changed. */
  changes: number;
  /** The reads in which its text differed from the read before, counting the first read as 0: each from 1 to `reads - 1`. */
  changedInReads: number[];
  /** When those reads were taken, in ms from the start of the watch. Evidence only: they vary from run to run. */
  changedAtMs: number[];
  /** The texts it showed, in order, at most 3, each scrubbed and cut. */
  texts: string[];
  /** It had a box with an area in the last read where it changed. */
  visible: boolean;
}

/** The motion-watch probe (2.2.2): what moved or updated by itself over 5.5 s, with no input. Top document only. */
export interface MotionWatchProbe {
  kind: "motion-watch";
  /** How long the view was watched, in ms (5.5 s, plus the last read). */
  windowMs: number;
  /** How many times the tree was read, the first included. */
  reads: number;
  /** In document timeline order, at most 50. */
  animations: MotionAnimation[];
  /** Animations that passed the start filter past the cap. */
  animationsNotRead: number;
  /** In document order, at most 10. */
  marquees: MotionMarquee[];
  marqueesNotRead: number;
  /** In the order they first changed, at most 10. */
  regions: MotionRegion[];
  regionsNotRead: number;
  evidence: EvidenceRef[];
}
