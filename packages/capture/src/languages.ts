// The language attributes below <html> (3.1.2 Language of Parts; decisions #190 and #194, wave 2 card
// 4). For each element of the top document and its open shadow roots, <html> left out, that has a
// `lang` or an `xml:lang`: its tree key (its own, or the nearest ancestor's in the tree), its tag, both
// values (scrubbed, cut), whether `xml:lang` is in the XML namespace (so sets the language), the length
// of its text and whether it is hidden. No other page text leaves the page. One Runtime.evaluate reads
// the page and hands back the elements and their ancestors; DOM.describeNode turns them into tree keys,
// the element first and an ancestor only while none nearer is in the tree. Reads only.

import type { Page } from "playwright";
import type { CutText, LanguageAttributeFacts, LanguagesFacts } from "@vedilo/shared";
import { cdpSession, release } from "./cdp.ts";
import { scrubText } from "./scrub.ts";
import type { CapturedTree } from "./snapshot.ts";

/** At most this many elements are read; the rest are counted in `languagesNotRead`. */
export const MAX_LANGUAGES = 500;
/** How many ancestors are tried for a key when the element isn't in the tree. */
const MAX_ANCESTORS = 6;
/** A language tag is short; a longer value is kept cut. */
const MAX_VALUE = 80;

/** One element as the page function reads it. `chain` numbers the element, then its ancestors, in the array handed back with it. */
interface InPageLanguage extends Omit<LanguageAttributeFacts, "key" | "keyIsAncestor" | "lang" | "xmlLang" | "hidden"> {
  chain: number[];
  lang: string | null;
  xmlLang: string | null;
  /** `aria-hidden="true"` on it or an ancestor. */
  ariaHidden: boolean;
  /** Drawn on the page, or read anyway (`shown` in the page function). A key of its own overrides it on the Node side. */
  rendered: boolean;
}

interface InPageResult {
  languages: InPageLanguage[];
  notRead: number;
}

/**
 * Runs in the page. Returns an array: its first item the facts as JSON, the rest the elements they
 * number, so each can be turned into a tree key. Reads attributes, text and styles only.
 */
function inPage(options: { maxElements: number; maxAncestors: number }): unknown[] {
  const XML = "http://www.w3.org/XML/1998/namespace";
  // Elements that name another (a page's or an svg's title, an svg description): not rendered, but read.
  const NAMING = new Set(["title", "desc"]);
  const elements: Element[] = [];
  const numbers = new Map<Element, number>();
  const numberOf = (element: Element) => {
    let number = numbers.get(element);
    if (number === undefined) {
      elements.push(element);
      number = elements.length;
      numbers.set(element, number);
    }
    return number;
  };
  const parentOf = (node: Element): Element | null => node.parentElement ?? ((node.getRootNode() as ShadowRoot).host ?? null);
  /** Every element under `root`, open shadow roots included, in tree order. */
  const all = (root: Document | Element | ShadowRoot, out: Element[] = []): Element[] => {
    for (const element of Array.from(root.querySelectorAll("*"))) {
      out.push(element);
      if (element.shadowRoot) all(element.shadowRoot, out);
    }
    return out;
  };
  const ariaHidden = (element: Element) => {
    for (let current: Element | null = element; current; current = parentOf(current)) if ((current.getAttribute("aria-hidden") ?? "").trim().toLowerCase() === "true") return true;
    return false;
  };
  /** It has a box and isn't `visibility: hidden`. An element with `display: contents` has no box of its own, so its parent's counts. */
  const rendered = (element: Element): boolean => {
    const style = getComputedStyle(element);
    if (style.display === "contents") {
      const parent = parentOf(element);
      return style.visibility !== "hidden" && (parent === null || rendered(parent));
    }
    return typeof element.checkVisibility === "function" ? element.checkVisibility({ visibilityProperty: true }) : style.visibility !== "hidden";
  };
  /**
   * Rendered, or read anyway. A `title` or `desc` names another element. An image map's `area` has no
   * box and no key of its own, but is read with the image: it counts as shown when an image that uses
   * its map is rendered.
   */
  const shown = (element: Element): boolean => {
    if (NAMING.has(element.localName)) return true;
    if (element.localName === "area") {
      const map = element.closest("map");
      const name = map?.getAttribute("name") || map?.id;
      if (!map || !name) return false;
      const images = Array.from((map.getRootNode() as Document | ShadowRoot).querySelectorAll("img[usemap]"));
      return images.some((image) => (image.getAttribute("usemap") ?? "").trim().replace(/^#/, "") === name && rendered(image));
    }
    return rendered(element);
  };
  // `xml:lang` matches its qualified name in either namespace: in the XML one on svg and math, in none on an HTML element.
  const found = all(document).filter((element) => element !== document.documentElement && (element.hasAttribute("lang") || element.hasAttribute("xml:lang")));
  const languages = found.slice(0, options.maxElements).map((element): InPageLanguage => {
    const chain = [numberOf(element)];
    for (let current = parentOf(element); current && chain.length <= options.maxAncestors; current = parentOf(current)) chain.push(numberOf(current));
    const xmlLangInNamespace = element.getAttributeNS(XML, "lang");
    return {
      chain,
      tag: element.localName,
      lang: element.getAttributeNS(null, "lang"),
      xmlLang: xmlLangInNamespace ?? element.getAttribute("xml:lang"),
      xmlLangCounts: xmlLangInNamespace !== null,
      textLength: (element.textContent ?? "").replace(/\s+/g, " ").trim().length,
      ariaHidden: ariaHidden(element),
      rendered: shown(element),
    };
  });
  const result: InPageResult = { languages, notRead: Math.max(0, found.length - options.maxElements) };
  return [JSON.stringify(result), ...elements];
}

/** The in-page function as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
const IN_PAGE_SOURCE = `function (...args) { const __name = (target) => target; return (${inPage.toString()}).apply(this, args); }`;

/** Scrub, then cut: a token or email that crosses the cut reaches the scrubber whole. `cut` also says the scrubber changed it. */
function cutValue(value: string | null): CutText | null {
  if (value === null) return null;
  const scrubbed = scrubText(value);
  return { text: scrubbed.slice(0, MAX_VALUE), cut: scrubbed !== value || scrubbed.length > MAX_VALUE };
}

/** Reads the view's language attributes below <html>, keyed by `tree`, the view's tree. */
export async function readLanguages(page: Page, tree: CapturedTree): Promise<LanguagesFacts | undefined> {
  const cdp = await cdpSession(page);
  const group = `vedilo-languages-${Math.random().toString(36).slice(2)}`;
  try {
    const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", {
      expression: `(${IN_PAGE_SOURCE})(${JSON.stringify({ maxElements: MAX_LANGUAGES, maxAncestors: MAX_ANCESTORS })})`,
      objectGroup: group,
      returnByValue: false,
    });
    if (exceptionDetails || !result.objectId) throw new Error(`language facts failed in the page: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? "no result"}`);
    const { result: items } = await cdp.send("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
    const at = new Map(items.flatMap((item) => (/^\d+$/.test(item.name) && item.value ? [[Number(item.name), item.value] as const] : [])));
    const raw = JSON.parse(String(at.get(0)?.value ?? "null")) as InPageResult | null;
    if (!raw) throw new Error("language facts failed in the page: no facts");

    // Each element number to its tree key, or null when it isn't in the tree. An ancestor is described
    // only for the elements that have no key nearer, one level at a time.
    const keys = new Map<number, string | null>();
    const keyIn = (chain: number[]) => chain.findIndex((number) => typeof keys.get(number) === "string");
    for (let depth = 0; depth <= MAX_ANCESTORS; depth++) {
      const pending = new Set(raw.languages.flatMap(({ chain }) => (keyIn(chain.slice(0, depth)) === -1 && chain[depth] !== undefined && !keys.has(chain[depth]!) ? [chain[depth]!] : [])));
      if (pending.size === 0) continue;
      await Promise.all(
        [...pending].map(async (number) => {
          const objectId = at.get(number)?.objectId;
          const described = objectId ? await cdp.send("DOM.describeNode", { objectId }).catch(() => null) : null;
          keys.set(number, (described && tree.keyForBackendId.get(described.node.backendNodeId)) ?? null);
        }),
      );
    }

    // An element with a key of its own is in Chromium's tree, so a screen reader reaches it even with
    // no box (the options of a collapsed <select>): it is shown unless aria-hidden.
    const languages: LanguageAttributeFacts[] = raw.languages.map(({ chain, lang, xmlLang, ...rest }) => {
      const index = keyIn(chain);
      return {
        ...(index === -1 ? {} : { key: keys.get(chain[index]!)! }),
        keyIsAncestor: index > 0,
        tag: rest.tag,
        lang: cutValue(lang),
        xmlLang: cutValue(xmlLang),
        xmlLangCounts: rest.xmlLangCounts,
        textLength: rest.textLength,
        hidden: rest.ariaHidden || (index !== 0 && !rest.rendered),
      };
    });
    return { languages, languagesNotRead: raw.notRead };
  } finally {
    await release(cdp, group);
  }
}
