// npm run discover -- plan --url <loopback url> --out <new folder>
// npm run discover -- approve --dir <run folder> --answers <answers.json> [--by <name>]
//
// `plan` opens the page, perceives it, runs discovery with the pattern entries in kb/patterns and
// writes proposal.json, snapshot.json, screenshot.png and approve.html (the page a person approves
// on, decision #200) into a new folder. It exits 0 when the proposal is written, whatever it holds
// (a plan, a question or a reason), and 2 when the URL isn't loopback, the folder exists or the
// page can't be captured.
//
// `approve` reads the folder's proposal and the person's answers. It exits 0 when it wrote
// approved-plan.json and approval.json, 1 when the answer to the match question was "no" (no
// approval is written), and 2 when it refused the answers or the folder. It writes nothing to kb/.
//
// `run` runs the folder's approved plan, judges it and writes report.json and report.html with the
// criteria ledger. It exits 0 when the plan ran and the report is written, 1 when the view had no
// plan (the report then says every criterion went untested and why), and 2 when it refused: an
// approved-plan.json that doesn't match approval.json's hash, no approval, a folder already run.

import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadGuards, loadPatterns, loadRules, loadSeverity, type PatternEntry, type RuleRegistry } from "@ally-ai/kb";
import { ledgerInputFrom } from "@ally-ai/reporting";
import type { PlanLimits } from "@ally-ai/shared";
import { approve, APPROVAL_FILE, APPROVED_PLAN_FILE, EXAMPLES_FILE } from "./approve.ts";
import { PAGE_FILE } from "./page.ts";
import { planView, PROPOSAL_FILE } from "./plan.ts";
import { HTML_FILE, REPORT_FILE, runApproved, type RunKnowledge } from "./run.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export const EXIT = { done: 0, declined: 1, refused: 2 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export const USAGE = [
  "usage: npm run discover -- plan --url <loopback url> --out <new folder>",
  "       npm run discover -- approve --dir <run folder> --answers <answers.json> [--by <name>]",
  "       npm run discover -- run --dir <run folder>",
].join("\n");

export interface Output {
  out(line: string): void;
  err(line: string): void;
}
const consoleOutput: Output = { out: (line) => console.log(line), err: (line) => console.error(line) };

export interface Knowledge {
  rules: RuleRegistry;
  patterns: PatternEntry[];
  limits: PlanLimits;
}

/** The rules, pattern entries and plan budget in kb/; throws when any of them doesn't load. */
export function loadKnowledge(kbDir = join(ROOT, "kb")): Knowledge {
  const rules = loadRules(join(kbDir, "rules"));
  if (rules.issues.length > 0) throw new Error(`the rules don't load: ${rules.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  const patterns = loadPatterns(join(kbDir, "patterns"), rules.registry);
  if (!patterns.ok) throw new Error(`the pattern entries don't load: ${patterns.issues.join("; ")}`);
  const guards = loadGuards(join(kbDir, "guards"));
  if (!guards.ok) throw new Error(`the guards don't load: ${guards.issues.join("; ")}`);
  return { rules: rules.registry, patterns: patterns.patterns, limits: guards.guards.budgets.plan };
}

/** The rules, guards, severity map and criteria list in kb/ that `run` judges and reports with; throws when any doesn't load. */
export function loadRunKnowledge(kbDir = join(ROOT, "kb")): RunKnowledge {
  const rules = loadRules(join(kbDir, "rules"));
  if (rules.issues.length > 0) throw new Error(`the rules don't load: ${rules.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  const guards = loadGuards(join(kbDir, "guards"));
  if (!guards.ok) throw new Error(`the guards don't load: ${guards.issues.join("; ")}`);
  const severity = loadSeverity(join(kbDir, "severity"), rules.registry);
  if (!severity.ok) throw new Error(`the severity map doesn't load: ${severity.issues.join("; ")}`);
  return { rules: rules.registry, guards: guards.guards, severity: severity.map, ledger: ledgerInputFrom(join(kbDir, "criteria"), rules.registry) };
}

export async function main(
  argv: string[],
  output: Output = consoleOutput,
  knowledge: () => Knowledge = loadKnowledge,
  runKnowledge: () => RunKnowledge = loadRunKnowledge,
): Promise<ExitCode> {
  const [command, ...rest] = argv;
  let values: Record<string, string | undefined>;
  try {
    ({ values } = parseArgs({ args: rest, options: { url: { type: "string" }, out: { type: "string" }, dir: { type: "string" }, answers: { type: "string" }, by: { type: "string" } }, strict: true }));
  } catch (error) {
    output.err(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return EXIT.refused;
  }

  if (command === "plan" && values.url && values.out && !values.dir && !values.answers && !values.by) {
    const result = await planView({ url: values.url, out: values.out, ...knowledge() });
    if (!result.ok) {
      output.err(result.reason);
      return EXIT.refused;
    }
    const { discovery } = result.proposal;
    const holds =
      discovery.kind === "plan"
        ? `a plan of ${discovery.plan.flows.length} flows for ${discovery.pattern} (confidence ${discovery.confidence.toFixed(2)})`
        : discovery.kind === "question"
          ? `a question, not a plan: ${discovery.question}`
          : `no plan: ${discovery.reason}`;
    output.out(`Wrote ${join(result.dir, PROPOSAL_FILE)}: ${holds}. Open ${join(result.dir, PAGE_FILE)} to approve it.`);
    return EXIT.done;
  }

  if (command === "approve" && values.dir && values.answers && !values.url && !values.out) {
    const { rules, limits } = knowledge();
    const result = approve({ dir: values.dir, answers: values.answers, rules, limits, ...(values.by !== undefined ? { approvedBy: values.by } : {}) });
    const saved = "examples" in result && result.examples.length > 0 ? ` Saved ${result.examples.length} labeled examples in ${EXAMPLES_FILE}.` : "";
    if (result.kind === "refused") {
      output.err(result.reason);
      return EXIT.refused;
    }
    if (result.kind === "declined") {
      output.out(`No approval written: the view isn't the pattern discovery named, so run plan again once the pattern entries cover it.${saved}`);
      return EXIT.declined;
    }
    output.out(`Wrote ${APPROVED_PLAN_FILE} (${result.plan.flows.length} flows) and ${APPROVAL_FILE} (plan hash ${result.approval.planHash.slice(0, 12)}…).${saved}`);
    return EXIT.done;
  }

  if (command === "run" && values.dir && !values.url && !values.out && !values.answers && !values.by) {
    const result = await runApproved({ dir: values.dir, ...runKnowledge() });
    if (result.kind === "refused") {
      output.err(result.reason);
      return EXIT.refused;
    }
    const wrote = `Wrote ${join(result.dir, REPORT_FILE)} and ${HTML_FILE}`;
    if (result.kind === "not-tested") {
      output.out(`${wrote}: nothing was tested, since ${result.reason}.`);
      return EXIT.declined;
    }
    output.out(`${wrote}: ${result.report.stateMessage}`);
    return EXIT.done;
  }

  output.err(USAGE);
  return EXIT.refused;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(EXIT.refused);
    },
  );
}
