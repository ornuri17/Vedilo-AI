// The report scrubs everything it writes, again, even though its inputs were scrubbed when they
// were captured: a report leaves the machine (an attachment, a ticket), so it gets its own pass.

import { scrubText } from "@vedilo/capture";

// A secret-looking label followed by `:` or `=` and a value. Prose such as "the password field"
// has neither and stays. "Password: required" does match and is masked, which costs a little
// fidelity and is the safe side of the trade.
const LABELLED_SECRET = /\b(password|passwd|passcode|passphrase|one-time code|otp|secret|api[ _-]?key|token)(["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi;

export function scrubReportText(value: string): string {
  return scrubText(value).replace(LABELLED_SECRET, (_all, label: string, separator: string) => `${label}${separator}[removed]`);
}

// Keys that hold storage keys and identifiers made by our own code, never page content. Scrubbing
// could mangle a long id that happens to look like a token, and then the reference wouldn't resolve.
const IDENTIFIER_KEYS = new Set(["id", "ref", "note", "findingIds", "runId", "flowId", "stepId", "fixture", "ruleId", "planId", "planHash", "cassetteKey"]);

/** Deep-copies a JSON-like value with every string scrubbed, except the identifier keys. */
export function scrubReport<T>(value: T, key?: string): T {
  if (key !== undefined && IDENTIFIER_KEYS.has(key)) return value;
  if (typeof value === "string") return scrubReportText(value) as T;
  if (Array.isArray(value)) return value.map((item) => scrubReport(item, key)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, scrubReport(item, name)])) as T;
  }
  return value;
}
