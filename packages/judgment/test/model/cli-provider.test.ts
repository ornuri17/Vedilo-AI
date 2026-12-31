import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PAID_BACKEND_VARS, cliArgs, createCliProvider, parseCliOutput } from "../../src/model/cli-provider.ts";
import { answerJsonSchema } from "../../src/model/schema.ts";
import { envelope, fakeClaude, goodPayload, request } from "./helpers.ts";

const schema = answerJsonSchema(request().questions);
const options = (fake: { command: string; env: NodeJS.ProcessEnv }, extra = {}) => ({ command: fake.command, env: fake.env, maxBudgetUsd: 0.25, timeoutMs: 5000, ...extra });
const logged = (file: string) => JSON.parse(readFileSync(file, "utf8")) as { argv: string[]; stdin: string; cwd: string; cwdFiles: string[]; envNames: string[] };

describe("the CLI provider, against a fake claude process", () => {
  it("passes exactly the documented flags, the prompt on stdin, and runs in an empty temp directory", () => {
    const fake = fakeClaude();
    fake.config({ stdout: envelope(goodPayload()) });
    const reply = createCliProvider(options(fake)).complete("PROMPT TEXT", schema);
    expect(reply.ok).toBe(true);
    const call = logged(fake.log);
    expect(call.argv).toEqual([
      "-p",
      "--output-format",
      "json",
      "--json-schema",
      JSON.stringify(schema),
      "--model",
      "claude-opus-5-5",
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--setting-sources",
      "",
      "--max-budget-usd",
      "0.25",
    ]);
    expect(call.stdin).toBe("PROMPT TEXT");
    expect(call.cwdFiles).toEqual([]);
    expect(call.cwd).toMatch(/vedilo-model-/);
    expect(existsSync(call.cwd)).toBe(false); // removed afterwards
  });

  it("never passes a variable that would bill an API or another paid backend, even when the parent and the options set it", () => {
    const fake = fakeClaude();
    fake.config({ stdout: envelope(goodPayload()) });
    const saved = Object.fromEntries(PAID_BACKEND_VARS.map((name) => [name, process.env[name]]));
    for (const name of PAID_BACKEND_VARS) process.env[name] = "from-parent";
    try {
      createCliProvider(options(fake, { env: { ...fake.env, ANTHROPIC_API_KEY: "from-options" } })).complete("p", schema);
    } finally {
      for (const name of PAID_BACKEND_VARS) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }
    const { envNames } = logged(fake.log);
    for (const name of PAID_BACKEND_VARS) expect(envNames).not.toContain(name);
    expect(envNames).toContain("FAKE_CLAUDE_LOG"); // the rest of the environment still reaches it
    expect(envNames).toContain("PATH");
  });

  it("builds argv from the arguments alone", () => {
    expect(cliArgs("m", { a: 1 }, 1)).toContain("--tools");
    expect(cliArgs("m", { a: 1 }, 1)[cliArgs("m", { a: 1 }, 1).indexOf("--tools") + 1]).toBe("");
  });

  it("reads structured_output, usage and cost", () => {
    const fake = fakeClaude();
    fake.config({ stdout: envelope(goodPayload()) });
    const reply = createCliProvider(options(fake)).complete("p", schema);
    expect(reply).toEqual({
      ok: true,
      raw: JSON.stringify(goodPayload()),
      usage: { inputTokens: 321, outputTokens: 45, cacheReadTokens: 6, cacheCreationTokens: 7, costUsd: 0.0123 },
    });
  });

  it("falls back to the result text when there is no structured_output", () => {
    const parsed = parseCliOutput(envelope(JSON.stringify(goodPayload())));
    expect(parsed).toMatchObject({ ok: true, raw: JSON.stringify(goodPayload()) });
  });

  it("returns a typed error when claude reports one, exits non-zero, prints junk or is missing", () => {
    expect(parseCliOutput(JSON.stringify({ is_error: true, result: "Not logged in · Please run /login" }))).toEqual({ ok: false, kind: "provider_failed", message: "claude reported an error: Not logged in · Please run /login" });
    expect(parseCliOutput("not json")).toMatchObject({ ok: false, kind: "bad_response" });
    expect(parseCliOutput(JSON.stringify({ is_error: false }))).toMatchObject({ ok: false, kind: "bad_response" });

    const fake = fakeClaude();
    fake.config({ stdout: JSON.stringify({ is_error: true, result: "Not logged in" }), exit: 1 });
    expect(createCliProvider(options(fake)).complete("p", schema)).toMatchObject({ ok: false, kind: "provider_failed", message: expect.stringContaining("Not logged in") });

    fake.config({ stderr: "boom", exit: 2 });
    expect(createCliProvider(options(fake)).complete("p", schema)).toMatchObject({ ok: false, kind: "provider_failed", message: expect.stringContaining("boom") });

    expect(createCliProvider({ ...options(fake), command: "/nonexistent/claude" }).complete("p", schema)).toMatchObject({ ok: false, kind: "provider_failed", message: expect.stringContaining("not found") });
  });

  it("times out", () => {
    const fake = fakeClaude();
    fake.config({ stdout: envelope(goodPayload()), sleepMs: 5000 });
    const started = Date.now();
    const reply = createCliProvider(options(fake, { timeoutMs: 300 })).complete("p", schema);
    expect(reply).toMatchObject({ ok: false, kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(4000);
  });
});
