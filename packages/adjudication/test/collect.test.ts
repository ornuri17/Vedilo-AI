import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CollectError, collect, loadSources, newSeed, setIdFor, type CollectInput } from "../src/collect.ts";
import { RepoPathError } from "../src/paths.ts";
import { ISSUE_ID, SET_ID, issueSchema, keySchema } from "../src/schema.ts";
import { AUDIT_RUN_ID, FAKE_TOKEN, OTHER_SEED, RUN_ID, SEED, finding, jpegWithExif, pngWithText, report, tempDir, vendor, vendorIssue } from "./helpers.ts";

const png = pngWithText().bytes;

function input(overrides: Partial<CollectInput> = {}): CollectInput {
  return {
    report: report([
      finding(),
      finding({ id: "run-1-f2", verdict: "suspected_failure", flowId: "empty-submit", criteria: [{ id: "2.4.3", title: "Focus Order", level: "A" }], element: undefined, evidence: [{ found: true, kind: "trace_step", ref: `${RUN_ID}/trace_step/empty-submit-s1-s1-trace.json` }] }),
    ], [finding({ id: "run-1-i1", verdict: "inconclusive", observed: "the evidence didn't settle it" })]),
    vendor: vendor([vendorIssue(), vendorIssue({ id: "V-2", criteria: ["1.4.11"], where: { page: "Sign-up page" }, steps: undefined, evidence: undefined })]),
    seed: SEED,
    agentImage: () => png,
    vendorImage: () => jpegWithExif().bytes,
    ...overrides,
  };
}

const keysOf = (value: object) => Object.keys(value).sort();

describe("collect", () => {
  it("builds one neutral issue per agent failure and vendor issue, and a key that says which is which", () => {
    const set = collect(input());
    expect(set.issues).toHaveLength(4);
    expect(set.key.entries.map((entry) => entry.source).sort()).toEqual(["agent", "agent", "vendor", "vendor"]);
    expect(set.key.entries.map((entry) => entry.id)).toEqual(set.issues.map((issue) => issue.id));
    expect(set.key.setId).toBe(set.setId);
    expect(set.key.seed).toBe(SEED);
    expect(set.setId).toMatch(SET_ID);
    for (const issue of set.issues) expect(issueSchema.safeParse(issue).success).toBe(true);
    expect(keySchema.safeParse(set.key).success).toBe(true);
    const agent = set.key.entries.find((entry) => entry.findingId === "run-1-f1")!;
    expect(agent).toMatchObject({ source: "agent", verdict: "confirmed_failure", rule: { id: "rule.forms.label-present", version: 1 }, criteria: ["1.3.1"] });
  });

  it("maps both sources to exactly the same fields", () => {
    const set = collect(input());
    const bySource = (source: string) => set.issues.filter((issue) => set.key.entries.find((entry) => entry.id === issue.id)!.source === source);
    const [agent] = bySource("agent").filter((issue) => issue.where.element !== undefined);
    const [vendorSide] = bySource("vendor").filter((issue) => issue.steps !== undefined);
    // The vendor issue with every optional field has the same fields as the agent finding, plus the steps only a person writes.
    expect(keysOf(agent!)).toEqual(keysOf(vendorSide!).filter((key) => key !== "steps"));
    expect(keysOf(agent!.where)).toEqual(keysOf(vendorSide!.where));
    expect(keysOf(agent!.evidence)).toEqual(keysOf(vendorSide!.evidence));
    expect(keysOf(agent!.criteria[0]!)).toEqual(keysOf(vendorSide!.criteria[0]!));
    expect(keysOf(agent!.evidence.images[0]!)).toEqual(keysOf(vendorSide!.evidence.images[0]!));
    // Titles and elements are written one way for both.
    expect(agent!.title).toBe('Info and Relationships: textbox "Full name"');
    expect(vendorSide!.title).toBe('Status Messages: alert "(no name)"');
    expect(agent!.where).toEqual({ page: "Initial state at https://example.test/sign-up", element: 'textbox "Full name"' });
    expect(vendorSide!.criteria).toEqual([{ id: "4.1.3", title: "Status Messages", level: "AA" }]);
  });

  it("never shows the agent's machine files, flow, step or run ids, rule ids or finding ids", () => {
    const set = collect(input());
    // Without the random ids and the image bytes, which could spell a short needle by chance.
    const page = JSON.stringify(set.issues.map(({ id: _id, evidence, ...rest }) => ({ ...rest, captions: evidence.images.map((image) => image.caption), text: evidence.text })));
    for (const needle of ["tree_diff", "computed_style", "trace_step", RUN_ID, "run-1-f1", "rule.forms", "initial-state", "s1", "focus-k1", ".png", "confirmed", "suspected", "serious", "treePath", "agent", "vendor", "V-1"]) {
      expect(page, needle).not.toContain(needle);
    }
    const agent = set.issues.find((issue) => issue.where.element === 'textbox "Full name"')!;
    expect(agent.evidence.images.map((image) => image.caption)).toEqual(["With keyboard focus", "Without keyboard focus"]);
    expect(agent.evidence.text).toEqual([]);
    // The finding cites only a trace: it becomes an issue with no images, not a trace on the page.
    const focus = set.issues.find((issue) => issue.criteria[0]!.id === "2.4.3")!;
    expect(focus.evidence).toEqual({ images: [], text: [] });
    expect(focus.where).toEqual({ page: "Empty submit at https://example.test/sign-up" });
  });

  it("gives opaque ids that are the same for the same seed and differ for another", () => {
    const first = collect(input());
    const again = collect(input());
    const other = collect(input({ seed: OTHER_SEED }));
    for (const issue of first.issues) expect(issue.id).toMatch(ISSUE_ID);
    expect(again.issues.map((issue) => issue.id)).toEqual(first.issues.map((issue) => issue.id));
    expect(again.setId).toBe(first.setId);
    const firstIds = new Set(first.issues.map((issue) => issue.id));
    expect(other.issues.filter((issue) => firstIds.has(issue.id))).toEqual([]);
    expect(other.setId).not.toBe(first.setId);
    expect(setIdFor(newSeed())).toMatch(SET_ID);
  });

  it("keeps a set id the scrubber would mask as a one-time code (issue #242)", () => {
    // Seeds found by trying sha256("seed-<n>"): their set ids end in six digits after a letter,
    // the scrubber's one-time code shape, so they came out as "s-ab[code]" and the key was refused.
    const seeds: [seed: string, setId: string][] = [
      ["b81f9c78a40736f9d7c5633a34570e4032944a296f932a2f3aba6ab0f1693fef", "s-ab939544"],
      ["ecc67d4e8e1e275f064f137059730868495064749c60e53a65f99fec71ee7993", "s-jk612130"],
      ["8ceda6d8da8347b34a06f3a2dd89b003b559e5edc5f4f5cfaba37f2f69e23b63", "s-l732599z"],
    ];
    for (const [seed, setId] of seeds) {
      expect(setIdFor(seed)).toBe(setId);
      const set = collect(input({ seed }));
      expect(set.setId).toBe(setId);
      expect(set.key.setId).toBe(setId);
      expect(set.key.seed).toBe(seed);
      expect(set.key.entries.map((entry) => entry.id)).toEqual(set.issues.map((issue) => issue.id));
    }
  });

  it("shuffles by the seed, not by source or input order", () => {
    const many = input({
      report: report(Array.from({ length: 12 }, (_, index) => finding({ id: `run-1-f${index}` }))),
      vendor: vendor(Array.from({ length: 12 }, (_, index) => vendorIssue({ id: `V-${index}`, evidence: undefined }))),
    });
    const order = (seed: string) => collect({ ...many, seed }).key.entries.map((entry) => entry.source).join(",");
    const first = order(SEED);
    expect(order(SEED)).toBe(first);
    expect(first).not.toBe([...Array(12).fill("vendor"), ...Array(12).fill("agent")].join(","));
    expect(first).not.toBe([...Array(12).fill("agent"), ...Array(12).fill("vendor")].join(","));
    expect(order(OTHER_SEED)).not.toBe(first);
  });

  it("scrubs every string in the issues and the key", () => {
    const planted = `token=${FAKE_TOKEN} for someone@example.test`;
    const set = collect(
      input({
        report: report([finding({ observed: planted, expected: `see ${FAKE_TOKEN}`, element: { role: "textbox", name: FAKE_TOKEN, treePath: "main" } })]),
        vendor: vendor([vendorIssue({ observed: planted, where: { page: `page ${FAKE_TOKEN}` }, steps: [planted], evidence: { text: [planted], images: [{ file: "v1.png", caption: planted }] } })]),
      }),
    );
    const all = JSON.stringify(set.issues) + JSON.stringify(set.key);
    expect(all).not.toContain(FAKE_TOKEN);
    expect(all).not.toContain("someone@example.test");
    expect(all).toContain("[token]");
    expect(all).toContain("[email]");
    // The key's titles come from the same scrubbed text.
    expect(set.key.entries.some((entry) => entry.title.includes("[token]"))).toBe(true);
  });

  it("keeps a real audit's finding ids in the key as written, while page text is still scrubbed", () => {
    const [alone, matchedFailure, matchedOpen] = ["0123456789ab", "fedcba987654", "a1b2c3d4e5f6"].map((hash) => `${AUDIT_RUN_ID}-${hash}`);
    const vendorId = "VENDOR-2026-0001_abcdef0123456789";
    const set = collect(
      input({
        report: report(
          [finding({ id: alone, observed: `see ${FAKE_TOKEN}` }), finding({ id: matchedFailure })],
          [finding({ id: matchedOpen, verdict: "inconclusive" })],
        ),
        vendor: vendor([
          vendorIssue({ matchedFindingId: matchedFailure }),
          vendorIssue({ id: "V-2", matchedFindingId: matchedOpen, observed: `see ${FAKE_TOKEN}` }),
          vendorIssue({ id: vendorId }),
        ]),
      }),
    );
    expect(set.key.entries.map((entry) => entry.findingId).filter(Boolean).sort()).toEqual([alone, matchedOpen].sort());
    expect(set.key.entries.find((entry) => entry.findingId === alone)?.source).toBe("agent");
    expect(set.key.entries.find((entry) => entry.findingId === matchedOpen)).toMatchObject({ source: "both", vendorId: "V-2" });
    expect(set.key.entries.find((entry) => entry.source === "vendor")?.vendorId).toBe(vendorId);
    expect(set.key.reportedByBoth).toEqual([expect.objectContaining({ findingId: matchedFailure, vendorId: "V-1" })]);
    // The token-shaped text in observed is still masked, and the ids never reach the page.
    const page = JSON.stringify(set.issues);
    expect(page.match(/\[token\]/g)).toHaveLength(2);
    expect(page + JSON.stringify(set.key)).not.toContain(FAKE_TOKEN);
    for (const id of [alone, matchedFailure, matchedOpen, AUDIT_RUN_ID]) expect(page).not.toContain(id);
  });

  it("leaves inconclusive results out", () => {
    const set = collect(input());
    expect(set.key.entries.some((entry) => entry.findingId === "run-1-i1")).toBe(false);
    expect(JSON.stringify(set.issues)).not.toContain("the evidence didn't settle it");
  });

  it("leaves a vendor issue matched to a confirmed or suspected finding off the page, and counts it as reported by both", () => {
    for (const findingId of ["run-1-f1", "run-1-f2"]) {
      const set = collect(input({ vendor: vendor([vendorIssue({ matchedFindingId: findingId }), vendorIssue({ id: "V-2" })]) }));
      expect(set.issues).toHaveLength(2);
      expect(set.key.entries.map((entry) => [entry.source, entry.findingId ?? entry.vendorId])).toEqual(
        expect.arrayContaining([["vendor", "V-2"]]),
      );
      expect(set.key.entries.some((entry) => entry.findingId === findingId || entry.vendorId === "V-1")).toBe(false);
      expect(set.key.reportedByBoth).toEqual([
        expect.objectContaining({ findingId, vendorId: "V-1", verdict: findingId === "run-1-f1" ? "confirmed_failure" : "suspected_failure", criteria: ["4.1.3"] }),
      ]);
    }
  });

  it("shows a vendor issue matched to an inconclusive result once, from the vendor's text, with source both", () => {
    const set = collect(input({ vendor: vendor([vendorIssue({ matchedFindingId: "run-1-i1" })]) }));
    const both = set.key.entries.filter((entry) => entry.source === "both");
    expect(both).toEqual([expect.objectContaining({ vendorId: "V-1", findingId: "run-1-i1", verdict: "inconclusive" })]);
    const shown = set.issues.find((issue) => issue.id === both[0]!.id)!;
    expect(shown.observed).toBe("NVDA said nothing when the error summary appeared.");
    expect(shown.steps).toHaveLength(2);
    expect(set.issues).toHaveLength(3); // two agent failures and this one
  });

  it("refuses a match to a finding the report doesn't have", () => {
    expect(() => collect(input({ vendor: vendor([vendorIssue({ matchedFindingId: "run-1-nope" })]) }))).toThrow(
      new CollectError("vendor issue V-1 is matched to finding run-1-nope, which isn't in the report's findings or inconclusive results"),
    );
  });

  it("re-encodes images without their metadata", () => {
    const set = collect(input());
    const vendorSide = set.issues.find((issue) => issue.steps !== undefined)!;
    const bytes = Buffer.from(vendorSide.evidence.images[0]!.dataUrl.split(",")[1]!, "base64");
    expect(bytes.equals(jpegWithExif().drawing)).toBe(true);
    const agent = set.issues.find((issue) => issue.where.element === 'textbox "Full name"')!;
    expect(Buffer.from(agent.evidence.images[0]!.dataUrl.split(",")[1]!, "base64").toString("latin1")).not.toContain("Synthetic Tester");
  });

  it("refuses a vendor image that isn't PNG or JPEG, and warns about an agent screenshot it can't read", () => {
    expect(() => collect(input({ vendorImage: () => Buffer.from("GIF89a") }))).toThrow(/v1\.png of vendor issue V-1 is not a PNG or JPEG image/);
    const set = collect(input({ agentImage: () => { throw new Error("ENOENT"); } }));
    expect(set.warnings).toHaveLength(2);
    expect(set.warnings[0]).toMatch(/^finding run-1-f1: screenshot .* couldn't be read \(ENOENT\); it was left out$/);
  });
});

describe("loadSources", () => {
  function writeInputs() {
    const repo = tempDir();
    mkdirSync(join(repo, ".git"));
    const outside = tempDir();
    const folder = join(outside, "run");
    mkdirSync(join(folder, "evidence", "sign-up", RUN_ID, "screenshot"), { recursive: true });
    writeFileSync(join(folder, "report.json"), JSON.stringify(input().report));
    writeFileSync(join(folder, "evidence", "sign-up", RUN_ID, "screenshot", "focus-k1-focused.png"), png);
    writeFileSync(join(folder, "evidence", "sign-up", RUN_ID, "screenshot", "focus-k1-unfocused.png"), png);
    writeFileSync(join(outside, "vendor.json"), JSON.stringify(input().vendor));
    writeFileSync(join(outside, "v1.png"), png);
    return { repo, outside, folder };
  }

  it("reads report.json, the vendor file and both kinds of image from disk", () => {
    const { repo, outside, folder } = writeInputs();
    const sources = loadSources({ reportFile: join(folder, "report.json"), vendorFile: join(outside, "vendor.json"), root: repo });
    const set = collect({ ...sources, seed: SEED });
    expect(set.warnings).toEqual([]);
    expect(set.issues.flatMap((issue) => issue.evidence.images)).toHaveLength(3);
    expect(() => sources.agentImage("sign-up", "../../report.json")).toThrow(/would leave the report's evidence folder/);
  });

  it("refuses a vendor file or a vendor image inside the repository", () => {
    const { repo, outside, folder } = writeInputs();
    writeFileSync(join(repo, "vendor.json"), JSON.stringify(input().vendor));
    expect(() => loadSources({ reportFile: join(folder, "report.json"), vendorFile: join(repo, "vendor.json"), root: repo })).toThrow(RepoPathError);
    writeFileSync(join(repo, "shot.png"), png);
    const sources = loadSources({ reportFile: join(folder, "report.json"), vendorFile: join(outside, "vendor.json"), root: repo });
    expect(() => sources.vendorImage(join(repo, "shot.png"))).toThrow(/The vendor image .* is inside the repository/);
  });

  it("says which file is wrong and why", () => {
    const { repo, outside, folder } = writeInputs();
    writeFileSync(join(outside, "bad.json"), "{");
    expect(() => loadSources({ reportFile: join(folder, "report.json"), vendorFile: join(outside, "bad.json"), root: repo })).toThrow(/The vendor file .*bad\.json is not JSON/);
    writeFileSync(join(outside, "wrong.json"), JSON.stringify({ format: "ally-ai.report/v1", issues: [] }));
    expect(() => loadSources({ reportFile: join(folder, "report.json"), vendorFile: join(outside, "wrong.json"), root: repo })).toThrow(/wrong\.json is not valid: format: format must be "ally-ai\.vendor-issues\/v1"/);
  });
});
