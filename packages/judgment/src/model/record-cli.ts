// npm run judge:record -w @vedilo/judgment -- [--requests <file>] [--repeat <n>] [--check]
// Live calls go through the Claude Code CLI on the owner's plan, so this runs on the owner's machine.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGuards } from "@vedilo/kb";
import { createCliProvider } from "./cli-provider.ts";
import { createModelPort, limitsFromGuard } from "./port.ts";
import { jobsFromRequestLog, parseRecordArgs, RECORD_JOBS, runRecord } from "./recorder.ts";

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
// npm workspaces run this from the package folder; a relative log path is the caller's (INIT_CWD).
const jobs = [...RECORD_JOBS, ...(args.requests ? jobsFromRequestLog(readFileSync(resolve(process.env["INIT_CWD"] ?? process.cwd(), args.requests), "utf8")) : [])];
if (jobs.length === 0) {
  console.log(
    [
      "Nothing to record: no request log was given.",
      "Collect the requests the fixtures make (no model call), at both viewports, then record them:",
      "  rm -f runs/requests.jsonl",
      "  VEDILO_JUDGMENT_MODEL=off VEDILO_JUDGMENT_REQUEST_LOG=runs/requests.jsonl npm run fixtures:run -- --viewport 1280x800 --out runs/a/results.json",
      "  VEDILO_JUDGMENT_MODEL=off VEDILO_JUDGMENT_REQUEST_LOG=runs/requests.jsonl npm run fixtures:run -- --viewport 1440x900 --out runs/b/results.json",
      "  npm run judge:record -w @vedilo/judgment -- --requests runs/requests.jsonl",
    ].join("\n"),
  );
  process.exit(0);
}
const report = runRecord({
  ...args,
  jobs,
  makePort: () => createModelPort({ mode: "record", limits: limitsFromGuard(guard), provider: createCliProvider({ maxBudgetUsd: guard.perCall.maxCostUsd, timeoutMs: guard.perCall.timeoutMs }) }),
});
for (const line of report.lines) console.log(`${line.status.padEnd(8)} ${line.label}: ${line.detail}`);
const { calls, live, replayed, inputTokens, outputTokens, costUsd } = report.ledger;
console.log(`calls ${calls} (live ${live}, replayed ${replayed}), tokens in ${inputTokens} out ${outputTokens}, cost $${costUsd}`);
process.exit(report.ok ? 0 : 1);
