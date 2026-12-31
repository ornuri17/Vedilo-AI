// The view's images and their text alternatives (1.1.1, and candidates for 1.4.5; decision #191, wave 2
// card 1). For each image of any kind (`img`, image input, `area`, outermost `svg`, `canvas` and any
// other element with role img) in the top document and its open shadow roots: its tree key and name,
// its `alt` (scrubbed, cut) and whether that is a file name, the author's other names, whether it is
// hidden or presentational, its rendered size, the nearest control around it and a canvas's fallback
// content. Never a source: whether `alt` is a file name is decided in the page and only the answer
// leaves it. One Runtime.evaluate reads the page and hands back the elements to key; one
// Runtime.getProperties and one DOM.describeNode per element turn them into tree keys. Reads only.

import type { Page } from "playwright";
import type { ImageAncestorFacts, ImageFacts, ImageHidden, ImageKind, ImagesFacts } from "@vedilo/shared";
import { cdpSession, release } from "./cdp.ts";
import { scrubText } from "./scrub.ts";
import type { CapturedTree } from "./snapshot.ts";

/** At most this many images are read; the rest are counted in `imagesNotRead`. */
export const MAX_IMAGES = 200;
const MAX_TEXT = 80;

/** One image as the page function reads it. Element numbers point into the array handed back with it. */
interface InPageImage extends Omit<ImageFacts, "key" | "name" | "interactive"> {
  element: number;
  interactive?: Omit<ImageAncestorFacts, "key" | "named"> & { element: number };
}

interface InPageResult {
  images: InPageImage[];
  notRead: number;
}

/**
 * Runs in the page. Returns an array: its first item the facts as JSON, the rest the elements they
 * number, so each can be turned into a tree key. Reads properties, attributes and boxes only.
 */
function inPage(options: { maxImages: number }): unknown[] {
  const ANCESTOR_ROLES = new Set(["link", "button", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "checkbox", "radio", "switch", "treeitem"]);
  const IMG_ROLES = new Set(["img", "image"]);
  // Image file extensions: an `alt` that is one word ending in one of them is a file name.
  const FILE_NAME = /^[^\s/\\]+\.(apng|avif|bmp|gif|heic|heif|ico|jfif|jpe?g|pjpeg|pjp|png|svg|tiff?|webp)$/i;
  const elements: Element[] = [];
  const numberOf = (element: Element) => {
    elements.push(element);
    return elements.length;
  };
  const parentOf = (node: Element): Element | null => node.parentElement ?? ((node.getRootNode() as ShadowRoot).host ?? null);
  const firstRole = (element: Element) => (element.getAttribute("role") ?? "").trim().toLowerCase().split(/\s+/)[0] ?? "";
  /** Every element under `root`, open shadow roots included, in tree order. */
  const all = (root: Document | Element | ShadowRoot, out: Element[] = []): Element[] => {
    for (const element of Array.from(root.querySelectorAll("*"))) {
      out.push(element);
      if (element.shadowRoot) all(element.shadowRoot, out);
    }
    return out;
  };
  const kindOf = (element: Element): ImageKind | null => {
    const tag = element.localName;
    if (tag === "img") return "img";
    if (tag === "input") return (element.getAttribute("type") ?? "").trim().toLowerCase() === "image" ? "input-image" : null;
    if (tag === "area") return "area";
    if (tag === "canvas") return "canvas";
    if (element instanceof SVGSVGElement) return element.parentElement?.closest("svg") ? null : "svg";
    if (element instanceof SVGElement) return null;
    return IMG_ROLES.has(firstRole(element)) ? "role-img" : null;
  };
  const textOf = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim();
  /** Named by aria-labelledby that points to text, or by aria-label: the names that come before `alt`. */
  const ariaLabelled = (element: Element) => {
    const root = element.getRootNode() as Document | ShadowRoot;
    const ids = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter((id) => id !== "");
    if (ids.some((id) => {
      const target = root.getElementById?.(id) ?? null;
      return target !== null && (textOf(target) !== "" || (target.getAttribute("aria-label") ?? "").trim() !== "");
    })) return true;
    return (element.getAttribute("aria-label") ?? "").trim() !== "";
  };
  /** Named by ARIA, a title or (svg) a `<title>` child with text. */
  const labelled = (element: Element, kind: ImageKind) =>
    ariaLabelled(element) ||
    (element.getAttribute("title") ?? "").trim() !== "" ||
    (kind === "svg" && Array.from(element.children).some((child) => child.localName === "title" && textOf(child) !== ""));
  /**
   * The last part of an image's source path, decoded, when it has a file extension; never kept, only
   * compared with `alt`. An extensionless part ("/icons/search", "/team/Jane%20Doe") is often the very
   * words the image stands for, so it is never taken for a file name.
   */
  const sourceFile = (element: Element): string => {
    const source = element instanceof HTMLImageElement ? element.currentSrc || element.src : element instanceof HTMLInputElement ? element.src : "";
    if (!source || source.startsWith("data:")) return "";
    try {
      const last = new URL(source, document.baseURI).pathname.split("/").pop() ?? "";
      const file = decodeURIComponent(last);
      return /\.[a-z0-9]{2,5}$/i.test(file) ? file : "";
    } catch {
      return "";
    }
  };
  const box = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return { width: Math.round(rect.width * 100) / 100, height: Math.round(rect.height * 100) / 100 };
  };
  /**
   * Shown to users: it has a box and isn't `visibility: hidden`. Its size doesn't count: Chromium keeps a
   * 0 px image in the tree, where a screen reader still reaches it.
   */
  const rendered = (element: Element) =>
    typeof element.checkVisibility === "function" ? element.checkVisibility({ visibilityProperty: true }) : getComputedStyle(element).visibility !== "hidden";
  const ariaHidden = (element: Element) => {
    for (let current: Element | null = element; current; current = parentOf(current)) if ((current.getAttribute("aria-hidden") ?? "").trim().toLowerCase() === "true") return true;
    return false;
  };
  /** The image an `area` is drawn on: the first `img` whose usemap names its map. */
  const mappedImage = (area: Element): Element | null => {
    const map = area.closest("map");
    const name = map?.getAttribute("name") ?? map?.id ?? "";
    if (!map || name === "") return null;
    const root = area.getRootNode() as Document | ShadowRoot;
    return Array.from(root.querySelectorAll("img[usemap]")).find((img) => (img.getAttribute("usemap") ?? "").trim() === `#${name}`) ?? null;
  };
  const isImage = (element: Element) => kindOf(element) !== null;
  /** Text or a form field inside `container` that isn't part of one of its images. */
  const otherContent = (container: Element | ShadowRoot): boolean => {
    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE && (child.textContent ?? "").trim() !== "") return true;
      if (!(child instanceof Element) || isImage(child)) continue;
      if (["input", "select", "textarea", "progress", "meter", "iframe", "video", "audio"].includes(child.localName)) return true;
      if (otherContent(child)) return true;
      if (child.shadowRoot && otherContent(child.shadowRoot)) return true;
    }
    return false;
  };
  const ancestorOf = (element: Element): InPageImage["interactive"] => {
    for (let current = parentOf(element); current; current = parentOf(current)) {
      const role = firstRole(current);
      const own = ANCESTOR_ROLES.has(role) ? role : current.localName === "a" && current.hasAttribute("href") ? "link" : ["button", "summary"].includes(current.localName) ? "button" : null;
      if (own) return { element: numberOf(current), role: own, onlyContent: !otherContent(current) };
    }
    return undefined;
  };

  const found = all(document).filter(isImage);
  const images = found.slice(0, options.maxImages).map((element): InPageImage => {
    const kind = kindOf(element)!;
    const rawAlt = ["img", "input-image", "area"].includes(kind) ? element.getAttribute("alt") : null;
    const trimmed = rawAlt?.trim() ?? "";
    const file = sourceFile(element);
    const drawnOn = kind === "area" ? mappedImage(element) : element;
    const hidden: ImageHidden | null = ariaHidden(element) ? "aria-hidden" : !drawnOn || !rendered(drawnOn) ? "not-rendered" : null;
    const size = drawnOn ? box(drawnOn) : { width: 0, height: 0 };
    const interactive = ancestorOf(element);
    return {
      kind,
      element: numberOf(element),
      // A blank `alt` that isn't empty is kept as one space: Chromium shows it as an unnamed image, not as decorative.
      alt: rawAlt === null ? null : trimmed === "" ? (rawAlt === "" ? "" : " ") : trimmed.replace(/\s+/g, " "),
      altWords: trimmed === "" ? 0 : trimmed.split(/\s+/).length,
      altIsFileName: trimmed !== "" && (FILE_NAME.test(trimmed) || (file !== "" && trimmed.toLowerCase() === file.toLowerCase())),
      labelled: labelled(element, kind),
      ariaLabelled: ariaLabelled(element),
      presentational: ["none", "presentation"].includes(firstRole(element)),
      explicitImgRole: IMG_ROLES.has(firstRole(element)),
      hidden,
      ...size,
      ...(interactive ? { interactive } : {}),
      ...(kind === "canvas" ? { fallback: { text: textOf(element), elements: element.querySelectorAll("*").length } } : {}),
    };
  });
  const result: InPageResult = { images, notRead: Math.max(0, found.length - options.maxImages) };
  return [JSON.stringify(result), ...elements];
}

/** The in-page function as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
const IN_PAGE_SOURCE = `function (...args) { const __name = (target) => target; return (${inPage.toString()}).apply(this, args); }`;

// Scrub, then cut: a token or email that crosses the cut reaches the scrubber whole.
const cut = (text: string) => scrubText(text).slice(0, MAX_TEXT);

/** Reads the view's images, keyed by `tree`, the view's tree. */
export async function readImages(page: Page, tree: CapturedTree): Promise<ImagesFacts | undefined> {
  const cdp = await cdpSession(page);
  const group = `vedilo-images-${Math.random().toString(36).slice(2)}`;
  try {
    const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression: `(${IN_PAGE_SOURCE})(${JSON.stringify({ maxImages: MAX_IMAGES })})`, objectGroup: group, returnByValue: false });
    if (exceptionDetails || !result.objectId) throw new Error(`image facts failed in the page: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? "no result"}`);
    const { result: items } = await cdp.send("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
    const at = new Map(items.flatMap((item) => (/^\d+$/.test(item.name) && item.value ? [[Number(item.name), item.value] as const] : [])));
    const raw = JSON.parse(String(at.get(0)?.value ?? "null")) as InPageResult | null;
    if (!raw) throw new Error("image facts failed in the page: no facts");
    // Each element number to its tree key, when it is in the tree.
    const keys = new Map<number, string>();
    await Promise.all(
      [...at].map(async ([number, object]) => {
        if (number === 0 || !object.objectId) return;
        const described = await cdp.send("DOM.describeNode", { objectId: object.objectId }).catch(() => null);
        const key = described ? tree.keyForBackendId.get(described.node.backendNodeId) : undefined;
        if (key !== undefined) keys.set(number, key);
      }),
    );
    const nameOf = (key: string | undefined) => (key === undefined ? "" : (tree.snapshot.nodes[key]?.name ?? "").trim());
    const images: ImageFacts[] = raw.images.map(({ element, alt, interactive, fallback, ...rest }) => {
      const key = keys.get(element);
      const ancestorKey = interactive ? keys.get(interactive.element) : undefined;
      return {
        kind: rest.kind,
        ...(key === undefined ? {} : { key }),
        name: cut(nameOf(key)),
        alt: alt === null ? null : cut(alt),
        altWords: rest.altWords,
        altIsFileName: rest.altIsFileName,
        labelled: rest.labelled,
        ariaLabelled: rest.ariaLabelled,
        presentational: rest.presentational,
        explicitImgRole: rest.explicitImgRole,
        hidden: rest.hidden,
        width: rest.width,
        height: rest.height,
        ...(interactive
          ? { interactive: { ...(ancestorKey === undefined ? {} : { key: ancestorKey }), role: interactive.role, named: nameOf(ancestorKey) !== "", onlyContent: interactive.onlyContent } }
          : {}),
        ...(fallback ? { fallback: { text: cut(fallback.text), elements: fallback.elements } } : {}),
      };
    });
    return { images, imagesNotRead: raw.notRead };
  } finally {
    await release(cdp, group);
  }
}
