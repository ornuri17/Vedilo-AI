import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGES = fileURLToPath(new URL("../../../", import.meta.url));
const PROVIDER = "judgment/src/model/cli-provider.ts";
// The pull-request action runs git and the team's own commands through bash (decision 0027), and nothing else.
const ACTION = "audit/src/action.ts";
const ACTION_PROGRAMS = ["bash", "git"];
// Speech to text runs ffmpeg and whisper-cli, each on its own by execFile with no shell (decision #275), and nothing else.
const SPEECH_RUN = "capture/src/speech-run.ts";

function sources(): { file: string; text: string }[] {
  const found: { file: string; text: string }[] = [];
  for (const pkg of readdirSync(PACKAGES)) {
    const src = join(PACKAGES, pkg, "src");
    let entries;
    try {
      entries = readdirSync(src, { recursive: true, withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isFile() && /\.(ts|tsx|js|mjs)$/.test(entry.name)) {
        const path = join(entry.parentPath, entry.name);
        found.push({ file: relative(PACKAGES, path), text: readFileSync(path, "utf8") });
      }
    }
  }
  return found;
}

// A model client is an SDK, an HTTP call to a model API, or a process that runs a model.
const MODEL_CLIENTS = [/@anthropic-ai\//, /\banthropic\b/i, /\bopenai\b/i, /@google\/generative-ai/, /api\.anthropic\.com/, /\bspawnSync\(\s*["'`]claude["'`]/];
const CHILD_PROCESS = /(from\s+|require\(\s*)["'](node:)?child_process["']|import\(\s*["'](node:)?child_process["']/;

describe("only the CLI provider reaches a model", () => {
  const all = sources();
  const others = all.filter(({ file }) => file !== PROVIDER);

  it("finds the provider and a useful number of sources", () => {
    expect(all.some(({ file }) => file === PROVIDER)).toBe(true);
    expect(all.length).toBeGreaterThan(30);
  });

  it("is the only source that imports child_process, apart from the action, which starts only git and bash, and speech-run, which starts only ffmpeg and whisper-cli", () => {
    expect(all.find(({ file }) => file === PROVIDER)?.text).toMatch(CHILD_PROCESS);
    expect(others.filter(({ text }) => CHILD_PROCESS.test(text)).map(({ file }) => file).sort()).toEqual([ACTION, SPEECH_RUN]);
    const action = all.find(({ file }) => file === ACTION)!.text;
    expect(action).toMatch(/import \{ spawnSync, type SpawnSyncOptions \} from "node:child_process";/);
    const calls = [...action.matchAll(/\bspawnSync\(\s*([^,]+),/g)].map((match) => match[1]!.trim());
    expect(calls.sort()).toEqual(ACTION_PROGRAMS.map((program) => JSON.stringify(program)));
    expect(action).not.toMatch(/\b(spawn|exec|execSync|execFile|execFileSync|fork)\(/);
  });

  it("lets speech-run start only ffmpeg and whisper-cli, by execFile with no shell", () => {
    const speech = all.find(({ file }) => file === SPEECH_RUN)!.text;
    expect(speech).toMatch(/^import \{ execFile \} from "node:child_process";$/m);
    // Not a regex .exec(): a child_process function called on its own.
    expect(speech).not.toMatch(/(?<![.\w])(spawn|spawnSync|exec|execSync|execFileSync|fork)\(|\bshell\s*:/);
    // One execFile call, in run(), whose program is always a tool found on PATH: ffmpeg or whisper-cli.
    expect([...speech.matchAll(/\bexecFile\(\s*([^,]+),/g)].map((match) => match[1]!.trim())).toEqual(["program"]);
    expect([...speech.matchAll(/\bawait run\(\s*([^,]+),/g)].map((match) => match[1]!.trim()).sort()).toEqual(["tools.ffmpeg", "tools.whisper"]);
    expect([...speech.matchAll(/onPath\("([^"]+)"/g)].map((match) => match[1]).sort()).toEqual(["ffmpeg", "whisper-cli"]);
  });

  it("is the only source that names a model client", () => {
    const named = others.filter(({ text }) => MODEL_CLIENTS.some((pattern) => pattern.test(text))).map(({ file }) => file);
    expect(named).toEqual([]);
  });
});
