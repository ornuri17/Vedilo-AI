// Ally AI is called Vedilo now (decision vedilo-name). This puts the new name in every tracked file of
// this checkout, so a branch from before the change can take main without a conflict on every import:
//
//   git show origin/main:rename-to-vedilo.mjs > /tmp/rename-to-vedilo.mjs
//   node /tmp/rename-to-vedilo.mjs && git add -A && git commit -m "Vedilo is the product's name"
//   git merge origin/main
//
// Running it again changes nothing. Delete it once no open branch is older than the change.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
process.chdir(git("rev-parse", "--show-toplevel").trim());

// These two say what the old name was.
const SKIP = new Set(["rename-to-vedilo.mjs", "docs/decisions/vedilo-name.md"]);

const rename = (text) =>
  text
    .replace(/ornuri17\/ally-ai\b/gi, "ornuri17/Vedilo-AI")
    .replace(/@ally-ai\//g, "@vedilo/")
    // Not the format labels in saved files ("ally-ai.report/v1"), or a pattern that matches one: a file from
    // before the change still has to read. (".test" is a made-up site's address.)
    .replace(/\bally-ai\b(?!\\*\.(?!test\b)[a-z([])/g, "vedilo")
    .replace(/\bALLY-AI\b/g, "VEDILO")
    .replace(/\bAlly[- ]AI\b/g, "Vedilo")
    .replace(/\bALLY_AI_/g, "VEDILO_")
    .replace(/\bALLY_/g, "VEDILO_")
    .replace(/\bAllyCan\b/g, "VediloCan")
    .replace(/\ballyCan\b/g, "vediloCan")
    .replace(/\b__ally(?=[A-Z])/g, "__vedilo")
    .replace(/\bAlly\b/g, "Vedilo")
    .replace(/\bally\b(?!-ai\\*\.)/g, "vedilo")
    .replace(/\b([Aa])n Vedilo\b/g, "$1 Vedilo");

for (const file of git("ls-files", "-z").split("\0").filter(Boolean)) {
  if (SKIP.has(file)) continue;
  const bytes = readFileSync(file);
  if (!bytes.includes(0)) {
    const text = bytes.toString("utf8");
    let next = rename(text);
    if (file === "package-lock.json" && next !== text) {
      // npm keeps the lock file sorted, and the new names sort elsewhere.
      const lock = JSON.parse(next);
      const names = Object.keys(lock.packages).sort((a, b) => a.localeCompare(b, "en"));
      lock.packages = Object.fromEntries(names.map((name) => [name, lock.packages[name]]));
      next = `${JSON.stringify(lock, null, 2)}\n`;
    }
    if (next !== text) writeFileSync(file, next);
  }
  const to = rename(file);
  if (to !== file) git("mv", file, to);
}
