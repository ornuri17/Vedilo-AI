// npm run adjudicate -- build|merge ...
//
// Or's tool for the blind review of the live run (feature #26), not part of the `ally-ai` CLI.
// `build` makes adjudicate.html and key.json from report.json and a vendor file; `merge` turns two
// reviewers' files (and a tie-break) into the protocol's outcomes. Each later card adds its command
// to COMMANDS. Exit 0 on success, 1 when the input or the result is refused, 2 for a usage error.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const USAGE = [
  "usage: npm run adjudicate -- build --report <report.json> --vendor <vendor issues file> --out <folder outside the repo>",
  "       npm run adjudicate -- merge --key <key.json> <judgments A.json> <judgments B.json> [--tie-break <judgments C.json>]",
].join("\n");

export const EXIT = { ok: 0, refused: 1, usage: 2 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** Where the CLI writes: stdout and stderr by default, a buffer in tests. */
export interface Output {
  out(line: string): void;
  err(line: string): void;
}

export type Command = (args: string[], output: Output) => Promise<ExitCode>;

export const COMMAND_NAMES = ["build", "merge"] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];

/** One entry per command, added by the card that builds it (build: #64, merge: #66). */
export const COMMANDS: Partial<Record<CommandName, Command>> = {};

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
