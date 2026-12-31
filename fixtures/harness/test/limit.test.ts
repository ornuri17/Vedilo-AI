import { describe, expect, it } from "vitest";
import { MemoryEvidenceStore } from "@vedilo/capture";
import type { Environment } from "@vedilo/shared";
import { mapPagesWithLimit, PageLimitError, withPageLimit } from "../src/limit.ts";
import { runPage } from "../src/run.ts";

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const never = () => new Promise<never>(() => undefined);
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "limit-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };

describe("withPageLimit", () => {
  it("stops a page that never settles at its limit, names its fixture and state, and aborts its signal", async () => {
    let signal: AbortSignal | undefined;
    const started = Date.now();
    const run = withPageLimit({ fixture: "fx-07", at: "desktop-1280" }, 200, (given) => ((signal = given), never()));
    const error = await run.then(() => undefined, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(PageLimitError);
    expect((error as PageLimitError).message).toBe("fx-07 at desktop-1280 ran past the page limit of 0.2 s and was stopped");
    expect(error).toMatchObject({ fixture: "fx-07", at: "desktop-1280", limitMs: 200 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(190);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(signal?.aborted).toBe(true);
    expect(signal?.reason).toBe(error);
  });

  it("stops the real page run when the page's open() never settles", async () => {
    const started = Date.now();
    const run = withPageLimit({ fixture: "fx-hang", at: "small-320" }, 300, () =>
      runPage({ runId: "limit-test", open: never, evidence: new MemoryEvidenceStore("limit-test"), environment: ENVIRONMENT }),
    );
    await expect(run).rejects.toThrow("fx-hang at small-320 ran past the page limit of 0.3 s and was stopped");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("leaves a page that finishes in time as it is: its result, or its own error, and no abort", async () => {
    let signal: AbortSignal | undefined;
    expect(await withPageLimit({ fixture: "fx-01", at: "desktop-1440" }, 1_000, async (given) => ((signal = given), await tick(20), "done"))).toBe("done");
    await tick(1_100);
    expect(signal?.aborted).toBe(false);
    await expect(withPageLimit({ fixture: "fx-02", at: "desktop-1440" }, 1_000, async () => (await tick(5), Promise.reject(new Error("probe broke"))))).rejects.toThrow("probe broke");
  });

  it("drops the late rejection of a stopped page, so it can't end the run as an unhandled rejection", async () => {
    const run = withPageLimit({ fixture: "fx-03", at: "1280x800" }, 50, async (signal) => {
      await new Promise((_, reject) => signal.addEventListener("abort", () => setTimeout(() => reject(new Error("context closed")), 20)));
    });
    await expect(run).rejects.toBeInstanceOf(PageLimitError);
    // vitest fails the test file on an unhandled rejection; give the late one time to happen.
    await tick(100);
  });
});

describe("mapPagesWithLimit", () => {
  it("names the page that hangs, as it stops, and runs the pages beside and after it to the end", async () => {
    const reported: string[] = [];
    const finished: string[] = [];
    const started = Date.now();
    const { results, stopped } = await mapPagesWithLimit(["fx-01", "fx-02", "fx-03", "fx-04", "fx-05"], { jobs: 2, at: "desktop-1280", limitMs: 300, onStopped: (error) => reported.push(error.message) }, async (id) => {
      if (id === "fx-02") return never();
      await tick(30);
      finished.push(id);
      return `${id} ran`;
    });
    expect(results).toEqual(["fx-01 ran", undefined, "fx-03 ran", "fx-04 ran", "fx-05 ran"]);
    expect(finished.sort()).toEqual(["fx-01", "fx-03", "fx-04", "fx-05"]);
    expect(stopped.map((error) => [error.fixture, error.at])).toEqual([["fx-02", "desktop-1280"]]);
    expect(reported).toEqual(["fx-02 at desktop-1280 ran past the page limit of 0.3 s and was stopped"]);
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("stops nothing when every page is in time, and passes on an error that isn't the limit", async () => {
    expect(await mapPagesWithLimit(["fx-01", "fx-02"], { jobs: 4, at: "small-320", limitMs: 1_000 }, async (id) => id)).toEqual({ results: ["fx-01", "fx-02"], stopped: [] });
    await expect(mapPagesWithLimit(["fx-01"], { jobs: 4, at: "small-320", limitMs: 1_000 }, async () => Promise.reject(new Error("server down")))).rejects.toThrow("server down");
  });
});
