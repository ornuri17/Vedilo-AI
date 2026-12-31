// What tells a link inside a sentence apart from the text around it, for 1.4.1 Use of Color (decision
// #190, wave 2 card 3; decision #193). Read by capture/src/link-cues.ts for the links that
// `ControlFacts.inline` marks, at rest and under a forced :hover and :focus. Only colours, flags and
// font numbers are kept: never the link's text, its target or the sentence.

import type { BackgroundUnknownReason, Rgba } from "./facts.ts";

/** A text decoration line. */
export type DecorationLine = "underline" | "overline" | "line-through";

/** What a piece of text shows besides its colour, in one state. */
export interface TextCueStyle {
  /**
   * The decoration lines drawn on its text, sorted: its own and those an ancestor propagates to it
   * (up to an inline-block, a float or a positioned box, which stops them), each with a colour that
   * isn't transparent and a thickness above 0.
   */
  decorations: DecorationLine[];
  /** Its computed font weight, as a number (400 normal, 700 bold). */
  fontWeight: number;
  /** Its computed font style: normal, italic or oblique. */
  fontStyle: string;
}

/** What a link shows besides its colour, in one state. Its boxes are the link and the elements inside it around its text. */
export interface LinkCueStyle extends TextCueStyle {
  /** A bottom border that shows (wider than 0 px, a style that draws, a colour that isn't transparent) on one of its boxes. */
  borderBottom: boolean;
  /** A background colour that isn't transparent, or a background image, on one of its boxes. */
  background: boolean;
  /** A box shadow that isn't transparent on one of its boxes (some sites draw an underline with one). */
  boxShadow: boolean;
  /** An outline that shows on one of its boxes (a focus ring). */
  outline: boolean;
  /**
   * A ::before or ::after on the link that shows: content (an icon, a symbol or text), or an empty
   * one with a background or a border, that isn't 0 wide or high, scaled to nothing, transparent or
   * hidden (so a drawn underline that grows in on hover shows only then).
   */
  generated: boolean;
}

/** One link inside a sentence, and what tells it apart from the text around it. */
export interface LinkCueFacts {
  /** Its key in the view's tree. */
  key: string;
  /** Its first shown text, as it rests. */
  rest: LinkCueStyle;
  /** The same text with :hover forced on the link. */
  hover: LinkCueStyle;
  /** The same text with :focus and :focus-visible forced on the link. */
  focus: LinkCueStyle;
  /** The text around it: the longest shown text of the same block outside any control. */
  around: TextCueStyle;
  /**
   * Whether the colours of both texts as painted could be worked out from computed styles, as decision
   * #94 does for 1.4.3. False when one of them is over an image or gradient, under a filter or blend
   * mode, has a text shadow, has another element painting where it is, or sits on an unknown canvas.
   */
  backgroundKnown: boolean;
  /** Why not, when `backgroundKnown` is false: the reasons of both texts, sorted. */
  unknown?: BackgroundUnknownReason[];
  /** The link's text colour as painted, opaque. Absent when the background is unknown. */
  painted?: Rgba;
  /** The colour of the text around it as painted, opaque. Absent when the background is unknown. */
  aroundPainted?: Rgba;
}

/** The links inside a sentence and their cues. */
export interface LinkCuesFacts {
  /** In tree order, at most 50. A link with no shown text (an image link) isn't one. */
  links: LinkCueFacts[];
  /**
   * How many links that may be inside a sentence weren't read: the links inside a sentence past the
   * 50, and every link past the first 500 of the view, which isn't looked at to tell whether it is.
   */
  linksNotRead: number;
  /**
   * How many links inside a sentence, of those read, couldn't be judged: no shown text around them,
   * no shown text of theirs when hovered or focused, or a node that couldn't be resolved.
   */
  linksNotJudged: number;
}
