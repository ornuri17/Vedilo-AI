// The model port (decision 0010): how judgment asks a model a closed set of questions. The model
// answers questions that code wrote, about quoted data that code collected. It never decides what
// counts as a failure: code maps the answer words to verdicts and the rule's own evidence still
// applies (CLAUDE.md, core invariant).

/** The only words a model may answer with. Code maps them: meets is a pass, does_not_meet is suspected, cannot_tell is inconclusive. */
export const ANSWER_VERDICTS = ["meets", "does_not_meet", "cannot_tell"] as const;
export type AnswerVerdict = (typeof ANSWER_VERDICTS)[number];

export interface ModelQuestion {
  /** Comes from code, unique in a request. The model can neither add nor rename one. */
  id: string;
  text: string;
}

export interface ModelRequest {
  ruleId: string;
  ruleVersion: number;
  /** Bump it with any change to `instructions` or the question wording. It is part of the request key. */
  promptVersion: string;
  /** Fixed text from code. It tells the model how to answer, never what the page says. */
  instructions: string;
  questions: ModelQuestion[];
  /** Page-derived data. It is scrubbed, then passed to the model quoted, as data. */
  input: unknown;
  /** For the caller's own trace. Never keyed, stored or sent, so the same input has the same key in every run and viewport. */
  context?: { runId?: string; viewport?: string };
}

export interface ModelAnswerItem {
  id: string;
  verdict: AnswerVerdict;
  reason: string;
}

export interface ModelAnswer {
  /** In question order, one per question. */
  answers: ModelAnswerItem[];
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
}

export const MODEL_ERROR_KINDS = [
  "model_off",
  "no_recorded_answer",
  "stale_cassette",
  "invalid_cassette",
  "invalid_request",
  "call_cap",
  "provider_failed",
  "timeout",
  "bad_response",
] as const;
export type ModelErrorKind = (typeof MODEL_ERROR_KINDS)[number];

export interface ModelError {
  kind: ModelErrorKind;
  message: string;
  /** The request key, when one was computed. */
  key?: string;
}

export type ModelResult =
  | { ok: true; answer: ModelAnswer; usage: ModelUsage; modelId: string; key: string; source: "replay" | "record" }
  | { ok: false; error: ModelError };

export interface LedgerSnapshot {
  /** Answers served: replayed ones and live ones. */
  calls: number;
  replayed: number;
  live: number;
  /** Replay misses and failed calls. They don't count as calls. */
  misses: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** For a replayed call, what it cost when it was recorded. */
  costUsd: number;
}

export type ModelMode = "replay" | "record" | "off";

export interface ModelPort {
  readonly mode: ModelMode;
  /** The recorded answer in replay, or the recorded one else a live call whose answer is recorded (first answer kept) in record. Never guesses. */
  ask(request: ModelRequest): ModelResult;
  /** The recorded answer only: never a live call, whatever the mode. A miss is a typed result. */
  recorded(request: ModelRequest): ModelResult;
  /** A live call that neither reads nor writes the cassette, for stability runs and drift checks. Record mode only. */
  sample(request: ModelRequest): ModelResult;
  ledger(): LedgerSnapshot;
}

/** What a provider returns for one prompt: the model's text payload and its usage, or a typed failure. */
export type ProviderResult =
  | { ok: true; raw: string; usage: ModelUsage }
  | { ok: false; kind: "provider_failed" | "timeout" | "bad_response"; message: string };

export interface ModelProvider {
  readonly modelId: string;
  /** `schema` is the JSON Schema of the closed answer. The provider asks for it; code validates it again. */
  complete(prompt: string, schema: object): ProviderResult;
}

export interface ModelLimits {
  /** Calls served per port (a run), replayed ones included. */
  maxCalls: number;
  maxQuestionsPerCall: number;
  maxInputBytes: number;
}
