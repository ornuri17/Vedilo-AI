// Check for rule.auth.paste-allowed v1 (3.3.8). Comments map requiredEvidence lines to code.

import { probesOf } from "../judge.ts";
import type { A11yNode } from "@ally-ai/shared";
import type { Check, CheckResult } from "../types.ts";
import { autocompleteToken, inferPurpose } from "./purpose.ts";
import { describe, result } from "./util.ts";

const AUTH_PURPOSES = new Set(["password", "one-time-code"]);

/** appliesWhen: a password or one-time code input, known from its type, label or autocomplete token. */
export function pasteApplies(node: A11yNode): boolean {
  const inferred = inferPurpose(node);
  const token = autocompleteToken(node);
  return (inferred.kind === "purpose" && AUTH_PURPOSES.has(inferred.purpose)) || token === "one-time-code" || token === "current-password" || token === "new-password";
}

/** rule.auth.paste-allowed v1. */
export const pasteAllowed: Check = {
  ruleId: "rule.auth.paste-allowed",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.before ?? observation.browser.after;
      for (const probe of probesOf(observation, "paste")) {
        const node = snapshot.nodes[probe.key];
        if (!node) continue;
        if (!pasteApplies(node)) continue;
        const element = { key: node.key, snapshot };
        if (!probe.clipboardAvailable) {
          // inconclusiveWhen: the clipboard isn't available in the test browser.
          out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "browser_interaction", observed: `the test browser's clipboard wasn't available when pasting into ${describe(node)}` }));
        } else if (!probe.reached) {
          // Nothing was pasted, so neither verdict's required evidence exists: inconclusive, never a guess.
          out.push(result(this, rule, { observation, element, verdict: "inconclusive", strength: "browser_interaction", observed: `Tab couldn't reach ${describe(node)}, so nothing was pasted into it` }));
        } else if (probe.pasted) {
          // pass: the pasted text appears in the input.
          out.push(result(this, rule, { observation, element, verdict: "pass", strength: "browser_interaction", observed: `text pasted with the keyboard shortcut appeared in ${describe(node)}` }));
        } else {
          // suspected: pasting with the keyboard shortcut leaves the value unchanged.
          out.push(result(this, rule, { observation, element, verdict: "suspected_failure", strength: "browser_interaction", confidence: 0.9, observed: `pasting with the keyboard shortcut left ${describe(node)} unchanged` }));
        }
      }
    }
    return out;
  },
};

export const AUTH_CHECKS: Check[] = [pasteAllowed];
