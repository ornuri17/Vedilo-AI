// The check for rule.timing.page-timer v1 (2.2.1 Timing Adjustable), over the clock-advance probe
// (decision #103). In CHECKS since its rule is in kb/rules (issue #180).
//
// The probe fast-forwarded the page's own timers, with no input, and stopped at the first change.
// - The page navigated (a redirect, a reload, a route change): a time limit acted with no warning
//   the probe could see. Suspected: the server, or an "essential" exception, may explain it.
// - A dialog or alert appeared, or the page opened a browser alert: whether it says time is running
//   out or has run out, and whether it offers to extend, is a semantic question, so the model answers
//   it once per step, on the dialog's text passed as quoted data. Out of time (or running out) with
//   no way to extend is Suspected; no answer (a replay miss) is inconclusive. Anything else is a
//   pass that says the probe stopped there, so a later time limit wasn't reached (issue #180).
// - Only a field emptied: a timer that clears what was there may be a time limit or an animation of
//   the field, so it is inconclusive, for a person to look at.
// A page where nothing changed in 20 h is a pass that says so: the probe sees only the page's own
// timers. 2.2.1 is a no-pass criterion, so judge() reports either pass as not tested, needing a
// person, with what the probe saw as the reason (decision 0054).

import type { ProbeResult, TimeLimitChange } from "@vedilo/shared";
import { probesOf, runContext } from "../judge.ts";
import { askStep, type ModelItem, type ModelStep } from "../model/check.ts";
import type { Check, CheckResult } from "../types.ts";
import { result } from "./util.ts";

type TimeLimitProbe = Extract<ProbeResult, { kind: "time-limit" }>;

/** Bump with any change to INSTRUCTIONS or QUESTION, then record the cassettes again (decision 0012). */
export const PAGE_TIMER_PROMPT_VERSION = "page-timer-1";

const INSTRUCTIONS = [
  "You help judge WCAG 2.2 success criterion 2.2.1, Timing Adjustable: when a page sets a time limit, the user can turn it off, adjust it, or is warned before time expires and can extend it with a simple action.",
  "Each item in the data is a dialog, alert or browser dialog that a page showed by itself, with no input, after its own clock was moved forward by `elapsedMinutes`. For each item, decide from its name, text and controls whether it says that time is running out or has run out (a session ending, expiring or timing out, being signed out for inactivity, a countdown to the end), and whether it offers to extend.",
  'Answer does_not_meet when it says time is running out or has run out and offers no way to extend the time before it ends: no control or wording to stay, extend, continue the session or get more time ("Your session has expired. Sign in again", "You will be signed out in 1 minute" with only an OK). Signing in again or starting over after the time ran out is not extending it.',
  'Answer meets when it offers to extend the time ("Your session will end in 2 minutes" with "Stay signed in" or "Extend"), or when it says nothing about time running out (a cookie notice, a newsletter or chat offer, a promotion, a saved message).',
  "Answer cannot_tell when the text and controls do not settle it. Judge only what the item says and offers, never whether the time limit is essential.",
].join("\n");

const QUESTION = "Does this item say time is running out or has run out, and does it offer to extend it? Answer does_not_meet only when it is out of time, or running out, with no way to extend.";

const STEP: ModelStep = { promptVersion: PAGE_TIMER_PROMPT_VERSION, instructions: INSTRUCTIONS, strength: "browser_interaction" };

/** Fake time as people say it: "2 minutes", "1 hour", "20 hours". */
export function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

/** When the change came, as observed. */
function when(probe: TimeLimitProbe): string {
  const before = probe.sinceMs > 0 ? `nothing had changed at ${duration(probe.sinceMs)}` : "nothing had changed on load";
  return `with the page's own clock moved ${duration(probe.elapsedMs)} forward and no input (${before})`;
}

const ROLE_WORDS = { dialog: "a dialog", alertdialog: "an alert dialog", alert: "an alert" } as const;

function itemFor(change: TimeLimitChange, probe: TimeLimitProbe, index: number): ModelItem | undefined {
  const elapsedMinutes = Math.round(probe.elapsedMs / 60_000);
  if (change.kind === "dialog") {
    return {
      id: `dialog-${index}`,
      question: QUESTION,
      data: { kind: change.role, elapsedMinutes, name: change.name, text: change.text, controls: change.controls },
      element: { key: change.key },
      observed: `${when(probe)}, ${ROLE_WORDS[change.role]} ${JSON.stringify(change.name || change.text.slice(0, 80))} appeared`,
    };
  }
  if (change.kind === "native-dialog") {
    const buttons = change.type === "alert" ? ["OK"] : ["OK", "Cancel"];
    return {
      id: `dialog-${index}`,
      question: QUESTION,
      data: { kind: `browser ${change.type}`, elapsedMinutes, text: change.message, controls: buttons.map((name) => ({ role: "button", name })) },
      element: { key: `native-${index}` },
      observed: `${when(probe)}, the page opened a browser ${change.type} ${JSON.stringify(change.message.slice(0, 80))}`,
    };
  }
  return undefined;
}

/** rule.timing.page-timer v1 (2.2.1). */
export const pageTimer: Check = {
  ruleId: "rule.timing.page-timer",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive", "pass"],
  usesModel: true,
  run(observations, rule, context) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      for (const probe of probesOf(observation, "time-limit")) {
        const base = { observation, evidence: probe.evidence, strength: "browser_interaction" as const };
        if (probe.stopped !== "change") {
          out.push(result(this, rule, { ...base, verdict: "pass", observed: `with the page's own clock moved ${duration(probe.elapsedMs)} forward and no input, nothing changed: no navigation, dialog, alert or cleared field (only the page's own timers are seen, not the server's)` }));
          continue;
        }
        const navigation = probe.changes.find((change) => change.kind === "navigation");
        if (navigation) {
          const where = navigation.sameOrigin ? "on the same site" : "to another site";
          out.push(result(this, rule, { ...base, verdict: "suspected_failure", confidence: 0.7, observed: `${when(probe)}, the page navigated ${where}` }));
        }
        const items = probe.changes.map((change, index) => itemFor(change, probe, index + 1)).filter((item): item is ModelItem => item !== undefined);
        // One call per step. The model's "meets" (it offers to extend, or isn't about time) is a pass
        // that says where the probe stopped, so a person sees that a later limit wasn't reached.
        const answered = askStep(this, rule, (context ?? runContext()).model(), STEP, observation, items).map((entry) =>
          pageWide(entry.verdict === "pass" ? { ...entry, observed: `${entry.observed}; the probe stops at the first change, so a time limit after it wasn't reached` } : entry, probe),
        );
        out.push(...answered);
        const cleared = probe.changes.filter((change) => change.kind === "field-cleared");
        if (!navigation && items.length === 0 && cleared.length > 0) {
          const names = cleared.map((change) => `${change.role} ${JSON.stringify(change.name)}`).join(", ");
          out.push(result(this, rule, { ...base, verdict: "inconclusive", confidence: 0.5, observed: `${when(probe)}, the page emptied ${names}, which had a value on load; a timer that clears a field may be a time limit or an animation` }));
        }
      }
    }
    return out;
  },
};

/**
 * A model result about the whole page. The dialog's key is the fresh page's, which the step's view
 * (the page under test) doesn't hold, so no element is cited; the probe's record is the evidence.
 */
function pageWide(entry: CheckResult, probe: TimeLimitProbe): CheckResult {
  const out: CheckResult = { ...entry, evidence: [...entry.evidence, ...probe.evidence] };
  delete out.element;
  return out;
}

export const TIMING_CHECKS: Check[] = [pageTimer];
