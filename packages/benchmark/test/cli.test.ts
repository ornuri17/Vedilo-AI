import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.ts";
import { RESULTS_DIR } from "./helpers.ts";

let output = "";
let scratch: string;

beforeEach(() => {
  output = "";
  const capture = (...parts: unknown[]) => {
    output += `${parts.join(" ")}\n`;
    return true;
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => capture(String(chunk)));
  scratch = mkdtempSync(join(tmpdir(), "ally-cli-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

const results = (name: string) => join(RESULTS_DIR, name);

describe("npm run bench", () => {
  it("validate succeeds on the repository's rules and fixtures", () => {
    expect(main(["validate"])).toBe(0);
    expect(output).toContain("Valid: 18 rules, 20 fixtures (5 correct), 18 seeded defects");
  });

  it("score exits 0 when every measurable target passes, and writes a scorecard", () => {
    const out = join(scratch, "scorecard.json");
    expect(main(["score", results("perfect.json"), "--out", out])).toBe(0);
    expect(output).toContain("Per criterion");
    expect(output).toContain("Recall of seeded defects                       18/18 100.0%");
    expect(JSON.parse(readFileSync(out, "utf8")).format).toBe("ally-ai.benchmark-scorecard/v1");
  });

  it("score exits 1 when a target fails or a regression appears", () => {
    const baseline = join(scratch, "baseline.json");
    expect(main(["score", results("perfect.json"), "--out", baseline])).toBe(0);
    expect(main(["score", results("imperfect.json"), "--baseline", baseline])).toBe(1);
    expect(output).toContain("Regressions against the baseline (5)");
    expect(main(["score", results("empty.json")])).toBe(1);
  });

  it("score exits 2 on invalid findings or a missing file", () => {
    expect(main(["score", results("invalid.json")])).toBe(2);
    expect(output).toContain("UNKNOWN_RULE_VERSION");
    expect(main(["score", join(scratch, "nope.json")])).toBe(2);
    expect(main(["score"])).toBe(2);
  });

  it("rejects an unknown command", () => {
    expect(main(["frobnicate"])).toBe(2);
  });
});
