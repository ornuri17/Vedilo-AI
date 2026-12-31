// The site run's page cap of 100 (decision #228). The crawl, the templates, the guard and the plan of
// every page are the real ones, and so is the run of the start page, whose buttons ask for the two
// pages past the cap. The other 99 pages are opened and planned, but the executor's run of their plan
// is a stub that reports the plan's flows completed with nothing observed: they have no button and no
// script, so their checks would prove nothing here, and running them made this test grow with each
// new check (#228). run.browser.test.ts runs every check for real on the pages of its other tests.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser } from "playwright";
import type { PlanRun } from "@ally-ai/executor";
import { MODEL_FREE_CHECKS } from "@ally-ai/judgment";
import { loadSiteKnowledge, runSite } from "../src/index.ts";
import { serve, type Site, type TestServer } from "./server.ts";

// The plan targets the executor ran for real, and those the stub answered for.
const executed = { real: [] as string[], stubbed: [] as string[] };
let realTarget: string | undefined;

vi.mock("@ally-ai/executor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ally-ai/executor")>();
  return {
    ...actual,
    runPlan: async (...args: Parameters<typeof actual.runPlan>): Promise<PlanRun> => {
      const [plan] = args;
      if (plan.target.url === realTarget) {
        executed.real.push(plan.target.url);
        return actual.runPlan(...args);
      }
      executed.stubbed.push(plan.target.url);
      return { flows: plan.flows.map((flow) => ({ flowId: flow.id, scenario: flow.scenario, status: "completed" as const })), observations: [], testFailures: [], traces: [] };
    },
  };
});

let browser: Browser;
let server: TestServer;

beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await server?.close();
  await browser.close();
});

/** A page of one template: a heading, its text, and any links and controls given. */
function article(n: number, extra: { next?: string[]; body?: string } = {}): string {
  const next = (extra.next ?? []).map((href) => `<p><a href="${href}">Next article</a></p>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Article ${n}</title></head><body>
<main><h1>Article ${n}</h1><p>The text of article ${n}.</p>${next}${extra.body ?? ""}</main>
</body></html>`;
}

describe("runSite's page cap", () => {
  it("never fetches the 101st page, even when a page's button or script asks for it", async () => {
    // A chain, so the start page has one link and its run for real stays short: / links to /p1, each
    // /pN to /pN+1, and /p99, the 100th page, to both /p100 and /p101, which only the cap keeps out.
    const links = Array.from({ length: 101 }, (_, n) => `/p${n + 1}`);
    const pages: Site = {
      "/": article(0, {
        next: ["/p1"],
        body: `<button type="button" onclick="location.href='/p101'">Last</button><button type="button" onclick="fetch('/p100').catch(() => {})">Load</button><button type="button">Done</button>`,
      }),
    };
    links.forEach((id, n) => (pages[id] = article(n + 1, { next: n + 1 < 99 ? [`/p${n + 2}`] : n + 1 === 99 ? ["/p100", "/p101"] : [] })));
    server = await serve(pages);
    realTarget = `${server.origin}/`;
    const { results } = await runSite(`${server.origin}/`, { browser, knowledge: loadSiteKnowledge(), checks: MODEL_FREE_CHECKS, runId: "site-cap-test", maxPages: 500 });

    expect(results.coverage).toEqual({ pagesFound: 102, pagesTested: 100, templates: 1 });
    expect(results.pages.filter((page) => !page.fetched).map(({ id, notFetchedReason }) => ({ id, notFetchedReason }))).toEqual([
      { id: "/p100", notFetchedReason: "cap" },
      { id: "/p101", notFetchedReason: "cap" },
    ]);
    expect(server.paths().filter((path) => path === "/p100" || path === "/p101")).toEqual([]);
    // Both buttons were pressed (the last one, Done, is taken for the submit control), by the real executor.
    expect(results.pages.find((page) => page.id === "/")!.test!.flows.map((flow) => flow.id)).toEqual(expect.arrayContaining(["open-dialog-1", "open-dialog-2"]));
    // Only the start page ran for real; each of the other 99 fetched pages was planned and handed to the stub once.
    expect(executed.real).toEqual([realTarget]);
    expect(executed.stubbed.toSorted()).toEqual(links.slice(0, 99).map((path) => `${server.origin}${path}`).toSorted());
  }, 120_000);
});
