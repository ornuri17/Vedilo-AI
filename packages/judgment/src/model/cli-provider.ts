// The only file that may import child_process or run a model: the Claude Code CLI on the owner's
// existing plan (decision 0010), with every tool off, so a hostile page can't make the model act.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider, ModelUsage, ProviderImage, ProviderResult } from "./types.ts";

export const DEFAULT_MODEL_ID = "claude-opus-5-5";

export interface CliProviderOptions {
  /** The executable. Tests point it at a fake. */
  command?: string;
  modelId?: string;
  /** A per-call spend cap, passed as --max-budget-usd. */
  maxBudgetUsd: number;
  timeoutMs: number;
  /** Extra environment for the child, for tests. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Every flag was checked against `claude --help` (CLI 2.1.332). The prompt goes on stdin, so it is
 * neither in argv nor limited by its size. With `images`, stdin is one stream-json user message
 * (decision #272): the CLI takes `--input-format stream-json` only with `--output-format stream-json`,
 * which `-p` takes only with `--verbose`, so those three replace `--output-format json`. The other
 * flags are the same either way.
 */
export function cliArgs(modelId: string, schema: object, maxBudgetUsd: number, images = false): string[] {
  return [
    "-p",
    ...(images ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"] : ["--output-format", "json"]),
    "--json-schema",
    JSON.stringify(schema),
    "--model",
    modelId,
    "--tools",
    "",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--setting-sources",
    "",
    "--max-budget-usd",
    String(maxBudgetUsd),
  ];
}

/**
 * Variables that make `claude -p` bill an API account or another paid backend instead of the owner's
 * plan (decision 0010: never a paid API). `-p` uses ANTHROPIC_API_KEY whenever it is set, so these are
 * removed from the child's environment, whatever the recorder's shell or the options hold.
 */
export const PAID_BACKEND_VARS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "ANTHROPIC_VERTEX_BASE_URL",
  "ANTHROPIC_FOUNDRY_API_KEY",
  "ANTHROPIC_FOUNDRY_BASE_URL",
  "ANTHROPIC_FOUNDRY_RESOURCE",
  "AWS_BEARER_TOKEN_BEDROCK",
] as const;

export function childEnv(parent: NodeJS.ProcessEnv, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...parent, ...extra };
  for (const name of PAID_BACKEND_VARS) delete env[name];
  return env;
}

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

function usageFrom(envelope: Record<string, unknown>): ModelUsage {
  const usage = (envelope["usage"] ?? {}) as Record<string, unknown>;
  return {
    inputTokens: num(usage["input_tokens"]),
    outputTokens: num(usage["output_tokens"]),
    cacheReadTokens: num(usage["cache_read_input_tokens"]),
    cacheCreationTokens: num(usage["cache_creation_input_tokens"]),
    costUsd: num(envelope["total_cost_usd"]),
  };
}

const clip = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text);

/**
 * The stdin of a call with images: one user message whose content is the prompt, then each image
 * after its label, as the Messages API's text and base64 image blocks.
 */
export function streamJsonInput(prompt: string, images: ProviderImage[]): string {
  const content = [
    { type: "text", text: prompt },
    ...images.flatMap((image) => [
      { type: "text", text: image.label },
      { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } },
    ]),
  ];
  return `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
}

/** Reads the last `result` event of the CLI's stream-json output: the same envelope as `--output-format json` prints. */
export function parseStreamOutput(stdout: string): ProviderResult {
  const lines = stdout.split("\n").filter((line) => line.trim() !== "");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    let event: unknown;
    try {
      event = JSON.parse(lines[index]!);
    } catch {
      continue;
    }
    if (event && typeof event === "object" && (event as Record<string, unknown>)["type"] === "result") return parseCliOutput(lines[index]!);
  }
  return { ok: false, kind: "bad_response", message: `claude's stream has no result event: ${clip(stdout)}` };
}

/** Reads the CLI's one JSON result. The payload is `structured_output` when present, else `result`. */
export function parseCliOutput(stdout: string): ProviderResult {
  let envelope: Record<string, unknown>;
  try {
    envelope = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    return { ok: false, kind: "bad_response", message: `claude printed output that is not JSON: ${clip(stdout)}` };
  }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return { ok: false, kind: "bad_response", message: "claude's output is not a JSON object" };
  }
  if (envelope["is_error"] === true) {
    const reason = typeof envelope["result"] === "string" ? envelope["result"] : String(envelope["subtype"] ?? "unknown error");
    return { ok: false, kind: "provider_failed", message: `claude reported an error: ${clip(reason)}` };
  }
  const payload = envelope["structured_output"] ?? envelope["result"];
  if (payload === undefined || payload === null || payload === "") {
    return { ok: false, kind: "bad_response", message: "claude's output has no structured_output or result" };
  }
  const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
  return { ok: true, raw, usage: usageFrom(envelope) };
}

export function createCliProvider(options: CliProviderOptions): ModelProvider {
  const command = options.command ?? "claude";
  const modelId = options.modelId ?? DEFAULT_MODEL_ID;
  return {
    modelId,
    complete(prompt, schema, images): ProviderResult {
      const withImages = images !== undefined && images.length > 0;
      const parse = withImages ? parseStreamOutput : parseCliOutput;
      // An empty directory, so no project file, CLAUDE.md or settings can reach the model.
      const cwd = mkdtempSync(join(tmpdir(), "vedilo-model-"));
      try {
        const run = spawnSync(command, cliArgs(modelId, schema, options.maxBudgetUsd, withImages), {
          cwd,
          input: withImages ? streamJsonInput(prompt, images) : prompt,
          encoding: "utf8",
          timeout: options.timeoutMs,
          killSignal: "SIGKILL",
          maxBuffer: 16 * 1024 * 1024,
          env: childEnv(process.env, options.env),
        });
        if (run.error) {
          const code = (run.error as NodeJS.ErrnoException).code;
          if (code === "ETIMEDOUT") return { ok: false, kind: "timeout", message: `claude did not answer within ${options.timeoutMs} ms` };
          if (code === "ENOENT") return { ok: false, kind: "provider_failed", message: `can't run "${command}": not found on PATH` };
          return { ok: false, kind: "provider_failed", message: `can't run "${command}": ${run.error.message}` };
        }
        if (run.status !== 0) {
          // The CLI prints its error as JSON on stdout; fall back to stderr.
          const out = (run.stdout ?? "").trim();
          const parsed = out ? parse(out) : undefined;
          const detail = parsed && !parsed.ok ? parsed.message : clip((run.stderr ?? "").trim() || "no output");
          return { ok: false, kind: "provider_failed", message: `claude exited with status ${run.status}: ${detail}` };
        }
        return parse(run.stdout ?? "");
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  };
}
