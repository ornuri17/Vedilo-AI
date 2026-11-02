// Check for rule.status.message-announced v1 (4.1.3). Comments map requiredEvidence lines to code.
//
// Operational readings of v1, recorded in decision 0006 and the judgment README:
// - A message is the visible text a submit added or changed, grouped by the outermost content the
//   step added around it (or by its container, when only the text itself is new).
// - Only submit steps are judged: they are the actions whose outcome a status message reports.
// - Decision 1 (PR B plan): v1 doesn't address an update that adds several messages of which only
//   some are announced. When another message in the same update was announced, by a live region or
//   by a focus move, an unannounced message is inconclusive, never guessed.
// - When a submit replaces the form's fields with new ones, v1 doesn't say whether the new view's
//   text is a status message, so unannounced text there is inconclusive too.
// - Moving focus to the first field in error, whose description holds its error, is an accepted
//   implementation for the whole set of field errors (rule.status.message-announced v1,
//   acceptedImplementations).

import type { A11ySnapshot, Observation } from "@ally-ai/shared";
import { scrubText } from "@ally-ai/capture";
import type { Check, CheckResult } from "../types.ts";
import { actedKey, ancestors, erroredFields, FIELD_ROLES, isVisible, isWithin, LIVE_ROLES, result, submitAttempts } from "./util.ts";

interface Message {
  container: string;
  texts: string[];
}

/** The outermost added node around `key`, or its parent when only the node itself is new. */
function containerOf(snapshot: A11ySnapshot, key: string, added: Set<string>): string {
  let top = key;
  for (const ancestor of ancestors(snapshot, key)) {
    if (!added.has(ancestor.key)) break;
    top = ancestor.key;
  }
  return top === key ? (snapshot.nodes[key]!.parent ?? key) : top;
}

/** The text a step added or changed, grouped into messages. */
function messagesOf(observation: Observation): Message[] {
  const after = observation.browser.after;
  const diff = observation.browser.diff!;
  const added = new Set(diff.added);
  const changedText = diff.changed.filter((change) => change.fields.includes("name") && after.nodes[change.key]?.role === "StaticText").map((change) => change.key);
  const groups = new Map<string, string[]>();
  for (const key of [...diff.added, ...changedText]) {
    const node = after.nodes[key];
    // preconditions: the message is visible new or changed text.
    if (!node || node.role !== "StaticText" || !node.name.trim() || !isVisible(node)) continue;
    const container = containerOf(after, key, added);
    groups.set(container, [...(groups.get(container) ?? []), key]);
  }
  return [...groups.entries()].map(([container, texts]) => ({ container, texts }));
}

/** The live region (or status-like role) around a node: its root key, or undefined. */
function liveRootOf(snapshot: A11ySnapshot, key: string): string | undefined {
  return [snapshot.nodes[key]!, ...ancestors(snapshot, key)].find((node) => node.live || LIVE_ROLES.has(node.role))?.key;
}

const textOf = (snapshot: A11ySnapshot, message: Message) => scrubText(message.texts.map((key) => snapshot.nodes[key]!.name).join(" ")).slice(0, 120);

/** rule.status.message-announced v1. Page-wide results, one per message. */
export const messageAnnounced: Check = {
  ruleId: "rule.status.message-announced",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of submitAttempts(observations)) {
      const { after, before, diff, settle } = observation.browser;
      if (!before || !diff) continue;
      const messages = messagesOf(observation);
      if (messages.length === 0) {
        // inconclusiveWhen: no message appears within the settle budget, even after the retry.
        if (settle && settle.signal === null && settle.retried) {
          out.push(result(this, rule, { observation, verdict: "inconclusive", strength: "dom", observed: `no message appeared within ${settle.elapsedMs} ms of the submit, after the retry` }));
        }
        continue;
      }
      // Focus moved when it ends somewhere other than the element that had it when the action happened.
      const focusMoved = diff.focus.to !== actedKey(observation) && diff.focus.to !== after.rootKey && after.nodes[diff.focus.to] !== undefined;
      const focusTarget = focusMoved ? after.nodes[diff.focus.to]! : undefined;
      const added = new Set(diff.added);
      const errored = erroredFields(observation).map((field) => field.key);
      const describedKeys = (key: string) => {
        const node = after.nodes[key]!;
        return [...node.relations.describedBy, ...node.relations.errorMessage].flatMap((target) => (target.key ? [target.key] : []));
      };
      // Accepted implementation: focus moves to the first invalid field whose description holds its error.
      const firstErrorFocused =
        focusTarget !== undefined && errored[0] === focusTarget.key && messages.some((message) => message.texts.some((text) => describedKeys(focusTarget.key).some((target) => isWithin(after, text, target))));
      const errorDescriptions = errored.flatMap(describedKeys);
      const viewChanged = before.order.some((key) => FIELD_ROLES.has(before.nodes[key]!.role) && diff.removed.includes(key)) && diff.added.some((key) => FIELD_ROLES.has(after.nodes[key]?.role ?? ""));

      const verdicts = messages.map((message) => {
        const text = textOf(after, message);
        const live = liveRootOf(after, message.texts[0]!);
        if (live && added.has(live)) {
          // The live region was added together with its message, so it didn't exist before the message
          // occurred (rule.status.message-announced v1, acceptedImplementations): v1 doesn't settle it.
          return { verdict: "inconclusive" as const, announced: false, observed: `"${text}" sits in a live region that the same step added` };
        }
        if (live) {
          // pass: the message is inside a live region, or has a status-like role, when it changes.
          return { verdict: "pass" as const, announced: true, observed: `"${text}" changed inside ${after.nodes[live]!.role === "generic" ? "an aria-live region" : `a ${after.nodes[live]!.role} region`}` };
        }
        if (focusTarget && (isWithin(after, focusTarget.key, message.container) || message.texts.every((key) => isWithin(after, key, focusTarget.key)))) {
          // pass: focus moved to the message or into it (and notThisRule: a message focus revealed is announced by the focus move).
          return { verdict: "pass" as const, announced: true, observed: `focus moved to "${text}"` };
        }
        if (focusTarget && message.texts.some((key) => describedKeys(focusTarget.key).some((target) => isWithin(after, key, target)))) {
          // pass: focus moved to a control whose description holds the message.
          return { verdict: "pass" as const, announced: true, observed: `focus moved to ${focusTarget.role} "${focusTarget.name}", whose description holds "${text}"` };
        }
        if (firstErrorFocused && message.texts.some((key) => errorDescriptions.some((target) => isWithin(after, key, target)))) {
          return { verdict: "pass" as const, announced: false, observed: `"${text}" describes a field in error, and focus moved to the first field in error` };
        }
        return { verdict: "unannounced" as const, announced: false, observed: `"${text}" appeared outside any live region, and focus didn't move to it or to a control it describes` };
      });

      const somethingAnnounced = verdicts.some((entry) => entry.announced) || diff.liveRegionChanges.some((change) => change.text.trim() !== "" && !added.has(change.root));
      for (const entry of verdicts) {
        if (entry.verdict !== "unannounced") {
          out.push(result(this, rule, { observation, verdict: entry.verdict, strength: "dom", observed: entry.observed }));
        } else if (somethingAnnounced) {
          out.push(result(this, rule, { observation, verdict: "inconclusive", strength: "dom", observed: `${entry.observed}; another message in the same update was announced, and v1 doesn't say whether that covers this one` }));
        } else if (viewChanged) {
          out.push(result(this, rule, { observation, verdict: "inconclusive", strength: "dom", observed: `${entry.observed}; the submit replaced the form's fields, and v1 doesn't say whether a new view's text is a status message` }));
        } else {
          // suspected: no status, alert, log or progressbar role or aria-live around the message, and
          // focus didn't move to it or to a control whose description holds it.
          out.push(result(this, rule, {
            observation,
            verdict: "suspected_failure",
            strength: "dom",
            confidence: 0.7,
            assumptions: ["text that appears after a submit reports its result, so it is a status message"],
            observed: entry.observed,
          }));
        }
      }
    }
    return out;
  },
};

export const STATUS_CHECKS: Check[] = [messageAnnounced];
