// Input purposes (WCAG 2.2 section 7, Input Purposes for User Interface Components): what a field
// collects, inferred from its type and label, never from its autocomplete attribute, which is
// what the input-purpose rule judges.

import type { A11yNode } from "@ally-ai/shared";
import { normalize } from "./util.ts";

/** Purposes this table recognises, with the autocomplete field tokens that satisfy each. */
export const PURPOSE_TOKENS: Record<string, string[]> = {
  name: ["name"],
  "given-name": ["given-name"],
  "family-name": ["family-name"],
  email: ["email"],
  tel: ["tel"],
  username: ["username"],
  password: ["new-password", "current-password"],
  organization: ["organization"],
  "postal-code": ["postal-code"],
  "street-address": ["street-address", "address-line1"],
  country: ["country", "country-name"],
  bday: ["bday"],
  url: ["url"],
  "one-time-code": ["one-time-code"],
};

const BY_TYPE: Record<string, string> = { email: "email", tel: "tel", password: "password", url: "url" };

// Order matters: more specific labels come first ("company name" is not a person's name).
const BY_LABEL: [RegExp, string][] = [
  [/\b(one[- ]time|verification|security) code\b/, "one-time-code"],
  [/\be-?mail\b/, "email"],
  [/\b(phone|mobile|telephone)\b/, "tel"],
  [/\buser ?name\b/, "username"],
  [/\b(password|passcode)\b/, "password"],
  [/\b(company|organi[sz]ation)\b/, "organization"],
  [/\b(first|given) name\b|\bforename\b/, "given-name"],
  [/\b(last|family) name\b|\bsurname\b/, "family-name"],
  [/^(your |full )?name$|\bfull name\b/, "name"],
  [/\b(post ?code|postal code|zip( code)?)\b/, "postal-code"],
  [/\b(street|address line)\b/, "street-address"],
  [/\bcountry\b/, "country"],
  [/\b(birthday|date of birth)\b/, "bday"],
  [/\b(website|homepage)\b/, "url"],
];

export type PurposeInference =
  | { kind: "purpose"; purpose: string; from: "type" | "label" | "type and label" }
  | { kind: "conflict"; byType: string; byLabel: string }
  | { kind: "unknown" };

export function inferPurpose(node: A11yNode): PurposeInference {
  const byType = BY_TYPE[node.dom?.attributes.type ?? ""];
  const label = normalize(node.name);
  const byLabel = BY_LABEL.find(([pattern]) => pattern.test(label))?.[1];
  if (byType && byLabel && byType !== byLabel) return { kind: "conflict", byType, byLabel };
  if (byType && byLabel) return { kind: "purpose", purpose: byType, from: "type and label" };
  if (byType) return { kind: "purpose", purpose: byType, from: "type" };
  if (byLabel) return { kind: "purpose", purpose: byLabel, from: "label" };
  return { kind: "unknown" };
}

/** The field-name token of an autocomplete value: its last token, after section-, shipping and the like. */
export function autocompleteToken(node: A11yNode): string | undefined {
  const tokens = (node.dom?.attributes.autocomplete ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  return tokens.at(-1);
}

/** The purpose a field declares through autocomplete, when its token belongs to a known purpose. */
export function declaredPurpose(node: A11yNode): string | undefined {
  const token = autocompleteToken(node);
  if (!token) return undefined;
  return Object.entries(PURPOSE_TOKENS).find(([, tokens]) => tokens.includes(token))?.[0];
}
