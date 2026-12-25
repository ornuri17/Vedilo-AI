// Cassettes: recorded model answers, committed under packages/judgment/cassettes/<rule>/<key>.json.
// Record keeps the first answer and never overwrites; nobody edits a cassette by hand. A wrong
// answer is fixed by changing the prompt version or the question builder, which changes the key.

import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAnswer } from "./schema.ts";
import type { ScrubbedRequest } from "./key.ts";
import type { ModelAnswer, ModelUsage } from "./types.ts";

export const CASSETTE_FORMAT = "ally-ai.model-cassette/v1";
export const DEFAULT_CASSETTE_DIR = fileURLToPath(new URL("../../cassettes", import.meta.url));
export const DEFAULT_STABILITY_DIR = fileURLToPath(new URL("../../stability", import.meta.url));

export interface Cassette {
  format: typeof CASSETTE_FORMAT;
  key: string;
  modelId: string;
  /** The scrubbed request that was sent. */
  request: ScrubbedRequest;
  /** The model's payload text, scrubbed, as the provider returned it. */
  raw: string;
  answer: ModelAnswer;
  usage: ModelUsage;
}

const SAFE_RULE = /^[a-z0-9][a-z0-9._-]*$/;
const KEY = /^[0-9a-f]{64}$/;

function pathFor(dir: string, ruleId: string, key: string): string {
  if (!SAFE_RULE.test(ruleId) || ruleId.includes("..")) throw new Error(`rule id ${JSON.stringify(ruleId)} can't name a cassette folder`);
  if (!KEY.test(key)) throw new Error("a cassette key is a sha-256 hex digest");
  return join(dir, ruleId, `${key}.json`);
}

const isNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;

export type CassetteRead = { found: false } | { found: true; cassette: Cassette } | { found: true; invalid: string };

export class CassetteStore {
  readonly dir: string;

  constructor(dir: string = DEFAULT_CASSETTE_DIR) {
    this.dir = dir;
  }

  path(ruleId: string, key: string): string {
    return pathFor(this.dir, ruleId, key);
  }

  read(ruleId: string, key: string): CassetteRead {
    const file = this.path(ruleId, key);
    if (!existsSync(file)) return { found: false };
    let data: Partial<Cassette>;
    try {
      data = JSON.parse(readFileSync(file, "utf8")) as Partial<Cassette>;
    } catch (error) {
      return { found: true, invalid: `${file}: not valid JSON (${(error as Error).message})` };
    }
    if (data.format !== CASSETTE_FORMAT || data.key !== key) return { found: true, invalid: `${file}: wrong format or key` };
    const request = data.request;
    if (!request || typeof data.modelId !== "string" || typeof data.raw !== "string" || !Array.isArray(request.questions)) {
      return { found: true, invalid: `${file}: a field is missing` };
    }
    const parsed = parseAnswer(data.answer, request.questions);
    if (!parsed.ok) return { found: true, invalid: `${file}: ${parsed.message}` };
    const usage = data.usage;
    if (!usage || !isNumber(usage.inputTokens) || !isNumber(usage.outputTokens) || !isNumber(usage.cacheReadTokens) || !isNumber(usage.cacheCreationTokens) || !isNumber(usage.costUsd)) {
      return { found: true, invalid: `${file}: usage is missing or malformed` };
    }
    return { found: true, cassette: { format: CASSETTE_FORMAT, key, modelId: data.modelId, request, raw: data.raw, answer: parsed.answer, usage } };
  }

  /**
   * Writes the cassette unless one exists, and returns false, leaving the file alone, when it does.
   * The request, raw text and answer were scrubbed before they got here. The key is a hash that the
   * token scrubber would mask, so the file is not scrubbed again.
   */
  writeFirst(cassette: Cassette): boolean {
    const file = this.path(cassette.request.ruleId, cassette.key);
    return writeNew(file, `${JSON.stringify(cassette, null, 2)}\n`);
  }

  /** The rule folders and keys on disk, for tests that list what is recorded. */
  has(ruleId: string, key: string): boolean {
    return existsSync(this.path(ruleId, key));
  }
}

/** Atomic and exclusive: a temp file is hard-linked to the name, which fails if the name exists. */
function writeNew(file: string, text: string): boolean {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  try {
    linkSync(temp, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}

export interface StabilitySample {
  answer: ModelAnswer;
  usage: ModelUsage;
}

/** Extra live answers for one request (`judge:record --repeat`). They measure stability and never replace the cassette's answer. */
export class StabilityStore {
  readonly dir: string;

  constructor(dir: string = DEFAULT_STABILITY_DIR) {
    this.dir = dir;
  }

  append(ruleId: string, key: string, sample: StabilitySample): number {
    const file = pathFor(this.dir, ruleId, key);
    let samples: StabilitySample[] = [];
    if (existsSync(file)) samples = (JSON.parse(readFileSync(file, "utf8")) as { samples: StabilitySample[] }).samples;
    samples.push(sample);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ format: "ally-ai.model-stability/v1", key, ruleId, samples }, null, 2)}\n`);
    return samples.length;
  }
}
