import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadPatterns, loadRules, type PatternEntry } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb/rules")).registry;

// A generic entry, written for the tests: no page text, selector or product.
const VALID = `---
id: pattern.forms.signup
scope: pattern
appliesTo: [signup]
validity: 0.9
evidence: [fixtures/example]
provenance: { author: engineer, derivedFrom: [] }
lastValidated: 2026-12-28
status: active
version: 1
signals:
  - purpose: new-password
    weight: 0.6
  - fact: has-auth-field
    weight: 0.2
  - purpose: current-password
    weight: -0.5
  - fields: { min: 2 }
    weight: 0.2
intents:
  - scenario: empty-submit
    goal: Submit with every required field empty
    requires: [has-fields, has-submit]
    rules: [rule.forms.error-described-in-text, rule.status.message-announced]
  - scenario: initial-state
    goal: Read the view as loaded
    requires: []
    rules: [rule.forms.label-present]
---

# Sign-up

Notes for people.
`;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function patternsDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-patterns-"));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

function issuesFor(content: string, file = "forms/signup.md"): string[] {
  const result = loadPatterns(patternsDir({ [file]: content }), rules);
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.issues;
}

describe("loadPatterns", () => {
  it("loads a valid entry into a typed PatternEntry", () => {
    const result = loadPatterns(patternsDir({ "forms/signup.md": VALID, "README.md": "# Patterns\n", ".gitkeep": "" }), rules);
    if (!result.ok) throw new Error(result.issues.join("\n"));
    expect(result.patterns).toHaveLength(1);
    const entry: PatternEntry = result.patterns[0]!;
    expect(entry).toMatchObject({
      id: "pattern.forms.signup",
      scope: "pattern",
      appliesTo: ["signup"],
      validity: 0.9,
      lastValidated: "2026-12-28",
      status: "active",
      version: 1,
      file: "forms/signup.md",
      body: "# Sign-up\n\nNotes for people.",
    });
    expect(entry.signals).toEqual([
      { purpose: "new-password", weight: 0.6 },
      { fact: "has-auth-field", weight: 0.2 },
      { purpose: "current-password", weight: -0.5 },
      { fields: { min: 2 }, weight: 0.2 },
    ]);
    expect(entry.intents[0]).toEqual({
      scenario: "empty-submit",
      goal: "Submit with every required field empty",
      requires: ["has-fields", "has-submit"],
      rules: ["rule.forms.error-described-in-text", "rule.status.message-announced"],
    });
  });

  it("loads an empty directory as an empty list", () => {
    expect(loadPatterns(patternsDir({}), rules)).toEqual({ ok: true, patterns: [] });
    expect(loadPatterns(patternsDir({ ".gitkeep": "" }), rules)).toEqual({ ok: true, patterns: [] });
  });

  it("loads the repo's kb/patterns", () => {
    expect(loadPatterns(join(ROOT, "kb/patterns"), rules)).toMatchObject({ ok: true });
  });

  it("refuses a missing directory", () => {
    const result = loadPatterns(join(tmpdir(), "vedilo-patterns-none", "kb/patterns"), rules);
    expect(result).toMatchObject({ ok: false, issues: [expect.stringMatching(/missing$/)] });
  });

  it("refuses verdict fields at any depth, naming file and field", () => {
    const issues = issuesFor(VALID.replace("version: 1\n", "version: 1\nverdict: fail\n").replace("    requires: []\n", "    requires: []\n    wcag: [\"1.3.1\"]\n"));
    expect(issues).toEqual([
      "forms/signup.md: verdict: a pattern entry can't decide a verdict; only rules in kb/rules can",
      "forms/signup.md: intents.1.wcag: a pattern entry can't decide a verdict; only rules in kb/rules can",
    ]);
  });

  it("refuses an unknown rule id, naming file and field", () => {
    const issues = issuesFor(VALID.replace("[rule.forms.label-present]", "[rule.forms.label-present, rule.forms.not-a-rule]"));
    expect(issues).toEqual(["forms/signup.md: intents.1.rules.1: unknown rule id rule.forms.not-a-rule; no rule in kb/rules has it"]);
  });

  it("refuses a rule version: entries name ids only", () => {
    const issues = issuesFor(VALID.replace("[rule.forms.label-present]", "[{ id: rule.forms.label-present, version: 1 }, rule.forms.label-present@1]"));
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatch(/^forms\/signup\.md: intents\.1\.rules\.0: name a rule id, never a version/);
    expect(issues[1]).toMatch(/^forms\/signup\.md: intents\.1\.rules\.1: .*with no version/);
  });

  it("refuses an unknown scenario, naming file and field", () => {
    const issues = issuesFor(VALID.replace("scenario: initial-state", "scenario: hover-everything"));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^forms\/signup\.md: intents\.1\.scenario: "hover-everything" is not a scenario; use one of initial-state, /);
  });

  it("refuses an unknown requires word, naming file and field", () => {
    const issues = issuesFor(VALID.replace("requires: [has-fields, has-submit]", "requires: [has-fields, has-captcha]"));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^forms\/signup\.md: intents\.0\.requires\.1: "has-captcha" is not a view fact; use one of has-fields, /);
  });

  it.each(["id", "scope", "appliesTo", "provenance", "status", "version", "signals", "intents"])("refuses a missing %s, naming file and field", (field) => {
    const content = VALID.replace(new RegExp(`^${field}:.*\\n(?:  .*\\n)*`, "m"), "");
    expect(content).not.toMatch(new RegExp(`^${field}:`, "m"));
    expect(issuesFor(content)).toContain(`forms/signup.md: ${field}: is required`);
  });

  it("refuses a missing field inside an intent", () => {
    expect(issuesFor(VALID.replace("    goal: Read the view as loaded\n", ""))).toEqual(["forms/signup.md: intents.1.goal: is required"]);
  });

  it("refuses unknown keys, bad signals and an id that doesn't match its path", () => {
    expect(issuesFor(VALID.replace("status: active", "status: active\nselector: \"#email\""))).toEqual([expect.stringMatching(/^forms\/signup\.md: frontmatter: .*"selector"/)]);
    expect(issuesFor(VALID.replace("    requires: []\n", "    requires: []\n    version: 1\n"))).toEqual([expect.stringMatching(/^forms\/signup\.md: intents\.1: .*"version"/)]);

    const signals = issuesFor(VALID.replace("id: pattern.forms.signup", "id: pattern.forms.login")
      .replace("  - purpose: new-password\n    weight: 0.6", "  - purpose: new-password\n    fact: has-fields\n    weight: 0.6")
      .replace("  - fact: has-auth-field\n    weight: 0.2", "  - fact: has-auth-field\n    weight: 0")
      .replace("  - purpose: current-password\n    weight: -0.5", "  - purpose: shoe-size\n    weight: -0.5"));
    expect(signals).toEqual([
      "forms/signup.md: id: pattern.forms.login does not match its path; expected pattern.forms.signup",
      "forms/signup.md: signals.0: name exactly one of fact, purpose, fields, not fact and purpose",
      "forms/signup.md: signals.1.weight: must not be 0",
      expect.stringMatching(/^forms\/signup\.md: signals\.2\.purpose: "shoe-size" is not a WCAG 2\.2 input purpose/),
    ]);
  });

  it("refuses product scope, a repeated scenario and validity without its evidence", () => {
    const issues = issuesFor(
      VALID.replace("scope: pattern", "scope: product")
        .replace("evidence: [fixtures/example]\n", "")
        .replace("scenario: initial-state", "scenario: empty-submit"),
    );
    expect(issues).toEqual([
      "forms/signup.md: scope: must be pattern: product knowledge lives only in kb/products",
      "forms/signup.md: intents: names a scenario twice",
    ]);
    expect(issuesFor(VALID.replace("evidence: [fixtures/example]\n", ""))).toEqual(["forms/signup.md: evidence: list the cases validity was measured on"]);
  });

  it("refuses a file outside <area>/<name>.md and one without frontmatter", () => {
    const result = loadPatterns(patternsDir({ "signup.md": VALID, "forms/notes.txt": "x", "forms/login.md": "# no frontmatter\n" }), rules);
    expect(result).toEqual({
      ok: false,
      issues: [
        "forms/login.md: frontmatter: missing; an entry starts with YAML between two --- lines",
        "forms/notes.txt: unexpected file; entries live at <area>/<name>.md",
        "signup.md: unexpected file; entries live at <area>/<name>.md",
      ],
    });
  });

  it("loads nothing when one entry is wrong", () => {
    const result = loadPatterns(patternsDir({ "forms/signup.md": VALID, "forms/login.md": VALID.replace("pattern.forms.signup", "pattern.forms.login").replace("version: 1", "version: 0") }), rules);
    expect(result).toMatchObject({ ok: false, issues: [expect.stringMatching(/^forms\/login\.md: version: /)] });
  });
});
