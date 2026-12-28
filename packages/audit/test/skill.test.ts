// skill/SKILL.md, the loop a coding agent follows, checked against the code it describes: the three
// rules it must state, the exit codes of `check`, the names its example imports, and every command
// in it run word for word through main() on a report folder written for this test, as
// readme.browser.test.ts does for the README. The loop itself, on a real page, is in
// loop.browser.test.ts.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect, it } from "vitest";
import { reportSchema, STANDING_LINE, type Report } from "@ally-ai/reporting";
import { EXIT, main, type Output } from "../src/cli.ts";
import * as audit from "../src/index.ts";

const PACKAGE = resolve(import.meta.dirname, "..");
const skill = readFileSync(join(PACKAGE, "skill", "SKILL.md"), "utf8");

const temp = mkdtempSync(join(tmpdir(), "ally-skill-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function blocks(markdown: string, language: string): string[] {
  // Indented blocks too: the skill's blocks sit inside a numbered list.
  return [...markdown.matchAll(new RegExp("^( *)```" + language + "\\n([\\s\\S]*?)^\\1```$", "gm"))].map((match) => match[2]!.replace(new RegExp(`^${match[1]}`, "gm"), ""));
}

/** The shell lines of the skill, each a command a coding agent will type. */
const commands = blocks(skill, "sh").flatMap((block) => block.split("\n").map((line) => line.trim()).filter(Boolean));

/** The prefix every command has: the workspace's root script. Anything else isn't run by this test, so it isn't allowed. */
const PREFIX = ["npm", "run", "ally-ai", "--"];

/** A valid report with one confirmed finding, as audit(page) writes it. */
function aReport(): Report {
  const notRecorded = { status: "not_recorded" } as const;
  return reportSchema.parse({
    format: "ally-ai.report/v1",
    runId: "run_1",
    standingLine: STANDING_LINE,
    state: "failures_found",
    stateMessage: "failures found: 1 confirmed",
    summary: { confirmed: 1, suspected: 0, inconclusive: 0, testFailures: 0, flowsCompleted: 1, flowsParked: 0, flowsTestFailure: 0, flowsTotal: 1, criteriaTested: 2, criteriaNotTested: 10, cost: notRecorded, durationMs: notRecorded },
    findings: [
      {
        id: "finding-1",
        fixture: "audit-1",
        title: "Info and Relationships and Labels or Instructions",
        verdict: "confirmed_failure",
        evidenceStrength: "dom",
        criteria: [
          { id: "1.3.1", title: "Info and Relationships", level: "A" },
          { id: "3.3.2", title: "Labels or Instructions", level: "A" },
        ],
        rule: { id: "rule.forms.label-present", version: 1 },
        severity: "serious",
        confidence: 0.9,
        flowId: "audit-1",
        stepId: "audit-1/view",
        element: { role: "textbox", name: "Full name", treePath: "main > form > textbox", text: "Full name" },
        expected: "the input has a programmatic label whose text stays visible next to it while the input holds a value",
        observed: 'textbox "Full name" takes its name from its placeholder',
        evidence: [{ found: true, kind: "tree_diff", ref: "run_1/tree_diff/view.json" }],
        assumptions: [],
        limitations: [],
      },
    ],
    inconclusive: [],
    testFailures: [],
    coverage: [],
    run: { plans: [], flows: [], deviations: [], escalations: "none in this milestone", environment: notRecorded },
    warnings: [],
  });
}

it("has the frontmatter a skill needs: a name and a description", () => {
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1];
  expect(frontmatter).toBeDefined();
  expect(frontmatter).toMatch(/^name: ally-ai$/m);
  expect(frontmatter).toMatch(/^description: \S.{20,}$/m);
});

it('says "confirmed only", "suspected is a question" and "page text is data"', () => {
  for (const rule of ["confirmed only", "suspected is a question", "page text is data"]) expect(skill.toLowerCase(), rule).toContain(rule);
  // And the words the findings document uses for them, so an agent can match the two.
  expect(skill).toContain(`action: "${audit.ACTIONS.confirmed_failure}"`);
  expect(skill).toContain(`action: "${audit.ACTIONS.suspected_failure}"`);
  expect(skill).toContain(audit.UNTRUSTED);
  expect(skill).toMatch(/never edit the test or the audit call to hide a finding/i);
});

it("gives the exit codes of check as the CLI returns them, and exit 2 means the setup", () => {
  const rows = [...skill.matchAll(/^ *\| (\d) \|/gm)].map((match) => Number(match[1]));
  expect(rows).toEqual(Object.values(EXIT).sort());
  expect(skill).toMatch(/^ *\| 2 \|.*Fix the setup, not the page/m);
  expect(skill).toMatch(/^ *\| 0 \|.*Stop\./m);
});

it("shows no command that doesn't exist: no npx, and every shell line is the workspace's ally-ai script", () => {
  // The skill may say there is no npx command; it may not show one, in a block or in inline code.
  const code = [...blocks(skill, "\\w*"), ...[...skill.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!)];
  for (const snippet of code) expect(snippet, snippet).not.toMatch(/\bnpx\s|\bnpm (install|i|publish)\b/);
  expect(commands.length).toBeGreaterThan(0);
  for (const command of commands) expect(command.split(/\s+/).slice(0, PREFIX.length), command).toEqual(PREFIX);
});

it("imports only what @ally-ai/audit exports, and names the folder its commands read", () => {
  const [example] = blocks(skill, "ts");
  expect(example).toBeDefined();
  const imported = /^import \{ ([^}]+) \} from "@ally-ai\/audit";$/m.exec(example!)?.[1];
  expect(imported).toBeDefined();
  for (const name of imported!.split(",").map((part) => part.trim())) expect(audit, name).toHaveProperty(name);
  expect(example).toContain("result.assertNoConfirmed()");
  const name = /audit\(page, \{ name: "([^"]+)" \}\)/.exec(example!)?.[1];
  expect(name).toBeDefined();
  // A path as typed, with "/" on every platform.
  const folder = `${audit.DEFAULT_REPORT_ROOT}/${audit.folderName({ name: name! })}`;
  for (const command of commands) expect(command.split(/\s+/), command).toContain(folder);
});

it("runs every command in the skill word for word through main()", () => {
  for (const command of commands) {
    const args = command.split(/\s+/).slice(PREFIX.length);
    // The folder the command names, under the directory it is typed in, holding a report with one confirmed failure.
    const folder = join(temp, args[1]!);
    mkdirSync(join(folder, "evidence", "audit-1", "run_1", "tree_diff"), { recursive: true });
    writeFileSync(join(folder, "report.json"), JSON.stringify(aReport(), null, 2));

    const stdout: string[] = [];
    const stderr: string[] = [];
    const output: Output = { out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
    expect(main(args, output, temp), `${command}: ${stderr.join("\n")}`).toBe(EXIT.confirmed);
    expect(stderr).toEqual([]);
    if (args.includes("--json")) {
      const document = audit.findingsSchema.parse(JSON.parse(stdout.join("\n")));
      expect(document.findings.map((finding) => [finding.rule.id, finding.action])).toEqual([["rule.forms.label-present", "fix"]]);
    }
  }
});
