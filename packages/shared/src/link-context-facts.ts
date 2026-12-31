// Each link's target and the context around it, for 2.4.4 Link Purpose (In Context) (decisions #190
// and #192, wave 2 card 2). Read in the top document only, by capture's link-context.ts. No URL is
// kept: a target is its class from `linkFacts` and the number of its destination among the view's,
// so two links can be compared. Every text is scrubbed and cut.

import type { LinkTarget } from "./site.ts";

/** What the block holding a link is: a paragraph, a list item, a table cell, or another box laid out as a block. */
export type LinkBlockKind = "paragraph" | "listitem" | "cell" | "other";

/** A text cut to its limit: `cut` says that some of it was dropped. */
export interface CutText {
  text: string;
  cut: boolean;
}

/** The text around a link that WCAG counts as its programmatically determined context, and the heading before it (technique H80). */
export interface LinkContext {
  /** The nearest ancestor laid out as a block. `id` is its number among the view's blocks, so two links in the same block can be told; `text` is its text from the start, the link's own included. */
  block: CutText & { kind: LinkBlockKind; id: number };
  /** The sentence the link is in, its own text included, as Unicode sentence breaks split the text around it. */
  sentence: CutText;
  /**
   * The texts of the header cells of the table cell the link is in (its `headers`, or the column and
   * row headers); empty when it is in no cell or the cell has none. `cut` says that a header's text was
   * cut, that headers past the cap were dropped, or that the cell lies past the part of its table that
   * was laid out, so its headers are unknown.
   */
  headers: { texts: string[]; cut: boolean };
  /** The name of the nearest heading before the link, or holding it, in document order; "" when there is none. */
  heading: CutText;
  /** The link's accessible description (`aria-describedby`, `title`); "" when it has none. */
  description: CutText;
}

/** One link of the view, keyed by its node's semantic key. */
export interface LinkContextEntry {
  key: string;
  /** Its accessible name, whitespace collapsed, scrubbed (as `LinkFact.name`). */
  name: string;
  /** Its target, classified by `linkFacts`. */
  target: LinkTarget;
  /**
   * Where it goes, as numbers among the view's distinct targets, numbered in document order:
   * `place` is the URL without its query and fragment, `exact` the whole resolved URL. Two links with
   * the same `exact` go to the same place; with another `place`, to different ones. null when the
   * target is unknown (no href, `javascript:` or another scheme: `target.kind` is `other`).
   */
  goesTo: { place: number; exact: number } | null;
  /** Absent when the link's node couldn't be read in the page (it went away between the tree read and now). */
  context?: LinkContext;
}

/** The view's links and their context. */
export interface LinkContextFacts {
  /** The top document's links, in document order, at most the reader's cap. */
  links: LinkContextEntry[];
  /** How many links were not read: past the cap, or inside a frame. */
  linksNotRead: number;
}
