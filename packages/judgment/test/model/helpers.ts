import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelLimits, ModelProvider, ModelRequest, ModelUsage, ProviderResult } from "../../src/index.ts";

export const LIMITS: ModelLimits = { maxCalls: 10, maxQuestionsPerCall: 5, maxInputBytes: 4000 };
export const USAGE: ModelUsage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.01 };

export function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    ruleId: "rule.test.demo",
    ruleVersion: 1,
    promptVersion: "p1",
    instructions: "Judge each question about the quoted data.",
    questions: [
      { id: "q1", text: "Is the first name descriptive?" },
      { id: "q2", text: "Is the second name descriptive?" },
    ],
    input: { items: [{ role: "button", name: "Save" }, { role: "button", name: "Click here" }] },
    ...overrides,
  };
}

export const goodPayload = (ids: string[] = ["q1", "q2"]) => ({ answers: ids.map((id) => ({ id, verdict: "meets", reason: `ok ${id}` })) });

/** A provider that serves canned payloads and remembers every prompt. */
export function fakeProvider(payloads: unknown[] | ((prompt: string) => unknown) = [goodPayload()], usage: ModelUsage = USAGE): ModelProvider & { prompts: string[]; schemas: object[] } {
  const prompts: string[] = [];
  const schemas: object[] = [];
  let index = 0;
  return {
    modelId: "claude-opus-5-5",
    prompts,
    schemas,
    complete(prompt, schema): ProviderResult {
      prompts.push(prompt);
      schemas.push(schema);
      const payload = typeof payloads === "function" ? payloads(prompt) : payloads[Math.min(index++, payloads.length - 1)];
      return { ok: true, raw: typeof payload === "string" ? payload : JSON.stringify(payload), usage };
    },
  };
}

export interface FakeClaude {
  command: string;
  /** Environment for the child that points the script at its config and log. */
  env: NodeJS.ProcessEnv;
  config(value: { stdout?: string; stderr?: string; exit?: number; sleepMs?: number }): void;
  log: string;
}

/** An executable that stands in for `claude`: it logs argv, stdin, cwd and the cwd's contents, then prints what the test told it to. */
export function fakeClaude(): FakeClaude {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-fake-claude-"));
  const command = join(dir, "claude");
  const log = join(dir, "log.json");
  const configFile = join(dir, "config.json");
  writeFileSync(
    command,
    `#!/usr/bin/env node
const fs = require("fs");
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd(), cwdFiles: fs.readdirSync(process.cwd()), envNames: Object.keys(process.env) }));
const config = JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_CONFIG, "utf8"));
const finish = () => { if (config.stderr) process.stderr.write(config.stderr); process.stdout.write(config.stdout ?? ""); process.exit(config.exit ?? 0); };
if (config.sleepMs) setTimeout(finish, config.sleepMs); else finish();
`,
  );
  chmodSync(command, 0o755);
  const fake: FakeClaude = {
    command,
    env: { FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_CONFIG: configFile },
    config: (value) => writeFileSync(configFile, JSON.stringify(value)),
    log,
  };
  fake.config({});
  return fake;
}

export const envelope = (payload: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: typeof payload === "string" ? payload : "",
    ...(typeof payload === "string" ? {} : { structured_output: payload }),
    total_cost_usd: 0.0123,
    usage: { input_tokens: 321, output_tokens: 45, cache_read_input_tokens: 6, cache_creation_input_tokens: 7 },
    ...extra,
  });
