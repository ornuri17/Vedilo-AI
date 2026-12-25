// npm run judge:record -w @ally-ai/judgment -- [--repeat <n>] [--check]
// Live calls go through the Claude Code CLI on the owner's plan, so this runs on the owner's machine.

import { fileURLToPath } from "node:url";
import { loadGuards } from "@ally-ai/kb";
import { createCliProvider } from "./cli-provider.ts";
import { createModelPort, limitsFromGuard } from "./port.ts";
import { parseRecordArgs, RECORD_JOBS, runRecord } from "./recorder.ts";

const args = parseRecordArgs(process.argv.slice(2));
if ("error" in args) {
  console.error(args.error);
  process.exit(2);
}
const loaded = loadGuards(fileURLToPath(new URL("../../../../kb/guards", import.meta.url)));
if (!loaded.ok) {
  console.error(loaded.issues.join("\n"));
  process.exit(2);
}
const guard = loaded.guards.model;
if (RECORD_JOBS.length === 0) {
  console.log("No check asks a model yet, so there is nothing to record.");
  process.exit(0);
}
const report = runRecord({
  ...args,
  jobs: RECORD_JOBS,
  makePort: () => createModelPort({ mode: "record", limits: limitsFromGuard(guard), provider: createCliProvider({ maxBudgetUsd: guard.perCall.maxCostUsd, timeoutMs: guard.perCall.timeoutMs }) }),
});
for (const line of report.lines) console.log(`${line.status.padEnd(8)} ${line.label}: ${line.detail}`);
const { calls, live, replayed, inputTokens, outputTokens, costUsd } = report.ledger;
console.log(`calls ${calls} (live ${live}, replayed ${replayed}), tokens in ${inputTokens} out ${outputTokens}, cost $${costUsd}`);
process.exit(report.ok ? 0 : 1);
