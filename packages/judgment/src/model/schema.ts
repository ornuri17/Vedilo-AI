// The closed answer schema: its JSON Schema for the provider, and the strict validator that runs on
// every answer, live or replayed. Question ids come from code; an answer must match them exactly.

import { ANSWER_VERDICTS, type ModelAnswer, type ModelQuestion } from "./types.ts";

export const MAX_REASON_CHARS = 400;

export function answerJsonSchema(questions: ModelQuestion[]): object {
  const ids = questions.map((question) => question.id);
  return {
    type: "object",
    additionalProperties: false,
    required: ["answers"],
    properties: {
      answers: {
        type: "array",
        minItems: ids.length,
        maxItems: ids.length,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "verdict", "reason"],
          properties: {
            id: { type: "string", enum: ids },
            verdict: { type: "string", enum: [...ANSWER_VERDICTS] },
            reason: { type: "string", maxLength: MAX_REASON_CHARS },
          },
        },
      },
    },
  };
}

const sameKeys = (value: object, keys: string[]) => {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index]);
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Parses a model's payload against the closed schema. Extra keys, unknown, missing or repeated ids and unknown verdicts are errors. */
export function parseAnswer(payload: unknown, questions: ModelQuestion[]): { ok: true; answer: ModelAnswer } | { ok: false; message: string } {
  if (!isRecord(payload) || !sameKeys(payload, ["answers"]) || !Array.isArray(payload["answers"])) {
    return { ok: false, message: 'the answer must be exactly {"answers": [...]}' };
  }
  const byId = new Map<string, ModelAnswer["answers"][number]>();
  const known = new Set(questions.map((question) => question.id));
  for (const [index, item] of payload["answers"].entries()) {
    if (!isRecord(item) || !sameKeys(item, ["id", "verdict", "reason"])) {
      return { ok: false, message: `answers[${index}] must have exactly the keys id, verdict and reason` };
    }
    const { id, verdict, reason } = item;
    if (typeof id !== "string" || !known.has(id)) return { ok: false, message: `answers[${index}]: unknown question id` };
    if (byId.has(id)) return { ok: false, message: `answers[${index}]: question id ${id} answered twice` };
    if (typeof verdict !== "string" || !(ANSWER_VERDICTS as readonly string[]).includes(verdict)) {
      return { ok: false, message: `answers[${index}]: verdict is not one of ${ANSWER_VERDICTS.join(", ")}` };
    }
    if (typeof reason !== "string" || reason.length > MAX_REASON_CHARS) {
      return { ok: false, message: `answers[${index}]: reason must be a string of at most ${MAX_REASON_CHARS} characters` };
    }
    byId.set(id, { id, verdict: verdict as ModelAnswer["answers"][number]["verdict"], reason });
  }
  const missing = questions.filter((question) => !byId.has(question.id)).map((question) => question.id);
  if (missing.length > 0) return { ok: false, message: `no answer for question ${missing.join(", ")}` };
  return { ok: true, answer: { answers: questions.map((question) => byId.get(question.id)!) } };
}
