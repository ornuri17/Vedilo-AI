import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGES = fileURLToPath(new URL("../../../", import.meta.url));
const PROVIDER = "judgment/src/model/cli-provider.ts";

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

  it("is the only source that imports child_process", () => {
    expect(all.find(({ file }) => file === PROVIDER)?.text).toMatch(CHILD_PROCESS);
    expect(others.filter(({ text }) => CHILD_PROCESS.test(text)).map(({ file }) => file)).toEqual([]);
  });

  it("is the only source that names a model client", () => {
    const named = others.filter(({ text }) => MODEL_CLIENTS.some((pattern) => pattern.test(text))).map(({ file }) => file);
    expect(named).toEqual([]);
  });
});
