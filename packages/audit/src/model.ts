// The opt-in model passes of audit (decision 0021). With `model: "claude-code"` a call runs the two
// rules that need a model, rule.labels.descriptive (2.4.6) and rule.forms.error-suggestion (3.3.3),
// through the judgment model port in record mode: the team's own `claude` login answers, and each
// answer is kept under cassettes/ in the team's report folder, never in this repo. The session holds
// one port, so the call cap of guard.model-budget and the ledger are per run. A call the port can't
// answer (not logged in, a failed call, the cap) leaves the rule not_tested with the port's plain
// reason: a ModelError is never a verdict and never a finding.

import { join } from "node:path";
import { scrubText } from "@ally-ai/capture";
import {
  CassetteStore,
  createCliProvider,
  createModelPort,
  defaultGuards,
  limitsFromGuard,
  type Cassette,
  type Judgment,
  type ModelError,
  type ModelPort,
  type ModelProvider,
  type ModelRequest,
  type ModelResult,
  type ModelUsage,
} from "@ally-ai/judgment";
import type { RuleRegistry } from "@ally-ai/kb";
import type { RunMeta } from "@ally-ai/reporting";
import type { Need } from "./needs.ts";
import type { NotTested } from "./result.ts";
import { scrubDocument } from "./scrub.ts";

/** The models a call may turn on. "claude-code": the Claude Code CLI, logged in on this machine. */
export const AUDIT_MODELS = ["claude-code"] as const;
export type AuditModel = (typeof AUDIT_MODELS)[number];

/** The folder in the report folder that keeps the run's model answers. */
export const CASSETTE_FOLDER = "cassettes";

/** The option as given, checked: undefined (off) or a known model. Throws for anything else, as a typo would otherwise turn the passes off unseen. */
export function checkModel(value: unknown): AuditModel | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && (AUDIT_MODELS as readonly string[]).includes(value)) return value as AuditModel;
  throw new Error(`model must be ${AUDIT_MODELS.map((name) => JSON.stringify(name)).join(" or ")}, or left out to send nothing, not ${JSON.stringify(value)}`);
}

/** Answers kept in memory, for a session that writes no folder. Nothing is written to disk. */
export class MemoryCassetteStore extends CassetteStore {
  private readonly kept = new Map<string, Cassette>();

  constructor() {
    super("memory:cassettes");
  }

  override read(ruleId: string, key: string): ReturnType<CassetteStore["read"]> {
    const cassette = this.kept.get(this.path(ruleId, key));
    return cassette ? { found: true, cassette } : { found: false };
  }

  override writeFirst(cassette: Cassette): boolean {
    const file = this.path(cassette.request.ruleId, cassette.key);
    if (this.kept.has(file)) return false;
    this.kept.set(file, cassette);
    return true;
  }

  override has(ruleId: string, key: string): boolean {
    return this.kept.has(this.path(ruleId, key));
  }
}

/** What the model passes of a run spent, in run-meta.json's shape: live calls only, since a replayed answer was already paid for in this run. */
export type ModelCost = NonNullable<RunMeta["cost"]>;

/** The run's model port, and what it spent. */
export interface RunModel {
  readonly port: ModelPort;
  cost(): ModelCost;
}

/**
 * The port of one run: record mode, limits from guard.model-budget, answers kept under
 * `<folder>/cassettes/` (in memory without a folder). The page data of each request gets the report
 * folder's scrub (scrub.ts) before the port's own, so what is sent and kept is scrubbed like every
 * other file in the folder. `provider` replaces the claude CLI, for tests.
 */
export function runModel(folder: string | undefined, provider?: ModelProvider): RunModel {
  const guard = defaultGuards().model;
  const inner = createModelPort({
    mode: "record",
    limits: limitsFromGuard(guard),
    provider: provider ?? createCliProvider({ maxBudgetUsd: guard.perCall.maxCostUsd, timeoutMs: guard.perCall.timeoutMs }),
    cassettes: folder === undefined ? new MemoryCassetteStore() : new CassetteStore(join(folder, CASSETTE_FOLDER)),
  });
  // A replayed answer was recorded earlier in this run, and the ledger counts its cost again.
  const replayed: ModelUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 };
  const scrubbed = (request: ModelRequest): ModelRequest => ({ ...request, input: scrubDocument(request.input) });
  const noted = (result: ModelResult): ModelResult => {
    if (result.ok && result.source === "replay") for (const key of Object.keys(replayed) as (keyof ModelUsage)[]) replayed[key] += result.usage[key];
    return result;
  };
  const port: ModelPort = {
    mode: inner.mode,
    ask: (request) => noted(inner.ask(scrubbed(request))),
    recorded: (request) => noted(inner.recorded(scrubbed(request))),
    sample: (request) => inner.sample(scrubbed(request)),
    ledger: () => inner.ledger(),
  };
  return {
    port,
    cost() {
      const ledger = inner.ledger();
      return {
        usd: Math.max(0, Number((ledger.costUsd - replayed.costUsd).toFixed(6))),
        modelCalls: ledger.live + ledger.failures,
        inputTokens: Math.max(0, ledger.inputTokens - replayed.inputTokens),
        outputTokens: Math.max(0, ledger.outputTokens - replayed.outputTokens),
      };
    },
  };
}

/** One call's use of the model passes. With the model off it adds nothing and changes nothing. */
export interface ModelPass {
  /** The need the call meets: "model" when the passes are on. */
  readonly needs: readonly Need[];
  /** What `judge` gets: the run's port, wrapped to remember, per rule, the first request it couldn't answer. Empty with the model off. */
  readonly input: { model?: ModelPort };
  /** Drops the results of every rule whose model call failed and lists the rule as not_tested with the port's reason. */
  settle(judgment: Judgment, rules: RuleRegistry): { judgment: Judgment; notTested: NotTested[] };
}

/** Why a rule wasn't run when its model call failed, in plain words. The port's message is scrubbed: it can quote the CLI's output. */
export function modelFailedReason(error: ModelError): string {
  const hint = error.kind === "provider_failed" ? " Check that the claude CLI is installed and logged in on this machine (run claude, then /login)." : "";
  return `the model pass gave no answer (${error.kind}): ${scrubText(error.message)}${hint}`;
}

const MODEL_OFF: ModelPass = { needs: [], input: {}, settle: (judgment) => ({ judgment, notTested: [] }) };

/** The model passes of one call: off unless `model` is set, and then on the session's port, which the session makes once per run. */
export function startPass(session: { modelPort(): ModelPort }, model: AuditModel | undefined): ModelPass {
  if (model === undefined) return MODEL_OFF;
  const port = session.modelPort();
  const failed = new Map<string, { ruleVersion: number; error: ModelError }>();
  const watch = (request: ModelRequest, result: ModelResult): ModelResult => {
    if (!result.ok && !failed.has(request.ruleId)) failed.set(request.ruleId, { ruleVersion: request.ruleVersion, error: result.error });
    return result;
  };
  return {
    needs: ["model"],
    input: {
      model: {
        mode: port.mode,
        ask: (request) => watch(request, port.ask(request)),
        recorded: (request) => watch(request, port.recorded(request)),
        sample: (request) => watch(request, port.sample(request)),
        ledger: () => port.ledger(),
      },
    },
    settle(judgment, rules) {
      if (failed.size === 0) return { judgment, notTested: [] };
      // Each judge call of audit and auditStep makes at most one model call per rule, so a rule
      // with a failed call has no answered result to keep.
      const kept = (ruleId: string) => !failed.has(ruleId);
      const notTested = [...failed].map(([ruleId, { ruleVersion, error }]) => {
        const rule = rules.get(ruleId, ruleVersion);
        if (!rule) throw new Error(`model call for ${ruleId} v${ruleVersion}: the rule doesn't exist`);
        return { ruleId, ruleVersion, criteria: [...rule.wcag], reason: modelFailedReason(error) };
      });
      return {
        judgment: {
          findings: judgment.findings.filter((finding) => kept(finding.rule.id)),
          coverage: judgment.coverage.filter((entry) => kept(entry.ruleId)),
          results: judgment.results.filter((result) => kept(result.ruleId)),
        },
        notTested,
      };
    },
  };
}
