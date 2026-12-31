// What tells a link inside a sentence apart from the text around it (1.4.1; decision #190, wave 2
// card 3; decision #193). For each link that `ControlFacts.inline` marks among the view's first 500
// links, at most 50, it reads the link's first shown text and the longest shown text of the same block outside any control: their
// colours as painted, and what else the link shows (decoration lines, a bottom border, a background,
// a box shadow, an outline, generated content, font weight and style). It reads the link again with
// :hover forced on it, then with :focus and :focus-visible, through CDP `CSS.forcePseudoState` in a
// session of its own, and clears the forced states before it closes that session. Forcing a state
// sends no input, moves no focus and changes nothing in the DOM; a page script can still see the
// transition events (run, start, cancel) a forced state fires on a link that has them. A transition the forced state starts
// is read at its end, from its keyframes, so a link that fades its underline in still shows one.
// Where computed styles can't show what is painted (an image, a gradient, a filter, a blend mode, a
// text shadow, another element painting there, a dark canvas), the colours are unknown, never guessed.
// The links not looked at and the ones that can't be judged are counted, so none is skipped in silence.

import type { CDPSession, Page } from "playwright";
import type { BackgroundUnknownReason, LinkCueFacts, LinkCuesFacts, LinkCueStyle, Rgba, TextCueStyle } from "@vedilo/shared";
import { cdpSession, release, resolveNodes } from "./cdp.ts";
import { MAX_CONTROLS, readControls } from "./controls.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";

export const MAX_LINK_CUES = 50;

/** The pseudo-classes forced for each state read after the resting one. */
const FORCED_STATES = { hover: ["hover"], focus: ["focus", "focus-visible"] } as const;

interface InPageRest {
  /**
   * Why the link isn't judged: it shows no text (an image link, which 1.4.1's link case leaves out),
   * or it can't be: its node wasn't resolved, or no shown text of its block is found around it.
   */
  skipped?: "no-text" | "unresolved" | "no-around";
  style?: LinkCueStyle;
  around?: TextCueStyle;
  unknown?: BackgroundUnknownReason[];
  painted?: Rgba;
  aroundPainted?: Rgba;
}

/**
 * Runs in the page, with the links (null where one couldn't be resolved) after the options. `full`:
 * the resting read, with the text around and the colours; otherwise only each link's own cues.
 * Self-contained: it is sent as source. Reads only.
 */
function linkCuesInPage(options: { full: boolean }, ...links: (Node | null)[]): (InPageRest | LinkCueStyle | null)[] {
  type Color = { r: number; g: number; b: number; a: number };
  type Box = { left: number; top: number; right: number; bottom: number };
  const WHITE: Color = { r: 255, g: 255, b: 255, a: 1 };
  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element) => {
    let style = styles.get(element);
    if (!style) {
      style = getComputedStyle(element);
      styles.set(element, style);
    }
    return style;
  };
  /**
   * A property's value as it will settle: the end of a running transition on it (a forced :hover
   * starts one on a site that fades its underline in), or its computed value.
   */
  const valueOf = (element: Element, property: string, pseudo?: string): string => {
    const animations = pseudo ? element.getAnimations({ subtree: true }) : element.getAnimations();
    for (const animation of animations) {
      if (!(animation instanceof CSSTransition) || animation.transitionProperty !== property) continue;
      const effect = animation.effect as KeyframeEffect | null;
      if (!effect || effect.target !== element || (effect.pseudoElement ?? undefined) !== pseudo) continue;
      const camel = property.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
      const last = effect.getKeyframes().at(-1) as Record<string, unknown> | undefined;
      const value = last?.[camel] ?? last?.[property];
      if (typeof value === "string") return value;
    }
    return (pseudo ? getComputedStyle(element, pseudo) : styleOf(element)).getPropertyValue(property);
  };

  let canvasContext: OffscreenCanvasRenderingContext2D | null | undefined;
  const parseColor = (value: string): Color | null => {
    const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/.exec(value.trim());
    if (match) {
      const alpha = match[4] === undefined ? 1 : Number(match[4]) / (match[5] ? 100 : 1);
      return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: Math.min(1, alpha) };
    }
    if (value.trim() === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    // Any other colour syntax (oklch, color(), a system colour): let a canvas paint it in sRGB.
    if (canvasContext === undefined) canvasContext = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true }) : null;
    if (!canvasContext || !CSS.supports("color", value)) return null;
    canvasContext.clearRect(0, 0, 1, 1);
    canvasContext.fillStyle = value;
    canvasContext.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvasContext.getImageData(0, 0, 1, 1).data;
    return { r: r!, g: g!, b: b!, a: a! / 255 };
  };
  /** Whether a colour shows: a colour that can't be read counts as one that shows, so it is a cue, never a missing one. */
  const shows = (value: string) => (parseColor(value)?.a ?? 1) > 0;
  const over = (top: Color, bottom: Color): Color => {
    const a = top.a + bottom.a * (1 - top.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    const mix = (t: number, b: number) => (t * top.a + b * bottom.a * (1 - top.a)) / a;
    return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a };
  };
  const round = (color: Color): Color => ({ r: Math.round(color.r * 100) / 100, g: Math.round(color.g * 100) / 100, b: Math.round(color.b * 100) / 100, a: Math.round(color.a * 1000) / 1000 });

  const flatParent = (node: Node): Element | null => {
    const slot = (node as Element | Text).assignedSlot;
    if (slot) return slot;
    if (node.parentElement) return node.parentElement;
    const parent = node.parentNode;
    return parent instanceof ShadowRoot ? parent.host : null;
  };
  const chainOf = (start: Element | null, until?: Element): Element[] => {
    const chain: Element[] = [];
    for (let element = start; element; element = flatParent(element)) {
      chain.push(element);
      if (element === until) break;
    }
    return chain;
  };
  const boxOf = (element: Element): Box => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  };
  const textBoxes = (node: Text): Box[] => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0).map((rect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }));
  };
  const contains = (outer: Box, inner: Box) => inner.left >= outer.left - 1 && inner.top >= outer.top - 1 && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
  const overlaps = (one: Box, two: Box) => Math.min(one.right, two.right) - Math.max(one.left, two.left) > 2 && Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 2;
  const scroll = { x: window.scrollX, y: window.scrollY };

  /** Shown text: a box over 1 px each way, on the page, visible, not clipped to 1 px, not transparent. */
  const shownText = (node: Text): boolean => {
    const parent = flatParent(node);
    if (!parent) return false;
    const boxes = textBoxes(node);
    if (boxes.length === 0 || boxes.every((box) => box.right - box.left <= 1 || box.bottom - box.top <= 1)) return false;
    if (boxes.every((box) => box.right + scroll.x <= 0 || box.bottom + scroll.y <= 0)) return false;
    const chain = chainOf(parent);
    const style = styleOf(parent);
    if (style.visibility !== "visible" || chain.some((element) => Number.parseFloat(styleOf(element).opacity) === 0)) return false;
    if (!shows(style.webkitTextFillColor || style.color) && !chain.some((element) => styleOf(element).backgroundClip === "text" || styleOf(element).webkitBackgroundClip === "text")) return false;
    return !chain.some((element) => {
      const own = styleOf(element);
      if (own.overflow === "visible" && own.clip === "auto" && own.clipPath === "none") return false;
      const box = boxOf(element);
      return box.right - box.left <= 1 || box.bottom - box.top <= 1;
    });
  };

  const SKIPPED_TEXT_PARENTS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TITLE", "TEXTAREA", "OPTION", "OPTGROUP", "SELECT"]);
  /** The text nodes under `root` with more than whitespace, in document order, open shadow roots too. */
  const textNodesOf = (root: Node, limit: number): Text[] => {
    const out: Text[] = [];
    const visit = (from: Node) => {
      const walker = document.createTreeWalker(from, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let node: Node | null = walker.currentNode; node && out.length < limit; node = walker.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE) {
          const parent = node.parentElement;
          if ((node.textContent ?? "").trim() !== "" && !(parent && SKIPPED_TEXT_PARENTS.has(parent.tagName))) out.push(node as Text);
        } else if ((node as Element).shadowRoot) visit((node as Element).shadowRoot!);
      }
    };
    visit(root);
    return out;
  };
  const INLINE_DISPLAYS = new Set(["inline", "contents"]);
  const blockOf = (node: Node): Element | null => {
    for (let current = flatParent(node); current; current = flatParent(current)) if (!INLINE_DISPLAYS.has(styleOf(current).display)) return current;
    return null;
  };
  const CONTROL_SELECTOR = "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable], [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=option]";
  const inControl = (node: Node, block: Element) => {
    for (let current = flatParent(node); current && current !== block; current = flatParent(current)) if (current.matches(CONTROL_SELECTOR)) return true;
    return false;
  };

  const LINES = new Set(["underline", "overline", "line-through"]);
  /**
   * The decoration lines drawn on text whose parent is `parent`: each element's own, from the parent
   * up, as CSS propagates them. An inline-block, a float or a positioned box takes none from above it.
   */
  const decorationsOf = (parent: Element): TextCueStyle["decorations"] => {
    const lines = new Set<string>();
    for (let element: Element | null = parent; element; element = flatParent(element)) {
      const style = styleOf(element);
      const line = valueOf(element, "text-decoration-line");
      if (line !== "none" && shows(valueOf(element, "text-decoration-color")) && Number.parseFloat(valueOf(element, "text-decoration-thickness")) !== 0) {
        for (const each of line.split(/\s+/)) if (LINES.has(each)) lines.add(each);
      }
      // An atomic inline, a float or an out-of-flow box draws its own lines, and none from above it.
      if (style.display.startsWith("inline-") || style.cssFloat !== "none" || style.position === "absolute" || style.position === "fixed") break;
    }
    return [...lines].sort() as TextCueStyle["decorations"];
  };
  const weightOf = (element: Element) => {
    const value = valueOf(element, "font-weight");
    const weight = Number.parseFloat(value);
    return Number.isFinite(weight) ? weight : value === "bold" ? 700 : 400;
  };
  const textStyle = (parent: Element): TextCueStyle => ({ decorations: decorationsOf(parent), fontWeight: weightOf(parent), fontStyle: valueOf(parent, "font-style").split(/\s+/)[0] ?? "normal" });

  const PSEUDOS = ["::before", "::after"];
  /** A ::before or ::after on `element` that shows: content with a box that isn't 0 wide or high, scaled to nothing, transparent or hidden. */
  const generatedShows = (element: Element) =>
    PSEUDOS.some((pseudo) => {
      const style = getComputedStyle(element, pseudo);
      const value = (property: string) => valueOf(element, property, pseudo);
      if (style.content === "none" || style.content === "normal" || style.display === "none" || value("visibility") !== "visible" || Number.parseFloat(value("opacity")) === 0) return false;
      if (Number.parseFloat(value("width")) === 0 || Number.parseFloat(value("height")) === 0) return false;
      const transform = value("transform");
      if (transform && transform !== "none") {
        const matrix = new DOMMatrixReadOnly(transform);
        if (Math.hypot(matrix.a, matrix.b) < 0.01 || Math.hypot(matrix.c, matrix.d) < 0.01) return false;
      }
      const scale = value("scale");
      if (scale && scale !== "none" && scale.split(/\s+/).some((each) => Number.parseFloat(each) === 0)) return false;
      const painted = style.backgroundImage !== "none" || (parseColor(value("background-color"))?.a ?? 0) > 0;
      const bordered = ["top", "right", "bottom", "left"].some((side) => Number.parseFloat(value(`border-${side}-width`)) > 0 && shows(value(`border-${side}-color`)));
      return /^"[^"]*\S[^"]*"$|url\(|image-set\(|gradient\(|attr\(|counter/.test(style.content) || painted || bordered;
    });
  /** A box shadow with a colour that shows. */
  const shadowShows = (value: string) =>
    value !== "none" &&
    value.split(/,(?![^(]*\))/).some((shadow) => {
      const color = /[a-z-]+\([^)]*\)|#[0-9a-f]{3,8}\b|\b(?!inset\b)[a-z]+\b/i.exec(shadow)?.[0];
      return !color || shows(color);
    });

  /** The cues of a link's text whose parent is `parent`: its own text style, and its boxes from that parent up to the link. */
  const linkStyle = (parent: Element, link: Element): LinkCueStyle => {
    const boxes = chainOf(parent, link);
    return {
      ...textStyle(parent),
      borderBottom: boxes.some((element) => {
        const lineStyle = valueOf(element, "border-bottom-style");
        return Number.parseFloat(valueOf(element, "border-bottom-width")) > 0 && lineStyle !== "none" && lineStyle !== "hidden" && shows(valueOf(element, "border-bottom-color"));
      }),
      background: boxes.some((element) => styleOf(element).backgroundImage !== "none" || (parseColor(valueOf(element, "background-color"))?.a ?? 1) > 0),
      boxShadow: boxes.some((element) => shadowShows(valueOf(element, "box-shadow"))),
      outline: boxes.some((element) => {
        const lineStyle = valueOf(element, "outline-style");
        return lineStyle !== "none" && Number.parseFloat(valueOf(element, "outline-width")) > 0 && shows(valueOf(element, "outline-color"));
      }),
      generated: generatedShows(link),
    };
  };

  // Every element that paints something of its own, with its box, for the overlap test: only on the resting read.
  const REPLACED = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "OBJECT", "EMBED", "svg"]);
  const painters: { element: Element; box: Box }[] = [];
  if (options.full && document.documentElement) {
    const visit = (root: Node) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const element = node as Element;
        const style = styleOf(element);
        if (style.display !== "contents" && style.visibility === "visible" && Number.parseFloat(style.opacity) > 0) {
          if (REPLACED.has(element.tagName) || style.backgroundImage !== "none" || (parseColor(style.backgroundColor)?.a ?? 0) > 0) {
            const box = boxOf(element);
            if (box.right - box.left > 0 && box.bottom - box.top > 0) painters.push({ element, box });
          }
        }
        if (element.shadowRoot) visit(element.shadowRoot);
      }
    };
    visit(document.documentElement);
  }
  const pseudoPaints = (element: Element) =>
    PSEUDOS.some((pseudo) => {
      const style = getComputedStyle(element, pseudo);
      if (style.content === "none" || style.content === "normal") return false;
      return style.backgroundImage !== "none" || (parseColor(style.backgroundColor)?.a ?? 1) > 0;
    });
  const canvasColor = (): Color | null => {
    const scheme = styleOf(document.documentElement).colorScheme;
    const dark = /\bdark\b/.test(scheme) && (!/\blight\b/.test(scheme) || matchMedia("(prefers-color-scheme: dark)").matches);
    return dark ? null : WHITE;
  };
  /** The text's colour as painted over its ancestors' backgrounds and through their opacity, as decision #94 paints it, or why it can't be told. */
  const paintText = (node: Text, link?: Element): { painted?: Color; unknown: Set<string> } => {
    const unknown = new Set<string>();
    const parent = flatParent(node)!;
    const chain = chainOf(parent);
    const boxes = textBoxes(node);
    const bounds = boxes.reduce((all, box) => ({ left: Math.min(all.left, box.left), top: Math.min(all.top, box.top), right: Math.max(all.right, box.right), bottom: Math.max(all.bottom, box.bottom) }));
    const own = styleOf(parent);
    if (own.textShadow !== "none" || Number.parseFloat(own.webkitTextStrokeWidth || "0") > 0) unknown.add("text-shadow");
    const fillElement = chain.find((element) => styleOf(element).backgroundClip === "text" || styleOf(element).webkitBackgroundClip === "text");
    if (fillElement) unknown.add(styleOf(fillElement).backgroundImage.includes("gradient(") ? "gradient" : "image");
    const fill = parseColor(valueOf(parent, "-webkit-text-fill-color") || valueOf(parent, "color"));
    if (!fill) unknown.add("color");
    if (parent instanceof SVGElement) unknown.add("svg");
    const around = new Set(chain);
    if (painters.some(({ element, box }) => !around.has(element) && boxes.some((target) => overlaps(box, target)))) unknown.add("overlap");
    let background: Color = { r: 0, g: 0, b: 0, a: 0 };
    let painted: Color = fill ?? { r: 0, g: 0, b: 0, a: 0 };
    for (const element of chain) {
      const style = styleOf(element);
      if (style.filter !== "none" || (style.backdropFilter && style.backdropFilter !== "none")) unknown.add("filter");
      if (style.mixBlendMode !== "normal") unknown.add("blend-mode");
      if (background.a < 0.999 && style.display !== "contents") {
        if (style.backgroundImage !== "none") unknown.add(style.backgroundImage.includes("gradient(") ? "gradient" : "image");
        // The link's own ::before and ::after are its cues (generated), not a background under its text.
        if (!(link && link.contains(element)) && pseudoPaints(element)) unknown.add("overlap");
        if (style.boxShadow !== "none" && /\binset\b/.test(style.boxShadow) && shadowShows(style.boxShadow)) unknown.add("shadow");
        const color = parseColor(valueOf(element, "background-color"));
        if (!color) unknown.add("color");
        else if (color.a > 0) {
          if (element !== document.documentElement && element !== document.body && !contains(boxOf(element), bounds)) unknown.add("overlap");
          background = over(background, color);
          painted = over(painted, color);
        }
      }
      const opacity = Number.parseFloat(style.opacity);
      if (opacity < 1) {
        background = { ...background, a: background.a * opacity };
        painted = { ...painted, a: painted.a * opacity };
      }
    }
    if (background.a < 0.999) {
      const canvas = canvasColor();
      if (!canvas) unknown.add("canvas");
      painted = over(painted, canvas ?? WHITE);
    }
    return unknown.size > 0 ? { unknown } : { painted: round(painted), unknown };
  };

  return links.map((link) => {
    if (!(link instanceof Element)) return options.full ? { skipped: "unresolved" } : null;
    const text = textNodesOf(link, 200).find(shownText);
    if (!text) return options.full ? { skipped: "no-text" } : null;
    const style = linkStyle(flatParent(text)!, link);
    if (!options.full) return style;
    const block = blockOf(link);
    if (!block) return { skipped: "no-around" };
    let longest: Text | undefined;
    for (const node of textNodesOf(block, 500)) {
      if (link.contains(node) || inControl(node, block) || blockOf(node) !== block || !/[\p{L}\p{N}]/u.test(node.textContent ?? "") || !shownText(node)) continue;
      if (!longest || (node.textContent ?? "").trim().length > (longest.textContent ?? "").trim().length) longest = node;
    }
    if (!longest) return { skipped: "no-around" };
    const linkPaint = paintText(text, link);
    const aroundPaint = paintText(longest);
    const unknown = [...new Set([...linkPaint.unknown, ...aroundPaint.unknown])].sort() as BackgroundUnknownReason[];
    const out: InPageRest = { style, around: textStyle(flatParent(longest)!) };
    if (unknown.length > 0) out.unknown = unknown;
    else {
      out.painted = linkPaint.painted!;
      out.aroundPainted = aroundPaint.painted!;
    }
    return out;
  });
}

/** The in-page function as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
const IN_PAGE_SOURCE = `function (...args) { const __name = (target) => target; return (${linkCuesInPage.toString()}).apply(this, args); }`;

/**
 * The keys of the view's links that are inside a sentence, in tree order, as `readControls` marks
 * them, among its first `MAX_CONTROLS` links, and how many links past those weren't looked at. One
 * read of at most that many, so the time doesn't grow with the page's links past it.
 */
async function inlineLinkKeys(page: Page, captured: CapturedTree): Promise<{ inline: string[]; notScanned: number }> {
  const linkKeys = captured.snapshot.order.filter((key) => captured.snapshot.nodes[key]!.role === "link" && captured.backendIdForKey.has(key));
  if (linkKeys.length === 0) return { inline: [], notScanned: 0 };
  // readControls reads the tree's order: a view of the tree with only these links in it reads only them.
  const order = linkKeys.slice(0, MAX_CONTROLS);
  const { controls } = await readControls(page, { ...captured, snapshot: { ...captured.snapshot, order } });
  const inline = controls.filter((control) => control.role === "link" && control.inline).map((control) => control.key);
  return { inline, notScanned: linkKeys.length - order.length };
}

/** Calls the in-page function on the links and returns what it gives for each. */
async function callInPage<T>(cdp: CDPSession, group: string, objectIds: (string | undefined)[], full: boolean): Promise<T[]> {
  const { result: documentObject } = await cdp.send("Runtime.evaluate", { expression: "document", objectGroup: group });
  const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
    functionDeclaration: IN_PAGE_SOURCE,
    objectId: documentObject.objectId!,
    arguments: [{ value: { full } }, ...objectIds.map((objectId) => (objectId ? { objectId } : { value: null }))],
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error(`link cue facts failed in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  return result.value as T[];
}

/**
 * Forces each state on the links in turn, reads their cues, and clears it, in a session of its own
 * that is closed after (so the DOM and CSS domains stay off in the shared one). The forced states
 * are cleared in a `finally`, also when a read throws.
 */
async function readForcedStates(page: Page, cdp: CDPSession, group: string, backendIds: number[], objectIds: (string | undefined)[]) {
  const session: CDPSession = await page.context().newCDPSession(page);
  let nodeIds: number[] = [];
  const force = (forcedPseudoClasses: readonly string[]) =>
    Promise.all(nodeIds.filter((nodeId) => nodeId > 0).map((nodeId) => session.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [...forcedPseudoClasses] })));
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    await session.send("DOM.getDocument", { depth: 0 });
    nodeIds = (await session.send("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds: backendIds })).nodeIds;
    const states = {} as Record<keyof typeof FORCED_STATES, (LinkCueStyle | null)[]>;
    for (const state of Object.keys(FORCED_STATES) as (keyof typeof FORCED_STATES)[]) {
      await force(FORCED_STATES[state]);
      try {
        states[state] = await callInPage<LinkCueStyle | null>(cdp, group, objectIds, false);
      } finally {
        await force([]);
      }
    }
    return states;
  } finally {
    await session.send("CSS.disable").catch(() => undefined);
    await session.detach().catch(() => undefined);
  }
}

/**
 * Reads the view's links inside a sentence and their cues, keyed by `tree` (captured now when not
 * given). Sends no input: the hover and focus states are forced through CDP and cleared after.
 */
export async function readLinkCues(page: Page, tree?: CapturedTree): Promise<LinkCuesFacts> {
  const captured = tree ?? (await captureTree(page));
  const { inline, notScanned } = await inlineLinkKeys(page, captured);
  const linksNotRead = Math.max(0, inline.length - MAX_LINK_CUES) + notScanned;
  if (inline.length === 0) return { links: [], linksNotRead, linksNotJudged: 0 };
  const keys = inline.slice(0, MAX_LINK_CUES);
  const backendIds = keys.map((key) => captured.backendIdForKey.get(key)!);
  const cdp = await cdpSession(page);
  const group = `vedilo-link-cues-${Math.random().toString(36).slice(2)}`;
  try {
    const objectIds = await resolveNodes(cdp, backendIds, group);
    const rest = await callInPage<InPageRest>(cdp, group, objectIds, true);
    const states = await readForcedStates(page, cdp, group, backendIds, objectIds);
    const links: LinkCueFacts[] = [];
    let linksNotJudged = 0;
    rest.forEach((entry, index) => {
      // An image link isn't one; any other link that can't be judged is counted, never dropped.
      if (entry.skipped === "no-text") return;
      const hover = states.hover[index];
      const focus = states.focus[index];
      if (entry.skipped || !entry.style || !entry.around || !hover || !focus) {
        linksNotJudged++;
        return;
      }
      links.push({
        key: keys[index]!,
        rest: entry.style,
        hover,
        focus,
        around: entry.around,
        backgroundKnown: entry.unknown === undefined,
        ...(entry.unknown ? { unknown: entry.unknown } : { painted: entry.painted!, aroundPainted: entry.aroundPainted! }),
      });
    });
    return { links, linksNotRead, linksNotJudged };
  } finally {
    await release(cdp, group);
  }
}
