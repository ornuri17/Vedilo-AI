// View facts (decision 0060): what one read-only look at the page's DOM tells that the accessibility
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

/** Facts about the view; later cards add groups (colours, controls). */
export interface ViewFacts {
  page: PageFacts;
}
