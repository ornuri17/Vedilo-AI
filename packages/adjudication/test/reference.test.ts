import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RepoPathError } from "../src/paths.ts";
import { REFERENCE_SET_FORMAT, ReferenceSetError, readReferenceSet } from "../src/reference.ts";
import { FormatError } from "../src/schema.ts";
import { tempDir } from "./helpers.ts";

/** A folder with .git, standing in for the repository. */
function repo(): string {
  const root = tempDir();
  mkdirSync(join(root, ".git"));
  return root;
}

const page = (overrides: Record<string, unknown> = {}) => ({ label: "Demo shop checkout", source: "published-demo", audit: "checkout/audit.json", report: "checkout/report.json", ...overrides });

function writeIndex(folder: string, index: unknown, name = "reference-set.json"): string {
  const file = join(folder, name);
  writeFileSync(file, JSON.stringify(index));
  return file;
}

describe("readReferenceSet", () => {
  it("reads the index and resolves each page's paths against the index's folder", () => {
    const root = repo();
    const folder = tempDir();
    const file = writeIndex(folder, {
      format: REFERENCE_SET_FORMAT,
      pages: [page({ merged: "checkout/adjudication-merged-s-00000001.json" }), page({ label: "Council site home", source: "statement", audit: "/elsewhere/home-audit.json", report: "home/report.json" })],
    });
    expect(readReferenceSet(file, root)).toEqual({
      file,
      pages: [
        { label: "Demo shop checkout", source: "published-demo", audit: join(folder, "checkout", "audit.json"), report: join(folder, "checkout", "report.json"), merged: join(folder, "checkout", "adjudication-merged-s-00000001.json") },
        { label: "Council site home", source: "statement", audit: "/elsewhere/home-audit.json", report: join(folder, "home", "report.json") },
      ],
    });
  });

  it("refuses an index inside the repository before reading it", () => {
    const root = repo();
    // Not even written: the guard runs before the read.
    expect(() => readReferenceSet(join(root, "reference-set.json"), root)).toThrow(RepoPathError);
    expect(() => readReferenceSet(join(root, "reference-set.json"), root)).toThrow(/The reference-set index .* is inside the repository/);
  });

  it("refuses an index that names an audit, a report or a merged file inside the repository", () => {
    const root = repo();
    const folder = tempDir();
    for (const [field, what] of [["audit", "human audit file"], ["report", "report file"], ["merged", "merged file"]] as const) {
      const absolute = writeIndex(folder, { format: REFERENCE_SET_FORMAT, pages: [page({ [field]: join(root, "data", `${field}.json`) })] });
      expect(() => readReferenceSet(absolute, root)).toThrow(new RegExp(`The ${what} .* is inside the repository`));
    }
  });

  it("refuses a relative path that climbs from the index's folder into the repository", () => {
    const parent = tempDir();
    const root = join(parent, "repo");
    mkdirSync(join(root, ".git"), { recursive: true });
    const review = join(parent, "review");
    mkdirSync(review);
    const file = writeIndex(review, { format: REFERENCE_SET_FORMAT, pages: [page({ audit: "../repo/audit.json" })] });
    expect(() => readReferenceSet(file, root)).toThrow(`The human audit file ${join(root, "audit.json")} is inside the repository`);
  });

  it("refuses a wrong format string, an unknown key, an unknown source and an empty list", () => {
    const folder = tempDir();
    const cases: [unknown, RegExp][] = [
      [{ format: "ally-ai.reference-set/v2", pages: [page()] }, /format: format must be "ally-ai\.reference-set\/v1"/],
      [{ format: REFERENCE_SET_FORMAT, pages: [page()], owner: "someone" }, /\(file\): Unrecognized key: "owner"/],
      [{ format: REFERENCE_SET_FORMAT, pages: [page({ severity: "high" })] }, /pages\.0: Unrecognized key: "severity"/],
      [{ format: REFERENCE_SET_FORMAT, pages: [page({ source: "crawler" })] }, /pages\.0\.source: must be one of vendor, published-demo, statement/],
      [{ format: REFERENCE_SET_FORMAT, pages: [] }, /pages: must list at least one page/],
      [{ format: REFERENCE_SET_FORMAT, pages: [page({ label: " " })] }, /pages\.0\.label: must not be empty/],
    ];
    for (const [index, message] of cases) {
      const file = writeIndex(folder, index);
      expect(() => readReferenceSet(file, null)).toThrow(FormatError);
      expect(() => readReferenceSet(file, null)).toThrow(message);
    }
  });

  it("refuses a label or a merged file listed twice, also when two spellings name one file", () => {
    const folder = tempDir();
    const twoLabels = writeIndex(folder, { format: REFERENCE_SET_FORMAT, pages: [page(), page({ report: "other/report.json" })] });
    expect(() => readReferenceSet(twoLabels, null)).toThrow("pages.1.label: duplicate label Demo shop checkout");
    const twoSpellings = writeIndex(folder, { format: REFERENCE_SET_FORMAT, pages: [page({ merged: "m.json" }), page({ label: "Second", merged: "./checkout/../m.json" })] });
    expect(() => readReferenceSet(twoSpellings, null)).toThrow(`the merged file ${join(folder, "m.json")} is listed for two pages`);
  });

  it("says when the index is missing or not JSON", () => {
    const folder = tempDir();
    expect(() => readReferenceSet(join(folder, "missing.json"), null)).toThrow(ReferenceSetError);
    expect(() => readReferenceSet(join(folder, "missing.json"), null)).toThrow("couldn't be read: ENOENT");
    writeFileSync(join(folder, "broken.json"), "{");
    expect(() => readReferenceSet(join(folder, "broken.json"), null)).toThrow(`The reference-set index ${join(folder, "broken.json")} is not JSON.`);
  });
});

// ----- the repository holds no reference data -----------------------------------------------

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

/** Every file git would commit: tracked, or untracked and not ignored. */
function committable(): string[] {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: REPO, encoding: "utf8" }).split("\0").filter(Boolean);
}

// A file holds one of these formats as data when it gives it as the value of a "format" key, as a
// JSON file or an object literal does. The schema's constants and the docs that name a format don't.
const FORMAT_AS_DATA = /["']?format["']?\s*:\s*["'`]ally-ai\.(reference-set|vendor-issues|adjudication-merged)\/v1["'`]/;

describe("the repository", () => {
  it("holds no reference-set, vendor-issues or merged file outside test folders", () => {
    const files = committable().filter((path) => !path.split("/").includes("test"));
    expect(files.length).toBeGreaterThan(100);
    const holding = files.filter((path) => {
      let content: string;
      try {
        content = readFileSync(join(REPO, path), "utf8");
      } catch {
        return false; // deleted in the working tree
      }
      return FORMAT_AS_DATA.test(content);
    });
    expect(holding).toEqual([]);
  });

  it("would catch such a file", () => {
    expect(FORMAT_AS_DATA.test(JSON.stringify({ format: REFERENCE_SET_FORMAT, pages: [] }))).toBe(true);
    expect(FORMAT_AS_DATA.test('{\n  "format": "ally-ai.vendor-issues/v1",\n  "issues": []\n}')).toBe(true);
    expect(FORMAT_AS_DATA.test("{ format: 'ally-ai.adjudication-merged/v1' }")).toBe(true);
    expect(FORMAT_AS_DATA.test('export const VENDOR_FORMAT = "ally-ai.vendor-issues/v1";')).toBe(false);
  });

  it("ignores a reference-set index and refuses to read one from inside it", () => {
    for (const path of ["reference-set.json", "packages/adjudication/reference-set-2027.json", "adjudication-merged-s-00000001.json"]) {
      expect(() => execFileSync("git", ["check-ignore", "-q", "--no-index", path], { cwd: REPO })).not.toThrow();
    }
    expect(() => readReferenceSet(join(REPO, "reference-set.json"))).toThrow(RepoPathError);
  });
});
