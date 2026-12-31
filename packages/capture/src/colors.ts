// The colours part of the view-facts probe (decision #94): for each visible piece of text, the colour
// it is painted in and the background behind it, and for each field and button what draws its
// boundary, so judgment can test 1.4.3 and 1.4.11. One read-only call in the top document: it walks
// the DOM (text the accessibility tree leaves out, such as a checkbox's label, is still text on the
// screen), reads computed styles and composites each background over its ancestors with their alpha
// and opacity. Where computed styles can't show what is painted (an image, a gradient, a filter, a
// blend mode, a text shadow, an inset box shadow, another element in the way) or the text is shown at
// another size than its computed one (a transform or zoom), the background is unknown, never guessed.
// It sends no input and changes nothing on the page. Field values are never read into the facts.

import type { Page } from "playwright";
import type { A11ySnapshot, BackgroundUnknownReason, BoundaryFacts, ColorFacts, Rgba, TextColorFacts } from "@vedilo/shared";
import { cdpSession, release, resolveNodes } from "./cdp.ts";
import { scrubText } from "./scrub.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";

export const MAX_COLOR_TEXTS = 1500;
export const MAX_BOUNDARIES = 300;
const MAX_TEXT = 80;

/** Roles whose boundary 1.4.11 asks about: fields, and buttons. */
export const BOUNDARY_FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "listbox", "checkbox", "radio", "switch"]);
export const BOUNDARY_BUTTON_ROLES = new Set(["button", "togglebutton"]);

interface InPageOptions {
  maxTexts: number;
  /** Indexes (into the node arguments) of the fields and buttons, with their kind and role. */
  controls: { index: number; kind: "field" | "button"; role: string }[];
}

interface InPageText extends Omit<TextColorFacts, "key"> {
  /** Index into the node arguments of the node it belongs to, or -1. */
  owner: number;
}

interface InPageResult {
  texts: InPageText[];
  textsNotRead: number;
  hiddenTexts: number;
  boundaries: (Omit<BoundaryFacts, "key" | "kind" | "role"> & { index: number })[];
}

/**
 * Runs in the page, with the snapshot's nodes (in snapshot order; null where one couldn't be
 * resolved) after the options. Self-contained: it is sent as source. Reads only.
 */
function colorsInPage(options: InPageOptions, ...nodes: (Node | null)[]): InPageResult {
  type Color = { r: number; g: number; b: number; a: number };
  type Box = { left: number; top: number; right: number; bottom: number };
  const WHITE: Color = { r: 255, g: 255, b: 255, a: 1 };
  const indexOf = new Map<Node, number>();
  nodes.forEach((node, index) => {
    if (node) indexOf.set(node, index);
  });
  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element) => {
    let style = styles.get(element);
    if (!style) {
      style = getComputedStyle(element);
      styles.set(element, style);
    }
    return style;
  };

  let canvasContext: OffscreenCanvasRenderingContext2D | null | undefined;
  const parseColor = (value: string): Color | null => {
    const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/.exec(value.trim());
    if (match) {
      const alpha = match[4] === undefined ? 1 : Number(match[4]) / (match[5] ? 100 : 1);
      return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: Math.min(1, alpha) };
    }
    if (value.trim() === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    // Any other colour syntax (oklch, color(), a named system colour): let a canvas paint it in sRGB.
    if (canvasContext === undefined) canvasContext = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true }) : null;
    if (!canvasContext || !CSS.supports("color", value)) return null;
    canvasContext.clearRect(0, 0, 1, 1);
    canvasContext.fillStyle = value;
    canvasContext.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvasContext.getImageData(0, 0, 1, 1).data;
    return { r: r!, g: g!, b: b!, a: a! / 255 };
  };

  /** `top` painted over `bottom`, straight (not premultiplied) alpha. */
  const over = (top: Color, bottom: Color): Color => {
    const a = top.a + bottom.a * (1 - top.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    const mix = (t: number, b: number) => (t * top.a + b * bottom.a * (1 - top.a)) / a;
    return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a };
  };
  const round = (color: Color): Color => ({ r: Math.round(color.r * 100) / 100, g: Math.round(color.g * 100) / 100, b: Math.round(color.b * 100) / 100, a: Math.round(color.a * 1000) / 1000 });

  /** The parent in the flat tree: the slot it is assigned to, its parent element, or its shadow root's host. */
  const flatParent = (node: Node): Element | null => {
    const slot = (node as Element | Text).assignedSlot;
    if (slot) return slot;
    if (node.parentElement) return node.parentElement;
    const parent = node.parentNode;
    return parent instanceof ShadowRoot ? parent.host : null;
  };
  const chainOf = (start: Element | null): Element[] => {
    const chain: Element[] = [];
    for (let element = start; element; element = flatParent(element)) chain.push(element);
    return chain;
  };
  const boxOf = (element: Element): Box => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  };
  const contains = (outer: Box, inner: Box) => inner.left >= outer.left - 1 && inner.top >= outer.top - 1 && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
  const overlaps = (one: Box, two: Box) => Math.min(one.right, two.right) - Math.max(one.left, two.left) > 2 && Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 2;
  const PSEUDOS = ["::before", "::after"];
  const pseudoPaints = new Map<Element, boolean>();
  const paintsPseudo = (element: Element) => {
    let paints = pseudoPaints.get(element);
    if (paints === undefined) {
      paints = PSEUDOS.some((pseudo) => {
        const style = getComputedStyle(element, pseudo);
        if (style.content === "none" || style.content === "normal") return false;
        return style.backgroundImage !== "none" || (parseColor(style.backgroundColor)?.a ?? 1) > 0;
      });
      pseudoPaints.set(element, paints);
    }
    return paints;
  };
  /**
   * An inset box shadow is drawn over the element's own background, under its content, so the colour
   * there isn't the background's. A transparent one (a framework's resting state) paints nothing.
   */
  const insetShadow = (style: CSSStyleDeclaration) =>
    style.boxShadow !== "none" &&
    style.boxShadow.split(/,(?![^(]*\))/).some((shadow) => {
      if (!/\binset\b/.test(shadow)) return false;
      const color = /[a-z-]+\([^)]*\)|#[0-9a-f]{3,8}\b|\b(?!inset\b)[a-z]+\b/i.exec(shadow)?.[0];
      return !color || (parseColor(color)?.a ?? 1) > 0;
    });
  /** Whether a transform, `scale` or `zoom` on any element of `chain` shows it at another size than its computed one. */
  const scaledChain = (chain: Element[]) =>
    chain.some((element) => {
      const style = styleOf(element);
      const zoom = Number.parseFloat(style.zoom);
      if (Number.isFinite(zoom) && zoom !== 1) return true;
      if (style.scale && style.scale !== "none" && style.scale.split(/\s+/).some((value) => Number.parseFloat(value) / (value.endsWith("%") ? 100 : 1) !== 1)) return true;
      if (style.transform === "none" || !style.transform) return false;
      const matrix = new DOMMatrixReadOnly(style.transform);
      return Math.abs(Math.hypot(matrix.a, matrix.b) - 1) > 0.01 || Math.abs(Math.hypot(matrix.c, matrix.d) - 1) > 0.01;
    });
  const canvasColor = (): Color | null => {
    const scheme = styleOf(document.documentElement).colorScheme;
    const dark = /\bdark\b/.test(scheme) && (!/\blight\b/.test(scheme) || matchMedia("(prefers-color-scheme: dark)").matches);
    return dark ? null : WHITE;
  };

  /**
   * What is painted at `target` by `chain` (innermost first): `top` (a text or border colour, or
   * null) over each element's background, through each element's opacity, over the canvas. An
   * element's background counts only while what is above it isn't yet opaque. `skipFirst` leaves the
   * first element's own background out (an outline is drawn outside it).
   */
  const paint = (chain: Element[], target: Box, top: Color | null, skipFirst = false) => {
    const unknown = new Set<string>();
    let background: Color = { r: 0, g: 0, b: 0, a: 0 };
    let painted = top;
    let opacity = 1;
    const root = document.documentElement;
    chain.forEach((element, index) => {
      const style = styleOf(element);
      if (style.filter !== "none" || (style.backdropFilter && style.backdropFilter !== "none")) unknown.add("filter");
      if (style.mixBlendMode !== "normal") unknown.add("blend-mode");
      const showsThrough = background.a < 0.999;
      const ownBox = !(skipFirst && index === 0) && style.display !== "contents";
      if (showsThrough && ownBox) {
        if (style.backgroundImage !== "none") unknown.add(style.backgroundImage.includes("gradient(") ? "gradient" : "image");
        if (paintsPseudo(element)) unknown.add("overlap");
        if (insetShadow(style)) unknown.add("shadow");
        const color = parseColor(style.backgroundColor);
        if (!color) unknown.add("color");
        else if (color.a > 0) {
          // The root and body backgrounds cover the canvas; any other box must hold what is measured.
          if (element !== root && element !== document.body && !contains(boxOf(element), target)) unknown.add("overlap");
          background = over(background, color);
          if (painted) painted = over(painted, color);
        }
      }
      const own = Number.parseFloat(style.opacity);
      if (own < 1) {
        opacity *= own;
        background = { ...background, a: background.a * own };
        if (painted) painted = { ...painted, a: painted.a * own };
      }
    });
    if (background.a < 0.999) {
      const canvas = canvasColor();
      if (!canvas) unknown.add("canvas");
      background = over(background, canvas ?? WHITE);
      if (painted) painted = over(painted, canvas ?? WHITE);
    }
    return { background: round(background), painted: painted ? round(painted) : null, opacity, unknown };
  };

  // Every element that paints something of its own, with its box, for the overlap test.
  const REPLACED = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "OBJECT", "EMBED", "svg"]);
  const SKIPPED_TEXT_PARENTS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TITLE", "TEXTAREA", "OPTION", "OPTGROUP", "SELECT"]);
  const painters: { element: Element; box: Box }[] = [];
  const textNodes: Text[] = [];
  const visit = (root: Node) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) {
        const parent = node.parentElement;
        if ((node.textContent ?? "").trim() !== "" && !(parent && SKIPPED_TEXT_PARENTS.has(parent.tagName))) textNodes.push(node as Text);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const element = node as Element;
      const style = styleOf(element);
      if (style.display !== "contents" && style.visibility === "visible" && Number.parseFloat(style.opacity) > 0) {
        const paints = REPLACED.has(element.tagName) || style.backgroundImage !== "none" || (parseColor(style.backgroundColor)?.a ?? 0) > 0;
        if (paints) {
          const box = boxOf(element);
          if (box.right - box.left > 0 && box.bottom - box.top > 0) painters.push({ element, box });
        }
      }
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  if (document.documentElement) visit(document.documentElement);

  /** Elements other than `chain` and `own`'s descendants that paint over or under any of `boxes`. */
  const overlapped = (boxes: Box[], chain: Element[], own: Element | null) => {
    const around = new Set(chain);
    return painters.some(({ element, box }) => !around.has(element) && !(own && own !== element && own.contains(element)) && boxes.some((target) => overlaps(box, target)));
  };

  const disabledAt = (element: Element | null) => {
    if (!element) return false;
    if (element.closest(":disabled, [aria-disabled='true']")) return true;
    const label = element.closest("label");
    return Boolean(label?.control?.matches(":disabled"));
  };
  const weightOf = (style: CSSStyleDeclaration) => {
    const weight = Number.parseFloat(style.fontWeight);
    return Number.isFinite(weight) ? weight : style.fontWeight === "bold" ? 700 : 400;
  };
  /** The node in the tree a text belongs to: itself, or the nearest element in the tree (a label's: its control). */
  const ownerOf = (node: Node): number => {
    for (let current: Node | null = node; current; current = flatParent(current)) {
      const own = indexOf.get(current);
      if (current instanceof HTMLLabelElement && current.control && indexOf.has(current.control)) return indexOf.get(current.control)!;
      if (own !== undefined) return own;
    }
    return -1;
  };
  const textEffects = (chain: Element[]) => {
    const style = styleOf(chain[0]!);
    return style.textShadow !== "none" || Number.parseFloat(style.webkitTextStrokeWidth || "0") > 0;
  };
  const filledByBackground = (chain: Element[]) => chain.find((element) => styleOf(element).backgroundClip === "text" || styleOf(element).webkitBackgroundClip === "text");

  const texts: InPageText[] = [];
  let hiddenTexts = 0;
  let textsNotRead = 0;
  const visibleTexts: Text[] = [];
  /** Past the cap a visible text is only counted: it isn't painted, so a long page costs no more than the cap. */
  const full = () => {
    if (texts.length < options.maxTexts) return false;
    textsNotRead++;
    return true;
  };
  const scroll = { x: window.scrollX, y: window.scrollY };

  /** Judges what is painted for a text in `chain` at `boxes`, with `color` (and, for a placeholder, the pseudo-element's own opacity). */
  const describeText = (chain: Element[], boxes: Box[], fill: Color, own: Element | null, extraOpacity = 1) => {
    const bounds = boxes.reduce((all, box) => ({ left: Math.min(all.left, box.left), top: Math.min(all.top, box.top), right: Math.max(all.right, box.right), bottom: Math.max(all.bottom, box.bottom) }));
    const top = extraOpacity < 1 ? { ...fill, a: fill.a * extraOpacity } : fill;
    const result = paint(chain, bounds, top);
    const unknown = result.unknown;
    if (textEffects(chain)) unknown.add("text-shadow");
    if (overlapped(boxes, chain, own)) unknown.add("overlap");
    if (scaledChain(chain)) unknown.add("scaled");
    return { result, unknown, opacity: result.opacity * extraOpacity };
  };

  for (const node of textNodes) {
    const parent = flatParent(node);
    if (!parent) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const boxes = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0).map((rect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }));
    const chain = chainOf(parent);
    const style = styleOf(parent);
    const gradientFill = filledByBackground(chain);
    const fill = parseColor(style.webkitTextFillColor || style.color);
    const tiny = boxes.length === 0 || boxes.every((box) => box.right - box.left <= 1 || box.bottom - box.top <= 1);
    const clipped = chain.some((element) => {
      const own = styleOf(element);
      if (own.overflow === "visible" && own.clip === "auto" && own.clipPath === "none") return false;
      const box = boxOf(element);
      return box.right - box.left <= 1 || box.bottom - box.top <= 1;
    });
    const offPage = boxes.every((box) => box.right + scroll.x <= 0 || box.bottom + scroll.y <= 0);
    const transparentText = fill !== null && fill.a === 0 && !gradientFill;
    const invisible = style.visibility !== "visible" || chain.some((element) => Number.parseFloat(styleOf(element).opacity) === 0);
    if (tiny || clipped || offPage || transparentText || invisible) {
      hiddenTexts++;
      continue;
    }
    visibleTexts.push(node);
    if (full()) continue;
    const base = { kind: "text" as const, text: (node.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200), fontSizePx: Number.parseFloat(style.fontSize), fontWeight: weightOf(style), disabled: disabledAt(parent), owner: ownerOf(node) };
    if (!fill || parent instanceof SVGElement) {
      texts.push({ ...base, color: { r: 0, g: 0, b: 0, a: 0 }, opacity: 1, backgroundKnown: false, unknown: [parent instanceof SVGElement ? "svg" : "color"] as BackgroundUnknownReason[] });
      continue;
    }
    const { result, unknown, opacity } = describeText(chain, boxes, fill, null);
    if (gradientFill) unknown.add(styleOf(gradientFill).backgroundImage.includes("gradient(") ? "gradient" : "image");
    texts.push({ ...base, color: round(fill), opacity, ...known(result, unknown) });
  }

  function known(result: { background: Color; painted: Color | null }, unknown: Set<string>) {
    if (unknown.size > 0) return { backgroundKnown: false, unknown: [...unknown].sort() as BackgroundUnknownReason[] };
    return { backgroundKnown: true, painted: result.painted!, background: result.background };
  }

  // Fields: a shown placeholder, a shown value (kept only as "" so no value leaves the page), and what a select or an input button shows.
  const VALUE_BUTTONS = new Set(["submit", "button", "reset"]);
  const NO_TEXT_INPUTS = new Set(["hidden", "checkbox", "radio", "range", "color", "file", "image"]);
  const controlShown = (element: Element, box: Box) => box.right - box.left > 1 && box.bottom - box.top > 1 && styleOf(element).visibility === "visible" && chainOf(element).every((each) => Number.parseFloat(styleOf(each).opacity) > 0);
  const fields = Array.from(new Set(nodes.filter((node): node is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement)));
  for (const field of fields) {
    const type = field instanceof HTMLInputElement ? field.type : "";
    if (NO_TEXT_INPUTS.has(type)) continue;
    const box = boxOf(field);
    if (!controlShown(field, box)) continue;
    const chain = chainOf(field);
    const style = styleOf(field);
    const owner = indexOf.get(field) ?? -1;
    const disabled = disabledAt(field);
    let kind: "placeholder" | "value" | null = null;
    let text = "";
    let shown: CSSStyleDeclaration = style;
    let extraOpacity = 1;
    if (field instanceof HTMLSelectElement) {
      if (field.multiple || field.size > 1) continue; // a list box: its options are its own text
      kind = "value";
      text = field.selectedOptions[0]?.textContent ?? "";
    } else if (VALUE_BUTTONS.has(type)) {
      kind = "value";
      text = (field as HTMLInputElement).value;
    } else if ((field as HTMLInputElement | HTMLTextAreaElement).value !== "") {
      kind = "value";
    } else if ((field.getAttribute("placeholder") ?? "").trim() !== "") {
      kind = "placeholder";
      text = field.getAttribute("placeholder") ?? "";
      shown = getComputedStyle(field, "::placeholder");
      extraOpacity = Number.parseFloat(shown.opacity);
      if (!(extraOpacity > 0)) continue;
    }
    if (!kind) continue;
    const fill = parseColor(shown.webkitTextFillColor || shown.color);
    if (fill?.a === 0 || full()) continue;
    const base = { kind, text: text.replace(/\s+/g, " ").trim().slice(0, 200), fontSizePx: Number.parseFloat(shown.fontSize), fontWeight: weightOf(shown), disabled, owner };
    if (!fill) {
      texts.push({ ...base, color: { r: 0, g: 0, b: 0, a: 0 }, opacity: 1, backgroundKnown: false, unknown: ["color"] });
      continue;
    }
    const { result, unknown, opacity } = describeText(chain, [box], fill, field, extraOpacity);
    // A select's arrow or a field's icon is often a background image that doesn't repeat; it isn't behind the text.
    if (style.backgroundImage !== "none" && /^no-repeat(, no-repeat)*$/.test(style.backgroundRepeat) && (parseColor(style.backgroundColor)?.a ?? 0) >= 0.999) {
      unknown.delete("image");
      unknown.delete("gradient");
    }
    texts.push({ ...base, color: round(fill), opacity, ...known(result, unknown) });
  }

  // Boundaries (1.4.11): each field and button's border sides and outline, its fill and the background around it.
  const SIDES = ["top", "right", "bottom", "left"] as const;
  const boundaries: InPageResult["boundaries"] = [];
  for (const control of options.controls) {
    const element = nodes[control.index];
    if (!(element instanceof Element)) continue;
    const box = boxOf(element);
    if (!controlShown(element, box)) continue;
    const style = styleOf(element);
    const chain = chainOf(element);
    const parentChain = chain.slice(1);
    const unknown = new Set<string>();
    const fillPaint = paint(chain, box, null);
    const adjacentPaint = paint(parentChain, box, null);
    for (const reason of [...fillPaint.unknown, ...adjacentPaint.unknown]) unknown.add(reason);
    if (style.backgroundImage !== "none" && /^no-repeat(, no-repeat)*$/.test(style.backgroundRepeat) && (parseColor(style.backgroundColor)?.a ?? 0) >= 0.999 && !adjacentPaint.unknown.has("image") && !adjacentPaint.unknown.has("gradient")) {
      unknown.delete("image");
      unknown.delete("gradient");
    }
    if (overlapped([box], chain, element)) unknown.add("overlap");
    const edges: BoundaryFacts["edges"] = [];
    for (const side of SIDES) {
      const width = Number.parseFloat(style.getPropertyValue(`border-${side}-width`));
      const lineStyle = style.getPropertyValue(`border-${side}-style`);
      const color = parseColor(style.getPropertyValue(`border-${side}-color`));
      if (!(width > 0) || lineStyle === "none" || lineStyle === "hidden") continue;
      if (!color) {
        unknown.add("color");
        continue;
      }
      if (color.a === 0) continue;
      edges.push({ side, widthPx: width, painted: paint(chain, box, color).painted! });
    }
    const outlineWidth = Number.parseFloat(style.outlineWidth);
    const outlineColor = parseColor(style.outlineColor);
    if (outlineWidth > 0 && style.outlineStyle !== "none" && outlineColor && outlineColor.a > 0) edges.push({ side: "outline", widthPx: outlineWidth, painted: paint(chain, box, outlineColor, true).painted! });
    const valueButton = element instanceof HTMLInputElement && VALUE_BUTTONS.has(element.type) && element.value.trim() !== "";
    const hasText = valueButton || visibleTexts.some((text) => element.contains(text));
    const facts = {
      index: control.index,
      disabled: disabledAt(element),
      nativeAppearance: style.appearance !== "none",
      hasText,
      shadow: style.boxShadow !== "none",
    };
    if (unknown.size > 0) boundaries.push({ ...facts, edges: [], backgroundKnown: false, unknown: [...unknown].sort() as BackgroundUnknownReason[] });
    else boundaries.push({ ...facts, edges, fill: fillPaint.background, adjacent: adjacentPaint.background, backgroundKnown: true });
  }
  return { texts, textsNotRead, hiddenTexts, boundaries };
}

/**
 * The in-page function as sent. A loader that keeps function names (esbuild's keepNames, which some
 * test runners turn on) puts `__name(...)` calls into the compiled source, and the page has no
 * `__name`: the wrapper gives it one that does nothing.
 */
const IN_PAGE_SOURCE = `function (...args) { const __name = (target) => target; return (${colorsInPage.toString()}).apply(this, args); }`;

/** Reads the colours of the view's text and controls. `tree` is the view's tree, captured now when not given. */
export async function readColors(page: Page, tree?: CapturedTree): Promise<ColorFacts> {
  const captured = tree ?? (await captureTree(page));
  const snapshot: A11ySnapshot = captured.snapshot;
  const keys = snapshot.order.filter((key) => captured.backendIdForKey.has(key));
  const cdp = await cdpSession(page);
  const group = `vedilo-colors-${Math.random().toString(36).slice(2)}`;
  try {
    const objectIds = await resolveNodes(cdp, keys.map((key) => captured.backendIdForKey.get(key)!), group);
    const controls: InPageOptions["controls"] = [];
    keys.forEach((key, index) => {
      const role = snapshot.nodes[key]!.role;
      const kind = BOUNDARY_FIELD_ROLES.has(role) ? "field" : BOUNDARY_BUTTON_ROLES.has(role) ? "button" : null;
      if (kind && objectIds[index]) controls.push({ index, kind, role });
    });
    const { result: documentObject } = await cdp.send("Runtime.evaluate", { expression: "document", objectGroup: group });
    const options: InPageOptions = { maxTexts: MAX_COLOR_TEXTS, controls: controls.slice(0, MAX_BOUNDARIES) };
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
      functionDeclaration: IN_PAGE_SOURCE,
      objectId: documentObject.objectId!,
      arguments: [{ value: options }, ...objectIds.map((objectId) => (objectId ? { objectId } : { value: null }))],
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(`colour facts failed in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    const raw = result.value as InPageResult;
    const controlAt = new Map(controls.map((control) => [control.index, control]));
    return {
      texts: raw.texts.map(({ owner, text, ...rest }) => ({ ...(owner >= 0 ? { key: keys[owner]! } : {}), ...rest, text: scrubText(text).slice(0, MAX_TEXT).trim() })),
      textsNotRead: raw.textsNotRead,
      hiddenTexts: raw.hiddenTexts,
      boundaries: raw.boundaries.map(({ index, ...rest }) => ({ key: keys[index]!, kind: controlAt.get(index)!.kind, role: controlAt.get(index)!.role, ...rest })),
      boundariesNotRead: Math.max(0, controls.length - MAX_BOUNDARIES),
    };
  } finally {
    await release(cdp, group);
  }
}
