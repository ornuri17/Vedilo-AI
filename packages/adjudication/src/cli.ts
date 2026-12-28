// npm run adjudicate -- build|merge|match|recall ...
//
// Or's tool for the blind review of the live run (feature #26), not part of the `ally-ai` CLI.
// `build` makes adjudicate.html and key.json from report.json and a vendor file, or with --tie-break
// the page of the issues two reviewers disagree on; `merge` turns two reviewers' files (and a
// tie-break) into the protocol's outcomes. `match` proposes which findings a reference page's human
// audit also lists, and `recall` adds up recall of known violations over the reference set's merged
// files (#85). Each later card adds its command to COMMANDS.
// Exit 0 on success, 1 when the input or the result is refused, 2 for a usage error.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BUILD_USAGE, TIE_BREAK_USAGE, buildCommand } from "./build.ts";
import { EXIT, type Command, type ExitCode, type Output } from "./command.ts";
import { MATCH_USAGE, matchCommand } from "./match.ts";
import { MERGE_USAGE, mergeCommand } from "./merge.ts";
import { RECALL_USAGE, recallCommand } from "./recall.ts";

export const USAGE = [
  `usage: ${BUILD_USAGE}`,
  `       ${TIE_BREAK_USAGE}`,
  `       ${MERGE_USAGE}`,
  `       ${MATCH_USAGE}`,
  `       ${RECALL_USAGE}`,
].join("\n");

export { EXIT, type Command, type ExitCode, type Output } from "./command.ts";

export const COMMAND_NAMES = ["build", "merge", "match", "recall"] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];

/** One entry per command, added by the card that builds it (build: #64, merge: #66, match and recall: #85). */
export const COMMANDS: Partial<Record<CommandName, Command>> = { build: buildCommand, merge: mergeCommand, match: matchCommand, recall: recallCommand };

const isCommandName = (name: string): name is CommandName => (COMMAND_NAMES as readonly string[]).includes(name);

export async function main(argv: string[], output: Output, commands: Partial<Record<CommandName, Command>> = COMMANDS): Promise<ExitCode> {
  const [name, ...args] = argv;
  if (name === "--help" || name === "-h" || name === "help") {
    output.out(USAGE);
    return EXIT.ok;
  }
  if (name === undefined || !isCommandName(name)) {
    output.err(name === undefined ? "No command given." : `Unknown command: ${name}`);
    output.err(USAGE);
    return EXIT.usage;
  }
  const command = commands[name];
  if (!command) {
    output.err(`adjudicate ${name} isn't built yet.`);
    return EXIT.usage;
  }
  return command(args, output);
}

const consoleOutput: Output = { out: (line) => console.log(line), err: (line) => console.error(line) };

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) process.exitCode = await main(process.argv.slice(2), consoleOutput);
