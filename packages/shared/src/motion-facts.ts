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

/**
 * An animation on the document's timeline that was running at the start of the watch and was infinite
 * or due to end more than 5 s later. Scroll-driven animations aren't read: they move only when the user scrolls.
 */
export interface MotionAnimation extends MotionSection {
  /** Its target's node in the tree, or the nearest ancestor's; absent when none is in the tree. */
  key?: string;
  type: MotionAnimationType;
  /** The CSS animation's name, the transition's property or the Web Animation's id, scrubbed and cut; "" when it has none. */
  name: string;
  /** Set when it animates a pseudo-element of its target: `::before`, `::after`, `::marker`... */
  pseudoElement?: string;
  /** The properties its keyframes animate, at most 10, scrubbed (a custom property's name is the page's). */
  properties: string[];
  /** It repeats forever. */
  infinite: boolean;
  /** Milliseconds of it left at the start of the watch at its playback rate; null when infinite. */
  remainingMs: number | null;
  /** Its target has a box with an area, inside the page's scrollable area, and isn't `visibility: hidden`, at the end of the watch. */
  visible: boolean;
  /** At the end of the watch it was still running and its time had moved on. */
  stillRunning: boolean;
}

/** A `<marquee>` element. Its motion lives in the browser's own shadow tree, which `document.getAnimations()` doesn't list, so it is measured from where its text is drawn. */
export interface MotionMarquee extends MotionSection {
  /** Its node in the tree (role marquee), or the nearest ancestor's; absent when none is in the tree. */
  key?: string;
  /** It has a box with an area and isn't `visibility: hidden`, at the end of the watch. */
  visible: boolean;
  /** Its text was drawn somewhere else at the end of the watch than 1 s before. */
  moving: boolean;
  /** Its text moved between some two reads of the watch. */
  moved: boolean;
}

/**
 * A node of the tree whose text changed by itself during the watch: the nearest node around the
 * changed text that is in both reads of the tree, so it keeps its key while its text changes.
 */
export interface MotionRegion extends MotionSection {
  key: string;
  role: string;
  /** Its accessible name, scrubbed and cut. */
  name: string;
  /** In how many of the watch's read intervals (every 0.5 s) its text changed. Once may be a page that finished loading; more is content that updates. */
  changes: number;
  /** When its text changed last, in ms from the start of the watch. */
  lastChangeAtMs: number;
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
