// Check for rule.status.message-announced v2 (4.1.3). Comments map requiredEvidence lines to code.
//
// How v2 is applied (decision 0006, "Status messages"; v2's inline-error pass is decision 0008):
// - A message is the visible text a submit added or changed, grouped by the outermost content the
//   step added around it (or by its container, when only the text itself is new).
// - Only submit steps are judged: they are the actions whose outcome a status message reports.
// - A focus move is a pass. v1's pass evidence lists "focus moved to the message, or to a control
//   whose description holds it", and 4.1.3 covers only messages not given focus. When an update
//   moves focus that way for one of its messages, its other messages pass too.
// - Inline error text passes when another message in the same update changed inside a live region
//   that existed before it, and the text is attributed to a field the update left in error (v2's
//   third pass line, from W3C's "5 errors on page" example and ARIA19).
// - Inconclusive only where the rule doesn't decide:
//   - another message in the same update sits in a live region but this one doesn't, and this one
//     isn't error text for an errored field: whether the update is one message or several is open
//   - the submit replaced the form's fields: v1 doesn't say whether a new view's text is a message
//   - the live region was added together with the message: v1's pass line wants the message inside a
//     live region "when it changes", and its accepted implementation a container that exists before
//   - no message appeared within the settle budget, after the retry (v1's inconclusiveWhen)

import type { A11ySnapshot, Observation } from "@ally-ai/shared";
import { scrubText } from "@ally-ai/capture";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { actedKey, ancestors, attributedField, erroredFields, FIELD_ROLES, isVisible, isWithin, LIVE_ROLES, result, submitAttempts } from "./util.ts";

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

/** rule.status.message-announced v2. Page-wide results, one per message. */
export const messageAnnounced: Check = {
  ruleId: "rule.status.message-announced",
  ruleVersion: 2,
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
      // For a team step not declared as keyboard (external) that element isn't known, so focus moved
      // when it ends somewhere other than where it was before the step.
      const external = probesOf(observation, "activation").at(-1)?.via === "external";
      const stayedOn = external ? diff.focus.from : actedKey(observation);
      const focusMoved = diff.focus.to !== stayedOn && diff.focus.to !== after.rootKey && after.nodes[diff.focus.to] !== undefined;
      const focusTarget = focusMoved ? after.nodes[diff.focus.to]! : undefined;
      const added = new Set(diff.added);
      const describedKeys = (key: string) => {
        const node = after.nodes[key]!;
        return [...node.relations.describedBy, ...node.relations.errorMessage].flatMap((target) => (target.key ? [target.key] : []));
      };
      const viewChanged = before.order.some((key) => FIELD_ROLES.has(before.nodes[key]!.role) && diff.removed.includes(key)) && diff.added.some((key) => FIELD_ROLES.has(after.nodes[key]?.role ?? ""));

      type Reading = { kind: "pass"; via: "focus" | "live"; observed: string } | { kind: "live-added" | "unannounced"; observed: string };
      const readings = messages.map((message): Reading => {
        const text = textOf(after, message);
        if (focusTarget && (isWithin(after, focusTarget.key, message.container) || message.texts.every((key) => isWithin(after, key, focusTarget.key)))) {
          // pass: focus moved to the message or into it (notThisRule: a message focus brought the user to is announced by the focus move).
          return { kind: "pass", via: "focus", observed: `focus moved to "${text}"` };
        }
        if (focusTarget && message.texts.some((key) => describedKeys(focusTarget.key).some((target) => isWithin(after, key, target)))) {
          // pass: focus moved to a control whose description holds the message.
          return { kind: "pass", via: "focus", observed: `focus moved to ${focusTarget.role} "${focusTarget.name}", whose description holds "${text}"` };
        }
        const live = liveRootOf(after, message.texts[0]!);
        if (live && added.has(live)) return { kind: "live-added", observed: `"${text}" sits in a live region that the same step added` };
        if (live) {
          // pass: the message is inside a live region, or has a status-like role, when it changes.
          return { kind: "pass", via: "live", observed: `"${text}" changed inside ${after.nodes[live]!.role === "generic" ? "an aria-live region" : `a ${after.nodes[live]!.role} region`}` };
        }
        return { kind: "unannounced", observed: `"${text}" appeared outside any live region, and focus didn't move to it or to a control it describes` };
      });

      const byFocus = readings.some((reading) => reading.kind === "pass" && reading.via === "focus");
      const byLiveRegion = readings.some((reading) => reading.kind === "pass" && reading.via === "live") || diff.liveRegionChanges.some((change) => change.text.trim() !== "" && !added.has(change.root));
      // Inline error text: attributed to a field the update left in error, by position or wording,
      // or held in that field's description or error message.
      const errored = erroredFields(observation).map((field) => field.key);
      const isFieldError = (message: Message) =>
        message.texts.some((key) => attributedField(observation, after.nodes[key]!, errored) !== undefined || errored.some((field) => describedKeys(field).some((target) => isWithin(after, key, target))));
      const focusLabel = focusTarget ? `${focusTarget.role} "${focusTarget.name || focusTarget.text || ""}"` : "";
      for (const reading of readings) {
        const base = { observation, strength: "dom" as const };
        if (reading.kind === "pass") {
          out.push(result(this, rule, { ...base, verdict: "pass", observed: reading.observed }));
        } else if (byFocus) {
          // pass: the update moved focus to one of its messages, or to a control whose description holds
          // one, which v1's pass evidence accepts; 4.1.3 covers only messages not given focus.
          out.push(result(this, rule, { ...base, verdict: "pass", observed: `${reading.observed}, but the same update moved focus to ${focusLabel}, which announces it under the rule` }));
        } else if (reading.kind === "live-added") {
          out.push(result(this, rule, { ...base, verdict: "inconclusive", observed: `${reading.observed}; the rule wants the message inside a live region when it changes, and its accepted implementation a container that exists before it` }));
        } else if (byLiveRegion && reading.kind === "unannounced" && isFieldError(messages[readings.indexOf(reading)]!)) {
          // pass: error text for a field the update left in error, while another message in the same
          // update changed inside a live region that existed before it.
          out.push(result(this, rule, { ...base, verdict: "pass", observed: `${reading.observed}, but it is error text for a field in error and the same update announced a message in a live region that existed before it` }));
        } else if (byLiveRegion) {
          out.push(result(this, rule, { ...base, verdict: "inconclusive", observed: `${reading.observed}; another message in the same update changed inside a live region, and the text isn't error text for a field in error, and the rule doesn't say whether the update is one message or several` }));
        } else if (viewChanged) {
          out.push(result(this, rule, { ...base, verdict: "inconclusive", observed: `${reading.observed}; the submit replaced the form's fields, and the rule doesn't say whether a new view's text is a status message` }));
        } else {
          // suspected: no status, alert, log or progressbar role or aria-live around the message, and
          // focus didn't move to it or to a control whose description holds it.
          out.push(result(this, rule, {
            ...base,
            verdict: "suspected_failure",
            confidence: 0.7,
            assumptions: ["text that appears after a submit reports its result, so it is a status message"],
            observed: reading.observed,
          }));
        }
      }
    }
    return out;
  },
};

export const STATUS_CHECKS: Check[] = [messageAnnounced];
