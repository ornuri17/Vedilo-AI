// The README's example, run as written: the first ts block of packages/audit/README.md is saved as a
// script in this package and run with tsx in its own process, against a local server whose sign-up
// page has an unlabeled field. Then the README's check command reads the folder it wrote.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { reportSchema } from "@ally-ai/reporting";

const PACKAGE = resolve(import.meta.dirname, "..");
const REPO = resolve(PACKAGE, "../..");
const TSX = join(REPO, "node_modules/.bin/tsx");

const SIGN_UP = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign up</title></head><body><main><h1>Create your account</h1><form><label for="email">Email</label><input id="email" type="email" autocomplete="email"><input id="name" autocomplete="name"><button>Create account</button></form></main></body></html>`;

function blocks(markdown: string, language: string): string[] {
  return [...markdown.matchAll(new RegExp("^```" + language + "\\n([\\s\\S]*?)^```$", "gm"))].map((match) => match[1]!);
}

const run = (command: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((done) => {
    execFile(command, args, { ...options, timeout: 60_000 }, (error, stdout, stderr) => done({ code: error ? Number((error as { code?: number }).code) : 0, stdout, stderr }));
  });

let server: Server;
let url: string;
let cwd: string;
beforeAll(async () => {
  server = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end(SIGN_UP));
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/sign-up`;
  cwd = mkdtempSync(join(tmpdir(), "ally-readme-"));
});
afterAll(async () => {
  await new Promise((closed) => server?.close(closed));
  rmSync(cwd, { recursive: true, force: true });
});

it("runs the README example as written, and its check command reads the folder the example wrote", async () => {
  const readme = readFileSync(join(PACKAGE, "README.md"), "utf8");
  const [example] = blocks(readme, "ts");
  expect(example).toBeDefined();
  expect(example!.trim().split("\n").length).toBeLessThanOrEqual(12);

  // In the package, so @ally-ai/audit resolves as it does for a test in this workspace. The report
  // folder goes under the process's working directory, a temp folder.
  const script = join(PACKAGE, `.readme-example-${randomUUID().slice(0, 8)}.ts`);
  writeFileSync(script, example!);
  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run(TSX, [script], { cwd, env: { ...process.env, APP_URL: url } });
  } finally {
    rmSync(script, { force: true });
  }

  // The unlabeled field is a confirmed failure, so assertNoConfirmed throws and the script fails.
  expect(result.stdout).toMatch(/failures found: [1-9]\d* confirmed/);
  expect(result.code).not.toBe(0);
  expect(result.stderr).toMatch(/confirmed accessibility failure/);
  const folder = join(cwd, "ally-ai-report", "sign-up-form");
  expect(result.stderr).toContain(join("ally-ai-report", "sign-up-form", "report.html"));
  const report = reportSchema.parse(JSON.parse(readFileSync(join(folder, "report.json"), "utf8")));
  expect(report.summary.confirmed).toBeGreaterThan(0);
  // The example's email was filled in the page and is scrubbed from everything written.
  for (const file of ["report.json", "report.html", "results.json"]) expect(readFileSync(join(folder, file), "utf8")).not.toContain("someone@example.com");

  // The README's check command, with the folder the example wrote.
  const [command] = blocks(readme, "sh");
  const words = command!.trim().split(/\s+/);
  expect(words.slice(0, 5)).toEqual(["npm", "run", "ally-ai", "--", "check"]);
  expect(words[5]).toBe("ally-ai-report/sign-up-form");
  expect(existsSync(join(cwd, words[5]!))).toBe(true);
  // Typed in the folder the example ran in; --prefix finds this repo from there.
  const checked = await run("npm", ["--prefix", REPO, "--silent", ...words.slice(1)], { cwd });
  expect(checked.code, checked.stderr).toBe(1);
  expect(checked.stdout).toMatch(/^- rule\./m);
});
