// The seam between a check and the model port (decision 0012). A check builds the items of one
// step; one port call covers them all; each item comes back as a CheckResult that goes through the
// normal `judge` path (validateFinding, folding, coverage). Code decides everything that matters:
// the question ids, the closed answer schema (the port's `parseAnswer`, run again here on the ids),
// the mapping of the model's words to verdicts, and the confidence.

import type { A11ySnapshot, EvidenceStrength, Observation, Rule } from "@ally-ai/shared";
import { result } from "../checks/util.ts";
import type { Check, CheckResult, ResultVerdict } from "../types.ts";
import type { AnswerVerdict, ModelPort } from "./types.ts";

/**
 * The model's words, mapped in code. The model can say "does not meet", never "confirmed": a
 * semantic judgment is capped at suspected (the rule's own limitation, and decision 0001).
 */
export const VERDICT_FOR: Record<AnswerVerdict, ResultVerdict> = {
  meets: "pass",
  does_not_meet: "suspected_failure",
  cannot_tell: "inconclusive",
};

/** How sure a model-judged result is, whatever the model says. Fixed in code. */
export const MODEL_CONFIDENCE = 0.6;

/** What a check says about the whole step's call. The prompt version is part of the cassette key. */
export interface ModelStep {
  /** Bump it with any change to the instructions or the question wording, then record again. */
  promptVersion: string;
  instructions: string;
  /** The strength of this evidence if the verdict is a failure. */
  strength: EvidenceStrength;
}

/** One question about one place on the page. */
export interface ModelItem {
  /** From code, unique in the step. The model can neither add nor rename one. */
  id: string;
  /** Fixed wording from code. Page text never goes in it. */
  question: string;
  /** Quoted page data the question is about. It is scrubbed and sent as data. */
  data: unknown;
  element: { key: string; snapshot?: A11ySnapshot };
  /** What code observed, for the finding's `observed`. */
  observed: string;
}

const quoted = (text: string) => JSON.stringify(text.length > 200 ? `${text.slice(0, 200)}…` : text);

/**
 * Asks the port once about all `items` of a step and returns one result per item, in order. A
 * replay miss, a failed call, a `cannot_tell` or an answer that doesn't match the items exactly is
 * an inconclusive result, never a guess. Returns nothing, and makes no call, for no items.
 */
export function askStep(check: Check, rule: Rule, port: ModelPort, step: ModelStep, observation: Observation, items: ModelItem[]): CheckResult[] {
  if (items.length === 0) return [];
  const ids = new Set(items.map((item) => item.id));
  if (ids.size !== items.length || [...ids].some((id) => !id)) throw new Error(`${check.ruleId}: item ids must be non-empty and unique`);

  const reply = port.ask({
    ruleId: check.ruleId,
    ruleVersion: check.ruleVersion,
    promptVersion: step.promptVersion,
    instructions: step.instructions,
    questions: items.map((item) => ({ id: item.id, text: item.question })),
    input: { items: items.map((item) => ({ id: item.id, ...(item.data as object) })) },
    context: { runId: observation.context.runId },
  });

  const build = (item: ModelItem, verdict: ResultVerdict, observed: string, assumptions: string[]) =>
    result(check, rule, { observation, element: item.element, verdict, strength: step.strength, confidence: MODEL_CONFIDENCE, assumptions, observed });

  if (!reply.ok) {
    const { kind, key } = reply.error;
    const assumptions = [`model pass, prompt ${step.promptVersion}`, ...(key ? [`cassette ${key}`] : [])];
    return items.map((item) => build(item, "inconclusive", `${item.observed}; the model pass gave no answer (${kind})`, assumptions));
  }

  const { answer, modelId, key } = reply;
  const assumptions = [`model ${modelId}`, `prompt ${step.promptVersion}`, `cassette ${key}`];
  // The port validated the answer; the ids must still be exactly the items'.
  const byId = new Map(answer.answers.map((entry) => [entry.id, entry] as const));
  const exact = answer.answers.length === items.length && byId.size === items.length && items.every((item) => byId.has(item.id));
  return items.map((item) => {
    const entry = exact ? byId.get(item.id) : undefined;
    if (!entry) return build(item, "inconclusive", `${item.observed}; the model's answer didn't match the questions asked`, assumptions);
    const verdict = VERDICT_FOR[entry.verdict];
    return build(item, verdict, `${item.observed}; the model said ${entry.verdict.replaceAll("_", " ")}: ${quoted(entry.reason)}`, assumptions);
  });
}
