import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadRules, loadSeverity } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb/rules")).registry;
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function severityDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-severity-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

describe("the severity map", () => {
  const result = loadSeverity(join(ROOT, "kb/severity"), rules);

  it("loads and gives every rule a default", () => {
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const id of rules.ids()) expect(["critical", "serious", "moderate", "minor"]).toContain(result.map.severityFor(id));
    expect(result.map.severityFor("rule.keyboard.operable")).toBe("serious");
    expect(result.map.severityFor("rule.keyboard.operable", { blocksKeyboardCompletion: true })).toBe("critical");
  });
});

describe("loadSeverity", () => {
  const valid = "version: 1\ndefaults:\n  rule.forms.example: serious\nescalations:\n  blocksKeyboardCompletion: critical\n";

  it("uses the highest version and rejects bad values, unknown keys and a version mismatch", () => {
    const dir = severityDir({ "v1.yaml": valid, "v2.yaml": valid.replace("version: 1", "version: 2").replace("serious", "minor") });
    const loaded = loadSeverity(dir);
    expect(loaded.ok && loaded.map.severityFor("rule.forms.example")).toBe("minor");
    expect(loadSeverity(severityDir({ "v1.yaml": valid.replace("serious", "awful") })).ok).toBe(false);
    expect(loadSeverity(severityDir({ "v1.yaml": `${valid}extra: 1\n` })).ok).toBe(false);
    expect(loadSeverity(severityDir({ "v2.yaml": valid }))).toEqual({ ok: false, issues: ["v2.yaml: version 1 does not match its file name"] });
  });

  it("requires a default for every rule it is checked against", () => {
    const loaded = loadSeverity(severityDir({ "v1.yaml": valid }), rules);
    expect(loaded.ok).toBe(false);
    expect(!loaded.ok && loaded.issues[0]).toMatch(/^v1\.yaml: no default severity for rule\./);
  });
});
