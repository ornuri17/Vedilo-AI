// Generated values, chosen by a field's purpose (its autocomplete token, else its type and label),
// never by the page. Every value is synthetic, and addresses use example.com. A customer's test
// account comes from a secret reference instead (milestone 6).

import type { A11yNode } from "@ally-ai/shared";
import { declaredPurpose, inferPurpose } from "@ally-ai/judgment";

const VALID: Record<string, string> = {
  name: "Sam Lee",
  "given-name": "Sam",
  "family-name": "Lee",
  email: "sam.lee@example.com",
  tel: "+1 555 010 0100",
  username: "samlee",
  password: "Correct-horse-42",
  organization: "Example Co",
  "postal-code": "94105",
  "street-address": "1 Main Street",
  country: "United States",
  bday: "1990-01-01",
  url: "https://example.com",
};

/** Malformed values, for purposes with a format to break. Others keep their valid value. */
const INVALID: Record<string, string> = {
  email: "sam.lee",
  tel: "phone",
  password: "short",
  url: "not a web address",
};

const FALLBACK = "Test value";

export function purposeOf(node: A11yNode): string | undefined {
  const declared = declaredPurpose(node);
  if (declared) return declared;
  const inferred = inferPurpose(node);
  return inferred.kind === "purpose" ? inferred.purpose : undefined;
}

/** True for a field whose content is a secret the user shouldn't have to type: paste is probed there. */
export function isAuthField(node: A11yNode): boolean {
  const purpose = purposeOf(node);
  return purpose === "password" || purpose === "one-time-code" || node.dom?.attributes.type === "password";
}

/**
 * The value for a field. Checkboxes are checked only when required; radios and one-time codes are
 * left alone (the harness has no code to give).
 */
export function valueFor(node: A11yNode, kind: "valid" | "invalid"): string {
  if (node.role === "checkbox") return node.states.required ? "on" : "";
  if (node.role === "radio" || node.role === "combobox") return "";
  const purpose = purposeOf(node);
  if (purpose === "one-time-code") return "";
  if (kind === "invalid" && purpose && INVALID[purpose]) return INVALID[purpose];
  return (purpose && VALID[purpose]) || FALLBACK;
}

/** The generated value for a purpose, for a plan's `{ generated: { purpose, variant } }` value source. */
export function generatedValue(purpose: string, variant: "valid" | "invalid" | "empty"): string {
  if (variant === "empty") return "";
  if (variant === "invalid" && INVALID[purpose]) return INVALID[purpose];
  return VALID[purpose] ?? FALLBACK;
}
