import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RepoPathError, findRepoRoot, refuseInsideRepo, toolRepoRoot } from "../src/paths.ts";
import { tempDir } from "./helpers.ts";

function repo(): string {
  const root = tempDir();
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "packages", "adjudication"), { recursive: true });
  return root;
}

describe("findRepoRoot", () => {
  it("walks up to the folder that holds .git, a folder or a worktree's file", () => {
    const root = repo();
    expect(findRepoRoot(join(root, "packages", "adjudication"))).toBe(root);
    const worktree = tempDir();
    writeFileSync(join(worktree, ".git"), "gitdir: /elsewhere\n");
    mkdirSync(join(worktree, "deep"));
    expect(findRepoRoot(join(worktree, "deep"))).toBe(worktree);
  });

  it("finds this repository from the tool's own folder", () => {
    expect(toolRepoRoot()).toBe(fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, ""));
  });
});

describe("refuseInsideRepo", () => {
  it("refuses a vendor file, an output folder or a judgments file inside the repository", () => {
    const root = repo();
    writeFileSync(join(root, "vendor.json"), "{}");
    expect(() => refuseInsideRepo(join(root, "vendor.json"), "vendor file", root)).toThrow(RepoPathError);
    expect(() => refuseInsideRepo(join(root, "out", "not-made-yet"), "output folder", root)).toThrow(
      `The output folder ${join(root, "out", "not-made-yet")} is inside the repository (${root}). Vendor files, keys, built pages and returned judgments stay outside this repo, so they are never committed. Use a folder outside it.`,
    );
    expect(() => refuseInsideRepo(root, "output folder", root)).toThrow(RepoPathError);
    expect(() => refuseInsideRepo(join(root, "packages", "..", "adjudication-a.json"), "judgments file", root)).toThrow(RepoPathError);
  });

  it("accepts a path outside it, a sibling folder whose name starts with the repo's too", () => {
    const root = repo();
    const outside = tempDir();
    expect(refuseInsideRepo(join(outside, "vendor.json"), "vendor file", root)).toBe(join(outside, "vendor.json"));
    expect(refuseInsideRepo(`${root}-review/out`, "output folder", root)).toBe(`${root}-review/out`);
    expect(refuseInsideRepo(join(outside, "..foo"), "output folder", root)).toBe(join(outside, "..foo"));
  });

  it("refuses a link from outside that points into the repository", () => {
    const root = repo();
    const outside = tempDir();
    symlinkSync(join(root, "packages"), join(outside, "into-repo"));
    expect(() => refuseInsideRepo(join(outside, "into-repo", "out"), "output folder", root)).toThrow(RepoPathError);
  });

  it("refuses a path in this repository by default", () => {
    expect(() => refuseInsideRepo(fileURLToPath(new URL("./vendor.json", import.meta.url)), "vendor file")).toThrow(RepoPathError);
    expect(() => refuseInsideRepo(join(tempDir(), "vendor.json"), "vendor file")).not.toThrow();
  });
});
