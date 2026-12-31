// Each link's target and the context around it, for 2.4.4 Link Purpose (In Context) (decision #192,
// wave 2 card 2; its place in the view facts is decision #190). Per link of the top document, at most
// MAX_LINKS:
//
//   - its target, from `linkFacts` (links.ts), and where it goes as two numbers among the view's
//     targets (the URL without its query and fragment, and the whole URL), so two links can be
//     compared while no URL is kept;
//   - its context, as WCAG defines a link's programmatically determined context: the sentence and
//     the block (paragraph, list item, cell) it is in, and the cell's header cells; with the heading
//     before it (technique H80) and its accessible description, read from the tree.
//
// The texts are read in one `Runtime.callFunctionOn` call in the top document, with the links as
// arguments: text a person can't see or that is hidden from assistive technology is left out. Every
// text is scrubbed in Node, cut on a word, and cut to its limit. It sends no input and changes nothing
// on the page.

import type { Page } from "playwright";
import type { CutText, LinkBlockKind, LinkContext, LinkContextEntry, LinkContextFacts } from "@vedilo/shared";
import { cdpSession, release, resolveNodes } from "./cdp.ts";
import { normalizeLabel } from "./keys.ts";
import { linkFacts, linkUrl, readLinkHrefs } from "./links.ts";
import { scrubText } from "./scrub.ts";
import type { CapturedTree } from "./snapshot.ts";

export const MAX_LINKS = 500;
const MAX_BLOCK = 300;
/** Text read on each side of a link to find its sentence. */
const MAX_AROUND = 300;
const MAX_SENTENCE = 200;
const MAX_HEADER = 100;
const MAX_HEADERS = 5;
const MAX_HEADING = 120;
const MAX_DESCRIPTION = 200;

interface InPageText {
  text: string;
  cut: boolean;
}

interface InPageLink {
  blockId: number;
  kind: LinkBlockKind;
  block: InPageText;
  before: InPageText;
  own: string;
  after: InPageText;
  headers: { texts: InPageText[]; more: boolean };
}

interface InPageOptions {
  maxBlock: number;
  maxAround: number;
  maxHeader: number;
  maxHeaders: number;
}

/**
 * Runs in the page, with the link nodes (null where one couldn't be resolved) after the options.
 * Self-contained: it is sent as source. Reads only. Gives null for a link that is gone.
 */
function linkContextInPage(options: InPageOptions, ...links: (Node | null)[]): (InPageLink | null)[] {
  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element) => {
    let style = styles.get(element);
    if (!style) {
      style = getComputedStyle(element);
      styles.set(element, style);
    }
    return style;
  };
  const INLINE_DISPLAYS = new Set(["inline", "contents"]);
  const blocks = new Map<Node, Element | null>();
  /** The nearest ancestor of `node` laid out as a block, in the light tree. */
  const blockOf = (node: Node): Element | null => {
    const known = blocks.get(node);
    if (known !== undefined) return known;
    let block: Element | null = null;
    for (let current = node.parentElement; current; current = current.parentElement) {
      if (!INLINE_DISPLAYS.has(styleOf(current).display)) {
        block = current;
        break;
      }
    }
    blocks.set(node, block);
    return block;
  };
  /** A text node a person sees and assistive technology reads: shown by CSS, not in aria-hidden. */
  const shown = (node: Text) => {
    let parent = node.parentElement;
    if (!parent || parent.closest('[aria-hidden="true"]')) return false;
    // An element with display: contents has no box of its own, so checkVisibility calls it hidden.
    while (parent && styleOf(parent).display === "contents") parent = parent.parentElement;
    return parent !== null && parent.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true } as CheckVisibilityOptions);
  };
  /** Texts in document order (or backwards), a space between two that are in different blocks; `next` is the block of the text it joins on to. */
  const joiner = (next?: Element | null) => {
    let last: Element | null | undefined = next;
    return (node: Text, before: boolean) => {
      const block = blockOf(node);
      const apart = last !== undefined && last !== block;
      last = block;
      return apart ? (before ? `${node.data} ` : ` ${node.data}`) : node.data;
    };
  };
  /** The first `limit` characters, cut after a whole word so no token is kept in part. */
  const cutEnd = (text: string, limit: number, more: boolean): InPageText => {
    if (text.length <= limit && !more) return { text, cut: false };
    const head = text.slice(0, limit + 1);
    const space = head.search(/\s\S*$/);
    return { text: space > 0 ? head.slice(0, space) : "", cut: true };
  };
  /** The last `limit` characters, cut before a whole word. */
  const cutStart = (text: string, limit: number, more: boolean): InPageText => {
    if (text.length <= limit && !more) return { text, cut: false };
    const tail = text.slice(-limit - 1);
    const space = tail.search(/\s/);
    return { text: space >= 0 ? tail.slice(space + 1) : "", cut: true };
  };

  /** The shown text of `element`, whitespace collapsed, cut after `limit` characters; once per element and limit. */
  const shownTexts = new Map<number, Map<Element, InPageText>>();
  const shownText = (element: Element, limit: number): InPageText => {
    let texts = shownTexts.get(limit);
    if (!texts) shownTexts.set(limit, (texts = new Map<Element, InPageText>()));
    let known = texts.get(element);
    if (known) return known;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const join = joiner();
    let text = "";
    let more = false;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (!shown(node)) continue;
      if (text.length > limit) {
        more = true;
        break;
      }
      // Collapsed as it grows, so indentation doesn't count toward the limit.
      text = (text + join(node, false)).replace(/\s+/g, " ");
    }
    known = cutEnd(text, limit, more);
    texts.set(element, known);
    return known;
  };

  const textAround = (link: Element, block: Element) => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    // One joiner from the link's text on: a space where the text after it is in another block.
    const forward = joiner();
    let own = "";
    let ownStart: Element | null | undefined;
    walker.currentNode = link;
    for (let node = walker.nextNode() as Text | null; node && link.contains(node); node = walker.nextNode() as Text | null) {
      if (!shown(node)) continue;
      if (own === "") ownStart = blockOf(node);
      own += forward(node, false);
    }
    // walker now stands on the first text after the link, or ran out. With no text of its own, Node puts the name between spaces.
    const afterJoin = own === "" ? joiner() : forward;
    let after = "";
    let afterMore = false;
    for (let node = walker.currentNode !== link && !link.contains(walker.currentNode) ? (walker.currentNode as Text) : null; node; node = walker.nextNode() as Text | null) {
      if (!shown(node)) continue;
      if (after.length > options.maxAround) {
        afterMore = true;
        break;
      }
      after += afterJoin(node, false);
    }
    walker.currentNode = link;
    const beforeJoin = joiner(ownStart);
    let before = "";
    let beforeMore = false;
    for (let node = walker.previousNode() as Text | null; node; node = walker.previousNode() as Text | null) {
      if (!shown(node)) continue;
      if (before.length > options.maxAround) {
        beforeMore = true;
        break;
      }
      before = beforeJoin(node, true) + before;
    }
    return { own, before: cutStart(before, options.maxAround, beforeMore), after: cutEnd(after, options.maxAround, afterMore) };
  };

  const CELL_ROLES = new Set(["cell", "gridcell", "rowheader", "columnheader"]);
  const kindOf = (block: Element): LinkBlockKind => {
    const role = block.getAttribute("role");
    if (role === "listitem" || (!role && block.tagName === "LI")) return "listitem";
    if ((role && CELL_ROLES.has(role)) || (!role && (block.tagName === "TD" || block.tagName === "TH"))) return "cell";
    if (role === "paragraph" || (!role && block.tagName === "P")) return "paragraph";
    return "other";
  };

  const TABLES = "table, [role=table], [role=grid], [role=treegrid]";
  /** col or row for a header cell, null for a data cell: its role, else a th's scope, else a th in a head row is a column header. */
  const headerKind = (cell: Element): "col" | "row" | null => {
    const role = cell.getAttribute("role");
    if (role === "columnheader") return "col";
    if (role === "rowheader") return "row";
    if (cell.tagName !== "TH" || role) return null;
    const scope = (cell.getAttribute("scope") ?? "").toLowerCase();
    if (scope === "col" || scope === "colgroup") return "col";
    if (scope === "row" || scope === "rowgroup") return "row";
    const row = cell.parentElement;
    if (row?.parentElement?.tagName === "THEAD" || (row && Array.from(row.children).every((child) => child.tagName === "TH"))) return "col";
    return "row";
  };
  type Place = { row: number; col: number; cols: number; rows: number };
  const grids = new Map<Element, { grid: Element[][]; places: Map<Element, Place> }>();
  /** The table's cells laid out on rows and columns with their spans, as the HTML table model does, once per table. */
  const gridOf = (table: Element) => {
    const known = grids.get(table);
    if (known) return known;
    const native = table instanceof HTMLTableElement;
    const rows: Element[] = native ? Array.from(table.rows) : Array.from(table.querySelectorAll("[role=row]")).filter((row) => row.parentElement?.closest(TABLES) === table);
    const cellsOf = (row: Element): Element[] => (native && row instanceof HTMLTableRowElement ? Array.from(row.cells) : Array.from(row.children).filter((child) => CELL_ROLES.has(child.getAttribute("role") ?? "")));
    const span = (value: number) => (Number.isFinite(value) && value >= 1 ? Math.min(Math.floor(value), 100) : 1);
    const grid: Element[][] = [];
    const places = new Map<Element, Place>();
    rows.slice(0, 1000).forEach((row, rowIndex) => {
      let col = 0;
      const line = (grid[rowIndex] ??= []);
      for (const entry of cellsOf(row).slice(0, 200)) {
        while (line[col]) col += 1;
        const cols = span(entry instanceof HTMLTableCellElement ? entry.colSpan : Number(entry.getAttribute("aria-colspan")));
        const down = span(entry instanceof HTMLTableCellElement ? entry.rowSpan : Number(entry.getAttribute("aria-rowspan")));
        for (let dr = 0; dr < down; dr += 1) for (let dc = 0; dc < cols; dc += 1) (grid[rowIndex + dr] ??= [])[col + dc] = entry;
        places.set(entry, { row: rowIndex, col, cols, rows: down });
        col += cols;
      }
    });
    const laid = { grid, places };
    grids.set(table, laid);
    return laid;
  };
  /** The first `maxHeaders` header cells' texts; `more` when there were more. */
  const headerTexts = (cells: Element[]) => ({ texts: cells.slice(0, options.maxHeaders).map((header) => shownText(header, options.maxHeader * 2)), more: cells.length > options.maxHeaders });
  /**
   * The header cells of `cell`: its `headers` ids, else the column headers above it and the row
   * headers before it. A cell that wasn't laid out (past the grid's caps) has headers unknown: `more`.
   */
  const headersOf = (cell: Element): InPageLink["headers"] => {
    const ids = (cell.getAttribute("headers") ?? "").trim();
    if (ids !== "") {
      const root = cell.getRootNode() as Document | ShadowRoot;
      const named = ids.split(/\s+/).map((id) => root.getElementById(id)).filter((element): element is HTMLElement => element !== null && element !== cell);
      if (named.length > 0) return headerTexts(named);
    }
    const table = cell.parentElement?.closest(TABLES);
    if (!table) return { texts: [], more: false };
    const { grid, places } = gridOf(table);
    const place = places.get(cell);
    if (!place) return { texts: [], more: true };
    const found: Element[] = [];
    const add = (entry: Element | undefined, kind: "col" | "row") => {
      if (entry && entry !== cell && !found.includes(entry) && headerKind(entry) === kind) found.push(entry);
    };
    for (let row = 0; row < place.row; row += 1) for (let dc = 0; dc < place.cols; dc += 1) add(grid[row]?.[place.col + dc], "col");
    for (let dr = 0; dr < place.rows; dr += 1) for (let col = 0; col < place.col; col += 1) add(grid[place.row + dr]?.[col], "row");
    return headerTexts(found);
  };

  const blockIds = new Map<Element, number>();
  return links.map((link) => {
    if (!(link instanceof Element) || !link.isConnected) return null;
    const block = blockOf(link) ?? document.documentElement;
    // A link at the top of a shadow root: its block is outside the shadow tree, which the walker can't enter, so it isn't read.
    if (!block.contains(link)) return null;
    let blockId = blockIds.get(block);
    if (blockId === undefined) {
      blockId = blockIds.size;
      blockIds.set(block, blockId);
    }
    const cell = link.closest("td, th, [role=cell], [role=gridcell], [role=rowheader], [role=columnheader]");
    return { blockId, kind: kindOf(block), block: shownText(block, options.maxBlock), ...textAround(link, block), headers: cell ? headersOf(cell) : { texts: [], more: false } };
  });
}

/** The in-page function as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
const IN_PAGE_SOURCE = `function (...args) { const __name = (target) => target; return (${linkContextInPage.toString()}).apply(this, args); }`;

/** Text scrubbed, whitespace collapsed and cut to `limit` after a whole word. `cut` carries a cut made before. */
export function cleanText(text: string, limit: number, cut = false): CutText {
  const clean = scrubText(normalizeLabel(text, false));
  if (clean.length <= limit) return { text: clean, cut };
  const head = clean.slice(0, limit + 1);
  const space = head.search(/\s\S*$/);
  return { text: space > 0 ? head.slice(0, space) : clean.slice(0, limit), cut: true };
}

/** The header texts cleaned and cut, those left empty dropped; cut when any was, or headers were dropped in the page. */
function cleanHeaders(read: InPageLink["headers"]): LinkContext["headers"] {
  const cleaned = read.texts.map((header) => cleanText(header.text, MAX_HEADER, header.cut));
  return { texts: cleaned.map(({ text }) => text).filter((text) => text !== ""), cut: read.more || cleaned.some(({ cut }) => cut) };
}

const SENTENCES = new Intl.Segmenter("und", { granularity: "sentence" });

/**
 * The sentence the link's own text is in, from the text read on each side of it, as Unicode sentence
 * breaks (UAX #29) split it: one sentence, or the run of them the link spans. It is cut when it may go
 * on past the text read on either side.
 */
export function sentenceAround(before: CutText, own: string, after: CutText): CutText {
  const text = before.text + own + after.text;
  const start = before.text.length;
  const end = start + own.length;
  const segments = [...SENTENCES.segment(text)];
  const spanned = segments.filter((segment) => segment.index < Math.max(end, start + 1) && segment.index + segment.segment.length > start);
  const first = spanned[0] ?? segments.at(-1);
  const last = spanned.at(-1) ?? first;
  const from = first?.index ?? 0;
  const to = last ? last.index + last.segment.length : text.length;
  const cut = (from === 0 && before.cut) || (to === text.length && after.cut);
  return cleanText(text.slice(from, to), MAX_SENTENCE, cut);
}

/** Reads the view's links, their targets and their context, keyed by `tree`. Reads the top document only. */
export async function readLinkContext(page: Page, tree: CapturedTree): Promise<LinkContextFacts | undefined> {
  const { snapshot } = tree;
  const hrefs = await readLinkHrefs(page, tree);
  if (hrefs.hrefs.size === 0) return { links: [], linksNotRead: 0 };
  // Links in a frame have no node in the top document: they are counted, not read.
  const all = linkFacts(tree, hrefs, new URL(page.url()).origin).filter((link) => tree.backendIdForKey.has(link.key));
  const facts = all.slice(0, MAX_LINKS);
  const linksNotRead = hrefs.hrefs.size - facts.length;
  if (facts.length === 0) return { links: [], linksNotRead };

  // Where each link goes, as the number of its destination among the view's, in document order.
  const places = new Map<string, number>();
  const exacts = new Map<string, number>();
  const numberOf = (numbers: Map<string, number>, value: string) => {
    let number = numbers.get(value);
    if (number === undefined) {
      number = numbers.size;
      numbers.set(value, number);
    }
    return number;
  };
  const goesTo = facts.map(({ key, target }): LinkContextEntry["goesTo"] => {
    const href = hrefs.hrefs.get(key) ?? null;
    const url = target.kind === "other" || href === null ? undefined : linkUrl(href, hrefs.base);
    if (!url) return null;
    const bare = new URL(url.href);
    bare.search = "";
    bare.hash = "";
    return { place: numberOf(places, bare.href), exact: numberOf(exacts, url.href) };
  });

  // The heading before each link, in document order: one that holds the link comes before it too.
  const headingFor = new Map<string, CutText>();
  let heading: CutText = { text: "", cut: false };
  for (const key of snapshot.order) {
    if (!tree.backendIdForKey.has(key)) continue;
    const node = snapshot.nodes[key]!;
    if (node.role === "heading") heading = cleanText(node.name, MAX_HEADING);
    else if (node.role === "link") headingFor.set(key, heading);
  }

  const cdp = await cdpSession(page);
  const group = `vedilo-link-context-${Math.random().toString(36).slice(2)}`;
  try {
    const objectIds = await resolveNodes(cdp, facts.map(({ key }) => tree.backendIdForKey.get(key)!), group);
    const { result: documentObject } = await cdp.send("Runtime.evaluate", { expression: "document", objectGroup: group });
    const options: InPageOptions = { maxBlock: MAX_BLOCK * 2, maxAround: MAX_AROUND, maxHeader: MAX_HEADER, maxHeaders: MAX_HEADERS };
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
      functionDeclaration: IN_PAGE_SOURCE,
      objectId: documentObject.objectId!,
      arguments: [{ value: options }, ...objectIds.map((objectId) => (objectId ? { objectId } : { value: null }))],
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(`link context failed in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    const raw = result.value as (InPageLink | null)[];
    const links = facts.map(({ key, name, target }, index): LinkContextEntry => {
      const entry: LinkContextEntry = { key, name, target, goesTo: goesTo[index]! };
      const read = raw[index];
      if (!read) return entry;
      const block = cleanText(read.block.text, MAX_BLOCK, read.block.cut);
      const context: LinkContext = {
        block: { kind: read.kind, id: read.blockId, ...block },
        // A link with no text of its own (an image) stands in its sentence by its name, apart from the words around it.
        sentence: sentenceAround(read.before, read.own || ` ${name} `, read.after),
        headers: cleanHeaders(read.headers),
        heading: headingFor.get(key) ?? { text: "", cut: false },
        description: cleanText(snapshot.nodes[key]!.description, MAX_DESCRIPTION),
      };
      return { ...entry, context };
    });
    return { links, linksNotRead };
  } finally {
    await release(cdp, group);
  }
}
