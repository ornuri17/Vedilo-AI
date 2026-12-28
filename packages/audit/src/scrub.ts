// The report folder sits on the team's disk and is often attached to a CI run, so everything in it
// gets the report's scrub (reporting/src/scrub.ts) on top of capture's, and one more pass: the
// value of every URL parameter is masked. Capture's scrubber only catches long opaque strings, so a
// short `?token=abc` or `#code=123` in a link or the page's address would otherwise be kept.

import type { EvidenceStore } from "@ally-ai/capture";
import { scrubReport, scrubReportText } from "@ally-ai/reporting";
import type { A11ySnapshot } from "@ally-ai/shared";

// `?name=value`, `&name=value`, `#name=value` or `;name=value`: the name stays, the value goes.
const PARAMETER_VALUE = /([?&#;][\w.~%[\]-]+=)[^&#;\s"'<>]+/g;

export function maskParameterValues(text: string): string {
  return text.replace(PARAMETER_VALUE, "$1[removed]");
}

/** Deep-copies a JSON-like value with `scrub` applied to every string. */
function mapStrings<T>(value: T, scrub: (text: string) => string): T {
  if (typeof value === "string") return scrub(value) as T;
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, scrub)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, scrub)])) as T;
  return value;
}

/**
 * For a document that cites evidence (results.json): the report's scrub, which leaves our own ids
 * and refs alone, then the parameter mask. Our ids never hold `?name=value`, so the mask is safe on them.
 */
export function scrubDocument<T>(value: T): T {
  return mapStrings(scrubReport(value), maskParameterValues);
}

const scrubEvidenceText = (text: string) => maskParameterValues(scrubReportText(text));

/** A store that applies the folder's scrub before the store's own. Screenshots and other bytes pass through as they are. */
export function scrubbingStore(inner: EvidenceStore): EvidenceStore {
  return {
    put: (kind, name, content) => inner.put(kind, name, typeof content === "string" ? scrubEvidenceText(content) : content),
    putJson: (kind, name, value) => inner.putJson(kind, name, mapStrings(value, scrubEvidenceText)),
    // The inner store still replaces password values by the field's type, which this pass can't see.
    putSnapshot: (name, snapshot) => inner.putSnapshot(name, mapStrings<A11ySnapshot>(snapshot, scrubEvidenceText)),
  };
}
