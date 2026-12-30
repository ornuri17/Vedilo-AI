// The plan and approve commands end to end on loopback pages: a benchmark fixture page (served by the
// benchmark's fixture server, read only), and small pages written here for the question and the
// redirect. The pattern entries are the test's own (helpers.ts), not the seed entries.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer, type FixtureServer } from "@ally-ai/benchmark";
import { approvalMatches, validatePlan, type Plan, type PlanApproval } from "@ally-ai/shared";
import { approve, APPROVAL_FILE, APPROVED_PLAN_FILE } from "../src/approve.ts";
import { main, type Knowledge } from "../src/cli.ts";
import { PAGE_FILE } from "../src/page.ts";
import { planView, PROPOSAL_FILE, SCREENSHOT_FILE, SNAPSHOT_FILE, type Proposal } from "../src/plan.ts";
import { PATTERNS, ROOT, RULES, tempDir } from "./helpers.ts";

const PAGES: Record<string, { status?: number; headers?: Record<string, string>; body?: string }> = {
  "/about": { body: `<!doctype html><html lang="en"><head><title>About</title></head><body><main><h1>About us</h1><p>We make things.</p></main></body></html>` },
  "/away": { status: 302, headers: { location: "http://example.com/" } },
};

let browser: Browser;
let fixtures: FixtureServer;
let pages: Server;
let pagesOrigin: string;
beforeAll(async () => {
  browser = await chromium.launch();
  fixtures = await startFixtureServer(join(ROOT, "fixtures"));
  pages = createServer((request, response) => {
    const page = PAGES[new URL(request.url ?? "/", "http://pages").pathname];
    if (!page) return void response.writeHead(404).end();
    response.writeHead(page.status ?? 200, { "content-type": "text/html; charset=utf-8", ...page.headers }).end(page.body ?? "");
  });
  await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
  pagesOrigin = `http://127.0.0.1:${(pages.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await browser?.close();
  await fixtures?.close();
  await new Promise<void>((resolve) => (pages ? pages.close(() => resolve()) : resolve()));
});

const options = (url: string, out: string) => ({ url, out, patterns: PATTERNS, rules: RULES, browser });

describe("plan and approve on a loopback fixture page", () => {
  it("writes a proposal, refuses a second run into the folder, and approves the plan", async () => {
    const out = join(tempDir(), "run");
    const result = await planView(options(fixtures.pageUrl("fx-01"), out));
    expect(result.ok).toBe(true);
    expect(readdirSync(out).sort()).toEqual([PAGE_FILE, PROPOSAL_FILE, SCREENSHOT_FILE, SNAPSHOT_FILE].sort());

    const proposal = JSON.parse(readFileSync(join(out, PROPOSAL_FILE), "utf8")) as Proposal;
    expect(proposal.discovery).toMatchObject({ kind: "plan", pattern: "pattern.forms.signup", plan: { source: "discovery", target: { url: fixtures.pageUrl("fx-01") } } });
    expect(Array.isArray(proposal.candidates)).toBe(true);
    expect(readFileSync(join(out, SCREENSHOT_FILE)).subarray(1, 4).toString()).toBe("PNG");
    const page = readFileSync(join(out, PAGE_FILE), "utf8");
    expect(page).toContain(`data:image/png;base64,${readFileSync(join(out, SCREENSHOT_FILE)).toString("base64")}`);
    expect(page).toContain(`data-dir="${out}"`);
    expect(page).toContain("Export my answers");

    const before = readFileSync(join(out, PROPOSAL_FILE), "utf8");
    const again = await planView(options(fixtures.pageUrl("fx-01"), out));
    expect(again).toEqual({ ok: false, reason: expect.stringMatching(/already exists, and a run folder is never overwritten/) });
    expect(readFileSync(join(out, PROPOSAL_FILE), "utf8")).toBe(before);

    const answers = join(tempDir(), "answers.json");
    const flows = proposal.discovery.kind === "plan" ? proposal.discovery.plan.flows.map((flow) => flow.id) : [];
    writeFileSync(answers, JSON.stringify({ match: "yes", flows, missing: [], goal: "" }));
    expect(approve({ dir: out, answers, rules: RULES }).kind).toBe("approved");
    const plan = JSON.parse(readFileSync(join(out, APPROVED_PLAN_FILE), "utf8")) as Plan;
    const approval = JSON.parse(readFileSync(join(out, APPROVAL_FILE), "utf8")) as PlanApproval;
    expect(validatePlan(plan, RULES).ok).toBe(true);
    expect(approval.kind).toBe("customer");
    expect(approvalMatches(plan, approval).ok).toBe(true);
  });

  it("writes a proposal holding the question for a page that isn't a form", async () => {
    const out = join(tempDir(), "run");
    const result = await planView(options(`${pagesOrigin}/about`, out));
    expect(result.ok && result.proposal.discovery).toMatchObject({ kind: "question", reason: "not-a-form" });
    expect(result.ok && result.proposal.discovery).not.toHaveProperty("plan");
    expect(existsSync(join(out, PROPOSAL_FILE))).toBe(true);
    expect(readFileSync(join(out, PAGE_FILE), "utf8")).not.toMatch(/<input|<button|<script/);
  });

  it("refuses a page that redirects off loopback and writes no folder", async () => {
    const out = join(tempDir(), "run");
    const result = await planView(options(`${pagesOrigin}/away`, out));
    expect(result.ok).toBe(false);
    expect(existsSync(out)).toBe(false);
  });
});

// The page must not reach another host at all, not only end on loopback. Chromium resolves
// elsewhere.test to this test's server, so the server sees each request that left loopback (by its
// Host header) and each socket, which the after-load check alone can't catch.
describe("plan keeps every request on loopback", () => {
  const ELSEWHERE = "elsewhere.test";
  let guarded: Browser;
  let server: Server;
  let port: number;
  const hosts: string[] = [];
  const sockets: string[] = [];
  // The socket page's load waits for /held.svg, which comes once the socket has closed (its script
  // asks for /closed.svg then) or after 3 seconds, so the socket is tried before plan closes the page.
  let socketClosed = () => {};
  const held = Promise.race([new Promise<void>((resolve) => (socketClosed = resolve)), new Promise<void>((resolve) => setTimeout(resolve, 3000))]);
  beforeAll(async () => {
    // A proxy that answers nothing, which the test's hosts bypass: the name reaches the server even
    // where the environment sets a proxy of its own, and every other host fails.
    guarded = await chromium.launch({
      args: [`--host-resolver-rules=MAP ${ELSEWHERE} 127.0.0.1`],
      proxy: { server: "http://127.0.0.1:9", bypass: `${ELSEWHERE},127.0.0.1` },
    });
    server = createServer((request, response) => {
      hosts.push(`${request.headers.host ?? ""}${request.url ?? ""}`);
      const path = new URL(request.url ?? "/", "http://pages").pathname;
      const send = (body: string) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
      if (path === "/hop") return void response.writeHead(302, { location: `http://${ELSEWHERE}:${port}/landing` }).end();
      if (path === "/hop-home") return void response.writeHead(302, { location: "/about" }).end();
      if (path === "/about" || path === "/landing") return send(PAGES["/about"]!.body!);
      if (path === "/socket") return send(`<!doctype html><html lang="en"><head><title>Live</title></head><body><main><h1>Live</h1><script>new WebSocket("ws://${ELSEWHERE}:${port}/sock").onclose = () => fetch("/closed.svg");</script><img src="/held.svg" alt=""></main></body></html>`);
      if (path === "/closed.svg") socketClosed();
      if (path === "/held.svg" || path === "/closed.svg") return void held.then(() => response.writeHead(200, { "content-type": "image/svg+xml" }).end(`<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>`));
      response.writeHead(404).end();
    });
    server.on("upgrade", (request, socket) => {
      sockets.push(request.headers.host ?? "");
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await guarded?.close();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  });

  const guardedOptions = (path: string, out: string) => ({ url: `http://127.0.0.1:${port}${path}`, out, patterns: PATTERNS, rules: RULES, browser: guarded });

  it("never fetches a redirect's target on another host", async () => {
    const out = join(tempDir(), "run");
    const result = await planView(guardedOptions("/hop", out));
    expect(result.ok).toBe(false);
    expect(existsSync(out)).toBe(false);
    expect(hosts).toContain(`127.0.0.1:${port}/hop`);
    expect(hosts.filter((host) => host.startsWith(ELSEWHERE))).toEqual([]);
  });

  it("follows a redirect that stays on loopback", async () => {
    const result = await planView(guardedOptions("/hop-home", join(tempDir(), "run")));
    expect(result.ok && result.proposal.url).toBe(`http://127.0.0.1:${port}/about`);
  });

  it("closes a page script's socket", async () => {
    const result = await planView(guardedOptions("/socket", join(tempDir(), "run")));
    expect(result.ok).toBe(true);
    expect(hosts).toContain(`127.0.0.1:${port}/closed.svg`);
    expect(sockets).toEqual([]);
  });
});

describe("npm run discover", () => {
  const lines: string[] = [];
  const output = { out: (line: string) => lines.push(line), err: (line: string) => lines.push(line) };
  const knowledge = (): Knowledge => ({ rules: RULES, patterns: PATTERNS, limits: { maxFlows: 40, maxStepsPerFlow: 20 } });

  it("plans, then approves with a no and writes no approval", async () => {
    const out = join(tempDir(), "run");
    expect(await main(["plan", "--url", fixtures.pageUrl("fx-01"), "--out", out], output, knowledge)).toBe(0);
    expect(lines.at(-1)).toMatch(/^Wrote .*proposal\.json: a plan of \d+ flows for pattern\.forms\.signup/);
    const answers = join(tempDir(), "answers.json");
    writeFileSync(answers, JSON.stringify({ match: "no", flows: [], missing: [], goal: "" }));
    expect(await main(["approve", "--dir", out, "--answers", answers], output, knowledge)).toBe(1);
    expect(existsSync(join(out, APPROVAL_FILE))).toBe(false);
  });

  it("refuses a URL that isn't loopback, and a mix of the two commands' options", async () => {
    expect(await main(["plan", "--url", "https://example.com/", "--out", join(tempDir(), "run")], output, knowledge)).toBe(2);
    expect(lines.at(-1)).toMatch(/isn't a loopback host/);
    expect(await main(["plan", "--url", "http://127.0.0.1/", "--dir", tempDir()], output, knowledge)).toBe(2);
    expect(await main(["approve", "--dir", tempDir()], output, knowledge)).toBe(2);
  });
});
