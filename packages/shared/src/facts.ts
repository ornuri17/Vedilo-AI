// View facts (decision #93): what one read-only look at the page's DOM tells that the accessibility
// snapshot doesn't hold. Read in the top document only, by capture's facts.ts. Never a media
// source, a URL's query or a credential; the title and link texts are scrubbed. Decisions #94, #95 and
// #172 add the groups for colours, controls, media alternatives and refresh. Decision #190 adds the
// wave 2 groups, each typed in a file of its own and absent until its card builds its reader.

import type { ImagesFacts } from "./image-facts.ts";
import type { LanguagesFacts } from "./language-facts.ts";
import type { LinkContextFacts } from "./link-context-facts.ts";
import type { LinkCuesFacts } from "./link-cue-facts.ts";
import type { ListenersFacts } from "./listener-facts.ts";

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
  /** Their playback state (1.4.2). What may stand for their content is in `ViewFacts.media` (decision #172). */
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

/**
 * The label a control shows (decision #95), read from the accessible-name sources Chromium returns,
 * superseded ones too: the control's own contents, or the `label` elements tied to it.
 */
export interface VisibleLabelFacts {
  /** contents: the control's own text (an input button's value); label: its `label` elements. */
  from: "contents" | "label";
  /**
   * The part of it that is shown: its visible text nodes in document order (an input button: its
   * value), whitespace collapsed, scrubbed and cut to 200 characters.
   */
  text: string;
  /** The shown text was longer than 200 characters and is cut. */
  cut: boolean;
  /** Part of its text no one can see: no box, clipped to 1 px, invisible, transparent or off the page. */
  hidden: boolean;
  /** Part of its shown text is cut off, by an ancestor that clips its overflow or by an ellipsis. */
  clipped: boolean;
  /** It holds an image with a text alternative (an `img` with alt, an SVG with a title, an image input): maybe an image of text. */
  image: boolean;
  /** A ::before or ::after in it adds text with a letter or digit, which isn't a text node. */
  generated: boolean;
  /**
   * Part of it is a word an icon font draws as a picture (`more_vert`), which is left out of `text`
   * (decision #294). Absent in facts read before it, and when there is none.
   */
  icon?: boolean;
  /**
   * With `icon`: the text with the icons' words in place, as if the probe had misread them (scrubbed,
   * cut to whole words at the same limit). A failure is confirmed only when the name holds neither text.
   */
  textWithIcons?: string;
}

/** One interactive node of the tree, and what 2.5.3 and 2.5.8 ask about it (decision #95). */
export interface ControlFacts {
  key: string;
  role: string;
  /** Absent when neither its contents nor a `label` element give it a label. */
  label?: VisibleLabelFacts;
  /**
   * A pointer can reach it: a box over 1 px each way, visible, not inert, not clipped away by an
   * ancestor, on the page and without `pointer-events: none`.
   */
  shown: boolean;
  /** It is laid out inline (`display: inline`) in a block that also holds text with a letter or digit outside any control: in a sentence. */
  inline: boolean;
  /**
   * browser: a native form control (an input, a select, a textarea, or a button with only text in
   * it) whose width, height and padding no author rule sets, so the browser sets its size;
   * author: anything else.
   */
  sizedBy: "browser" | "author";
  /** A ::before or ::after on it that is positioned absolutely or fixed, which can take clicks outside its box. */
  pseudoHitArea: boolean;
}

/** The view's interactive nodes (decision #95). */
export interface ControlsFacts {
  /** In tree order, at most 500. */
  controls: ControlFacts[];
  /** How many interactive nodes were past the limit and not read. */
  controlsNotRead: number;
}

/**
 * A text track of an audio or video element (decision #172): its kind, language and whether it has a
 * label. Never its `src`, and never the label's or the cues' text.
 */
export interface MediaTrackFacts {
  /** TextTrack.kind as the browser reads it: a missing kind reads "subtitles", an unknown one "metadata". */
  kind: "subtitles" | "captions" | "descriptions" | "chapters" | "metadata";
  /** Its language (`srclang`) when it has a language tag's shape (letters, digits and hyphens, at most 35); null when absent or not one. */
  srclang: string | null;
  /** It has a label that isn't blank. */
  labelled: boolean;
  /** A `<track>` element with no `src`, which gives no text. A track a script added (addTextTrack) is never empty by this reading. */
  empty: boolean;
}

/** A link or button near a media element, or the target of its ARIA reference: its node in the tree, absent when it isn't in the tree. */
export interface MediaNeighbourFacts {
  key?: string;
}

/**
 * One audio or video element and what may stand for its content (1.2.1 to 1.2.5, decision #172):
 * its tracks, its sound, and the links, buttons and ARIA references near it that may lead to a
 * transcript, captions or a described version. Never a source, a URL or the page's text.
 */
export interface MediaElementFacts {
  tag: "audio" | "video";
  /** Its place among the page's audio and video elements in document order, from 0: the same element as `page.media[index]`. */
  index: number;
  /** Its node in the tree; absent when it isn't in the tree (an audio element without controls). */
  key?: string;
  /** The browser's own controls (the `controls` attribute). */
  controls: boolean;
  autoplay: boolean;
  /** Muted when the facts were read. */
  muted: boolean;
  loop: boolean;
  /** It, or an ancestor, is `aria-hidden="true"`, or its role is none or presentation: the author hides it from assistive technology. */
  hidden: boolean;
  /** It has nothing to play: no source was chosen or found (networkState empty or no source) and no stream is attached. */
  noSource: boolean;
  /** Its source is a MediaStream (a camera, a canvas or a peer connection). */
  stream: boolean;
  /** Live: its duration is infinite, or its source is a MediaStream. */
  live: boolean;
  /**
   * It has an audio track. unknown when the browser can't tell: Chromium lists a file's tracks only with
   * the AudioVideoTracks feature (a launch flag, which `audit(page)` can't set) and once metadata has
   * loaded. A stream's tracks are always listed, and decoded audio bytes show sound without the flag.
   */
  hasAudio: boolean | "unknown";
  /** It has a picture: a video's width once metadata has loaded, or a stream's video tracks. Always false for audio. */
  hasVideo: boolean | "unknown";
  /** Its text tracks (the `<track>` elements and the ones a script added), at most 20. */
  tracks: MediaTrackFacts[];
  /**
   * The container that counts as its section: the nearest sectioning element or landmark around it
   * (`figure`, `section`, `article`, `aside`, `nav`, `main`, `header`, `footer`, `details`, `dialog`,
   * named by its tag, or an element with a landmark role, named `role=<role>` such as `role=region`),
   * or `body` when there is none. A page-chosen tag name is never kept.
   */
  section: string;
  /** The links and buttons in its section (not inside the media element), in document order, at most 10. One not in the tree has no key. */
  nearby: MediaNeighbourFacts[];
  /** How many links and buttons in its section were past the limit and not read. */
  nearbyNotRead: number;
  /** The elements its `aria-describedby` points to that exist, at most 10. A hidden target still describes it, so it is kept, with no key. */
  describedBy: MediaNeighbourFacts[];
  /** The elements its `aria-details` points to that exist, at most 10. */
  details: MediaNeighbourFacts[];
}

/** The page's audio and video elements and what may stand for their content (decision #172). */
export interface MediaAlternativesFacts {
  /** In document order (top document only), at most 20. */
  elements: MediaElementFacts[];
  /** How many audio and video elements were past the limit and not read. */
  elementsNotRead: number;
}

/** The `meta http-equiv="refresh"` the browser acts on (decision #172). No URL is kept. */
export interface MetaRefreshFacts {
  /** Seconds before it refreshes: the whole number its content starts with. */
  delaySeconds: number;
  /** redirect: to another page; reload: no URL, or the page's own URL (its fragment aside). */
  kind: "redirect" | "reload";
  /** The page it goes to has the page's origin. Always true for a reload. */
  sameOrigin: boolean;
}

/** Refresh declared in the page (decision #172), which 2.2.1's failures F40 and F41 are about. */
export interface RefreshFacts {
  /**
   * The `meta http-equiv="refresh"` the browser acts on: of those whose content it can parse, the one
   * with the shortest delay, and on a tie the last in document order. Absent when none parses.
   */
  meta?: MetaRefreshFacts;
  /** How many other `meta http-equiv="refresh"` elements the page has, which the browser ignores: unparseable, or not the one it acts on. */
  ignored: number;
}

/** Facts about the view. */
export interface ViewFacts {
  page: PageFacts;
  /** The colours of text and controls (decision #94). Absent in facts read before it. */
  colors?: ColorFacts;
  /** The interactive nodes' labels and sizing (decision #95). Absent in facts read before it. */
  controls?: ControlsFacts;
  /** The audio and video elements and what may stand for their content (decision #172). Absent in facts read before it. */
  media?: MediaAlternativesFacts;
  /** The page's meta refresh (decision #172). Absent in facts read before it. */
  refresh?: RefreshFacts;
  /** The images (1.1.1, 1.4.5; decision #190, card 1). Absent until its reader is built, and in facts read before it. */
  images?: ImagesFacts;
  /** The language attributes below <html> (3.1.2; decision #190, card 4). Absent until its reader is built. */
  languages?: LanguagesFacts;
  /** The links' targets and context (2.4.4; decision #190, card 2). Absent until its reader is built. */
  linkContext?: LinkContextFacts;
  /** The cues of links inside a sentence (1.4.1; decision #190, card 3). Absent until its reader is built. */
  linkCues?: LinkCuesFacts;
  /** The gesture, drag and device-motion listeners (2.5.1, 2.5.4, 2.5.7; decision #190, card 8). Absent until its reader is built. */
  listeners?: ListenersFacts;
}
