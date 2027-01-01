// The controls part of the view-facts probe (decision #95): for each interactive node of the tree, the
// label it shows and how its size is set, so judgment can test 2.5.3 Label in Name and 2.5.8 Target
// Size (Minimum). The label comes from the accessible-name sources Chromium returns, superseded ones
// too: the control's own contents, or the `label` elements tied to it. Its text is read from the DOM's
// visible text nodes, so text no one can see, text cut off, images of text and words an icon font
// draws as one glyph are marked, never guessed (decision #294). Whether an author rule sets a native
// control's width, height or padding is read through CDP `CSS.getMatchedStylesForNode`, in a session
// of its own that is closed after. It sends no input and changes nothing on the page.

import type { CDPSession, Page } from "playwright";
import type { A11ySnapshot, ControlFacts, ControlsFacts } from "@vedilo/shared";
import { cdpSession, release, resolveNodes } from "./cdp.ts";
import { scrubText } from "./scrub.ts";
import { captureTree, INTERACTIVE_ROLES, type CapturedTree } from "./snapshot.ts";

export const MAX_CONTROLS = 500;
const MAX_LABEL = 200;

/** `text` cut to at most `limit` characters, at the end of a word, so what is kept is whole words of it. */
function wholeWords(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit + 1);
  const space = cut.lastIndexOf(" ");
  return space > 0 ? cut.slice(0, space).trim() : "";
}

/** Roles of the nodes read: the interactive roles (a grid cell isn't a control of its own), and a toggle button. */
export const CONTROL_ROLES: ReadonlySet<string> = new Set([...INTERACTIVE_ROLES].filter((role) => role !== "gridcell").concat("togglebutton"));

/** CSS properties that set a box's size: an author rule with one of them takes the size from the browser. */
export const SIZING_PROPERTIES: ReadonlySet<string> = new Set([
  "width", "height", "min-width", "min-height", "max-width", "max-height",
  "inline-size", "block-size", "min-inline-size", "min-block-size", "max-inline-size", "max-block-size",
  // `all` resets padding, and with `initial` or `revert-layer` the rest: the author sets the size.
  "all",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "padding-inline", "padding-block", "padding-inline-start", "padding-inline-end", "padding-block-start", "padding-block-end",
]);

interface AXSource {
  type: string;
  value?: { value?: unknown };
  nativeSource?: string;
  nativeSourceValue?: { relatedNodes?: { backendDOMNodeId?: number }[] };
}

/** Where a control's label is read from: its `label` elements (by backend id), or its contents. */
type LabelSource = { from: "label"; labels: number[] } | { from: "contents"; value: string };

/**
 * The label source of a control from its name sources, in Chromium's order: the `label` elements
 * (labelfor, labelwrapped) when they give text, else its contents when its role takes a name from
 * them and they give text, else the `label` elements with no text (a hidden label: Chromium gives
 * none of its text), else the empty contents. Superseded sources count: the name may come from
 * somewhere else, and that is what 2.5.3 asks.
 */
export function labelSourceOf(sources: AXSource[] | undefined): LabelSource | null {
  let silentLabel: LabelSource | null = null;
  for (const source of sources ?? []) {
    if (source.type === "relatedElement" && source.nativeSource?.startsWith("label")) {
      const labels = (source.nativeSourceValue?.relatedNodes ?? []).flatMap((node) => (node.backendDOMNodeId !== undefined ? [node.backendDOMNodeId] : []));
      const text = typeof source.value?.value === "string" ? source.value.value : "";
      if (labels.length > 0 && text.trim() !== "") return { from: "label", labels };
      if (labels.length > 0) silentLabel ??= { from: "label", labels };
    }
    if (source.type === "contents") {
      const value = typeof source.value?.value === "string" ? source.value.value : "";
      return value.trim() === "" && silentLabel ? silentLabel : { from: "contents", value };
    }
  }
  return silentLabel;
}

interface InPageControl {
  /** Index of the control into the node arguments. */
  index: number;
  /** label: the label elements' indexes; contents: the control itself, with Chromium's text for an input button. */
  label: { from: "label"; roots: number[] } | { from: "contents"; value: string } | null;
}

interface InPageLabel {
  from: "contents" | "label";
  text: string;
  hidden: boolean;
  clipped: boolean;
  image: boolean;
  generated: boolean;
  icon: boolean;
  /** The text with the icons' words in place, as if they were text; the same as `text` when there is no icon. */
  textWithIcons: string;
}

interface InPageResult {
  index: number;
  shown: boolean;
  inline: boolean;
  /** A native form control, whose size the browser sets unless an author rule does. */
  native: boolean;
  pseudoHitArea: boolean;
  label?: InPageLabel;
}

/**
 * Runs in the page, with the nodes (null where one couldn't be resolved) after the options.
 * Self-contained: it is sent as source. Reads only.
 */
function controlsInPage(options: { controls: InPageControl[]; maxText: number }, ...nodes: (Node | null)[]): InPageResult[] {
  type Box = { left: number; top: number; right: number; bottom: number };
  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element) => {
    let style = styles.get(element);
    if (!style) {
      style = getComputedStyle(element);
      styles.set(element, style);
    }
    return style;
  };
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
  const textBoxes = (node: Text): Box[] => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0).map((rect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }));
  };
  const scroll = { x: window.scrollX, y: window.scrollY };
  const offPage = (boxes: Box[]) => boxes.every((box) => box.right + scroll.x <= 0 || box.bottom + scroll.y <= 0);
  const clips = (style: CSSStyleDeclaration) => style.overflowX !== "visible" || style.overflowY !== "visible" || style.clip !== "auto" || style.clipPath !== "none";
  /** An ancestor that clips to 1 px or less: the screen-reader-only pattern. */
  const clippedAway = (chain: Element[]) =>
    chain.some((element) => {
      if (!clips(styleOf(element))) return false;
      const box = boxOf(element);
      return box.right - box.left <= 1 || box.bottom - box.top <= 1;
    });
  const transparentColor = (style: CSSStyleDeclaration) => {
    const color = (style.webkitTextFillColor || style.color).replace(/\s+/g, "");
    return color === "transparent" || /^rgba\(\d+(\.\d+)?,\d+(\.\d+)?,\d+(\.\d+)?,0\)$/.test(color);
  };
  const invisible = (chain: Element[]) => styleOf(chain[0]!).visibility !== "visible" || chain.some((element) => Number.parseFloat(styleOf(element).opacity) === 0);

  const SKIPPED_TEXT_PARENTS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TITLE", "TEXTAREA", "OPTION", "OPTGROUP", "SELECT"]);
  /**
   * Every text node under `root` with more than whitespace, in document order, open shadow roots too.
   * When `afterBreak` is given, it gets each text node that a rendered `<br>` comes before (since the
   * previous text node): Chromium's name has a space for the line break.
   */
  const textNodesOf = (root: Node, limit: number, afterBreak?: Set<Text>): Text[] => {
    const out: Text[] = [];
    let broken = false;
    const visit = (from: Node) => {
      const walker = document.createTreeWalker(from, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let node: Node | null = walker.currentNode; node && out.length < limit; node = walker.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE) {
          const parent = node.parentElement;
          if ((node.textContent ?? "").trim() !== "" && !(parent && SKIPPED_TEXT_PARENTS.has(parent.tagName))) {
            out.push(node as Text);
            if (broken) afterBreak?.add(node as Text);
            broken = false;
          }
        } else if ((node as Element).tagName === "BR") {
          // A <br> the page lays out has a box; one hidden, itself or by an ancestor, has none.
          if ((node as Element).getClientRects().length > 0) broken = true;
        } else if ((node as Element).shadowRoot) visit((node as Element).shadowRoot!);
      }
    };
    visit(root);
    return out;
  };
  /**
   * Whether a shown text node is a word an icon font draws as a picture (decision #294): one run with
   * no space, of two characters or more, that is either
   * - written in ASCII letters, digits, `_` and `-` (as ligature icon names are), and drawn as one
   *   glyph: at most 1.5 em wide where its characters, each measured on its own in the same font, add up to a width over a quarter more or a fifth less (real text is within a few
   *   per cent of that sum, kerning and `fi` ligatures aside); this finds any ligature icon font
   *   once it is loaded. A word in another script or an emoji is never tried this way: shaping (Arabic
   *   joins, Devanagari conjuncts, emoji sequences) makes real text narrower than its characters too;
   * - or, for a font that isn't loaded (it is then laid out as plain letters), a lower-case icon name
   *   (a–z, 0–9, _) in a `mat-icon` element, under a `material-icons…` or `material-symbols…` class
   *   up to the label root, or set in a "Material Icons…" or "Material Symbols…" font.
   */
  const ICON_NAME = /^[a-z0-9_]+$/;
  const ICON_WORD = /^[A-Za-z0-9_-]+$/;
  const ICON_CLASS = /(^|\s)material-(icons|symbols)(\s|-|$)/;
  const ICON_FAMILY = /^\s*["']?material (icons|symbols)\b/i;
  let measure: CanvasRenderingContext2D | null | undefined;
  const iconRun = (node: Text, chain: Element[], root: Element): boolean => {
    const whole = node.textContent ?? "";
    const word = whole.trim();
    const characters = [...word];
    if (characters.length < 2 || /\s/.test(word)) return false;
    const style = styleOf(chain[0]!);
    const upTo = chain.indexOf(root);
    const hinted =
      ICON_FAMILY.test(style.fontFamily) ||
      (upTo >= 0 ? chain.slice(0, upTo + 1) : chain).some((element) => element.tagName === "MAT-ICON" || ICON_CLASS.test(element.getAttribute("class") ?? ""));
    if (hinted && ICON_NAME.test(word)) return true;
    if (!ICON_WORD.test(word)) return false;
    const em = parseFloat(style.fontSize);
    if (!(em > 0)) return false;
    // The laid-out width of the word, without the spaces around it, a transform's scale or letter spacing.
    const range = document.createRange();
    const start = whole.indexOf(word);
    range.setStart(node, start);
    range.setEnd(node, start + word.length);
    const boxes = Array.from(range.getClientRects());
    const parent = chain[0]!;
    const scale = parent instanceof HTMLElement && parent.offsetWidth > 0 ? parent.getBoundingClientRect().width / parent.offsetWidth : 1;
    const spacing = parseFloat(style.letterSpacing);
    const drawn = boxes.reduce((total, box) => total + box.right - box.left, 0) / (scale > 0 ? scale : 1) - (Number.isFinite(spacing) ? spacing * characters.length : 0);
    if (drawn > 1.5 * em) return false;
    measure ??= document.createElement("canvas").getContext("2d");
    if (!measure) return false;
    measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    // Any caps variant (all-small-caps, petite-caps, unicase…), which the font shorthand can't carry.
    measure.fontVariantCaps = style.fontVariantCaps as CanvasFontVariantCaps;
    const transform = style.textTransform;
    const shown = characters.map((character, index) =>
      transform === "uppercase" || (transform === "capitalize" && index === 0) ? character.toUpperCase() : transform === "lowercase" ? character.toLowerCase() : character,
    );
    const apart = shown.reduce((total, character) => total + measure!.measureText(character).width, 0);
    return drawn < 0.8 * apart || drawn > 1.25 * apart;
  };
  const elementsOf = (root: Element): Element[] => [root, ...Array.from(root.querySelectorAll("*"))];

  const INLINE_DISPLAYS = new Set(["inline", "contents"]);
  const blockOf = (node: Node): Element | null => {
    for (let current = flatParent(node); current; current = flatParent(current)) if (!INLINE_DISPLAYS.has(styleOf(current).display)) return current;
    return null;
  };

  /** Text of one label root that is shown, with what is hidden, cut off, an image or generated in it. */
  const VALUE_BUTTONS = new Set(["submit", "button", "reset"]);
  const readLabel = (roots: Element[], control: Element, from: "contents" | "label", value: string): InPageLabel => {
    const label: InPageLabel = { from, text: "", hidden: false, clipped: false, image: false, generated: false, icon: false, textWithIcons: "" };
    if (from === "contents" && control instanceof HTMLInputElement) {
      if (control.type === "image") label.image = true;
      else if (VALUE_BUTTONS.has(control.type)) label.text = label.textWithIcons = control.value || value;
      return label;
    }
    // The texts shown, each with its block and whether a line break comes before it, joined below.
    const shownTexts: { text: string; block: Element; lineBreak: boolean; icon: boolean }[] = [];
    for (const root of roots) {
      // Each label element is a text of its own, as Chromium joins them.
      if (shownTexts.length > 0) shownTexts.push({ text: " ", block: root, lineBreak: false, icon: false });
      const afterBreak = new Set<Text>();
      // A line break since the last text shown: a text hidden after it still leaves the break.
      let lineBreak = false;
      for (const node of textNodesOf(root, 400, afterBreak)) {
        const parent = flatParent(node);
        if (afterBreak.has(node)) lineBreak = true;
        if (!parent) continue;
        // The control inside its own label: its text is its own, not the label's.
        if (from === "label" && control.contains(node)) continue;
        const boxes = textBoxes(node);
        const chain = chainOf(parent);
        const tiny = boxes.length === 0 || boxes.every((box) => box.right - box.left <= 1 || box.bottom - box.top <= 1);
        if (tiny || clippedAway(chain) || offPage(boxes) || transparentColor(styleOf(parent)) || invisible(chain)) {
          label.hidden = true;
          continue;
        }
        // An icon's word is a picture, not text the user reads: it is left out of the label's text.
        const icon = iconRun(node as Text, chain, root);
        if (icon) label.icon = true;
        shownTexts.push({ text: node.textContent ?? "", block: blockOf(node) ?? parent, lineBreak, icon });
        lineBreak = false;
        if (icon) continue;
        // Cut off: an ancestor that hides its overflow doesn't hold all of the text on that axis, or an
        // ellipsis shows. A scroll box (auto, scroll) only scrolls the text away, so it doesn't count.
        const hides = (overflow: string) => overflow === "hidden" || overflow === "clip";
        const cut = chain.some((element) => {
          const style = styleOf(element);
          if (style.textOverflow === "ellipsis" && element.scrollWidth > element.clientWidth + 1) return true;
          const across = hides(style.overflowX);
          const down = hides(style.overflowY);
          if (!across && !down) return false;
          const box = boxOf(element);
          return boxes.some((text) => (across && (text.left < box.left - 1 || text.right > box.right + 1)) || (down && (text.top < box.top - 1 || text.bottom > box.bottom + 1)));
        });
        if (cut) label.clipped = true;
      }
      for (const element of elementsOf(root)) {
        if (from === "label" && control.contains(element)) continue;
        for (const pseudo of ["::before", "::after"]) {
          const content = getComputedStyle(element, pseudo).content;
          if (content === "none" || content === "normal") continue;
          if (/url\(|image-set\(|gradient\(/.test(content)) label.image = true;
          if (/attr\(|counter/.test(content) || /"[^"]*[\p{L}\p{N}][^"]*"/u.test(content)) label.generated = true;
        }
        const box = boxOf(element);
        if (box.right - box.left <= 1 || box.bottom - box.top <= 1) continue;
        const alt =
          element instanceof HTMLImageElement ? element.alt :
          element instanceof HTMLInputElement && element.type === "image" ? element.alt :
          element instanceof SVGSVGElement ? (element.getAttribute("aria-label") ?? element.querySelector(":scope > title")?.textContent ?? "") :
          element.getAttribute("role") === "img" ? (element.getAttribute("aria-label") ?? "") : "";
        if (alt.trim() !== "") label.image = true;
      }
    }
    /** The texts joined: a new block or a line break between two is a space, as in Chromium's name. */
    const joined = (withIcons: boolean): string => {
      let out = "";
      let lastBlock: Element | null = null;
      let lineBreak = false;
      for (const shown of shownTexts) {
        lineBreak ||= shown.lineBreak;
        if (shown.icon && !withIcons) continue;
        const apart = lastBlock !== null && (lastBlock !== shown.block || lineBreak);
        out += `${apart ? " " : ""}${shown.text}`;
        lastBlock = shown.block;
        lineBreak = false;
      }
      return out.replace(/\s+/g, " ").trim().slice(0, options.maxText);
    };
    label.text = joined(false);
    label.textWithIcons = joined(true);
    return label;
  };

  const NATIVE_FIELDS = new Set(["INPUT", "SELECT", "TEXTAREA"]);
  const NOT_TEXT = "img, svg, picture, video, canvas, object, embed, iframe";
  const CONTROL_SELECTOR = "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable], [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=option]";
  /** Whether `node` is inside a control below `block`. */
  const inControl = (node: Node, block: Element) => {
    for (let current = flatParent(node); current && current !== block; current = flatParent(current)) if (current.matches(CONTROL_SELECTOR)) return true;
    return false;
  };

  /** Text of `block`'s own lines, outside `element` and any other control, with a letter or digit, that is laid out. */
  const sentenceTexts = (element: Element, block: Element): Text[] =>
    textNodesOf(block, 500).filter((node) => {
      const parent = flatParent(node);
      if (!parent || element.contains(node) || inControl(node, block) || blockOf(node) !== block) return false;
      return /[\p{L}\p{N}]/u.test(node.textContent ?? "") && textBoxes(node).length > 0;
    });

  /**
   * Whether an inline-level box is as high as a line of the sentence it sits in.
   * A set line-height is read from the block (within half a pixel). `normal` has no number, and its
   * line box holds the font's line gap, which no text box shows, so no pixel tolerance fits every font
   * (FreeSans 16 px: an inline-block 18 px high on 16 px text). So under `normal` the styles are
   * compared: the control takes its height from the same line when its line-height is `normal` too, its
   * font size and family are the block's, and it has no top or bottom padding or border. Its height must
   * then be at least its own text's and at most a line gap more (0.3 em, and 1 px for rounding), so a set
   * height doesn't pass; a box with no text of its own (an icon button) is never sized by the line.
   */
  const fillsLine = (element: Element, box: Box, block: Element, sentence: Text[]) => {
    const height = box.bottom - box.top;
    const blockStyle = styleOf(block);
    if (blockStyle.lineHeight === "normal") {
      const own = styleOf(element);
      const sameLine =
        own.lineHeight === "normal" && own.fontSize === blockStyle.fontSize && own.fontFamily === blockStyle.fontFamily &&
        [own.paddingTop, own.paddingBottom, own.borderTopWidth, own.borderBottomWidth].every((width) => parseFloat(width) === 0);
      if (!sameLine) return false;
      const heightsOf = (nodes: Text[]) => nodes.flatMap((node) => textBoxes(node).map((text) => text.bottom - text.top));
      const lines = heightsOf(sentence);
      const lineGap = 0.3 * parseFloat(own.fontSize) + 1;
      return heightsOf(textNodesOf(element, 50)).some(
        (text) => height >= text - 0.5 && height <= text + lineGap && lines.some((line) => Math.abs(line - text) <= 0.5),
      );
    }
    const lineHeight = parseFloat(blockStyle.lineHeight);
    return Number.isFinite(lineHeight) && Math.abs(height - lineHeight) <= 0.5;
  };

  return options.controls.map((entry) => {
    const element = nodes[entry.index];
    if (!(element instanceof Element)) return { index: entry.index, shown: false, inline: false, native: false, pseudoHitArea: false };
    const style = styleOf(element);
    const chain = chainOf(element);
    const box = boxOf(element);
    const shown =
      box.right - box.left > 1 && box.bottom - box.top > 1 && style.visibility === "visible" && style.pointerEvents !== "none" &&
      !element.closest("[inert]") && !invisible(chain) && !clippedAway(chain.slice(1)) && !offPage([box]);

    // In a sentence: laid out inline in a block whose own lines (not a block inside it) hold text with a
    // letter or digit outside any control. An inline-level box (inline-block, inline-flex) counts only
    // when its height is a line of that block: its size is set by the sentence's lines.
    let inline = false;
    const block = style.display === "inline" || style.display.startsWith("inline-") ? blockOf(element) : null;
    if (block) {
      const sentence = sentenceTexts(element, block);
      inline = sentence.length > 0 && (style.display === "inline" || fillsLine(element, box, block, sentence));
    }

    const native =
      (NATIVE_FIELDS.has(element.tagName) && !(element instanceof HTMLInputElement && (element.type === "hidden" || element.type === "image"))) ||
      (element.tagName === "BUTTON" && element.querySelector(NOT_TEXT) === null);
    const pseudoHitArea = ["::before", "::after"].some((pseudo) => {
      const own = getComputedStyle(element, pseudo);
      return own.content !== "none" && own.content !== "normal" && (own.position === "absolute" || own.position === "fixed");
    });

    const result: InPageResult = { index: entry.index, shown, inline, native, pseudoHitArea };
    if (entry.label?.from === "label") {
      const roots = entry.label.roots.map((index) => nodes[index]).filter((node): node is Element => node instanceof Element);
      if (roots.length > 0) result.label = readLabel(roots, element, "label", "");
    } else if (entry.label?.from === "contents") {
      result.label = readLabel([element], element, "contents", entry.label.value);
    }
    return result;
  });
}

/** The in-page function as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
const IN_PAGE_SOURCE = `function (...args) { const __name = (target) => target; return (${controlsInPage.toString()}).apply(this, args); }`;

/** Whether a matched style set by the author (a style sheet, the style attribute or an HTML attribute) sets a sizing property. */
interface MatchedStyles {
  inlineStyle?: { cssProperties: CssProperty[] };
  attributesStyle?: { cssProperties: CssProperty[] };
  matchedCSSRules?: { rule: { origin: string; style: { cssProperties: CssProperty[] } } }[];
}
interface CssProperty {
  name: string;
  disabled?: boolean;
  parsedOk?: boolean;
}

export function authorSetsSize(matched: MatchedStyles): boolean {
  const sets = (properties: CssProperty[] | undefined) => (properties ?? []).some((property) => SIZING_PROPERTIES.has(property.name) && property.disabled !== true && property.parsedOk !== false);
  if (sets(matched.inlineStyle?.cssProperties) || sets(matched.attributesStyle?.cssProperties)) return true;
  return (matched.matchedCSSRules ?? []).some(({ rule }) => rule.origin === "regular" && sets(rule.style.cssProperties));
}

/**
 * Which of the elements (by backend id) an author rule sizes, read in a session of its own that is
 * closed after, so the DOM and CSS domains stay off in the shared one. A node that can't be read
 * counts as author-sized: it is then never exempt as sized by the browser.
 */
async function authorSized(page: Page, backendIds: number[]): Promise<boolean[]> {
  if (backendIds.length === 0) return [];
  const session: CDPSession = await page.context().newCDPSession(page);
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    await session.send("DOM.getDocument", { depth: 0 });
    const { nodeIds } = await session.send("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds: backendIds });
    return await Promise.all(
      nodeIds.map(async (nodeId) => {
        if (!nodeId) return true;
        try {
          return authorSetsSize((await session.send("CSS.getMatchedStylesForNode", { nodeId })) as MatchedStyles);
        } catch {
          return true;
        }
      }),
    );
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/** Reads the labels and sizing of the view's interactive nodes. `tree` is the view's tree, captured now when not given. */
export async function readControls(page: Page, tree?: CapturedTree): Promise<ControlsFacts> {
  const captured = tree ?? (await captureTree(page));
  const snapshot: A11ySnapshot = captured.snapshot;
  const all = snapshot.order.filter((key) => {
    const node = snapshot.nodes[key]!;
    return captured.backendIdForKey.has(key) && (CONTROL_ROLES.has(node.role) || (node.dom?.clickSignals.length ?? 0) > 0);
  });
  const keys = all.slice(0, MAX_CONTROLS);
  if (keys.length === 0) return { controls: [], controlsNotRead: 0 };
  const cdp = await cdpSession(page);
  const { nodes: axNodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: { backendDOMNodeId?: number; name?: { sources?: AXSource[] } }[] };
  const sourcesFor = new Map(axNodes.flatMap((node) => (node.backendDOMNodeId !== undefined ? [[node.backendDOMNodeId, node.name?.sources] as const] : [])));

  // The node arguments: every control, then every label element, each once.
  const backendIds: number[] = keys.map((key) => captured.backendIdForKey.get(key)!);
  const argumentFor = new Map(backendIds.map((id, index) => [id, index]));
  const argumentOf = (backendId: number) => {
    let index = argumentFor.get(backendId);
    if (index === undefined) {
      index = backendIds.length;
      backendIds.push(backendId);
      argumentFor.set(backendId, index);
    }
    return index;
  };
  const controls: InPageControl[] = keys.map((key, index) => {
    const source = labelSourceOf(sourcesFor.get(captured.backendIdForKey.get(key)!));
    const label: InPageControl["label"] = !source ? null : source.from === "label" ? { from: "label", roots: source.labels.map(argumentOf) } : { from: "contents", value: source.value };
    return { index, label };
  });

  const group = `vedilo-controls-${Math.random().toString(36).slice(2)}`;
  try {
    const objectIds = await resolveNodes(cdp, backendIds, group);
    const { result: documentObject } = await cdp.send("Runtime.evaluate", { expression: "document", objectGroup: group });
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
      functionDeclaration: IN_PAGE_SOURCE,
      objectId: documentObject.objectId!,
      arguments: [{ value: { controls, maxText: MAX_LABEL * 2 } }, ...objectIds.map((objectId) => (objectId ? { objectId } : { value: null }))],
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(`control facts failed in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    const raw = result.value as InPageResult[];
    const natives = raw.filter((entry) => entry.native);
    const sized = await authorSized(page, natives.map((entry) => backendIds[entry.index]!));
    const authorSizedAt = new Map(natives.map((entry, at) => [entry.index, sized[at]!]));
    const facts: ControlFacts[] = raw.map((entry) => {
      const node = snapshot.nodes[keys[entry.index]!]!;
      const out: ControlFacts = {
        key: node.key,
        role: node.role,
        shown: entry.shown,
        inline: entry.inline,
        sizedBy: entry.native && authorSizedAt.get(entry.index) === false ? "browser" : "author",
        pseudoHitArea: entry.pseudoHitArea,
      };
      // A source with nothing in it (a checkbox's empty contents) gives no label.
      const nothing = entry.label && entry.label.text === "" && !entry.label.hidden && !entry.label.image && !entry.label.generated && !entry.label.icon;
      if (entry.label && !nothing) {
        const { icon, textWithIcons, ...shown } = entry.label;
        const text = scrubText(shown.text).replace(/\s+/g, " ").trim();
        out.label = { ...shown, text: text.slice(0, MAX_LABEL).trim(), cut: text.length > MAX_LABEL };
        if (icon) out.label = { ...out.label, icon: true, textWithIcons: wholeWords(scrubText(textWithIcons).replace(/\s+/g, " ").trim(), MAX_LABEL) };
      }
      return out;
    });
    return { controls: facts, controlsNotRead: all.length - keys.length };
  } finally {
    await release(cdp, group);
  }
}
