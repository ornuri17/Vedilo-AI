// Loads the guard files under kb/guards (kb/guards/README.md). A guard decides when the executor
// stops, never what counts as a failure: a guard file with verdict fields is refused.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { RISK_CLASSES, type RiskClass } from "@ally-ai/shared";

const pattern = z.string().refine((source) => {
  try {
    new RegExp(source, "i");
    return true;
  } catch {
    return false;
  }
}, "is not a valid regular expression");

const sourceSchema = z.strictObject({ url: z.string().url(), fetched: z.string(), supports: z.string() });

const riskGuardSchema = z.strictObject({
  id: z.literal("guard.risk"),
  version: z.number().int().positive(),
  description: z.string(),
  appliesToRoles: z.array(z.string()).min(1),
  classes: z.partialRecord(z.enum(RISK_CLASSES), z.array(pattern)),
  justification: z.array(z.string()).min(1),
});

const authWallsSchema = z.strictObject({
  id: z.literal("guard.auth-walls"),
  version: z.number().int().positive(),
  description: z.string(),
  captcha: z.strictObject({
    urlPrefixes: z.array(z.string().url()),
    containerClasses: z.array(z.string().regex(/^[\w-]+$/)),
    textPatterns: z.array(pattern),
  }),
  sso: z.strictObject({ crossOriginPasswordField: z.boolean() }),
  sources: z.array(sourceSchema).min(1),
});

const budgetsSchema = z.strictObject({
  id: z.literal("guard.budgets"),
  version: z.number().int().positive(),
  description: z.string(),
  perFlow: z.strictObject({
    maxSteps: z.number().int().positive(),
    maxWallMs: z.number().int().positive(),
    maxLlmCalls: z.number().int().min(0),
  }),
  loop: z.strictObject({ maxRepeats: z.number().int().min(2) }),
  settle: z.strictObject({ maxRetryFactor: z.number().min(1) }),
  plan: z.strictObject({ maxFlows: z.number().int().positive(), maxStepsPerFlow: z.number().int().positive() }),
  justification: z.array(z.string()).min(1),
});

/** The spec's maxLlmCallsPerFlow (docs/poc-spec.md). A model-budget guard can lower it, never raise it. */
export const SPEC_MAX_LLM_CALLS_PER_FLOW = 80;

const modelBudgetSchema = z.strictObject({
  id: z.literal("guard.model-budget"),
  version: z.number().int().positive(),
  description: z.string(),
  perRun: z.strictObject({ maxCalls: z.number().int().positive().max(SPEC_MAX_LLM_CALLS_PER_FLOW, "is above the spec's 80 model calls per flow") }),
  perCall: z.strictObject({
    maxQuestions: z.number().int().positive(),
    maxInputBytes: z.number().int().positive(),
    maxCostUsd: z.number().positive(),
    timeoutMs: z.number().int().positive(),
  }),
  justification: z.array(z.string()).min(1),
});

export interface RiskGuard {
  id: "guard.risk";
  version: number;
  appliesToRoles: string[];
  /** The strictest class whose pattern matches the name, or undefined. */
  floorFor(role: string, name: string): RiskClass | undefined;
}

export type AuthWallGuard = z.infer<typeof authWallsSchema> & {
  /** True when visible text asks for a CAPTCHA's test. */
  matchesChallengeText(text: string): boolean;
  /** True when a script or frame URL belongs to a CAPTCHA service. */
  matchesCaptchaUrl(url: string): boolean;
};

export type BudgetGuard = z.infer<typeof budgetsSchema>;

/** Bounds on the model port. Like every guard it can only stop a call; it never decides a verdict. */
export type ModelBudgetGuard = z.infer<typeof modelBudgetSchema>;

export interface Guards {
  risk: RiskGuard;
  authWalls: AuthWallGuard;
  budgets: BudgetGuard;
  model: ModelBudgetGuard;
}

export type GuardLoad = { ok: true; guards: Guards } | { ok: false; issues: string[] };

/** Keys that belong to rules. A guard or a pattern entry can never decide a verdict. */
export const VERDICT_KEYS = ["requiredEvidence", "verdict", "verdicts", "wcag", "minEvidenceStrength"];

function latestFile(dir: string): { version: number; data: unknown; file: string } | { error: string } {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return { error: `${dir}: missing` };
  }
  const latest = files
    .map((file) => /^v([1-9]\d*)\.yaml$/.exec(file))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => Number(match[1]))
    .sort((a, b) => a - b)
    .at(-1);
  if (latest === undefined) return { error: `${dir}: no vN.yaml file` };
  const file = join(dir, `v${latest}.yaml`);
  try {
    return { version: latest, data: parse(readFileSync(file, "utf8")), file };
  } catch (error) {
    return { error: `${file}: invalid YAML: ${(error as Error).message}` };
  }
}

function load<T extends { version: number }>(dir: string, schema: z.ZodType<T>, issues: string[]): T | undefined {
  const read = latestFile(dir);
  if ("error" in read) {
    issues.push(read.error);
    return undefined;
  }
  if (read.data && typeof read.data === "object") {
    const verdictKeys = VERDICT_KEYS.filter((key) => key in (read.data as object));
    if (verdictKeys.length > 0) {
      issues.push(`${read.file}: ${verdictKeys.join(", ")}: a guard can't decide a verdict; only rules in kb/rules can (kb/guards/README.md)`);
      return undefined;
    }
  }
  const parsed = schema.safeParse(read.data);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) issues.push(`${read.file}: ${issue.path.join(".")}: ${issue.message}`);
    return undefined;
  }
  if (parsed.data.version !== read.version) {
    issues.push(`${read.file}: version ${parsed.data.version} does not match its file name`);
    return undefined;
  }
  return parsed.data;
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** Loads the highest version of each guard under `dir` (kb/guards). */
export function loadGuards(dir: string): GuardLoad {
  const issues: string[] = [];
  const known = new Set(["risk", "auth-walls", "budgets", "model"]);
  for (const entry of readdirSync(dir)) {
    if (statSync(join(dir, entry)).isDirectory() && !known.has(entry)) issues.push(`${join(dir, entry)}: unknown guard`);
  }
  const risk = load(join(dir, "risk"), riskGuardSchema, issues);
  const authWalls = load(join(dir, "auth-walls"), authWallsSchema, issues);
  const budgets = load(join(dir, "budgets"), budgetsSchema, issues);
  const model = load(join(dir, "model"), modelBudgetSchema, issues);
  if (!risk || !authWalls || !budgets || !model || issues.length > 0) return { ok: false, issues };

  const riskPatterns = RISK_CLASSES.map((riskClass) => ({
    risk: riskClass,
    patterns: (risk.classes[riskClass] ?? []).map((source) => new RegExp(source, "i")),
  }));
  const challengeText = authWalls.captcha.textPatterns.map((source) => new RegExp(source, "i"));
  return {
    ok: true,
    guards: {
      risk: {
        id: "guard.risk",
        version: risk.version,
        appliesToRoles: risk.appliesToRoles,
        floorFor(role, name) {
          if (!risk.appliesToRoles.includes(role)) return undefined;
          const text = normalize(name);
          let floor: RiskClass | undefined;
          for (const { risk: riskClass, patterns } of riskPatterns) {
            if (patterns.some((regex) => regex.test(text))) floor = riskClass; // RISK_CLASSES is weakest first
          }
          return floor;
        },
      },
      authWalls: {
        ...authWalls,
        matchesChallengeText: (text) => challengeText.some((regex) => regex.test(normalize(text))),
        matchesCaptchaUrl: (url) => authWalls.captcha.urlPrefixes.some((prefix) => url.startsWith(prefix)),
      },
      budgets,
      model,
    },
  };
}
