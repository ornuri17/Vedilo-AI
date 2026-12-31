// The `lang` and `xml:lang` attributes below <html>, for 3.1.2 Language of Parts (decisions #190 and
// #194, wave 2 card 4). Read in the top document and its open shadow roots by capture's languages.ts.
// Each value is scrubbed and cut; no other page text is kept, only the length of the element's text.

import type { CutText } from "./link-context-facts.ts";

/** One element below <html> with a `lang` or an `xml:lang` attribute. */
export interface LanguageAttributeFacts {
  /**
   * A tree key: the element's own, or the nearest ancestor's when the element isn't in the tree (a
   * `span` or `div` usually isn't). Absent when neither is.
   */
  key?: string;
  /** `key` is an ancestor's, not the element's own. */
  keyIsAncestor: boolean;
  /** Its local name: `span`, `p`, `text` (in an svg). */
  tag: string;
  /** Its `lang` in no namespace, scrubbed and cut; `text` is "" for `lang=""`. Null when it has none. */
  lang: CutText | null;
  /** Its `xml:lang`, scrubbed and cut. Null when it has none. */
  xmlLang: CutText | null;
  /**
   * `xml:lang` is in the XML namespace (an svg or math element, or an XHTML page), so it sets the
   * element's language and comes before `lang`. On an HTML element of an HTML document it is an
   * attribute in no namespace, which sets nothing.
   */
  xmlLangCounts: boolean;
  /** Characters of its text, whitespace collapsed (the text of elements inside it included). */
  textLength: number;
  /**
   * Hidden from users: `aria-hidden="true"` on it or an ancestor, or not rendered (in <head>,
   * `display: none`, `visibility: hidden`) and without a key of its own. An element with its own key
   * is in the tree, so a screen reader reaches it (the options of a collapsed <select>). A page's
   * <title> is never hidden, nor an image map's `area` whose image is rendered.
   */
  hidden: boolean;
}

/** The language attributes below <html>, in document order. */
export interface LanguagesFacts {
  languages: LanguageAttributeFacts[];
  /** How many elements with a language attribute were past the limit and not read. */
  languagesNotRead: number;
}
