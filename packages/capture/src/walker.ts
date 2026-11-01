// The emulated Browse Mode pass (architecture brief, "Browse Mode pass"). Flattens a snapshot into
// the linear stream a screen reader's virtual cursor reads in document order: text leaves,
// focusable controls with their names and descriptions, headings and landmark boundaries. Generic
// and presentational wrappers produce nothing themselves, a control's own text isn't read again
// as text, and a label read just before its control is merged into the control, so nothing is
// announced twice. Phase 2 replaces this emulation with NVDA's real Browse Mode.

import type { A11ySnapshot, ReadingItem, ReadingStream } from "@ally-ai/shared";
import { normalizeLabel } from "./keys.ts";

const LANDMARKS = new Set(["banner", "main", "contentinfo", "navigation", "complementary", "search"]);
const NAMED_LANDMARKS = new Set(["region", "form"]); // landmarks only when they have a name
const CONTROLS = new Set([
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "slider", "spinbutton", "switch",
  "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem", "option",
]);
const FORM_FIELDS = new Set(["button", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "slider", "spinbutton", "switch"]);

export function readingStream(snapshot: A11ySnapshot): ReadingStream {
  const items: ReadingItem[] = [];
  const headings: string[] = [];
  const landmarks: string[] = [];
  const formFields: string[] = [];

  const boundsFor = (key: string) => {
    for (let current: string | undefined = key; current; current = snapshot.nodes[current]?.parent) {
      const bounds = snapshot.nodes[current]?.bounds;
      if (bounds) return bounds;
    }
    return undefined;
  };
  const push = (item: Omit<ReadingItem, "bounds">) => {
    const bounds = boundsFor(item.key);
    items.push(bounds ? { ...item, bounds } : item);
  };

  const visit = (key: string) => {
    const node = snapshot.nodes[key];
    if (!node) return;
    const isLandmark = LANDMARKS.has(node.role) || (NAMED_LANDMARKS.has(node.role) && node.name.trim() !== "");
    if (isLandmark) {
      landmarks.push(key);
      push({ key, kind: "landmark-start", role: node.role, text: node.name });
    }
    if (CONTROLS.has(node.role)) {
      const text = node.name || node.text || "";
      const previous = items.at(-1);
      // A label read immediately before its control is announced once, with the control.
      if (previous?.kind === "text" && normalizeLabel(previous.text) === normalizeLabel(text) && text) items.pop();
      const item: Omit<ReadingItem, "bounds"> = { key, kind: "control", role: node.role, text };
      if (node.description) item.description = node.description;
      push(item);
      if (FORM_FIELDS.has(node.role)) formFields.push(key);
      // A control's descendants are its own content: read once, as the control.
    } else if (node.role === "heading") {
      headings.push(key);
      push({ key, kind: "heading", role: node.role, text: node.name });
    } else if (node.role === "StaticText") {
      if (node.name.trim()) push({ key, kind: "text", role: node.role, text: node.name });
    } else if (node.role === "image" || node.role === "img") {
      if (node.name.trim()) push({ key, kind: "text", role: node.role, text: node.name });
    } else {
      for (const child of node.children) visit(child);
    }
    if (isLandmark) push({ key, kind: "landmark-end", role: node.role, text: node.name });
  };
  visit(snapshot.rootKey);
  return { items, headings, landmarks, formFields };
}
