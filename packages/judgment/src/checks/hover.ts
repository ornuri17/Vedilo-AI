// The check for rule.hover.content-on-hover v1 (1.4.13 Content on Hover or Focus), over the
// hover-content probe. It is exported but not in CHECKS: judge() throws for a check whose rule isn't
// loaded, and the rule file lands in its own card. The verdicts follow the rule's proposed cap,
// suspected: the probe can't know every exception (an input error, information no longer valid).

import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { describe, result } from "./util.ts";

const HOW = { pointer: "the pointer moved onto it", focus: "Tab focused it" } as const;

/** rule.hover.content-on-hover v1 (1.4.13). */
export const contentOnHover: Check = {
  ruleId: "rule.hover.content-on-hover",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.after;
      for (const probe of probesOf(observation, "hover-content")) {
        const node = snapshot.nodes[probe.key];
        if (!node) continue;
        const element = { key: node.key, snapshot };
        const evidence = probe.evidence;
        const shown = `content appeared when ${HOW[probe.via]} on ${describe(node)}`;
        const base = { observation, element, evidence, strength: "browser_interaction" as const };

        // Content that stayed once the pointer left may be the page's own (a timer, a toast), so
        // no condition counts, whatever the probe says.
        if (!probe.reproduced) {
          out.push(result(this, rule, { ...base, verdict: "inconclusive", observed: `${shown}; it stayed once the pointer left, so nothing shows that this element showed it` }));
          continue;
        }

        // Each condition the probe tested and found failing, with the exception the rule allows.
        const failed: string[] = [];
        const unsure: string[] = [];
        if (probe.persistent === false) failed.push(`it went away by itself within ${probe.waitedMs} ms, with the ${probe.via === "pointer" ? "pointer" : "focus"} left in place`);
        if (probe.hoverable === false) failed.push("it went away when the pointer moved onto it");
        if (probe.dismissible === false) {
          // Not dismissible is allowed when the content obscures and replaces nothing.
          if (probe.coversOther) failed.push("Escape didn't dismiss it, and it covers other content");
          else unsure.push("Escape didn't dismiss it, but it covers no other content, which the criterion allows");
        }
        if (failed.length > 0) {
          out.push(result(this, rule, { ...base, verdict: "suspected_failure", observed: `${shown}; ${failed.join("; ")}` }));
          continue;
        }
        // Untested conditions: content that didn't persist, a box the pointer couldn't reach, focus Escape moved.
        if (probe.persistent === null) unsure.push("whether it stays wasn't tested");
        if (probe.via === "pointer" && probe.hoverable === null) unsure.push("the pointer couldn't be moved onto it");
        if (probe.dismissible === null) unsure.push("Escape couldn't be tested with focus left in place");
        if (unsure.length > 0) {
          out.push(result(this, rule, { ...base, verdict: "inconclusive", observed: `${shown}; ${unsure.join("; ")}` }));
          continue;
        }
        const conditions = probe.via === "pointer" ? "it stayed, stayed with the pointer on it, and Escape dismissed it" : "it stayed, and Escape dismissed it with focus left in place";
        out.push(result(this, rule, { ...base, verdict: "pass", observed: `${shown}; ${conditions}` }));
      }
    }
    return out;
  },
};
