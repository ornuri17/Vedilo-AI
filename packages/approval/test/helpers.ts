// Pattern entries and snapshots written for these tests. The entries are made up here and are not
// the seed entries of kb/patterns; the rules are the real registry in kb/rules.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRules, type PatternEntry, type PatternIntent } from "@vedilo/kb";
import type { A11yNode, A11ySnapshot, Scenario } from "@vedilo/shared";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const RULES = loadRules(join(ROOT, "kb", "rules")).registry;

const intent = (scenario: Scenario, rules: string[], requires: PatternIntent["requires"] = []): PatternIntent => ({ scenario, goal: `Goal for ${scenario}`, requires, rules });

function entry(id: string, signals: PatternEntry["signals"], intents: PatternIntent[]): PatternEntry {
  return { id, scope: "pattern", appliesTo: [id.split(".").at(-1)!], provenance: { author: "test", derivedFrom: [] }, status: "active", version: 1, signals, intents, file: `${id.split(".").slice(1).join("/")}.md`, body: "" };
}

export const PATTERNS: PatternEntry[] = [
  entry("pattern.views.any-view", [], [
    intent("initial-state", ["rule.forms.label-present", "rule.controls.accessible-name"]),
    intent("keyboard-traversal", ["rule.keyboard.operable", "rule.focus.order"]),
  ]),
  entry(
    "pattern.forms.signup",
    [
      { fact: "has-fields", weight: 0.2 },
      { fact: "has-submit", weight: 0.2 },
      { purpose: "new-password", weight: 0.4 },
      { purpose: "email", weight: 0.2 },
    ],
    [
      intent("empty-submit", ["rule.forms.error-described-in-text", "rule.forms.error-associated"], ["has-fields"]),
      intent("valid-submit", ["rule.status.message-announced"], ["has-fields", "has-submit"]),
    ],
  ),
];

type NodeSpec = Partial<A11yNode> & { key: string; role: string; tag?: string; attributes?: Record<string, string> };
const BOX = { x: 0, y: 0, width: 200, height: 30 };

/** A visible snapshot under a root; a node is a child of the root unless it names a parent. */
export function snapshot(specs: NodeSpec[], url = "http://127.0.0.1:4100/signup"): A11ySnapshot {
  const relations = () => ({ labelledBy: [], describedBy: [], errorMessage: [], controls: [] });
  const nodes: Record<string, A11yNode> = {
    root: { key: "root", role: "RootWebArea", name: "", description: "", nameSource: "none", states: {}, relations: relations(), children: [], treePath: "document", bounds: BOX },
  };
  for (const { tag, attributes, ...spec } of specs) {
    nodes[spec.key] = {
      name: "",
      description: "",
      nameSource: spec.name ? "label" : "none",
      states: {},
      relations: relations(),
      children: [],
      treePath: `${spec.role}[${spec.name ?? ""}]`,
      parent: "root",
      bounds: BOX,
      dom: { tag: tag ?? "div", attributes: attributes ?? {}, pointerCursor: false, clickSignals: [], fixedOrSticky: false },
      ...spec,
    };
  }
  for (const node of Object.values(nodes)) if (node.parent) nodes[node.parent]!.children.push(node.key);
  return { url, takenAt: "2026-12-29T00:00:00.000Z", viewport: { width: 1280, height: 800 }, scroll: { x: 0, y: 0 }, focusedKey: "root", rootKey: "root", nodes, order: Object.keys(nodes) };
}

export const SIGN_UP_VIEW = snapshot([
  { key: "form", role: "form", tag: "form" },
  { key: "email", role: "textbox", name: "Email", tag: "input", attributes: { type: "email", autocomplete: "email" }, parent: "form" },
  { key: "password", role: "textbox", name: "Password", tag: "input", attributes: { type: "password", autocomplete: "new-password" }, parent: "form" },
  { key: "submit", role: "button", name: "Create account", tag: "button", parent: "form" },
  // Presented as a control without a control role, so initial-state gives it a pointer flow with a target.
  { key: "fake", role: "generic", text: "Continue with a code", dom: { tag: "div", attributes: {}, pointerCursor: true, clickSignals: ["own-listener"], fixedOrSticky: false } },
]);

export const NOT_A_FORM_VIEW = snapshot([
  { key: "main", role: "main", tag: "main" },
  { key: "heading", role: "heading", name: "Welcome", parent: "main" },
]);

export const tempDir = () => mkdtempSync(join(tmpdir(), "vedilo-approval-"));
