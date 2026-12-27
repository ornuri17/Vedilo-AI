// rule.labels.descriptive v1 (2.4.6). Whether a name describes its topic or purpose, and whether
// controls that share a name do the same thing, are semantic questions, so the model answers them,
// once per view. Code decides where to ask: every named control and heading the run sees visible for
// the first time, grouped by name within the view. It never decides which names are vague (no
// stop-list): the rule's pass and suspected lines are the question, and code maps the answer. A
// CAPTCHA's challenge is not asked about: it is a security control the run stops at (decision 0013).
//
// Where the rule's requiredEvidence lines are tested: both suspected_failure lines are INSTRUCTIONS'
// does_not_meet line, the pass line is its meets line and QUESTION. The inconclusiveWhen line is the
// cannot_tell line, and code enforces it for links whose targets weren't recorded (capUncomparable).

import type { A11yNode, A11ySnapshot } from "@ally-ai/shared";
import { askStep, type ModelItem, type ModelStep } from "../model/check.ts";
import { defaultGuards } from "../model/default.ts";
import { runContext } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { ancestors, describe, INTERACTIVE_ROLES, isVisible, isWithin, normalize } from "./util.ts";

/** Bump with any change to INSTRUCTIONS, QUESTION or the item data, then record the cassettes again (decision 0013). */
export const DESCRIPTIVE_PROMPT_VERSION = "descriptive-2";

const INSTRUCTIONS = [
  "You help judge WCAG 2.2 success criterion 2.4.6, Headings and Labels: headings and labels describe their topic or purpose.",
  "Each item in the data is one name in one view of a page, with every element in that view that has the name: a control's accessible name (for a form field, usually its label) or a heading's text. For each element the data gives its role, HTML tag and type, where its name came from, the form it is in (forms are numbered in the view), its link target, and the nearest heading before it.",
  'A link target is a place in the same page (such as "#help"), "not recorded" when the link goes to an address the data does not give, or null when the element is not a link. Two targets that are both "not recorded" may be the same place or different places.',
  "Answer meets when the name describes the topic or purpose of every element that has it, and elements that share it do the same thing, such as identical submit buttons at the top and bottom of one form, or links to the same place.",
  'Answer does_not_meet when the name does not describe the topic or purpose ("Click here", "Field 1", "Button"), or when elements that share the name do different things: they submit different forms, go to different places, or one submits a form while another starts something else.',
  'Answer cannot_tell when the data does not settle it, for example when what the elements that share a name do cannot be compared, as when one of them is a link whose target is "not recorded".',
  "Judge only whether the names describe and tell apart what they name, never whether a name exists, is associated with its field, or is visible.",
].join("\n");

const QUESTION = "Does this item's name describe the topic or purpose of every element that has it, with elements that share it doing the same thing?";

const STEP: ModelStep = { promptVersion: DESCRIPTIVE_PROMPT_VERSION, instructions: INSTRUCTIONS, strength: "dom" };

/**
 * Controls whose name says what they do. An option is left out: its name is a value to pick, and
 * its list's own label is what is judged.
 */
const NAMED_CONTROL_ROLES = new Set([...INTERACTIVE_ROLES].filter((role) => role !== "option"));

type Kind = "control" | "heading";

const kindOf = (node: A11yNode): Kind | undefined =>
  node.role === "heading" ? "heading" : NAMED_CONTROL_ROLES.has(node.role) ? "control" : undefined;

/** Roles that bound a part of a view, such as the widget a CAPTCHA's challenge sits in. */
const CONTAINER_ROLES = new Set(["group", "radiogroup", "region", "form", "dialog", "alertdialog"]);

/**
 * The parts of a view that hold a CAPTCHA's challenge: for each visible text that guard.auth-walls
 * says asks for a CAPTCHA's test (the executor's own signal), its nearest container. "view" when
 * such text has no container, so the whole view is the challenge.
 */
function challengeScopes(snapshot: A11ySnapshot): string[] | "view" {
  const { authWalls } = defaultGuards();
  const scopes: string[] = [];
  for (const key of snapshot.order) {
    const node = snapshot.nodes[key]!;
    if (!isVisible(node) || !(authWalls.matchesChallengeText(node.name) || (node.text !== undefined && authWalls.matchesChallengeText(node.text)))) continue;
    const container = ancestors(snapshot, key).find((ancestor) => CONTAINER_ROLES.has(ancestor.role));
    if (!container) return "view";
    scopes.push(container.key);
  }
  return scopes;
}

const isForm = (node: A11yNode) => node.dom?.tag === "form" || node.role === "form";

/**
 * Where a link goes, as far as capture recorded it. Capture keeps a fragment and replaces any other
 * address with a placeholder (it may carry tokens), so that target is "not recorded", and links
 * that have one can't be told apart. Null when the element has no href.
 */
const NOT_RECORDED = "not recorded";
function linkTarget(node: A11yNode): string | null {
  const href = node.dom?.attributes["href"];
  if (href === undefined) return null;
  return href.startsWith("#") ? href : NOT_RECORDED;
}

/** What the model is told about one element. Nothing in it varies with the viewport or the run. */
function elementData(snapshot: A11ySnapshot, node: A11yNode, forms: string[], heading: A11yNode | undefined) {
  const form = ancestors(snapshot, node.key).find(isForm);
  const attributes = node.dom?.attributes ?? {};
  return {
    role: node.role,
    tag: node.dom?.tag ?? null,
    type: attributes["type"] ?? null,
    nameFrom: node.nameSource,
    ...(node.level !== undefined ? { level: node.level } : {}),
    form: form ? { number: forms.indexOf(form.key) + 1, name: form.name || null } : null,
    linkTarget: linkTarget(node),
    nearestHeading: heading ? heading.name : null,
  };
}

/** One question for the model, and whether code may let its answer be a pass. */
interface NameItem {
  item: ModelItem;
  /** Elements share the name and one is a link whose target wasn't recorded: what they do can't be compared (the rule's inconclusiveWhen). */
  uncomparable: boolean;
}

/**
 * One item per name in the view: the visible, named elements not asked about before in the run,
 * grouped by kind and name, in document order. Their keys go into `asked`, so an element is asked
 * about in the first view it is visible in, not merely the first it is in the tree in.
 */
function itemsFor(snapshot: A11ySnapshot, asked: Set<string>): NameItem[] {
  const challenges = challengeScopes(snapshot);
  if (challenges === "view") return [];
  const inChallenge = (key: string) => challenges.some((scope) => isWithin(snapshot, key, scope));
  const forms = snapshot.order.filter((key) => isForm(snapshot.nodes[key]!));
  const groups = new Map<string, { name: string; kind: Kind; members: { node: A11yNode; heading: A11yNode | undefined }[] }>();
  let heading: A11yNode | undefined;
  for (const key of snapshot.order) {
    const node = snapshot.nodes[key]!;
    const kind = kindOf(node);
    // A name that is empty is rule.controls.accessible-name's (4.1.2), not this rule's.
    if (kind && !asked.has(key) && isVisible(node) && node.name.trim() !== "" && !inChallenge(key)) {
      asked.add(key);
      const groupKey = `${kind}|${normalize(node.name)}`;
      const group = groups.get(groupKey) ?? { name: node.name.trim(), kind, members: [] };
      group.members.push({ node, heading });
      groups.set(groupKey, group);
    }
    if (node.role === "heading" && isVisible(node) && node.name.trim() !== "") heading = node;
  }
  return [...groups.values()].map((group, index) => {
    const elements = group.members.map(({ node, heading: nearest }) => elementData(snapshot, node, forms, nearest));
    const lead = group.members[0]!.node;
    const observed =
      group.members.length === 1
        ? `${describe(lead)}${elements[0]!.nearestHeading ? ` under the heading ${JSON.stringify(elements[0]!.nearestHeading)}` : ""}`
        : `${group.members.length} ${group.kind === "heading" ? "headings" : "controls"} in one view share the name ${JSON.stringify(group.name)}: ${group.members.map(({ node }) => describe(node)).join(", ")}`;
    const item: ModelItem = {
      id: `name-${index + 1}`,
      question: QUESTION,
      data: { kind: group.kind, name: group.name, elements },
      // One result per name: the finding cites the first element that has it (decision 0004, duplicates count against precision).
      element: { key: lead.key },
      observed,
    };
    return { item, uncomparable: elements.length > 1 && elements.some((element) => element.linkTarget === NOT_RECORDED) };
  });
}

/**
 * A pass needs the actions behind a shared name compared. When they can't be (`uncomparable`), a
 * "meets" is inconclusive whatever the model says. A "does not meet" stands: a name like "Click
 * here" fails on its own.
 */
function capUncomparable(results: CheckResult[], items: NameItem[]): CheckResult[] {
  return results.map((out, index) =>
    items[index]!.uncomparable && out.verdict === "pass"
      ? { ...out, verdict: "inconclusive", observed: `${out.observed}; a link that shares the name has a target that wasn't recorded, so what they do can't be compared` }
      : out,
  );
}

/** rule.labels.descriptive v1 (2.4.6). */
export const descriptive: Check = {
  ruleId: "rule.labels.descriptive",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  usesModel: true,
  run(observations, rule, context) {
    const out: CheckResult[] = [];
    const run = context ?? runContext();
    // A view is asked about once: a view seen again shows nothing new, so it makes no call.
    const asked = new Set<string>();
    for (const observation of observations) {
      const items = itemsFor(observation.browser.after, asked);
      if (items.length === 0) continue;
      out.push(...capUncomparable(askStep(this, rule, run.model(), STEP, observation, items.map(({ item }) => item)), items));
    }
    return out;
  },
};

export const DESCRIPTIVE_CHECKS: Check[] = [descriptive];
