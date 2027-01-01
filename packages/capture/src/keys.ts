// Semantic node keys (architecture brief, "Normalization"). CDP node ids change whenever an SPA
// re-renders, so each node gets a key from what it means and where it sits instead:
//
//   key = hash(structural ancestors, role, label, index)
//
// - label: the normalized accessible name, or the text for an unnamed node
// - structural ancestors: landmarks, forms, dialogs, groups, lists and the like, each with its own label and index.
//   A native media player (Chromium's Audio and Video roles) is one too: its controls are the media
//   element's, so their keys say which player they are in (#289).
// - index: position among nodes with the same role and label under the same structural ancestor
//
// Generic wrappers are left out of the path and the index only counts same-role, same-label nodes,
// so an inserted error paragraph or an extra wrapper div doesn't change a field's key.

import { createHash } from "node:crypto";

/** Chromium's roles for an audio and a video element, whose children are its player's controls. */
export const MEDIA_PLAYER_ROLES: ReadonlySet<string> = new Set(["Audio", "Video"]);
const STRUCTURAL_ROLES = new Set([
  "banner", "main", "contentinfo", "navigation", "complementary", "region", "form", "search", "dialog", "alertdialog",
  "group", "radiogroup", "tablist", "menu", "menubar", "listbox", "tree", "grid", "table", "list", ...MEDIA_PLAYER_ROLES,
]);
const LABEL_LIMIT = 80;

export function normalizeLabel(text: string, lowercase = true): string {
  const collapsed = text.normalize("NFC").replace(/\s+/g, " ").trim();
  return lowercase ? collapsed.toLowerCase() : collapsed;
}

export interface KeyInput {
  id: string;
  parent?: string;
  role: string;
  name: string;
  text?: string;
}

function label(node: KeyInput): string {
  const name = normalizeLabel(node.name).slice(0, LABEL_LIMIT);
  if (name) return name;
  return node.text !== undefined ? `text:${normalizeLabel(node.text).slice(0, LABEL_LIMIT)}` : "";
}

/** Assigns keys and tree paths. `nodes` must be in document order, parents before children. */
export function assignKeys(nodes: KeyInput[]): { keyFor: Map<string, string>; treePathFor: Map<string, string> } {
  const keyFor = new Map<string, string>();
  const treePathFor = new Map<string, string>();
  // For each node: the signature and readable path of its nearest structural ancestor (or the root).
  const containerOf = new Map<string, { signature: string; path: string }>();
  const counters = new Map<string, number>();

  for (const node of nodes) {
    if (node.parent === undefined) {
      // The root's own name is the page title, which may change between steps; leave it out.
      keyFor.set(node.id, hash("root"));
      treePathFor.set(node.id, "document");
      containerOf.set(node.id, { signature: "root", path: "" });
      continue;
    }
    const parentContainer = containerOf.get(node.parent)!;
    const nodeLabel = label(node);
    const counterKey = `${parentContainer.signature}|${node.role}|${nodeLabel}`;
    const index = counters.get(counterKey) ?? 0;
    counters.set(counterKey, index + 1);
    const signature = `${parentContainer.signature}/${node.role}[${nodeLabel}]#${index}`;
    keyFor.set(node.id, hash(signature));
    const readable = `${node.role}${nodeLabel ? `[${nodeLabel}]` : ""}`;
    treePathFor.set(node.id, parentContainer.path ? `${parentContainer.path}/${readable}` : readable);
    const structural = STRUCTURAL_ROLES.has(node.role);
    containerOf.set(node.id, structural ? { signature, path: parentContainer.path ? `${parentContainer.path}/${readable}` : readable } : parentContainer);
  }
  return { keyFor, treePathFor };
}

function hash(signature: string): string {
  return `k${createHash("sha256").update(signature).digest("hex").slice(0, 16)}`;
}

// Frames (decision 0051). A frame's nodes are keyed inside their own document, as if it were a page,
// then prefixed with the key of the frame's element, so a node keeps its key while the frame's
// element keeps its own. A frame's tree path continues from its element's path.

/** The key of a node inside a frame: the frame element's key, "_", the node's key in its own document. */
export function frameKey(ownerKey: string, innerKey: string): string {
  return `${ownerKey}_${innerKey}`;
}

/** The tree path of a node inside a frame, under the frame element's path. */
export function framePath(ownerPath: string, innerPath: string): string {
  return `${ownerPath}/${innerPath}`;
}
