// The check for rule.timing.meta-refresh v1 (2.2.1 Timing Adjustable), over the refresh facts
// (decision #172), from the W3C failures F40 (a meta redirect with a time limit) and F41 (a meta
// refresh that reloads the page). It is exported as REFRESH_CHECKS but not in CHECKS: judge() throws
// for a check whose rule isn't loaded, and the rule file lands in card L7.
//
// A meta refresh can't be turned off, adjusted or extended by the user, so:
// - a delay above 0 and below 20 hours is a confirmed failure;
// - a delay of 0 isn't a time limit (an instant redirect or reload) and passes;
// - 20 hours or more is the criterion's own exception and passes.
// A page with no meta refresh gets no verdict: 2.2.1's other time limits are other rules'.

import type { Check } from "../types.ts";
import { factsPagesOf, result } from "./util.ts";

/** 2.2.1's 20-hour exception, in seconds. */
export const TWENTY_HOURS_S = 20 * 60 * 60;

/** "45 s", "300 s (5 minutes)", "7200 s (2 hours)" */
function delay(seconds: number): string {
  if (seconds < 120) return `${seconds} s`;
  if (seconds < 2 * 3600) return `${seconds} s (${Math.round(seconds / 60)} minutes)`;
  return `${seconds} s (${Math.round((seconds / 3600) * 10) / 10} hours)`;
}

/** rule.timing.meta-refresh v1 (2.2.1): a meta refresh with a delay sets a time limit the user can't turn off, adjust or extend. */
export const metaRefresh: Check = {
  ruleId: "rule.timing.meta-refresh",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass"],
  run(observations, rule) {
    return factsPagesOf(observations, "refresh").flatMap(({ observation, facts: refresh }) => {
      const meta = refresh.meta;
      if (!meta) return [];
      const what = meta.kind === "reload" ? "reloads the page" : `redirects to ${meta.sameOrigin ? "another page of the same origin" : "a page of another origin"}`;
      const base = { observation, strength: "dom" as const };
      if (meta.delaySeconds === 0) return [result(this, rule, { ...base, verdict: "pass", observed: `a meta refresh ${what} at once (delay 0), which is no time limit` })];
      if (meta.delaySeconds >= TWENTY_HOURS_S) return [result(this, rule, { ...base, verdict: "pass", observed: `a meta refresh ${what} after ${delay(meta.delaySeconds)}, 20 hours or more: the criterion's exception` })];
      const failure = meta.kind === "reload" ? "F41" : "F40";
      return [result(this, rule, { ...base, verdict: "confirmed_failure", observed: `a meta refresh ${what} after ${delay(meta.delaySeconds)}, a time limit the user can't turn off, adjust or extend (W3C failure ${failure})` })];
    });
  },
};

export const REFRESH_CHECKS: Check[] = [metaRefresh];
