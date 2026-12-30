import { describe, expect, it } from "vitest";
import { mapPool } from "../src/pool.ts";

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("mapPool", () => {
  it("keeps the order of the items when later ones finish first", async () => {
    const results = await mapPool([30, 5, 20, 1], 4, async (ms, index) => (await tick(ms), `${index}:${ms}`));
    expect(results).toEqual(["0:30", "1:5", "2:20", "3:1"]);
  });

  it("has at most `jobs` calls in flight, and uses all of them", async () => {
    let inFlight = 0;
    let most = 0;
    await mapPool(Array.from({ length: 10 }, (_, index) => index), 3, async () => {
      most = Math.max(most, (inFlight += 1));
      await tick(5);
      inFlight -= 1;
    });
    expect(most).toBe(3);
  });

  it("calls every item once with one job", async () => {
    const seen: number[] = [];
    await mapPool([1, 2, 3], 1, async (item) => void seen.push(item));
    expect(seen).toEqual([1, 2, 3]);
  });

  it("rejects with the error once the calls in flight settle, and starts no new one", async () => {
    const started: number[] = [];
    const settled: number[] = [];
    const run = mapPool([0, 1, 2, 3, 4, 5], 2, async (item) => {
      started.push(item);
      await tick(item === 0 ? 1 : 10);
      settled.push(item);
      if (item === 0) throw new Error("page 0 broke");
    });
    await expect(run).rejects.toThrow("page 0 broke");
    expect(started).toEqual([0, 1]);
    expect(settled).toEqual([0, 1]);
  });

  it("resolves to an empty list for no items", async () => {
    expect(await mapPool([], 4, async () => 1)).toEqual([]);
  });

  it("refuses a job count that isn't a whole number of at least 1", async () => {
    for (const jobs of [0, -1, 1.5, Number.NaN]) await expect(mapPool([1], jobs, async () => 1)).rejects.toThrow(/at least 1/);
  });
});
