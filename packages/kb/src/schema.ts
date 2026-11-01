// Schema for rule files in kb/rules (format documented in kb/rules/README.md). Strict: an unknown or
// misspelled key is an error, so a rule can never carry a field the loader silently ignores.

import { z } from "zod";
import { EVIDENCE_STRENGTHS, isPhase1Criterion, type Rule } from "@ally-ai/shared";

const nonEmptyString = z.string().refine((value) => value.trim().length > 0, "must not be empty");
const conditions = z.array(nonEmptyString).min(1, "list at least one condition");

export const RULE_ID_PATTERN = /^rule\.([a-z0-9]+(?:-[a-z0-9]+)*)\.([a-z0-9]+(?:-[a-z0-9]+)*)$/;
export const FIXTURE_ID_PATTERN = /^fx-\d{2}$/;

export const ruleSchema = z.strictObject({
  id: z.string().regex(RULE_ID_PATTERN, "must look like rule.<area>.<name>"),
  version: z.number().int().positive(),
  wcag: z
    .array(z.string().refine(isPhase1Criterion, { error: (issue) => `${String(issue.input)} is not a phase 1 criterion` }))
    .min(1),
  appliesWhen: conditions,
  preconditions: z.array(nonEmptyString),
  requiredEvidence: z
    .strictObject({
      confirmed_failure: conditions.optional(),
      suspected_failure: conditions.optional(),
      pass: conditions,
    })
    .refine((evidence) => evidence.confirmed_failure || evidence.suspected_failure, "define confirmed_failure or suspected_failure evidence"),
  acceptedImplementations: z.array(nonEmptyString),
  notThisRule: z.array(nonEmptyString),
  inconclusiveWhen: z.array(nonEmptyString),
  limitations: z.array(nonEmptyString),
  minEvidenceStrength: z.enum(EVIDENCE_STRENGTHS),
  fixtures: z.array(z.string().regex(FIXTURE_ID_PATTERN, "must look like fx-NN")).min(1, "a rule must name the fixtures that test it"),
});

// A parsed rule must be usable wherever shared expects a Rule.
const parsedRuleIsRule = (rule: z.infer<typeof ruleSchema>): Rule => rule;
void parsedRuleIsRule;
