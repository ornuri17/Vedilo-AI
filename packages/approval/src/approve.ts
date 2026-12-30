// The `approve` command (decision 0057; #68, Card 6). It reads a run folder's proposal and the
// person's answers (answers.json, which the approval page exports): whether the view is what
// discovery says (match), the flows they keep, the flows they say are missing and their goal. With
// "yes" it builds the final plan from the kept flows, validates it, hashes it and writes
// approved-plan.json and approval.json (kind `customer`, bound to the plan's hash, with the target
// fingerprint). With "no" it writes no approval. Corrections are saved as labeled examples in the
// run folder (examples.json); nothing is written to kb/. Discovery decides nothing here: a missing
// flow the person names is kept as their words, never turned into steps.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scrubText } from "@ally-ai/capture";
import type { RuleRegistry } from "@ally-ai/kb";
import { approvalMatches, planHash, validatePlan, type Plan, type PlanApproval, type PlanLimits, type ValidPlan } from "@ally-ai/shared";
import { fingerprintFor } from "./fingerprint.ts";
import { MAX_ANSWER_TEXT, MAX_MISSING_FLOWS } from "./limits.ts";
import { PROPOSAL_FILE, PROPOSAL_FORMAT, type Proposal, type ProposalFacts } from "./plan.ts";

export const APPROVED_PLAN_FILE = "approved-plan.json";
export const APPROVAL_FILE = "approval.json";
export const EXAMPLES_FILE = "examples.json";
export const EXAMPLES_FORMAT = "ally-ai.examples/v1";
/** The answer limits, in limits.ts so the approval page can share them. */
export { MAX_ANSWER_TEXT, MAX_MISSING_FLOWS };

/** The person's answers to the three confirmations (brief, "Customer confirmations at the seam"). */
export interface Answers {
  /** "Is this a <pattern> view?" */
  match: "yes" | "no";
  /** The ids of the proposed flows to keep. */
  flows: string[];
  /** Flows the person needs that the proposal lacks, in their words. */
  missing: string[];
  /** The person's goal for the view, in their words; empty when they gave none. */
  goal: string;
}

/** One correction, labeled. No page text: the view is described by its facts only. */
export type LabeledExample =
  | { label: "not-this-pattern"; pattern: string; confidence: number; facts: ProposalFacts; answeredAt: string }
  | { label: "flow-dropped"; pattern: string; flow: string; scenario: string; answeredAt: string }
  | { label: "flow-missing"; pattern: string; description: string; answeredAt: string }
  | { label: "goal"; pattern: string; goal: string; answeredAt: string };

export interface ExamplesFile {
  format: typeof EXAMPLES_FORMAT;
  examples: LabeledExample[];
}

export interface ApproveOptions {
  dir: string;
  /** The path of answers.json. */
  answers: string;
  rules: RuleRegistry;
  limits?: PlanLimits;
  /** Who approves; scrubbed. Defaults to "customer". */
  approvedBy?: string;
  now?: () => Date;
}

export type ApproveResult =
  | { kind: "approved"; plan: ValidPlan; approval: PlanApproval; examples: LabeledExample[] }
  | { kind: "declined"; examples: LabeledExample[] }
  | { kind: "refused"; reason: string };

const ANSWER_KEYS = new Set(["match", "flows", "missing", "goal"]);

/** Reads answers strictly: unknown keys, wrong types, repeated flows and over-long text are refused. */
export function parseAnswers(input: unknown): { ok: true; answers: Answers } | { ok: false; reason: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "the answers must be a JSON object" };
  const value = input as Record<string, unknown>;
  const unknown = Object.keys(value).filter((key) => !ANSWER_KEYS.has(key));
  if (unknown.length > 0) return { ok: false, reason: `unknown answer fields: ${unknown.join(", ")}` };
  if (value.match !== "yes" && value.match !== "no") return { ok: false, reason: `match must be "yes" or "no"` };
  const strings = (field: string, list: unknown): string[] | string => {
    if (list === undefined) return [];
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) return `${field} must be a list of strings`;
    return list as string[];
  };
  const flows = strings("flows", value.flows);
  if (typeof flows === "string") return { ok: false, reason: flows };
  if (new Set(flows).size !== flows.length) return { ok: false, reason: "flows names a flow more than once" };
  const missing = strings("missing", value.missing);
  if (typeof missing === "string") return { ok: false, reason: missing };
  if (missing.length > MAX_MISSING_FLOWS) return { ok: false, reason: `missing lists more than ${MAX_MISSING_FLOWS} flows` };
  if (value.goal !== undefined && typeof value.goal !== "string") return { ok: false, reason: "goal must be a string" };
  const goal = value.goal ?? "";
  if ([goal, ...missing].some((text) => text.length > MAX_ANSWER_TEXT)) return { ok: false, reason: `an answer is longer than ${MAX_ANSWER_TEXT} characters` };
  const clean = (text: string) => scrubText(text.replace(/\s+/g, " ").trim());
  return { ok: true, answers: { match: value.match, flows, missing: missing.map(clean).filter((text) => text !== ""), goal: clean(goal) } };
}

function readJson(file: string, what: string): { ok: true; value: unknown } | { ok: false; reason: string } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { ok: false, reason: `${file} can't be read; pass the ${what}` };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, reason: `${file} isn't valid JSON` };
  }
}

/** The run folder's examples so far; throws when the file is there but isn't an examples file. */
function readExamples(file: string): ExamplesFile {
  if (!existsSync(file)) return { format: EXAMPLES_FORMAT, examples: [] };
  let read: Partial<ExamplesFile> | undefined;
  try {
    read = JSON.parse(readFileSync(file, "utf8")) as Partial<ExamplesFile>;
  } catch {
    read = undefined;
  }
  if (read?.format !== EXAMPLES_FORMAT || !Array.isArray(read.examples)) throw new Error(`${file} isn't an ${EXAMPLES_FORMAT} file, so the corrections can't be added to it`);
  return { format: EXAMPLES_FORMAT, examples: read.examples };
}

export function approve(options: ApproveOptions): ApproveResult {
  const refuse = (reason: string): ApproveResult => ({ kind: "refused", reason });
  const dir = resolve(options.dir);
  const read = readJson(join(dir, PROPOSAL_FILE), "run folder `plan` wrote");
  if (!read.ok) return refuse(read.reason);
  const proposal = read.value as Proposal;
  if (proposal?.format !== PROPOSAL_FORMAT || !proposal.discovery) return refuse(`${PROPOSAL_FILE} isn't an ${PROPOSAL_FORMAT} proposal`);
  const discovery = proposal.discovery;
  if (discovery.kind === "question") return refuse(`the proposal holds a question, not a plan, so there is nothing to approve: ${discovery.question}`);
  if (discovery.kind !== "plan") return refuse(`the proposal holds no plan, so there is nothing to approve (${discovery.kind === "reason" ? discovery.reason : "unknown kind"})`);

  const answersRead = readJson(resolve(options.answers), "answers file");
  if (!answersRead.ok) return refuse(answersRead.reason);
  const parsed = parseAnswers(answersRead.value);
  if (!parsed.ok) return refuse(`the answers are refused: ${parsed.reason}`);
  const answers = parsed.answers;

  const proposed = new Map(discovery.plan.flows.map((flow) => [flow.id, flow]));
  const unknownFlows = answers.flows.filter((id) => !proposed.has(id));
  if (unknownFlows.length > 0) return refuse(`the answers name flows the proposal doesn't have: ${unknownFlows.join(", ")}`);
  const existing = [APPROVED_PLAN_FILE, APPROVAL_FILE].filter((file) => existsSync(join(dir, file)));
  if (existing.length > 0) return refuse(`${existing.join(" and ")} already exist in ${dir}, and an approval is never overwritten`);

  let saved: ExamplesFile;
  try {
    saved = readExamples(join(dir, EXAMPLES_FILE));
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }

  const answeredAt = (options.now?.() ?? new Date()).toISOString();
  const pattern = discovery.pattern;
  const examples: LabeledExample[] = [];
  if (answers.match === "no") {
    examples.push({ label: "not-this-pattern", pattern, confidence: discovery.confidence, facts: proposal.facts, answeredAt });
  }
  for (const description of answers.missing) examples.push({ label: "flow-missing", pattern, description, answeredAt });
  if (answers.goal) examples.push({ label: "goal", pattern, goal: answers.goal, answeredAt });

  if (answers.match === "no") {
    saveExamples(dir, saved, examples);
    return { kind: "declined", examples };
  }

  if (answers.flows.length === 0) return refuse("the answers keep no flow, so there is no plan to approve");
  const chosen = new Set(answers.flows);
  for (const flow of discovery.plan.flows) {
    if (!chosen.has(flow.id)) examples.push({ label: "flow-dropped", pattern, flow: flow.id, scenario: flow.scenario, answeredAt });
  }
  const finalPlan: Plan = { ...discovery.plan, flows: discovery.plan.flows.filter((flow) => chosen.has(flow.id)) };
  const validation = validatePlan(finalPlan, options.rules, options.limits);
  if (!validation.ok) {
    return refuse(`the approved plan doesn't validate: ${validation.issues.map((issue) => `${issue.code} at ${issue.path}: ${issue.message}`).join("; ")}`);
  }
  const plan = validation.value;
  const approval: PlanApproval = {
    planHash: planHash(plan),
    kind: "customer",
    approvedBy: scrubText(options.approvedBy?.trim() || "customer"),
    approvedAt: answeredAt,
    fingerprint: fingerprintFor(plan, discovery.fingerprint),
  };
  const bound = approvalMatches(plan, approval);
  if (!bound.ok) return refuse(`the approval doesn't bind to the plan: ${bound.reason}`);

  writeFileSync(join(dir, APPROVED_PLAN_FILE), `${JSON.stringify(plan, null, 2)}\n`, { flag: "wx" });
  writeFileSync(join(dir, APPROVAL_FILE), `${JSON.stringify(approval, null, 2)}\n`, { flag: "wx" });
  saveExamples(dir, saved, examples);
  return { kind: "approved", plan, approval, examples };
}

/** Adds the corrections to the run folder's examples.json; nothing goes to kb/ (milestone 8 is the write path). */
function saveExamples(dir: string, saved: ExamplesFile, examples: readonly LabeledExample[]): void {
  if (examples.length === 0) return;
  writeFileSync(join(dir, EXAMPLES_FILE), `${JSON.stringify({ format: EXAMPLES_FORMAT, examples: [...saved.examples, ...examples] }, null, 2)}\n`);
}
