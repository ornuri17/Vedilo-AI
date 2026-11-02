// Scrubbing at serialization (architecture brief, "Data hygiene"): one-time codes, passwords,
// tokens and email addresses are masked before anything is persisted. Cookies are never captured.
// Screenshots are not blurred yet; that is milestone 6.

import type { A11ySnapshot } from "@ally-ai/shared";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// Six to eight digits standing alone, the usual shape of a one-time code. Years and short numbers stay.
const CODE = /(?<![\d.,-])\d{6,8}(?![\d,-]|\.\d)/g;
// JSON Web Tokens, and long opaque strings of letters, digits, - and _ that contain a digit.
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const OPAQUE = /\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/g;

export function scrubText(text: string): string {
  return text.replace(JWT, "[token]").replace(OPAQUE, "[token]").replace(EMAIL, "[email]").replace(CODE, "[code]");
}

/** Deep-copies a JSON-like value with every string scrubbed. */
export function scrubJson<T>(value: T): T {
  if (typeof value === "string") return scrubText(value) as T;
  if (Array.isArray(value)) return value.map((item) => scrubJson(item)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubJson(item)])) as T;
  }
  return value;
}

/** A scrubbed copy of a snapshot: password values are replaced outright, then every string is scrubbed. */
export function scrubSnapshot(snapshot: A11ySnapshot): A11ySnapshot {
  const copy = scrubJson(snapshot);
  for (const node of Object.values(copy.nodes)) {
    if (node.value !== undefined && node.dom?.attributes.type === "password") node.value = "[password]";
  }
  return copy;
}
