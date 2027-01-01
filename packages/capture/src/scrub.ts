// Scrubbing at serialization (architecture brief, "Data hygiene"): one-time codes, passwords,
// tokens and email addresses are masked before anything is persisted. Cookies are never captured.
// Screenshots are not blurred yet; that is milestone 6.

import type { A11ySnapshot } from "@vedilo/shared";

// Every pattern here takes linear time (card #281). A regex tried again at each position of a long run of
// letters, digits or separators rescans the run each time: 128 KB of text took 29 s. What each pattern
// matches is what it matched before; only start positions that can't match are skipped. Each skip rests on
// this: whether a match starts at a position depends only on the run of pattern characters it is in, and
// when the run's first candidate fails, every later one in the run fails too.

// An email address: a local part, "@", and a domain ending in a dot and two or more letters. Tried only
// where a run of local-part characters starts, and (EMAIL_HERE, sticky) right after an address, which can
// end inside a run: "a@b.co_x@y.io" is two addresses.
const EMAIL_AT_RUN_START = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const EMAIL_HERE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iy;
// Six to eight digits standing alone, the usual shape of a one-time code. Years and short numbers stay.
const CODE = /(?<![\d.,-])\d{6,8}(?![\d,-]|\.\d)/g;
// JSON Web Tokens, tried only at the first "eyJ" in a run of letters, digits, - and _. The lazy lookbehind
// stops at the nearest earlier "eyJ", so a run of them ("eyJ-eyJ-...") is read about twice in all.
const JWT = /\b(?=eyJ)(?<!\beyJ[A-Za-z0-9_-]*?)eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
// Long opaque strings of letters, digits, - and _ that contain a digit, tried only at the first word
// character of a run: its first word boundary ("a-a-a-..." has one at every character).
const OPAQUE = /\b(?<=(?:^|[^A-Za-z0-9_-])-*)(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/g;

export function scrubText(text: string): string {
  return maskEmails(text.replace(JWT, "[token]").replace(OPAQUE, "[token]")).replace(CODE, "[code]");
}

/** What `text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")` gives, in linear time. */
function maskEmails(text: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    let match: RegExpExecArray | null = null;
    if (from > 0) {
      EMAIL_HERE.lastIndex = from;
      match = EMAIL_HERE.exec(text);
    }
    if (!match) {
      EMAIL_AT_RUN_START.lastIndex = from;
      match = EMAIL_AT_RUN_START.exec(text);
    }
    if (!match) return out + text.slice(from);
    out += `${text.slice(from, match.index)}[email]`;
    from = match.index + match[0].length;
  }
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
