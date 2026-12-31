// Synthetic inputs for the adjudication tests: a report.json, a vendor file and small images. No
// real vendor data (CLAUDE.md, "Data hygiene").

import { deflateSync, crc32 } from "node:zlib";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPORT_FORMAT, STANDING_LINE, reportSchema, type Report, type ReportFinding } from "@vedilo/reporting";
import { VENDOR_FORMAT, type VendorIssue, type VendorIssues } from "../src/schema.ts";

export const SEED = "0f".repeat(32);
export const OTHER_SEED = "a1".repeat(32);
export const RUN_ID = "run-1";
/** A run id shaped like a real audit's (`packages/audit/src/session.ts`); its finding ids look like tokens to the scrubber. */
export const AUDIT_RUN_ID = "audit_20261228120000_3f9a1b2c";

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "vedilo-adjudication-"));
}

export function finding(overrides: Partial<ReportFinding> = {}): ReportFinding {
  return {
    id: "run-1-f1",
    fixture: "sign-up",
    title: 'Info and Relationships: textbox "Full name"',
    verdict: "confirmed_failure",
    evidenceStrength: "dom",
    criteria: [{ id: "1.3.1", title: "Info and Relationships", level: "A" }],
    rule: { id: "rule.forms.label-present", version: 1 },
    severity: "serious",
    confidence: 1,
    flowId: "initial-state",
    stepId: "s1",
    element: { role: "textbox", name: "Full name", treePath: "main/form/textbox[full name]" },
    expected: "The input has a programmatic label.",
    observed: 'textbox "Full name" has no programmatic label',
    evidence: [
      { found: true, kind: "tree_diff", ref: `${RUN_ID}/tree_diff/initial-state-s1-after.json` },
      { found: true, kind: "screenshot", ref: `${RUN_ID}/screenshot/focus-k1-focused.png` },
      { found: true, kind: "screenshot", ref: `${RUN_ID}/screenshot/focus-k1-unfocused.png` },
      { found: true, kind: "computed_style", ref: `${RUN_ID}/computed_style/initial-state-s1-style.json` },
    ],
    assumptions: [],
    limitations: [],
    ...overrides,
  };
}

/** A valid report.json with the given failures and inconclusive results. */
export function report(findings: ReportFinding[], inconclusive: ReportFinding[] = []): Report {
  const count = (verdict: ReportFinding["verdict"]) => findings.filter((item) => item.verdict === verdict).length;
  return reportSchema.parse({
    format: REPORT_FORMAT,
    runId: RUN_ID,
    standingLine: STANDING_LINE,
    state: findings.length > 0 ? "failures_found" : "no_failures",
    stateMessage: "synthetic",
    summary: {
      confirmed: count("confirmed_failure"),
      suspected: count("suspected_failure"),
      inconclusive: inconclusive.length,
      testFailures: 0,
      flowsCompleted: 2,
      flowsParked: 0,
      flowsTestFailure: 0,
      flowsTotal: 2,
      criteriaTested: 2,
      criteriaNotTested: 0,
      cost: { status: "not_recorded" },
      durationMs: { status: "not_recorded" },
    },
    findings,
    inconclusive,
    testFailures: [],
    coverage: [],
    run: {
      plans: [
        {
          fixture: "sign-up",
          plan: {
            status: "recorded",
            value: {
              planId: "plan-1",
              source: "discovery",
              targetUrl: "https://example.test/sign-up",
              classification: "sign-up",
              planHash: "0123456789ab",
              approval: null,
              flows: [{ id: "initial-state", scenario: "initial-state", steps: 1 }],
            },
          },
        },
      ],
      flows: [
        { fixture: "sign-up", flowId: "initial-state", scenario: "initial-state", status: "completed" },
        { fixture: "sign-up", flowId: "empty-submit", scenario: "empty-submit", status: "completed" },
      ],
      deviations: [],
      escalations: "none in this milestone",
      environment: { status: "not_recorded" },
    },
    warnings: [],
  });
}

export function vendorIssue(overrides: Partial<VendorIssue> = {}): VendorIssue {
  return {
    id: "V-1",
    criteria: ["4.1.3"],
    where: { page: "Sign-up page after pressing Create account", element: { role: "alert", name: "" } },
    expected: "The error summary is announced when it appears.",
    observed: "NVDA said nothing when the error summary appeared.",
    steps: ["Open the sign-up page.", "Press Create account with every field empty."],
    evidence: { images: [{ file: "v1.png", caption: "The error summary on screen" }], text: ["NVDA speech: (nothing)"] },
    ...overrides,
  };
}

export function vendor(issues: VendorIssue[]): VendorIssues {
  return { format: VENDOR_FORMAT, issues };
}

// ----- images -------------------------------------------------------------------------------

function chunk(type: string, data: Uint8Array): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A 2x1 RGBA PNG (one red pixel, one blue), its raw scanlines, and chunks of metadata on both sides of the data. */
export function pngWithText(text = "Author\0Synthetic Tester"): { bytes: Buffer; pixels: Buffer } {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0); // width
  header.writeUInt32BE(1, 4); // height
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const pixels = Buffer.from([0, 255, 0, 0, 255, 0, 0, 255, 255]); // filter byte, then two pixels
  const bytes = Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", header),
    chunk("tEXt", Buffer.from(text, "latin1")),
    chunk("tIME", Buffer.from([0x07, 0xea, 12, 28, 10, 0, 0])),
    chunk("IDAT", deflateSync(pixels)),
    chunk("iTXt", Buffer.from("Comment\0\0\0\0\0more metadata", "latin1")),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return { bytes, pixels };
}

/** The PNG chunks in order, with their data. */
export function pngChunks(bytes: Uint8Array): { type: string; data: Buffer }[] {
  const buffer = Buffer.from(bytes);
  const out: { type: string; data: Buffer }[] = [];
  let at = 8;
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at);
    out.push({ type: buffer.toString("latin1", at + 4, at + 8), data: buffer.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return out;
}

function segment(marker: number, data: Uint8Array): Buffer {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(data.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, data]);
}

/** An APP1 EXIF segment holding `text` where a camera's make would be. */
export function exifSegment(text = "SyntheticCam"): Buffer {
  return segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), Buffer.from(text, "latin1")]));
}

/**
 * A JPEG laid out as a real one is, with JFIF, EXIF and a comment around the segments that draw it.
 * The scan holds a stuffed 0xFF00 and a restart marker, which must be kept. `drawing` is what the
 * stripped file must be, byte for byte.
 */
export function jpegWithExif(): { bytes: Buffer; drawing: Buffer } {
  const soi = Buffer.from([0xff, 0xd8]);
  const jfif = segment(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1"));
  const dqt = segment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)]));
  const sof = segment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
  const dht = segment(0xc4, Buffer.concat([Buffer.from([0]), Buffer.from([1, ...Array(15).fill(0)]), Buffer.from([0])]));
  const comment = segment(0xfe, Buffer.from("Made by a synthetic editor", "latin1"));
  const sos = segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));
  const scan = Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]);
  const eoi = Buffer.from([0xff, 0xd9]);
  const bytes = Buffer.concat([soi, jfif, exifSegment(), dqt, sof, comment, dht, sos, scan, eoi]);
  const drawing = Buffer.concat([soi, dqt, sof, dht, sos, scan, eoi]);
  return { bytes, drawing };
}

/** The fake token every scrub test plants. Built from parts so the pre-push hook doesn't take it for a real one. */
export const FAKE_TOKEN = ["sk", "live", "4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e"].join("_"); // scrub:allow fake canary value for the test

// ----- a review set on disk (build and page tests) ------------------------------------------

/** A text evidence line longer than any phone screen, with no space to break at. */
export const LONG_TEXT = `NVDA speech log: ${"x".repeat(400)}`;

/**
 * Two agent findings (one with an element and two screenshots, one without either) and three vendor
 * issues (one shaped like the first finding, one with steps and text, one with nothing optional),
 * so every field shows at least once from each side where each side can have it.
 */
export function reviewInputs(): { report: Report; vendor: VendorIssues } {
  return {
    report: report([
      finding(),
      finding({ id: "run-1-f2", verdict: "suspected_failure", flowId: "empty-submit", criteria: [{ id: "2.4.3", title: "Focus Order", level: "A" }], element: undefined, evidence: [{ found: true, kind: "trace_step", ref: `${RUN_ID}/trace_step/empty-submit-s1-s1-trace.json` }] }),
    ]),
    vendor: vendor([
      vendorIssue({ id: "V-1", criteria: ["1.3.1"], where: { page: "Sign-up page", element: { role: "textbox", name: "Work email" } }, steps: undefined, evidence: { images: [{ file: "v1.png", caption: "With keyboard focus" }, { file: "v1b.png", caption: "Without keyboard focus" }] } }),
      vendorIssue({ id: "V-2", evidence: { images: [{ file: "v2.png", caption: "The error summary on screen" }], text: [LONG_TEXT] } }),
      vendorIssue({ id: "V-3", criteria: ["1.4.11"], where: { page: "Sign-up page" }, steps: undefined, evidence: undefined }),
    ]),
  };
}

/** Writes report.json with its evidence folder in one temp folder, and the vendor file and its images in another. */
export function writeSources(inputs = reviewInputs()): { reportFile: string; vendorFile: string; folder: string; outside: string } {
  const folder = tempDir();
  const outside = tempDir();
  const shots = join(folder, "evidence", "sign-up", RUN_ID, "screenshot");
  mkdirSync(shots, { recursive: true });
  const png = pngWithText().bytes;
  writeFileSync(join(shots, "focus-k1-focused.png"), png);
  writeFileSync(join(shots, "focus-k1-unfocused.png"), png);
  writeFileSync(join(folder, "report.json"), JSON.stringify(inputs.report));
  writeFileSync(join(outside, "vendor.json"), JSON.stringify(inputs.vendor));
  for (const name of ["v1.png", "v1b.png", "v2.png"]) writeFileSync(join(outside, name), png);
  return { reportFile: join(folder, "report.json"), vendorFile: join(outside, "vendor.json"), folder, outside };
}
