// The checks for rule.context.on-focus v1 (3.2.1 On Focus) and rule.context.on-input v1 (3.2.2 On
// Input), over the change-of-context record (decision #96): the tab-sequence probe's stops and the
// input-change probe's changes. CONTEXT_CHECKS is in CHECKS since the rule files landed (issue #203).
//
// 3.2.1, per tab sequence:
// - A stop where focus landing changed the context (focus moved on without a key press, a popup
//   opened, a new document loaded, a form was sent): suspected, on the element focus landed on.
//   One element gets one result per walk, however often a walk that wraps visits it.
// - A change the probe couldn't tie to the focus (`unconfirmed`: it didn't happen again when the
//   probe made the same Tab press again, or the page changed the context by itself with no key
//   pressed, as a page timer does): inconclusive.
// - A focus guard: focus moved on, and nothing else, from an element with no role a control has
//   and no name or text (a focus trap puts one before and after a dialog's content to send focus
//   back into it). It isn't a user interface component, so it gets no result; the walk's pass or
//   inconclusive says how many were left out.
// - A Tab that loaded a new document before the probe could read where focus went: suspected, for
//   the page, naming the stop before it.
// - A stop where only the URL changed, with no new document (a fragment, the history API), or
//   where the page cancelled a form's submit and handled it itself (Turbo, a fetch): inconclusive,
//   since nothing tells whether the page's meaning changed with it (review of PR 302).
// - Nothing found, but not every stop was watched (the walk hit its cap, the in-page watch couldn't
//   be put on, focus went into a frame, Tab reached nothing, or the walk ended with a modal dialog
//   the page opened during it still open, wherever focus was, as the page behind it is inert): inconclusive.
// - A stop on an element behind such a modal is cited in the view from before it opened.
// - Otherwise a pass for that walk.
// 3.2.2, per input-change probe:
// - A control whose change changed the context, as above: suspected, or inconclusive when the
//   control has a description, which may warn of it (the check can't read what a warning says).
//   Inconclusive too when the probe couldn't tie it to the key (`unconfirmed`), as above.
// - A change that loaded a new document with no change recorded on it: inconclusive.
// - Nothing found, but a control wasn't changed (skipped, or its key changed nothing), or the watch
//   wasn't whole: inconclusive. Nothing is passed that wasn't changed.
// - A view with no select, radio group or checkbox: no result, since the rule doesn't apply there
//   (audit lists it as not tested, with why).
// - Otherwise a pass.
// No result is stronger than suspected: the probe can't tell a warning the page gives in its text,
// and a change that loaded a new document can't be made again to tie it to the press.

import type { A11yNode, A11ySnapshot, ContextChange, Observation, Rule } from "@vedilo/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult, ResultVerdict } from "../types.ts";
import { describe, result } from "./util.ts";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** A change of context in words, and whether it is one for sure (a new URL with no new document isn't). */
function changeWords(observation: Observation, change: ContextChange): { words: string[]; certain: boolean } {
  const view = observation.browser.after;
  const name = (key: string | null) => (key === null ? "an element not in the view" : key === view.rootKey ? "the page itself" : view.nodes[key] ? describe(view.nodes[key]!) : "an element added since");
  const words: string[] = [];
  let certain = false;
  if (change.focus) {
    words.push(`focus moved on to ${name(change.focus.to)} without a key press`);
    certain = true;
  }
  if (change.newPages) {
    words.push(`${plural(change.newPages, "new page")} opened`);
    certain = true;
  }
  if (change.submitted) {
    words.push("a form was sent");
    certain = true;
  }
  if (change.submitHandled) words.push("a form's submit was cancelled and handled by the page itself, with no form sent");
  if (change.url) {
    const where = change.url.sameOrigin ? "on the same site" : "on another site";
    words.push(change.url.newDocument ? `a new page loaded ${where}` : "the URL changed with no new page loaded");
    if (change.url.newDocument) certain = true;
  }
  return { words, certain };
}

/** Why a change wasn't tied to the press, in words, for a press such as "Tab press" or "key". */
const UNCONFIRMED_WORDS: Record<NonNullable<ContextChange["unconfirmed"]>, (press: string) => string> = {
  "not-reproduced": (press) => `it didn't happen again when the probe made the same ${press} again, so something else, such as a page timer, may have done it`,
  "page-acts-alone": () => "the page also changed the context by itself while no key was pressed, so it can't be tied to this control",
  "not-replayed": (press) => `the probe couldn't make the same ${press} again to tie it to this control`,
};

/** Roles that say nothing about what an element is. */
const PLAIN_ROLES = new Set(["generic", "none", "presentation"]);

/**
 * A focus guard: focus moved on, and nothing else changed, from an element with a plain role and
 * no name or text. Focus traps (a modal dialog's) put one before and after the content to send
 * focus back into it; it isn't a user interface component.
 */
function isFocusGuard(node: A11yNode | undefined, change: ContextChange): boolean {
  if (!change.focus || change.newPages || change.submitted || change.submitHandled || change.url) return false;
  return node !== undefined && PLAIN_ROLES.has(node.role) && node.name.trim() === "" && !node.text?.trim();
}

/**
 * Emits results. An element is cited in the observation's view, or else in `behind`: the view from
 * before a modal dialog made the page behind it inert (the tab walk's `behindModal`).
 */
function emitter(check: Check, rule: Rule, observation: Observation, evidence: Observation["browser"]["evidence"], out: CheckResult[], behind?: A11ySnapshot) {
  return (verdict: ResultVerdict, observed: string, key?: string) => {
    const inView = key !== undefined && observation.browser.after.nodes[key] !== undefined;
    const element = inView ? { element: { key } } : key !== undefined && behind?.nodes[key] ? { element: { key, snapshot: behind } } : {};
    out.push(result(check, rule, { observation, verdict, observed, evidence, strength: "browser_interaction", ...element }));
  };
}

/** rule.context.on-focus v1 (3.2.1). */
export const onFocus: Check = {
  ruleId: "rule.context.on-focus",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive", "pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const view = observation.browser.after;
      for (const probe of probesOf(observation, "tab-sequence")) {
        const { behindModal } = probe;
        const emit = emitter(this, rule, observation, [], out, behindModal);
        const nodeOf = (key: string) => view.nodes[key] ?? behindModal?.nodes[key];
        let found = false;
        const judged = new Set<string>();
        const guards = new Set<string>();
        for (const stop of probe.stops) {
          if (!stop.contextChange) continue;
          const at = stop.contextChange.focus?.from ?? stop.key;
          if (isFocusGuard(nodeOf(at), stop.contextChange)) {
            guards.add(at);
            continue;
          }
          found = true;
          if (judged.has(at)) continue;
          judged.add(at);
          const { words, certain } = changeWords(observation, stop.contextChange);
          const node = nodeOf(at);
          const what = node ? describe(node) : "an element";
          const observed = `when Tab put focus on ${what}, ${words.join(", ")}`;
          const { unconfirmed } = stop.contextChange;
          if (unconfirmed) emit("inconclusive", `${observed}; ${UNCONFIRMED_WORDS[unconfirmed]("Tab press")}`, at);
          else if (certain) emit("suspected_failure", observed, at);
          else emit("inconclusive", `${observed}; the probe can't tell whether the page's meaning changed with it`, at);
        }
        if (probe.lastPressChange) {
          found = true;
          const { words, certain } = changeWords(observation, probe.lastPressChange);
          const last = probe.stops.at(-1);
          const lastNode = last && nodeOf(last.key);
          const after = lastNode ? ` after the one on ${describe(lastNode)}` : "";
          emit(certain ? "suspected_failure" : "inconclusive", `a Tab press${after} ended the walk: ${words.join(", ")}, before the probe could read where focus went`);
        }
        if (found) continue;
        const untested: string[] = [];
        if (probe.stops.length === 0) untested.push("Tab put focus on nothing in the page");
        if (probe.maxStopsReached) untested.push(`the walk stopped at its cap of ${plural(probe.stops.length, "stop")}, so later controls weren't focused`);
        if (probe.contextNotWatched) untested.push("the watch couldn't listen in the page, so focus moved inside a key press and submits weren't seen");
        if (probe.endedInModal) untested.push(`the walk was cut short after ${plural(probe.stops.length, "stop")}: it ended with a modal dialog open that the page opened during it, which makes the page behind it inert, so the controls there weren't all focused`);
        const frames = probe.stops.filter((stop) => nodeOf(stop.key)?.role === "Iframe").length;
        if (frames > 0) untested.push(`focus went into ${plural(frames, "frame")}, whose controls the watch doesn't see`);
        const left = guards.size > 0 ? `; ${plural(guards.size, "focus guard")} (an element with no role, name or text that only passed focus on) ${guards.size === 1 ? "was" : "were"} left out, since a guard isn't a control` : "";
        if (untested.length > 0) emit("inconclusive", `no stop of the Tab walk changed the context, but ${untested.join("; ")}${left}`);
        else emit("pass", `focus on each of the page's ${plural(probe.stops.length, "stop")} changed no context: focus stayed, no page opened or loaded, no form was sent${left}`);
      }
    }
    return out;
  },
};

/** rule.context.on-input v1 (3.2.2). */
export const onInput: Check = {
  ruleId: "rule.context.on-input",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive", "pass"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const probe of probesOf(observation, "input-change")) {
        const emit = emitter(this, rule, observation, probe.evidence, out);
        let found = false;
        for (const change of probe.changes) {
          if (!change.contextChange) continue;
          found = true;
          const { words, certain } = changeWords(observation, change.contextChange);
          const what = `${change.role} "${change.name}"`;
          const observed = `changing ${what} with ${change.press}: ${words.join(", ")}`;
          const { unconfirmed } = change.contextChange;
          if (unconfirmed) emit("inconclusive", `${observed}; ${UNCONFIRMED_WORDS[unconfirmed]("key")}`, change.key);
          else if (!certain) emit("inconclusive", `${observed}; the probe can't tell whether the page's meaning changed with it`, change.key);
          else if (change.described) emit("inconclusive", `${observed}, and the control has a description, which may warn of it; the check can't read what it says`, change.key);
          else emit("suspected_failure", `${observed}, with no description on the control to warn of it`, change.key);
        }
        if (found) continue;
        if (probe.navigated) {
          emit("inconclusive", "a new page loaded while the probe moved focus to a control, before any change it could tie it to");
          continue;
        }
        // A view with no select, radio group or checkbox: the rule doesn't apply there.
        if (probe.changes.length === 0 && probe.skipped.length === 0) continue;
        const untested: string[] = [];
        const unchanged = probe.changes.filter((change) => !change.changed);
        if (unchanged.length > 0) untested.push(`the key changed nothing on ${plural(unchanged.length, "control")}`);
        const reasons: Record<string, string> = { "not-reached": "Tab didn't reach it", "cannot-put-back": "no key could put its value back", stopped: "the probe stopped first", cap: "past the probe's cap" };
        for (const [reason, words] of Object.entries(reasons)) {
          const count = probe.skipped.filter((entry) => entry.reason === reason).length;
          if (count > 0) untested.push(`${plural(count, "control")} ${count === 1 ? "wasn't" : "weren't"} changed (${words})`);
        }
        if (probe.contextNotWatched) untested.push("the watch couldn't listen in the page, so focus moved inside a key press and submits weren't seen");
        const tested = probe.changes.length - unchanged.length;
        if (untested.length > 0) emit("inconclusive", `${tested > 0 ? `changing ${plural(tested, "control")} changed no context` : "no control was changed"}, but ${untested.join("; ")}`);
        else emit("pass", `changing each of the view's ${plural(tested, "control")} by keyboard changed no context: focus stayed, no page opened or loaded, no form was sent`);
      }
    }
    return out;
  },
};

export const CONTEXT_CHECKS: Check[] = [onFocus, onInput];
