import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelFrame, ModelLimits, ModelProvider, ModelRequest, ModelUsage, ProviderImage, ProviderResult } from "../../src/index.ts";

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

/** A provider that serves canned payloads and remembers every prompt, and the images and argument count of every call. */
export function fakeProvider(
  payloads: unknown[] | ((prompt: string, images: ProviderImage[] | undefined) => unknown) = [goodPayload()],
  usage: ModelUsage = USAGE,
): ModelProvider & { prompts: string[]; schemas: object[]; images: (ProviderImage[] | undefined)[]; argCounts: number[] } {
  const prompts: string[] = [];
  const schemas: object[] = [];
  const images: (ProviderImage[] | undefined)[] = [];
  const argCounts: number[] = [];
  let index = 0;
  return {
    modelId: "claude-opus-5-5",
    prompts,
    schemas,
    images,
    argCounts,
    complete(...args: [string, object, ProviderImage[]?]): ProviderResult {
      const [prompt, schema, sent] = args;
      argCounts.push(args.length);
      prompts.push(prompt);
      schemas.push(schema);
      images.push(sent);
      const payload = typeof payloads === "function" ? payloads(prompt, sent) : payloads[Math.min(index++, payloads.length - 1)];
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

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Buffer) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

/** A PNG of one colour, built here. `text` goes in a tEXt chunk: text the picture carries, as a caption would. */
export function png(rgb: [number, number, number], size = 8, text?: string): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    ...(text ? [chunk("tEXt", Buffer.from(`Comment\0${text}`, "latin1"))] : []),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export const pngFrame = (id: string, timeSec: number, rgb: [number, number, number], text?: string): ModelFrame => ({ id, timeSec, mediaType: "image/png", data: png(rgb, 8, text).toString("base64") });

/** A JPEG-headed frame of exactly `bytes` bytes of noise, which no encoding makes smaller: the largest frame a call may carry. */
export function noiseJpegFrame(id: string, timeSec: number, bytes: number, seed = 1): ModelFrame {
  const data = Buffer.alloc(bytes);
  let state = seed;
  for (let index = 0; index < bytes; index += 1) {
    state = (state * 1103515245 + 12345) >>> 0;
    data[index] = state >>> 24;
  }
  data[0] = 0xff;
  data[1] = 0xd8;
  data[2] = 0xff;
  return { id, timeSec, mediaType: "image/jpeg", data: data.toString("base64") };
}
