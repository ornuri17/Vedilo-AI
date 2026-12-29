// View facts (decision #93): what one read-only look at the page's DOM tells that the accessibility
// snapshot doesn't hold. Read in the top document only, by capture's facts.ts. Never a media
// source, a URL's query or a credential; the title and link texts are scrubbed.

/** One audio or video element, as the browser reports it. */
export interface MediaFacts {
  tag: "audio" | "video";
  /** The element's attributes and state when the facts were read. */
  autoplay: boolean;
  paused: boolean;
  muted: boolean;
  /** 0 to 1. */
  volume: number;
  loop: boolean;
  /** Seconds; null while unknown (no metadata yet) and for a stream. */
  duration: number | null;
  /** Its duration is infinite: a live stream, which never ends on its own. */
  stream: boolean;
  /** The browser's own controls (the `controls` attribute). */
  controls: boolean;
  currentTime: number;
  ended: boolean;
  /** HTMLMediaElement.readyState: 0 (nothing) to 4 (enough data). */
  readyState: number;
  /**
   * Seconds of its timeline it has played so far, summed from `played` (the ranges it actually
   * played, so a seek or a `#t=` start isn't counted). A loop that went round counts its timeline once.
   */
  played: number;
  /**
   * The same element 3 s later, read only when it was playing with sound at the first read. Whether
   * it kept playing (and with sound) for more than 3 s is read from it.
   */
  later?: { paused: boolean; muted: boolean; volume: number; currentTime: number; ended: boolean; played: number };
}

/** A link whose href points into the same page (`#id`): a skip link candidate. */
export interface SkipLinkFacts {
  /** Its text, scrubbed and cut to 80 characters. */
  text: string;
  /** The fragment without the `#`, scrubbed. */
  fragment: string;
  /** An element with that id (or name) exists in the page. */
  targetExists: boolean;
  /** Its place among the page's links (`a[href]`, in document order), from 0. */
  linkIndex: number;
}

export interface PageFacts {
  /** document.title, whitespace collapsed and scrubbed; "" when there is no title or it is blank. */
  title: string;
  /** A <title> element exists in the document. */
  hasTitleElement: boolean;
  /** The `lang` attribute on <html>, scrubbed and cut to 80 characters; null when absent. */
  lang: string | null;
  /** The `xml:lang` attribute on <html>, scrubbed and cut to 80 characters; null when absent. */
  xmlLang: string | null;
  media: MediaFacts[];
  /** In-page links, in document order, at most 20. */
  skipLinks: SkipLinkFacts[];
  /** How many links (`a[href]`) the page has. */
  linkCount: number;
}

/** A colour in sRGB: channels 0 to 255 (not rounded to whole numbers), alpha 0 to 1. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * Why the colour behind text or a control couldn't be worked out from computed styles (decision #94):
 * - image, gradient: a background image or gradient shows through behind it (or the text is filled with one);
 * - filter: a filter or backdrop filter on it or an ancestor;
 * - blend-mode: a mix-blend-mode other than normal on it or an ancestor;
 * - text-shadow: a text shadow or text stroke, which can raise or lower the contrast;
 * - overlap: an element that isn't its ancestor (or an ancestor's ::before or ::after) paints where it is,
 *   or it sits outside the box of an ancestor whose background is counted;
 * - shadow: an inset box shadow that isn't transparent, on it or an ancestor, paints over that element's background;
 * - scaled: a transform or zoom on it or an ancestor scales it, so its computed font size isn't the size it is shown at;
 * - svg: text in an SVG, whose colour is its fill;
 * - color: a colour the probe couldn't read;
 * - canvas: nothing paints an opaque background and the page's colour scheme is dark, so the canvas colour is unknown.
 */
export const BACKGROUND_UNKNOWN_REASONS = ["image", "gradient", "filter", "blend-mode", "text-shadow", "overlap", "shadow", "scaled", "svg", "color", "canvas"] as const;
export type BackgroundUnknownReason = (typeof BACKGROUND_UNKNOWN_REASONS)[number];

/** One piece of visible text and the colours it is painted in (1.4.3). */
export interface TextColorFacts {
  /**
   * The snapshot node it belongs to: the text's own node, or the nearest element in the tree (a
   * label's text belongs to its control). Absent when no element around it is in the tree.
   */
  key?: string;
  /** text: a text node; placeholder: a field's shown placeholder; value: what a field, select or input button shows. */
  kind: "text" | "placeholder" | "value";
  /** The text, whitespace collapsed, scrubbed and cut to 80 characters. A field's value is never kept: "" then. */
  text: string;
  /** The computed text colour (its fill colour), before any opacity. */
  color: Rgba;
  /** The product of `opacity` over it and its ancestors (and the ::placeholder pseudo-element's). */
  opacity: number;
  fontSizePx: number;
  fontWeight: number;
  /** In or part of a disabled control, or under aria-disabled="true": 1.4.3 exempts it. */
  disabled: boolean;
  /** True when the background could be worked out from the ancestors' backgrounds, alpha composited. */
  backgroundKnown: boolean;
  /** Why it couldn't, when backgroundKnown is false. */
  unknown?: BackgroundUnknownReason[];
  /** The text colour as painted, opaque: composited through the opacity chain over the background. Absent when the background is unknown. */
  painted?: Rgba;
  /** The background behind it as painted, opaque. Absent when it is unknown. */
  background?: Rgba;
}

/** One edge of a control's boundary: a border side or its outline. */
export interface EdgeFacts {
  side: "top" | "right" | "bottom" | "left" | "outline";
  widthPx: number;
  /** The edge as painted, opaque: over the control's own background (an outline: over what is around it), through the opacity chain. */
  painted: Rgba;
}

/** A field or button and what draws its boundary (1.4.11). */
export interface BoundaryFacts {
  key: string;
  kind: "field" | "button";
  role: string;
  disabled: boolean;
  /** Its `appearance` isn't none: the browser draws it (what matters for a native checkbox or radio). */
  nativeAppearance: boolean;
  /** It shows visible text (an input button: its value). */
  hasText: boolean;
  /** Its visible border sides and outline. Absent when the background is unknown. */
  edges: EdgeFacts[];
  /** Its own background as painted, opaque. Absent when the background is unknown. */
  fill?: Rgba;
  /** The background around it as painted, opaque. Absent when it is unknown. */
  adjacent?: Rgba;
  backgroundKnown: boolean;
  unknown?: BackgroundUnknownReason[];
  /** It has a box shadow, which may draw its boundary. */
  shadow: boolean;
}

/** The colours of the view's text and controls (decision #94). */
export interface ColorFacts {
  /** Visible text, in document order, at most 1,500. */
  texts: TextColorFacts[];
  /** How many visible texts were past the limit and not read. */
  textsNotRead: number;
  /** Text nodes no one can see (no box, clipped to 1 px, transparent, opacity 0 or off the page), which 1.4.3 doesn't cover. Counted, not read. */
  hiddenTexts: number;
  /** Visible fields and buttons in the tree, in tree order, at most 300. */
  boundaries: BoundaryFacts[];
  boundariesNotRead: number;
}

/** Facts about the view; a later card adds a group (controls). */
export interface ViewFacts {
  page: PageFacts;
  /** The colours of text and controls (decision #94). Absent in facts read before it. */
  colors?: ColorFacts;
}
