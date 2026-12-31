// Perceive, step 1 of discovery (architecture brief, "Discovery"): what is visible on screen but
// missing from the accessibility tree is recorded as a candidate. A candidate is never a finding:
// no check reads this list, it carries no verdict and no rule, and it only tells a person (and
// later the approval proposal) where the tree and the screen disagree.
//
// "Missing from the tree" means the element has no accessibility node that says what it is: no
// node, an ignored one, or an unnamed generic or presentational one (Chromium gives most divs a
// `generic` node, which tells a screen reader nothing). Such an element is listed only when it also
// looks like something, by one of these cues:
//   - text-not-in-tree: it shows text of its own and none of that text is in the tree
//   - pointer-cursor:   a pointer cursor starts at it (it isn't inherited from its parent)
//   - focusable:        it has a tabindex of 0 or more
//   - styled-box:       it draws a box (background, border or shadow) around plain text
// Pointer, focusable and styled-box need text or a size of at least 16 by 16 px, so decorative
// empty boxes stay out. The parts of an exposed control are the control's, so nothing inside a
// button, link, field and the like is listed, and once an element is listed its descendants are
// not. Only the main frame is walked: frames get no candidates in v1. Open shadow roots are walked,
// as the tree reads them too.
//
// Page text is data: the excerpt is capped and scrubbed, and the id is built from the element's
// position among its siblings, never from page text.

import { createHash } from "node:crypto";
import type { Page } from "playwright";
import type { Bounds } from "@vedilo/shared";
import { callWithObjects, cdpSession, release, resolveNodes } from "./cdp.ts";
import { normalizeLabel } from "./keys.ts";
import { scrubText } from "./scrub.ts";

export type CandidateCue = "text-not-in-tree" | "pointer-cursor" | "focusable" | "styled-box";

export interface Candidate {
  /** Stable while the page's structure is unchanged: a hash of the element's place in the DOM. */
  id: string;
  tag: string;
  /** The element's visible text, whitespace collapsed, scrubbed and capped at EXCERPT_LIMIT characters. */
  text: string;
  /** Page coordinates, like a snapshot node's bounds. */
  bounds: Bounds;
  cues: CandidateCue[];
}

interface AXNode {
  ignored: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  backendDOMNodeId?: number;
}

interface RawCandidate {
  path: string;
  tag: string;
  text: string;
  rect: [number, number, number, number];
  cues: CandidateCue[];
}

export const EXCERPT_LIMIT = 80;
// How much text the page call reads per element. The cut drops the word it lands in, so no email or
// code reaches the scrubber cut in half.
const TEXT_READ_LIMIT = 500;
const TAG = /^[a-z][a-z0-9-]*$/;
const CUES = new Set<string>(["text-not-in-tree", "pointer-cursor", "focusable", "styled-box"]);
// Roles that tell a screen reader nothing when the node has no name.
const EMPTY_ROLES = new Set(["generic", "none", "presentation", "StaticText", "InlineTextBox"]);
// An exposed control owns everything inside it. Not snapshot.ts's INTERACTIVE_ROLES: that list says
// which nodes a keyboard user can act on, this one which nodes own what is drawn inside them, so it
// adds PopUpButton (Chromium's role for a <select>, whose options are drawn inside it).
const CONTROL_ROLES = [
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "slider", "spinbutton",
  "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem", "gridcell", "PopUpButton",
];

// Arguments: the document, then the elements with a meaningful node (their roles in ROLES, same
// order), then the text nodes that are in the tree. Reads only; it never changes the page.
const WALK = (roles: string[]) => `function () {
  const doc = arguments[0];
  const roles = ${JSON.stringify(roles)};
  const controls = new Set(${JSON.stringify(CONTROL_ROLES)});
  const exposed = new Map();
  const exposedText = new Set();
  for (let i = 1; i < arguments.length; i++) {
    const node = arguments[i];
    if (!node) continue;
    if (i <= roles.length) exposed.set(node, roles[i - 1]);
    else exposedText.add(node);
  }
  const parentOf = (node) => node.parentNode instanceof ShadowRoot ? node.parentNode.host : node.parentElement;
  // Ancestors of exposed elements, and ancestors of exposed controls.
  const holdsExposed = new Set();
  const holdsControl = new Set();
  for (const [element, role] of exposed) {
    const isControl = controls.has(role);
    for (let up = parentOf(element); up; up = parentOf(up)) {
      if (holdsExposed.has(up) && (!isControl || holdsControl.has(up))) break;
      holdsExposed.add(up);
      if (isControl) holdsControl.add(up);
    }
  }
  const pathOf = (element) => {
    const parts = [];
    for (let node = element; node && node !== doc.documentElement; ) {
      const parent = node.parentNode;
      if (!parent) break;
      parts.push(node.tagName.toLowerCase() + ":" + Array.prototype.indexOf.call(parent.children, node));
      if (parent instanceof ShadowRoot) { parts.push("#shadow"); node = parent.host; } else node = parent;
    }
    return parts.reverse().join("/");
  };
  const visibleText = (text) => {
    if (!text.textContent || !text.textContent.trim()) return false;
    const range = doc.createRange();
    range.selectNodeContents(text);
    const r = range.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const opaque = (color) => color && color !== "transparent" && !/^rgba\\(.*,\\s*0\\)$/.test(color);
  const drawsBox = (style) =>
    opaque(style.backgroundColor) || style.backgroundImage !== "none" || style.boxShadow !== "none" ||
    ["Top", "Right", "Bottom", "Left"].every((side) =>
      parseFloat(style["border" + side + "Width"]) > 0 && !["none", "hidden"].includes(style["border" + side + "Style"]) && opaque(style["border" + side + "Color"]));
  const skip = new Set(["script", "style", "template", "noscript", "head", "iframe", "frame", "object", "embed", "math"]);
  const out = [];
  const visit = (element) => {
    const tag = element.tagName.toLowerCase();
    if (skip.has(tag)) return;
    const role = exposed.get(element);
    if (role !== undefined && controls.has(role)) return;
    if (role === undefined && tag !== "html" && tag !== "body" && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      const r = element.getBoundingClientRect();
      const left = r.left + scrollX, top = r.top + scrollY;
      if (r.width >= 4 && r.height >= 4 && left + r.width > 0 && top + r.height > 0) {
        const style = getComputedStyle(element);
        const fullText = element.innerText || "";
        const text = fullText.length > ${TEXT_READ_LIMIT} ? fullText.slice(0, ${TEXT_READ_LIMIT + 1}).replace(/\\S*$/, "") : fullText;
        const hasText = fullText.trim() !== "";
        const hasContent = hasText || (r.width >= 16 && r.height >= 16);
        const ownText = Array.from(element.childNodes).filter((child) => child.nodeType === Node.TEXT_NODE && visibleText(child));
        const parent = parentOf(element);
        const cues = [];
        // A label's text names its control, so Chromium ignores a label that wraps one, and its text with it.
        const label = element.closest("label");
        const namesControl = label !== null && label.control != null && controls.has(exposed.get(label.control));
        if (ownText.length > 0 && !namesControl && !ownText.some((child) => exposedText.has(child))) cues.push("text-not-in-tree");
        if (!holdsControl.has(element) && hasContent) {
          if (style.cursor === "pointer" && (!parent || getComputedStyle(parent).cursor !== "pointer")) cues.push("pointer-cursor");
          const tabindex = element.getAttribute("tabindex");
          if (tabindex !== null && /^\\s*\\d+\\s*$/.test(tabindex)) cues.push("focusable");
        }
        if (hasText && !holdsExposed.has(element) && style.display !== "inline" && drawsBox(style)) cues.push("styled-box");
        if (cues.length > 0) {
          out.push({ path: pathOf(element), tag, text, rect: [left, top, r.width, r.height], cues });
          return;
        }
      }
    }
    if (tag === "svg") return; // an svg is listed whole or not at all
    for (const child of element.children) visit(child);
    if (element.shadowRoot) for (const child of element.shadowRoot.children) visit(child);
  };
  if (doc.documentElement) visit(doc.documentElement);
  return out;
}`;

function excerpt(text: string): string {
  // Scrub the whole text first, so the cap can't cut an email or a code into a shape the scrubber misses.
  const scrubbed = scrubText(normalizeLabel(text, false));
  return scrubbed.length > EXCERPT_LIMIT ? scrubText(`${scrubbed.slice(0, EXCERPT_LIMIT - 1)}…`) : scrubbed;
}

/** Lists what is visible in the main frame but missing from the accessibility tree. Never a finding. */
export async function listCandidates(page: Page): Promise<Candidate[]> {
  const cdp = await cdpSession(page);
  const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: AXNode[] };
  const elements: { backendId: number; role: string }[] = [];
  const texts: number[] = [];
  for (const node of nodes) {
    if (node.ignored || node.backendDOMNodeId === undefined) continue;
    const role = String(node.role?.value ?? "");
    const named = typeof node.name?.value === "string" && node.name.value.trim() !== "";
    if (role === "StaticText") texts.push(node.backendDOMNodeId);
    else if (role && (!EMPTY_ROLES.has(role) || named)) elements.push({ backendId: node.backendDOMNodeId, role });
  }

  const group = `vedilo-candidates-${Math.random().toString(36).slice(2)}`;
  try {
    const { result } = await cdp.send("Runtime.evaluate", { expression: "document", objectGroup: group });
    if (!result.objectId) return [];
    const objectIds = await resolveNodes(cdp, [...elements.map((entry) => entry.backendId), ...texts], group);
    // A node that went away between the tree read and now is passed as the document, which the walk never lists.
    const raw = await callWithObjects<RawCandidate[]>(
      cdp,
      WALK(elements.map((entry) => entry.role)),
      [result.objectId, ...objectIds.map((id) => id ?? result.objectId!)],
    );
    // The walk runs in the page's world, where a script can change what it returns: keep only the shapes it can give.
    return raw.flatMap((entry) => {
      const cues = Array.isArray(entry.cues) ? entry.cues.filter((cue) => CUES.has(cue)) : [];
      const rect = Array.isArray(entry.rect) ? entry.rect.map(Number) : [];
      if (cues.length === 0 || typeof entry.path !== "string" || rect.length !== 4 || !rect.every(Number.isFinite)) return [];
      const [x, y, width, height] = rect as [number, number, number, number];
      return [{
        id: `candidate-${createHash("sha256").update(entry.path).digest("hex").slice(0, 12)}`,
        tag: typeof entry.tag === "string" && TAG.test(entry.tag) ? entry.tag : "element",
        text: excerpt(typeof entry.text === "string" ? entry.text : ""),
        bounds: { x, y, width, height },
        cues,
      }];
    });
  } finally {
    await release(cdp, group);
  }
}
