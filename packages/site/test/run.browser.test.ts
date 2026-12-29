// The site run on loopback sites written in the test (never copied from fixtures): the fold across
// the pages of a template, the plan each page gets, what the guard keeps the run from requesting,
// test failures and scrubbing. The page checks are the model-free ones, since a site written here has
// no recorded model answers.

import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { MODEL_FREE_CHECKS } from "@ally-ai/judgment";
import { validateSiteResults, type Finding, type SiteResults } from "@ally-ai/shared";
import { loadSiteKnowledge, runSite, SITE_RESULTS_FILE, type SiteRunOptions } from "../src/index.ts";
import { serve, type Answer, type Site, type TestServer } from "./server.ts";

const knowledge = loadSiteKnowledge();
let browser: Browser;
const servers: TestServer[] = [];

beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await Promise.all(servers.map((server) => server.close()));
  await browser.close();
});

async function site(pages: Site | ((origin: string) => Site)): Promise<TestServer> {
  const server = await serve(pages);
  servers.push(server);
  return server;
}

const run = (url: string, options: SiteRunOptions = {}) => runSite(url, { browser, knowledge, checks: MODEL_FREE_CHECKS, runId: "site-test", ...options });
const out = () => join(mkdtempSync(join(tmpdir(), "ally-site-")), "run");

/** A page of a simple template: a banner whose logo link has no name (the defect), and an article. */
function article(n: number, extra: { next?: string[]; aside?: boolean; body?: string } = {}): string {
  const next = (extra.next ?? []).map((href) => `<p><a href="${href}">Next article</a></p>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Article ${n}</title></head><body>
<header><a href="/"><span style="display:inline-block;width:24px;height:24px;background:#036"></span></a></header>
<main><h1>Article ${n}</h1><p>The text of article ${n}.</p>${next}${extra.body ?? ""}</main>
${extra.aside ? `<aside aria-label="Related"><h2>Related</h2><p>More to read.</p></aside>` : ""}
</body></html>`;
}

const unnamedLink = (findings: Finding[]) => findings.filter((finding) => finding.rule.id === "rule.controls.accessible-name" && finding.element?.role === "link");
const byId = (results: SiteResults, id: string) => results.pages.find((page) => page.id === id)!;

describe("runSite", () => {
  it("folds a header defect on 50 pages of one template into one finding listing each page once", async () => {
    const ids = ["/", ...Array.from({ length: 49 }, (_, n) => `/p${n + 2}`)];
    const pages: Site = {};
    ids.forEach((id, n) => (pages[id] = article(n + 1, n + 1 < ids.length ? { next: [ids[n + 1]!] } : {})));
    const server = await site(pages);
    const folder = out();
    const { results, file } = await run(`${server.origin}/`, { out: folder });

    expect(results.templates).toEqual([{ id: "t1", representative: "/" }]);
    expect(results.coverage).toEqual({ pagesFound: 50, pagesTested: 50, templates: 1 });
    const [finding, ...others] = unnamedLink(results.findings);
    expect(others).toEqual([]);
    expect(finding!.pages).toEqual(ids);
    expect(finding!.verdict).toBe("confirmed_failure");
    // Every finding of the run names its pages, each once.
    for (const each of results.findings) expect(new Set(each.pages).size).toBe(each.pages!.length);

    // The file is the results, and it passes validateSiteResults.
    expect(file).toBe(join(folder, SITE_RESULTS_FILE));
    const written = JSON.parse(readFileSync(file!, "utf8"));
    expect(validateSiteResults(written, knowledge.rules).ok).toBe(true);
    expect(written.pages).toEqual(JSON.parse(JSON.stringify(results.pages)));
  }, 300_000);

  it("plans each template's representative in full and every other page for its initial state", async () => {
    const server = await site({
      "/": article(1, { next: ["/a2", "/b1", "/b2"] }),
      "/a2": article(2),
      "/b1": article(3, { aside: true }),
      "/b2": article(4, { aside: true }),
    });
    const { results } = await run(`${server.origin}/`);

    expect(results.templates).toEqual([
      { id: "t1", representative: "/" },
      { id: "t2", representative: "/b1" },
    ]);
    // The same defect on two templates is two findings, one per template.
    expect(unnamedLink(results.findings).map((finding) => finding.pages)).toEqual([["/", "/a2"], ["/b1", "/b2"]]);

    for (const id of ["/", "/b1"]) {
      const test = byId(results, id).test!;
      // A view with no form makes discovery ask, so the representative gets the any-view flows and the question is kept.
      expect(test.plan).toBe("any-view");
      expect(test.noDiscoveryPlan).toMatchObject({ kind: "question", code: "not-a-form" });
      expect(test.flows.map((flow) => flow.id)).toEqual(expect.arrayContaining(["initial-state", "keyboard-traversal"]));
      expect(test.rules.map((rule) => rule.id)).toEqual(expect.arrayContaining(["rule.controls.accessible-name", "rule.focus.visible"]));
    }
    for (const id of ["/a2", "/b2"]) {
      const test = byId(results, id).test!;
      expect(test.plan).toBe("initial-state");
      expect(test.flows).toEqual([{ id: "initial-state", scenario: "initial-state", status: "completed" }]);
      expect(test.rules.map((rule) => rule.id)).not.toContain("rule.focus.visible");
    }
  }, 120_000);

  it("never requests another origin, a page past the cap or a path robots.txt disallows", async () => {
    const other = await site({ "/x": "<!doctype html><title>other</title>", "/logo.png": { type: "image/png", body: "" } });
    const home = await site({
      "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /private\n" },
      "/": article(1, {
        next: ["/a", "/b", "/c", "/private/page"],
        body: [
          `<p><a href="${other.origin}/x">Elsewhere</a> <img alt="" src="${other.origin}/logo.png"></p>`,
          `<button type="button" onclick="location.href='${other.origin}/x'">Go elsewhere</button>`,
          `<button type="button" onclick="location.href='/c'">Go to c</button>`,
          `<button type="button" onclick="fetch('/private/data').catch(() => {}); fetch('${other.origin}/x').catch(() => {})">Load</button>`,
          `<div style="cursor:pointer" onclick="location.href='/b'">Open b</div>`,
        ].join(""),
      }),
      "/a": article(2),
      "/b": article(3),
      "/c": article(4),
    });
    const { results } = await run(`${home.origin}/`, { maxPages: 2 });

    expect(other.log).toEqual([]);
    expect(home.paths().filter((path) => path === "/b" || path === "/c" || path.startsWith("/private"))).toEqual([]);
    expect(results.pages.map(({ id, fetched, notFetchedReason }) => ({ id, fetched, notFetchedReason }))).toEqual([
      { id: "/", fetched: true, notFetchedReason: undefined },
      { id: "/a", fetched: true, notFetchedReason: undefined },
      { id: "/b", fetched: false, notFetchedReason: "cap" },
      { id: "/c", fetched: false, notFetchedReason: "cap" },
      { id: "/private/page", fetched: false, notFetchedReason: "robots" },
    ]);
    expect(results.coverage).toEqual({ pagesFound: 5, pagesTested: 2, templates: 1 });
    // The buttons were pressed: the representative's flows ran.
    expect(byId(results, "/").test!.flows.filter((flow) => flow.id.startsWith("open-dialog")).length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(results)).not.toContain(other.origin);
  }, 120_000);

  it("checks every hop of a redirect chain, so two hops never reach a capped page, a disallowed path or another origin", async () => {
    const other = await site({ "/x.png": { type: "image/png", body: "" } });
    const hop = (to: string, status = 302): Answer => ({ status, headers: { location: to } });
    const home = await site({
      "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /private\n" },
      "/": article(1, {
        next: ["/a", "/capped"],
        body: [
          `<p><img alt="" src="/r5"><img alt="" src="/r7"><img alt="" src="/r9"><img alt="" src="/r1"></p>`,
          `<iframe title="Frame" src="/r11"></iframe>`,
          `<button type="button" onclick="fetch('/r13').catch(() => {})">Load</button>`,
          `<button type="button">Done</button>`,
        ].join(""),
      }),
      "/a": article(2),
      "/capped": article(3),
      // Two hops into the capped page, a disallowed path and another origin, from an image, a frame's navigation and a script.
      "/r5": hop("/r6"),
      "/r6": hop("/capped"),
      "/r7": hop("/r8"),
      "/r8": hop("/private/two-hop"),
      "/r9": hop("/r10"),
      "/r10": hop(`${other.origin}/x.png`),
      "/r11": hop("/r12", 303),
      "/r12": hop("/capped", 307),
      "/r13": hop("/r14"),
      "/r14": hop("/private/fetched"),
      // A chain that stays allowed is followed to its end.
      "/r1": hop("/r2", 301),
      "/r2": hop("/pixel.png", 308),
      "/pixel.png": { type: "image/png", body: "" },
    });
    const { results } = await run(`${home.origin}/`, { maxPages: 2 });

    expect(byId(results, "/capped")).toMatchObject({ fetched: false, notFetchedReason: "cap" });
    expect(home.paths().filter((path) => path === "/capped" || path.startsWith("/private"))).toEqual([]);
    expect(other.log).toEqual([]);
    // The chains were walked up to the hop that was refused, and the allowed one to its end.
    expect(home.paths()).toEqual(expect.arrayContaining(["/r6", "/r8", "/r10", "/r2", "/pixel.png"]));
    expect(home.paths()).toEqual(expect.arrayContaining(["/r12", "/r14"]));
    // The script's button was pressed.
    expect(byId(results, "/").test!.flows.map((flow) => flow.id)).toContain("open-dialog-1");
  }, 120_000);

  it("never fetches the 101st page, even when a page's button or script asks for it", async () => {
    const links = Array.from({ length: 101 }, (_, n) => `/p${n + 1}`);
    const pages: Site = {
      "/": article(0, {
        next: links,
        body: `<button type="button" onclick="location.href='/p101'">Last</button><button type="button" onclick="fetch('/p100').catch(() => {})">Load</button><button type="button">Done</button>`,
      }),
    };
    links.forEach((id, n) => (pages[id] = article(n + 1)));
    const server = await site(pages);
    const { results } = await run(`${server.origin}/`, { maxPages: 500 });

    expect(results.coverage).toEqual({ pagesFound: 102, pagesTested: 100, templates: 1 });
    expect(results.pages.filter((page) => !page.fetched).map(({ id, notFetchedReason }) => ({ id, notFetchedReason }))).toEqual([
      { id: "/p100", notFetchedReason: "cap" },
      { id: "/p101", notFetchedReason: "cap" },
    ]);
    expect(server.paths().filter((path) => path === "/p100" || path === "/p101")).toEqual([]);
    // Both buttons were pressed (the last one, Done, is taken for the submit control).
    expect(byId(results, "/").test!.flows.map((flow) => flow.id)).toEqual(expect.arrayContaining(["open-dialog-1", "open-dialog-2"]));
  }, 400_000);

  it("gives a test failure, never a finding, for a page whose flows can't complete", async () => {
    const server = await site({
      "/": article(1, { next: ["/changing"] }),
      // Its first button (the last is taken for its submit control) gets a new name on every load, so
      // the approval of its plan is void when it runs.
      "/changing": article(2, { aside: true, body: `<button type="button" id="b"></button><button type="button">Done</button><script>document.getElementById("b").textContent = "Open " + Math.random().toString(36).slice(2, 6);</script>` }),
    });
    const { results } = await run(`${server.origin}/`);

    const test = byId(results, "/changing").test!;
    expect(test.plan).toBe("any-view");
    expect(test.flows.length).toBeGreaterThan(0);
    expect(test.flows.every((flow) => flow.status === "test_failure")).toBe(true);
    expect(test.testFailures.map((failure) => failure.reason)).toEqual(test.flows.map(() => "site_changed"));
    // The page has the header defect too, but nothing was observed on it, so no finding names it.
    expect(results.findings.flatMap((finding) => finding.pages)).not.toContain("/changing");
    expect(unnamedLink(results.findings).map((finding) => finding.pages)).toEqual([["/"]]);
    // No flow of the page completed, so it doesn't count as tested.
    expect(results.coverage).toEqual({ pagesFound: 2, pagesTested: 1, templates: 2 });
  }, 120_000);

  it("keeps a token in a path and an email in a name out of the results and the evidence", async () => {
    const token = ["a1b2c3d4e5f6", "a7b8c9d0e1f2", "a3b4c5d6e7f8"].join(""); // 36 characters with digits: a token to the scrubber
    const email = ["help", "example.test"].join("@");
    const server = await site({
      "/": article(1, { next: [`/reset/${token}`], body: `<p><a href="mailto:${email}">Write to ${email}</a></p>` }),
      [`/reset/${token}`]: article(2, { body: `<p>Reset for ${email}</p>` }),
    });
    const folder = out();
    const { results, file } = await run(`${server.origin}/`, { out: folder });

    expect(server.paths()).toContain(`/reset/${token}`);
    expect(byId(results, "/reset/[token]").test!.plan).toBe("initial-state");
    expect(unnamedLink(results.findings)[0]!.pages).toEqual(["/", "/reset/[token]"]);
    const written = [readFileSync(file!, "utf8"), ...filesUnder(join(folder, "evidence")).map((path) => readFileSync(path, "utf8"))];
    for (const text of written) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(email);
    }
  }, 120_000);

  it("refuses a start URL that isn't loopback and an out folder that exists, before any request", async () => {
    await expect(run("https://example.com/")).rejects.toThrow(/isn't a loopback host/);
    const server = await site({ "/": article(1) });
    await expect(run(`${server.origin}/`, { out: tmpdir() })).rejects.toThrow(/already exists/);
    expect(server.log).toEqual([]);
  });

  it("removes the out folder of a run that throws, so the same folder can be given again", async () => {
    const server = await site({ "/": article(1) });
    const folder = out();
    await expect(run(`${server.origin}/`, { out: folder, model: () => { throw new Error("no model port"); } })).rejects.toThrow(/no model port/);
    expect(existsSync(folder)).toBe(false);
    const { file } = await run(`${server.origin}/`, { out: folder });
    expect(existsSync(file!)).toBe(true);
  }, 60_000);
});

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}
