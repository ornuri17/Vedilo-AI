// Every screenshot in the packages goes through capture's `screenshot` (decision 0042): Playwright's
// own takes a shot in a zoomed state at 100% and leaves the page there, so a direct call would
// record a result as tested in zoom-200 that wasn't.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGES = join(import.meta.dirname, "..", "..");
const HELPER = join("capture", "src", "states.ts");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

describe("screenshots", () => {
  it("no package source but the helper calls Playwright's screenshot or Page.captureScreenshot", () => {
    const files = readdirSync(PACKAGES).flatMap((name) => {
      try {
        return sources(join(PACKAGES, name, "src"));
      } catch {
        return [];
      }
    });
    expect(files.length).toBeGreaterThan(10);
    const direct = files.filter((file) => !file.endsWith(HELPER) && /\.screenshot\(|Page\.captureScreenshot/.test(readFileSync(file, "utf8")));
    expect(direct.map((file) => file.slice(PACKAGES.length + 1))).toEqual([]);
  });

  it("the helper itself is found by the same search, so the search can match", () => {
    expect(/\.screenshot\(|Page\.captureScreenshot/.test(readFileSync(join(PACKAGES, HELPER), "utf8"))).toBe(true);
  });
});
