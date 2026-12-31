// What collect() makes itself (the set id, the issue ids, the seed) never goes through the scrubber,
// whatever the scrubber's patterns are (issue #242). This file replaces scrubReportText with one
// that records every string and masks anything shaped like our ids, so a single id that still
// reached it would show, while page and vendor text stays scrubbed as before.

import { describe, expect, it, vi } from "vitest";

const scrubbed = vi.hoisted(() => [] as string[]);

vi.mock("@vedilo/reporting", async (importOriginal) => {
  const original = await importOriginal<typeof import("@vedilo/reporting")>();
  return {
    ...original,
    scrubReportText(value: string) {
      scrubbed.push(value);
      return original.scrubReportText(value).replace(/\b[is]-[0-9a-z]{6,8}\b|\b[0-9a-f]{64}\b/g, "[masked]");
    },
  };
});

const { collect } = await import("../src/collect.ts");
const { FAKE_TOKEN, SEED, finding, pngWithText, report, vendor, vendorIssue } = await import("./helpers.ts");

describe("collect's own ids", () => {
  it("are added after the scrub, while page and vendor text is still scrubbed", () => {
    scrubbed.length = 0;
    const png = pngWithText().bytes;
    const set = collect({
      report: report([finding({ observed: `see ${FAKE_TOKEN}` }), finding({ id: "run-1-f2" })]),
      vendor: vendor([vendorIssue({ observed: `token=${FAKE_TOKEN}` }), vendorIssue({ id: "V-2", matchedFindingId: "run-1-f2" })]),
      seed: SEED,
      agentImage: () => png,
      vendorImage: () => png,
    });
    const ours = [set.setId, SEED, ...set.issues.map((issue) => issue.id)];
    expect(set.issues).toHaveLength(2);
    expect(set.key.setId).toBe(set.setId);
    expect(set.key.seed).toBe(SEED);
    expect(set.key.entries.map((entry) => entry.id).sort()).toEqual(set.issues.map((issue) => issue.id).sort());
    for (const value of ours) expect(scrubbed.filter((text) => text.includes(value))).toEqual([]);
    const all = JSON.stringify(set.issues) + JSON.stringify(set.key);
    expect(all).not.toContain("[masked]");
    expect(all).not.toContain(FAKE_TOKEN);
    expect(all).toContain("[token]");
    // The matched pair still goes through the scrubber with its finding and vendor ids kept.
    expect(set.key.reportedByBoth).toMatchObject([{ findingId: "run-1-f2", vendorId: "V-2" }]);
    expect(scrubbed.length).toBeGreaterThan(0);
  });
});
