// Loads the pattern entries under kb/patterns (decision 0040). An entry is Markdown with YAML
// frontmatter at <area>/<name>.md: the brief's frontmatter, the signals that point a view to the
// pattern and the intents discovery plans from it. A pattern says where and when to test, never
// what counts as a failure, so the loader refuses verdict fields, rule versions and every word
// outside its closed vocabularies, naming the file and the field.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { SCENARIOS, type Scenario } from "@ally-ai/shared";
import { VERDICT_KEYS } from "./guards.ts";
import type { RuleRegistry } from "./load.ts";
import { RULE_ID_PATTERN } from "./schema.ts";

/**
 * Facts about a view that code settles from its snapshot. An intent's `requires` lists the ones it
 * needs, and a `fact` signal points to a pattern when the view has one.
 */
export const VIEW_FACTS = [
  "has-fields", // the primary container has visible, enabled fields
  "has-submit", // the primary container has a submit control
  "has-auth-field", // a field holds a password or a one-time code
  "has-dialog-opener", // a button other than the submit control could open a dialog
  "has-role-exposed-candidate", // an element is presented as a control without a control's role
] as const;
export type ViewFact = (typeof VIEW_FACTS)[number];

/**
 * The input purposes of WCAG 2.2 section 7 (Input Purposes for User Interface Components), as
 * HTML autocomplete field names. A `purpose` signal points to a pattern when a field has one.
 */
export const INPUT_PURPOSES = [
  "name", "honorific-prefix", "given-name", "additional-name", "family-name", "honorific-suffix", "nickname",
  "username", "new-password", "current-password", "one-time-code", "organization-title", "organization",
  "street-address", "address-line1", "address-line2", "address-line3", "address-level4", "address-level3",
  "address-level2", "address-level1", "country", "country-name", "postal-code", "cc-name", "cc-given-name",
  "cc-additional-name", "cc-family-name", "cc-number", "cc-exp", "cc-exp-month", "cc-exp-year", "cc-csc",
  "cc-type", "transaction-currency", "transaction-amount", "language", "bday", "bday-day", "bday-month",
  "bday-year", "sex", "url", "photo", "tel", "tel-country-code", "tel-national", "tel-area-code", "tel-local",
  "tel-local-prefix", "tel-local-suffix", "tel-extension", "email", "impp",
] as const;
export type InputPurpose = (typeof INPUT_PURPOSES)[number];

/** The kinds of signal an entry can give; each signal names exactly one. */
export const SIGNAL_KINDS = ["fact", "purpose", "fields"] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

/**
 * What in a view's facts points to a pattern. `weight` is in [-1, 1] and never 0: a positive
 * weight points to the pattern when the signal holds, a negative one away from it.
 */
export type PatternSignal =
  | { fact: ViewFact; weight: number }
  | { purpose: InputPurpose; weight: number }
  | { fields: { min?: number; max?: number }; weight: number };

export interface PatternIntent {
  scenario: Scenario;
  goal: string;
  /** Facts the view must have for discovery to plan this intent. */
  requires: ViewFact[];
  /** Rule ids, never versions: discovery binds `rules.latest(id)`. */
  rules: string[];
}

export interface PatternEntry {
  id: string;
  scope: "pattern";
  appliesTo: string[];
  /** Share of known-good and known-bad cases the entry got right; absent until it is validated. */
  validity?: number;
  evidence?: string[];
  provenance: { author: string; run?: string; derivedFrom: string[] };
  lastValidated?: string;
  status: "active" | "needs-review" | "retired";
  version: number;
  /** An empty list is an entry every view gets, such as views/any-view.md. */
  signals: PatternSignal[];
  intents: PatternIntent[];
  /** Path relative to the patterns directory. */
  file: string;
  /** The Markdown after the frontmatter: notes for people, never read by code. */
  body: string;
}

export type PatternLoad = { ok: true; patterns: PatternEntry[] } | { ok: false; issues: string[] };

const ENTRY_PATH = /^([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
/** Files at the top of kb/patterns that are not entries. */
const NOT_ENTRIES = new Set(["README.md", ".gitkeep"]);
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

const nonEmptyString = z.string().refine((value) => value.trim().length > 0, "must not be empty");
const word = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be a lowercase word, such as signup");
const oneOf = <const T extends readonly [string, ...string[]]>(values: T, what: string) =>
  z.enum(values, {
    error: (issue) => (issue.input === undefined ? "is required" : `${JSON.stringify(issue.input)} is not ${what}; use one of ${values.join(", ")}`),
  });
const unique = <T extends z.ZodType>(item: T) =>
  z.array(item).refine((list) => new Set(list.map((value) => JSON.stringify(value))).size === list.length, "lists an item twice");

const ruleId = z.unknown().superRefine((value, context) => {
  if (typeof value !== "string") {
    context.addIssue({ code: "custom", message: "name a rule id, never a version: discovery binds the latest version of each rule" });
  } else if (!RULE_ID_PATTERN.test(value)) {
    context.addIssue({ code: "custom", message: `${JSON.stringify(value)} must be a rule id like rule.<area>.<name>, with no version` });
  }
}) as unknown as z.ZodType<string>;

const intentSchema = z.strictObject({
  scenario: oneOf(SCENARIOS, "a scenario"),
  goal: nonEmptyString,
  requires: unique(oneOf(VIEW_FACTS, "a view fact")),
  rules: unique(ruleId).min(1, "list at least one rule id"),
});

const weight = z.number().min(-1).max(1).refine((value) => value !== 0, "must not be 0");
const count = z.number().int().min(0);
const signalSchemas: Record<SignalKind, z.ZodType<PatternSignal>> = {
  fact: z.strictObject({ fact: oneOf(VIEW_FACTS, "a view fact"), weight }),
  purpose: z.strictObject({ purpose: oneOf(INPUT_PURPOSES, "a WCAG 2.2 input purpose"), weight }),
  fields: z.strictObject({
    fields: z
      .strictObject({ min: count.optional(), max: count.optional() })
      .refine((range) => range.min !== undefined || range.max !== undefined, "give min, max or both")
      .refine((range) => range.min === undefined || range.max === undefined || range.min <= range.max, "min must not be above max"),
    weight,
  }),
};

const entrySchema = z
  .strictObject({
    id: z.string(),
    scope: z.literal("pattern", { error: (issue) => (issue.input === undefined ? "is required" : "must be pattern: product knowledge lives only in kb/products") }),
    appliesTo: unique(word).min(1, "list at least one kind of view"),
    validity: z.number().min(0).max(1).optional(),
    evidence: unique(nonEmptyString).optional(),
    provenance: z.strictObject({ author: nonEmptyString, run: nonEmptyString.optional(), derivedFrom: z.array(nonEmptyString) }),
    lastValidated: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date like 2026-12-28").optional(),
    status: oneOf(["active", "needs-review", "retired"], "a status"),
    version: z.number().int().positive(),
    signals: z.array(z.record(z.string(), z.unknown())),
    intents: z
      .array(intentSchema)
      .min(1, "list at least one intent")
      .refine((intents) => new Set(intents.map((intent) => intent.scenario)).size === intents.length, "names a scenario twice"),
  })
  .superRefine((entry, context) => {
    if (entry.validity === undefined) return;
    if (entry.lastValidated === undefined) context.addIssue({ code: "custom", path: ["lastValidated"], message: "is required with validity" });
    if (!entry.evidence?.length) context.addIssue({ code: "custom", path: ["evidence"], message: "list the cases validity was measured on" });
  });

/** A key that isn't there says so, instead of zod's "expected string, received undefined". */
const parseOptions = {
  error: (issue: { code?: string; input?: unknown }) => (issue.code === "invalid_type" && issue.input === undefined ? "is required" : undefined),
};

/** Zod's issues as "file: field: message". */
function zodIssues(error: z.ZodError, file: string, prefix: string): string[] {
  return error.issues.map((issue) => `${file}: ${[prefix, ...issue.path.map(String)].filter(Boolean).join(".") || "frontmatter"}: ${issue.message}`);
}

/** Every verdict key anywhere in the frontmatter, with its path. */
function verdictFields(value: unknown, path: string[] = []): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => verdictFields(item, [...path, String(index)]));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => [
    ...(VERDICT_KEYS.includes(key) ? [[...path, key].join(".")] : []),
    ...verdictFields(inner, [...path, key]),
  ]);
}

function signalIssues(signal: Record<string, unknown>, file: string, index: number): { signal?: PatternSignal; issues: string[] } {
  const field = `signals.${index}`;
  const kinds = SIGNAL_KINDS.filter((kind) => kind in signal);
  if (kinds.length !== 1) {
    return { issues: [`${file}: ${field}: name exactly one of ${SIGNAL_KINDS.join(", ")}${kinds.length > 1 ? `, not ${kinds.join(" and ")}` : ""}`] };
  }
  const parsed = signalSchemas[kinds[0]!].safeParse(signal, parseOptions);
  return parsed.success ? { signal: parsed.data, issues: [] } : { issues: zodIssues(parsed.error, file, field) };
}

function loadEntry(dir: string, file: string, rules: Pick<RuleRegistry, "has">): { entry?: PatternEntry; issues: string[] } {
  const text = readFileSync(join(dir, file), "utf8");
  const match = FRONTMATTER.exec(text);
  if (!match) return { issues: [`${file}: frontmatter: missing; an entry starts with YAML between two --- lines`] };
  let data: unknown;
  try {
    data = parse(match[1]!);
  } catch (error) {
    return { issues: [`${file}: frontmatter: invalid YAML: ${(error as Error).message}`] };
  }
  const verdicts = verdictFields(data);
  if (verdicts.length > 0) {
    return { issues: verdicts.map((field) => `${file}: ${field}: a pattern entry can't decide a verdict; only rules in kb/rules can`) };
  }
  const parsed = entrySchema.safeParse(data, parseOptions);
  if (!parsed.success) return { issues: zodIssues(parsed.error, file, "") };

  const { signals: rawSignals, ...fields } = parsed.data;
  const issues: string[] = [];
  const [, area, name] = ENTRY_PATH.exec(file)!;
  if (fields.id !== `pattern.${area}.${name}`) issues.push(`${file}: id: ${fields.id} does not match its path; expected pattern.${area}.${name}`);
  const signals: PatternSignal[] = [];
  rawSignals.forEach((raw, index) => {
    const result = signalIssues(raw, file, index);
    issues.push(...result.issues);
    if (result.signal) signals.push(result.signal);
  });
  const keys = signals.map((signal) => JSON.stringify(Object.entries(signal).filter(([key]) => key !== "weight")));
  keys.forEach((key, index) => {
    if (keys.indexOf(key) !== index) issues.push(`${file}: signals.${index}: repeats an earlier signal`);
  });
  fields.intents.forEach((intent, index) =>
    intent.rules.forEach((id, ruleIndex) => {
      if (!rules.has(id)) issues.push(`${file}: intents.${index}.rules.${ruleIndex}: unknown rule id ${id}; no rule in kb/rules has it`);
    }),
  );
  if (issues.length > 0) return { issues };
  return { entry: { ...fields, scope: "pattern", signals, file, body: text.slice(match[0].length).trim() }, issues };
}

/**
 * Loads every entry under `dir` (kb/patterns), checking rule ids against `rules` (the registry
 * `loadRules` reads). Every problem is reported in one pass; any problem loads nothing. A directory
 * with no entries loads as an empty list.
 */
export function loadPatterns(dir: string, rules: Pick<RuleRegistry, "has">): PatternLoad {
  let files: string[];
  try {
    files = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
      .sort();
  } catch {
    return { ok: false, issues: [`${dir}: missing`] };
  }
  const issues: string[] = [];
  const patterns: PatternEntry[] = [];
  for (const file of files) {
    if (NOT_ENTRIES.has(file)) continue;
    if (!ENTRY_PATH.test(file)) {
      issues.push(`${file}: unexpected file; entries live at <area>/<name>.md`);
      continue;
    }
    const result = loadEntry(dir, file, rules);
    issues.push(...result.issues);
    if (result.entry) patterns.push(result.entry);
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, patterns };
}
