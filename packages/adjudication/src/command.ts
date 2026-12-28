// What every adjudicate command shares: its exit codes and where it writes. Apart from cli.ts so a
// command's own file (build.ts, merge.ts) can use them without importing the command table.

export const EXIT = { ok: 0, refused: 1, usage: 2 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** Where the CLI writes: stdout and stderr by default, a buffer in tests. */
export interface Output {
  out(line: string): void;
  err(line: string): void;
}

export type Command = (args: string[], output: Output) => Promise<ExitCode>;
