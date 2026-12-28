import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMMANDS, EXIT, USAGE, main, type Command, type Output } from "../src/cli.ts";

function buffer(): Output & { lines: string[] } {
  const lines: string[] = [];
  return { lines, out: (line) => lines.push(`out: ${line}`), err: (line) => lines.push(`err: ${line}`) };
}

describe("adjudicate", () => {
  it("lists build, the tie-break build, merge, match and recall in its usage", () => {
    expect(USAGE).toMatch(/npm run adjudicate -- build --report/);
    expect(USAGE).toMatch(/npm run adjudicate -- build --tie-break/);
    expect(USAGE).toMatch(/npm run adjudicate -- merge --key/);
    expect(USAGE).toMatch(/npm run adjudicate -- match <reference-set\.json>/);
    expect(USAGE).toMatch(/npm run adjudicate -- recall <merged file>/);
  });

  it("prints the usage for --help and exits 0", async () => {
    const output = buffer();
    expect(await main(["--help"], output)).toBe(EXIT.ok);
    expect(output.lines).toEqual([`out: ${USAGE}`]);
  });

  it("exits 2 with the usage for no command or an unknown one", async () => {
    for (const argv of [[], ["publish"]]) {
      const output = buffer();
      expect(await main(argv, output)).toBe(EXIT.usage);
      expect(output.lines.at(-1)).toBe(`err: ${USAGE}`);
    }
  });

  it("runs the command from the table with the rest of the arguments", async () => {
    const calls: string[][] = [];
    const build: Command = async (args) => {
      calls.push(args);
      return EXIT.refused;
    };
    expect(await main(["build", "--out", "/tmp/x"], buffer(), { build })).toBe(EXIT.refused);
    expect(calls).toEqual([["--out", "/tmp/x"]]);
  });

  it("says a listed command isn't built yet when its card hasn't added it", async () => {
    const output = buffer();
    expect(await main(["merge"], output, {})).toBe(EXIT.usage);
    expect(output.lines).toEqual(["err: adjudicate merge isn't built yet."]);
    expect(Object.keys(COMMANDS)).toEqual(["build", "merge", "match", "recall"]);
  });

  it("is the root package's adjudicate script", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.adjudicate).toBe("tsx packages/adjudication/src/cli.ts");
  });
});
