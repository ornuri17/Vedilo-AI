import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PHASE1_CRITERIA } from "@ally-ai/shared";
import { loadRules } from "../src/index.ts";

const RULES_DIR = fileURLToPath(new URL("../../../kb/rules", import.meta.url));

const VALID_RULE = `id: rule.forms.example
version: 1
wcag: ["3.3.1"]
appliesWhen:
  - a field is in error
preconditions: []
requiredEvidence:
  confirmed_failure:
    - no text describes the error
  pass:
    - text describes the error
acceptedImplementations: []
notThisRule: []
inconclusiveWhen: []
limitations: []
minEvidenceStrength: browser_interaction
fixtures: [fx-03]
`;

const tempDirs: string[] = [];

function rulesDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "ally-rules-"));
  tempDirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

function messages(files: Record<string, string>): string[] {
  return loadRules(rulesDir(files)).issues.map((issue) => `${issue.file}: ${issue.message}`);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the knowledge base rules", () => {
  const result = loadRules(RULES_DIR);

  it("all load without issues", () => {
    expect(result.issues).toEqual([]);
    expect(result.registry.all()).toHaveLength(18);
  });

  it("include the worked rule from the spec", () => {
    const rule = result.registry.get("rule.forms.error-described-in-text", 1);
    expect(rule).toMatchObject({
      wcag: ["3.3.1"],
      minEvidenceStrength: "browser_interaction",
      requiredEvidence: {
        confirmed_failure: ["the field is marked as in error (visually or by aria-invalid)", "and no text anywhere on the page describes the error"],
        suspected_failure: ["error text exists but does not say which field it refers to"],
        pass: ["error text describes the error and identifies the field"],
      },
    });
  });

  it("cover every phase 1 criterion", () => {
    const covered = new Set(result.registry.all().flatMap((rule) => rule.wcag));
    expect(PHASE1_CRITERIA.map((criterion) => criterion.id).filter((id) => !covered.has(id))).toEqual([]);
  });
});

describe("loadRules", () => {
  it("loads a valid rule and looks it up by id and version", () => {
    const result = loadRules(rulesDir({ "forms/example/v1.yaml": VALID_RULE, "README.md": "# docs" }));
    expect(result.ok).toBe(true);
    expect(result.registry.get("rule.forms.example", 1)?.wcag).toEqual(["3.3.1"]);
    expect(result.registry.get("rule.forms.example", 2)).toBeUndefined();
    expect(result.registry.has("rule.forms.example")).toBe(true);
  });

  it("keeps every version and knows the latest", () => {
    const result = loadRules(
      rulesDir({
        "forms/example/v1.yaml": VALID_RULE,
        "forms/example/v2.yaml": VALID_RULE.replace("version: 1", "version: 2"),
      }),
    );
    expect(result.issues).toEqual([]);
    expect(result.registry.latest("rule.forms.example")?.version).toBe(2);
    expect(result.registry.get("rule.forms.example", 1)).toBeDefined();
  });

  it("rejects a missing key", () => {
    expect(messages({ "forms/example/v1.yaml": VALID_RULE.replace("limitations: []\n", "") })).toEqual([
      "forms/example/v1.yaml: limitations: Invalid input: expected array, received undefined",
    ]);
  });

  it("rejects an unknown key", () => {
    expect(messages({ "forms/example/v1.yaml": `${VALID_RULE}severity: serious\n` })).toEqual([
      'forms/example/v1.yaml: Unrecognized key: "severity"',
    ]);
  });

  it("rejects an unknown evidence strength", () => {
    const [message] = messages({ "forms/example/v1.yaml": VALID_RULE.replace("browser_interaction", "screen_reader") });
    expect(message).toMatch(/^forms\/example\/v1.yaml: minEvidenceStrength: /);
  });

  it("rejects an id or version that doesn't match the path", () => {
    expect(messages({ "forms/other/v1.yaml": VALID_RULE })).toEqual([
      "forms/other/v1.yaml: id rule.forms.example does not match its path; expected rule.forms.other",
    ]);
    expect(messages({ "forms/example/v3.yaml": VALID_RULE })).toEqual([
      "forms/example/v3.yaml: version 1 does not match its file name v3.yaml",
    ]);
  });

  it("rejects a criterion outside phase 1", () => {
    expect(messages({ "forms/example/v1.yaml": VALID_RULE.replace('["3.3.1"]', '["1.4.3"]') })).toEqual([
      "forms/example/v1.yaml: wcag.0: 1.4.3 is not a phase 1 criterion",
    ]);
  });

  it("rejects confirmed evidence for a criterion capped at suspected", () => {
    const capped = VALID_RULE.replace('["3.3.1"]', '["2.4.7"]');
    expect(messages({ "forms/example/v1.yaml": capped })).toEqual([
      "forms/example/v1.yaml: defines confirmed_failure evidence, but 2.4.7 is capped at suspected_failure in phase 1; remove it or raise minEvidenceStrength to human_reproduced",
    ]);
    expect(messages({ "forms/example/v1.yaml": capped.replace("browser_interaction", "human_reproduced") })).toEqual([]);
  });

  it("requires pass evidence and at least one failure verdict", () => {
    const noFailure = VALID_RULE.replace("  confirmed_failure:\n    - no text describes the error\n", "");
    expect(messages({ "forms/example/v1.yaml": noFailure })).toEqual([
      "forms/example/v1.yaml: requiredEvidence: define confirmed_failure or suspected_failure evidence",
    ]);
  });

  it("rejects files in unexpected places and invalid YAML", () => {
    expect(messages({ "example.yaml": VALID_RULE, "forms/example/v1.yaml": "id: [unclosed" })).toEqual([
      "example.yaml: unexpected file; rules live at <area>/<name>/v<N>.yaml",
      expect.stringMatching(/^forms\/example\/v1.yaml: invalid YAML: /),
    ]);
  });
});
