// Vendor files, keys, built pages and returned judgments are customer data and stay outside this
// repository (CLAUDE.md, "Data hygiene"). Every path the tool reads such a file from or writes one
// to goes through refuseInsideRepo first.

import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** A path the tool won't use because it is inside the repository. */
export class RepoPathError extends Error {
  override name = "RepoPathError";
}

export type GuardedPath =
  | "vendor file"
  | "vendor image"
  | "output folder"
  | "key file"
  | "judgments file"
  | "merged file"
  | "reference-set index"
  | "human audit file"
  | "report file";

/** The nearest folder at or above `from` that holds `.git` (a folder, or a file in a worktree), or null. */
export function findRepoRoot(from: string): string | null {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The repository this tool runs from. */
export function toolRepoRoot(): string | null {
  return findRepoRoot(dirname(fileURLToPath(import.meta.url)));
}

/** The real path of `path`, following links; for a path not created yet, of its nearest existing parent. */
function realPath(path: string): string {
  const missing: string[] = [];
  let at = resolve(path);
  while (!existsSync(at)) {
    const parent = dirname(at);
    if (parent === at) break;
    missing.unshift(basename(at));
    at = parent;
  }
  return join(realpathSync.native(at), ...missing);
}

// macOS and Windows file systems ignore case by default, so "/Repo" and "/repo" are one folder there.
const foldCase = (path: string) => (process.platform === "darwin" || process.platform === "win32" ? path.toLowerCase() : path);

function isInside(path: string, root: string): boolean {
  const rel = relative(foldCase(root), foldCase(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * The absolute path, or a RepoPathError when it is in the repository (`root`, by default the one
 * this tool runs from). Links are followed, so a link out of the repo pointing back in is refused too.
 */
export function refuseInsideRepo(path: string, what: GuardedPath, root: string | null = toolRepoRoot()): string {
  const absolute = resolve(path);
  if (root === null) return absolute;
  if (isInside(realPath(absolute), realPath(root))) {
    throw new RepoPathError(
      `The ${what} ${absolute} is inside the repository (${root}). Vendor files, keys, built pages and returned judgments stay outside this repo, so they are never committed. Use a folder outside it.`,
    );
  }
  return absolute;
}
