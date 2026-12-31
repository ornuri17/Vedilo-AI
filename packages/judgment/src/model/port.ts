import { scrubJson } from "@vedilo/capture";
import type { ModelBudgetGuard } from "@vedilo/kb";
import { CassetteStore, CASSETTE_FORMAT, type Cassette } from "./cassettes.ts";
import { createCliProvider, DEFAULT_MODEL_ID } from "./cli-provider.ts";
import { buildPrompt, canonicalJson, requestKey, scrubRequest, type ScrubbedRequest } from "./key.ts";
import { Ledger } from "./ledger.ts";
import { answerJsonSchema, parseAnswer } from "./schema.ts";
import type { ModelError, ModelErrorKind, ModelLimits, ModelMode, ModelPort, ModelProvider, ModelRequest, ModelResult } from "./types.ts";

export interface ModelPortOptions {
  mode: ModelMode;
  limits: ModelLimits;
  /** Required in record mode. Replay and off never use one. */
  provider?: ModelProvider;
  /** The model id that goes in the key. Defaults to the provider's, else the default model. */
  modelId?: string;
  cassettes?: CassetteStore;
}

const SAFE_RULE = /^[a-z0-9][a-z0-9._-]*$/;

const fail = (kind: ModelErrorKind, message: string, key?: string): ModelResult => ({ ok: false, error: { kind, message, ...(key ? { key } : {}) } satisfies ModelError });

/** Strict JSON of a model's payload; a ```json fence around it is tolerated. */
function parsePayload(raw: string): { ok: true; value: unknown } | { ok: false; message: string } {
  const text = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1");
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, message: "the model's answer is not JSON" };
  }
}

export function createModelPort(options: ModelPortOptions): ModelPort {
  const { mode, limits } = options;
  if (mode === "record" && !options.provider) throw new Error("record mode needs a provider");
  const provider = mode === "record" ? options.provider : undefined;
  const modelId = options.modelId ?? provider?.modelId ?? DEFAULT_MODEL_ID;
  const cassettes = options.cassettes ?? new CassetteStore();
  const ledger = new Ledger();

  /** Checks the request against the limits and scrubs it. Everything after this sees only scrubbed data. */
  function prepare(request: ModelRequest): { ok: true; scrubbed: ScrubbedRequest; key: string } | { ok: false; result: ModelResult } {
    const invalid = (message: string) => ({ ok: false as const, result: fail("invalid_request", message) });
    if (!SAFE_RULE.test(request.ruleId) || request.ruleId.includes("..")) return invalid(`rule id ${JSON.stringify(request.ruleId)} is not a valid rule id`);
    if (!Number.isInteger(request.ruleVersion) || request.ruleVersion < 1) return invalid("rule version must be a positive integer");
    if (!request.promptVersion) return invalid("a prompt version is required");
    const { questions } = request;
    if (questions.length === 0) return invalid("a call needs at least one question");
    if (questions.length > limits.maxQuestionsPerCall) return invalid(`${questions.length} questions is above the cap of ${limits.maxQuestionsPerCall} per call (guard.model-budget)`);
    const ids = new Set(questions.map((question) => question.id));
    if (ids.size !== questions.length || [...ids].some((id) => !id)) return invalid("question ids must be non-empty and unique");
    const scrubbed = scrubRequest(request);
    const bytes = Buffer.byteLength(canonicalJson(scrubbed.input));
    if (bytes > limits.maxInputBytes) return invalid(`the input is ${bytes} bytes, above the cap of ${limits.maxInputBytes} (guard.model-budget)`);
    return { ok: true, scrubbed, key: requestKey(modelId, scrubbed) };
  }

  const capReached = (key: string): ModelResult | undefined =>
    ledger.attempted >= limits.maxCalls ? fail("call_cap", `the cap of ${limits.maxCalls} model calls per run is reached (guard.model-budget)`, key) : undefined;

  function serveCassette(scrubbed: ScrubbedRequest, key: string): ModelResult | undefined {
    const read = cassettes.read(scrubbed.ruleId, key);
    if (!read.found) return undefined;
    if ("invalid" in read) return fail("invalid_cassette", `${read.invalid}. Cassettes are never edited by hand: change the prompt version and record again.`, key);
    if (canonicalJson(read.cassette.request) !== canonicalJson(scrubbed)) {
      return fail("stale_cassette", `the recorded request for ${key} differs from the current one (the instructions changed without a new prompt version?). Bump the prompt version and record again.`, key);
    }
    ledger.reserve();
    ledger.settle("replay", read.cassette.usage);
    return { ok: true, answer: read.cassette.answer, usage: read.cassette.usage, modelId: read.cassette.modelId, key, source: "replay" };
  }

  function miss(scrubbed: ScrubbedRequest, key: string): ModelResult {
    ledger.miss();
    return fail(
      "no_recorded_answer",
      `No recorded model answer for ${scrubbed.ruleId} v${scrubbed.ruleVersion} (key ${key}). Record it with VEDILO_JUDGMENT_MODEL=record, for example: npm run judge:record -w @vedilo/judgment`,
      key,
    );
  }

  /** One live call, validated. Returns the scrubbed raw text and answer. */
  function live(scrubbed: ScrubbedRequest, key: string) {
    if (!provider) return { result: fail("model_off", "no model provider", key) };
    ledger.reserve();
    const reply = provider.complete(buildPrompt(scrubbed), answerJsonSchema(scrubbed.questions));
    if (!reply.ok) {
      ledger.fail();
      return { result: fail(reply.kind, reply.message, key) };
    }
    const spent = () => ledger.spend(reply.usage);
    const payload = parsePayload(scrubJson(reply.raw));
    if (!payload.ok) {
      spent();
      ledger.fail();
      return { result: fail("bad_response", payload.message, key) };
    }
    const parsed = parseAnswer(scrubJson(payload.value), scrubbed.questions);
    if (!parsed.ok) {
      spent();
      ledger.fail();
      return { result: fail("bad_response", parsed.message, key) };
    }
    ledger.settle("record", reply.usage);
    return { raw: scrubJson(reply.raw), answer: parsed.answer, usage: reply.usage };
  }

  return {
    mode,

    ask(request) {
      if (mode === "off") return fail("model_off", "model judgment is off (VEDILO_JUDGMENT_MODEL=off)");
      const prepared = prepare(request);
      if (!prepared.ok) return prepared.result;
      const { scrubbed, key } = prepared;
      const capped = capReached(key);
      if (capped) return capped;
      const served = serveCassette(scrubbed, key);
      if (served) return served;
      if (mode === "replay") return miss(scrubbed, key);
      const reply = live(scrubbed, key);
      if (reply.result) return reply.result;
      const cassette: Cassette = { format: CASSETTE_FORMAT, key, modelId, request: scrubbed, raw: reply.raw, answer: reply.answer, usage: reply.usage };
      // The first recorded answer is kept. If another process wrote one meanwhile, serve that.
      if (!cassettes.writeFirst(cassette)) {
        const read = cassettes.read(scrubbed.ruleId, key);
        if (read.found && "cassette" in read) return { ok: true, answer: read.cassette.answer, usage: read.cassette.usage, modelId: read.cassette.modelId, key, source: "replay" };
      }
      return { ok: true, answer: reply.answer, usage: reply.usage, modelId, key, source: "record" };
    },

    recorded(request) {
      if (mode === "off") return fail("model_off", "model judgment is off (VEDILO_JUDGMENT_MODEL=off)");
      const prepared = prepare(request);
      if (!prepared.ok) return prepared.result;
      const capped = capReached(prepared.key);
      if (capped) return capped;
      return serveCassette(prepared.scrubbed, prepared.key) ?? miss(prepared.scrubbed, prepared.key);
    },

    sample(request) {
      if (mode !== "record") return fail("model_off", "a live sample needs VEDILO_JUDGMENT_MODEL=record");
      const prepared = prepare(request);
      if (!prepared.ok) return prepared.result;
      const capped = capReached(prepared.key);
      if (capped) return capped;
      const reply = live(prepared.scrubbed, prepared.key);
      if (reply.result) return reply.result;
      return { ok: true, answer: reply.answer, usage: reply.usage, modelId, key: prepared.key, source: "record" };
    },

    ledger: () => ledger.snapshot(),
  };
}

export const DEFAULT_PORT_MODE: ModelMode = "replay";

export function parseMode(value: string | undefined): ModelMode {
  if (value === undefined || value === "") return DEFAULT_PORT_MODE;
  if (value === "replay" || value === "record" || value === "off") return value;
  throw new Error(`VEDILO_JUDGMENT_MODEL must be replay, record or off, not ${JSON.stringify(value)}`);
}

export const limitsFromGuard = (guard: ModelBudgetGuard): ModelLimits => ({
  maxCalls: guard.perRun.maxCalls,
  maxQuestionsPerCall: guard.perCall.maxQuestions,
  maxInputBytes: guard.perCall.maxInputBytes,
});

/** The port for a run: mode from VEDILO_JUDGMENT_MODEL (replay by default), limits from guard.model-budget. */
export function modelPortFromEnv(guard: ModelBudgetGuard, env: NodeJS.ProcessEnv = process.env, cassettes?: CassetteStore): ModelPort {
  const mode = parseMode(env["VEDILO_JUDGMENT_MODEL"]);
  return createModelPort({
    mode,
    limits: limitsFromGuard(guard),
    ...(cassettes ? { cassettes } : {}),
    ...(mode === "record" ? { provider: createCliProvider({ maxBudgetUsd: guard.perCall.maxCostUsd, timeoutMs: guard.perCall.timeoutMs }) } : {}),
  });
}
