// "Frames not judged" (decision 0051): the report lists every frame a stored snapshot couldn't read,
// and a run whose snapshots list no frame gives the report it gave before frames.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FrameEntry } from "@ally-ai/shared";
import { FRAMES_HEADING, FRAME_REASON_WORDS, buildReport, readRun, renderHtml, reportSchema } from "../src/index.ts";
import { RUN_ID, coverage, tempDir, writeFile, writeResults } from "./helpers.ts";

/** A stored snapshot: only the fields the reader looks at matter here. */
function snapshot(frames?: FrameEntry[]) {
  return { url: "https://site.test/", takenAt: "2026-12-29T00:00:00.000Z", rootKey: "k0", focusedKey: "k0", nodes: {}, order: [], ...(frames ? { frames } : {}) };
}

const REFUSED: FrameEntry = { key: "k1", url: "https://pay.test/card", read: false, reason: "load-failed" };
const READ: FrameEntry = { key: "k2", url: "https://site.test/help", read: true, origin: "same-origin" };
const HIDDEN: FrameEntry = { url: "https://ads.test/slot", read: false, reason: "hidden" };

function run(files: Record<string, unknown>, fixtures = ["fx-01", "fx-02"]) {
  const dir = tempDir();
  writeResults(dir, fixtures.map((fixture) => ({ fixture, coverage: [coverage()] })));
  for (const [path, content] of Object.entries(files)) writeFile(dir, path, content);
  return { dir, report: () => buildReport(readRun(join(dir, "results.json"))) };
}

describe("frames in the report", () => {
  it("lists each frame a snapshot couldn't read once, with its reason, and counts the frames read", () => {
    const { report } = run({
      [`evidence/fx-02/${RUN_ID}/tree_diff/initial-state-s1-after.json`]: snapshot([REFUSED, READ, HIDDEN]),
      [`evidence/fx-02/${RUN_ID}/tree_diff/initial-state-s2-after.json`]: snapshot([REFUSED, READ]),
      [`evidence/fx-01/${RUN_ID}/tree_diff/initial-state-s1-after.json`]: snapshot([REFUSED]),
      [`evidence/fx-01/${RUN_ID}/tree_diff/initial-state-s1-diff.json`]: { added: [], removed: [], changed: [] },
    });
    const built = report();
    expect(built.frames).toEqual({
      read: 1,
      notJudged: [
        { fixture: "fx-01", url: "https://pay.test/card", reason: "load-failed" },
        { fixture: "fx-02", url: "https://ads.test/slot", reason: "hidden" },
        { fixture: "fx-02", url: "https://pay.test/card", reason: "load-failed" },
      ],
    });
    expect(built.stateMessage).toMatch(/ 3 frames were not judged\.$/);
    expect(built.warnings).toEqual([]);
    expect(reportSchema.parse(JSON.parse(JSON.stringify(built)))).toEqual(built);
    expect(JSON.stringify(report())).toBe(JSON.stringify(built));
  });

  it("is left out when no snapshot lists a frame, so the report is the one from before frames", () => {
    const { report } = run({
      [`evidence/fx-01/${RUN_ID}/tree_diff/initial-state-s1-after.json`]: snapshot(),
      [`evidence/fx-01/${RUN_ID}/tree_diff/broken-after.json`]: "{ not json",
    });
    const built = report();
    expect("frames" in built).toBe(false);
    expect(built.warnings).toEqual([]);
    expect(renderHtml(built)).not.toContain(FRAMES_HEADING);
  });

  it("warns about a snapshot that lists frames but can't be read, never dropping it in silence", () => {
    const { report } = run({ [`evidence/fx-01/${RUN_ID}/tree_diff/initial-state-s1-after.json`]: '{ "frames": [ { "url": 3 } ] }' });
    expect(report().warnings).toEqual([`fx-01: snapshot ${RUN_ID}/tree_diff/initial-state-s1-after.json couldn't be read, so the frames it lists (if any) aren't in the report`]);
  });

  it("still reads an old report without frames", () => {
    const { report } = run({ [`evidence/fx-01/${RUN_ID}/tree_diff/initial-state-s1-after.json`]: snapshot([REFUSED]) });
    const { frames: _frames, ...old } = report();
    const parsed = reportSchema.parse(JSON.parse(JSON.stringify(old)));
    expect(parsed.frames).toBeUndefined();
    expect(renderHtml(parsed)).not.toContain(FRAMES_HEADING);
  });

  it("scrubs a frame URL again before it is written", () => {
    const { report } = run({ [`evidence/fx-01/${RUN_ID}/tree_diff/initial-state-s1-after.json`]: snapshot([{ ...REFUSED, url: "https://pay.test/u/jane.doe@example.com" }]) });
    const built = report();
    expect(built.frames?.notJudged[0]?.url).toBe("https://pay.test/u/[email]");
    expect(JSON.stringify(built)).not.toContain("jane.doe@example.com");
  });
});

describe("frames in the HTML", () => {
  it("shows the count in the summary and a table of the frames not judged, with the reason in words", () => {
    const { report } = run({ [`evidence/fx-01/${RUN_ID}/tree_diff/initial-state-s1-after.json`]: snapshot([REFUSED, READ, { ...HIDDEN, url: "" }]) });
    const html = renderHtml(report());
    expect(html).toContain('<dt>Frames not judged</dt><dd>2 <a href="#frames">See the frames</a>.</dd>');
    const section = html.slice(html.indexOf('<section aria-labelledby="frames">'), html.indexOf('<section aria-labelledby="coverage">'));
    expect(section).toContain('<h2 id="frames">Frames not judged</h2>');
    expect(section).toContain("1 frame was read and judged with its page. Nothing inside the frames below was judged, in at least one step: a person checks them. This is not a pass.");
    expect(section).toContain(`<tr><th scope="row">fx-01</th><td>https://pay.test/card</td><td>${FRAME_REASON_WORDS["load-failed"].replace(/'/g, "&#39;")}</td></tr>`);
    expect(section).toContain(`<tr><th scope="row">fx-01</th><td>(no address)</td><td>${FRAME_REASON_WORDS.hidden.replace(/'/g, "&#39;")}</td></tr>`);
  });

  it("says None when every frame was read", () => {
    const { report } = run({ [`evidence/fx-01/${RUN_ID}/tree_diff/initial-state-s1-after.json`]: snapshot([READ]) });
    const built = report();
    expect(built.frames).toEqual({ read: 1, notJudged: [] });
    expect(built.stateMessage).not.toMatch(/frame/);
    expect(renderHtml(built)).toContain('<h2 id="frames">Frames not judged</h2><p>None. 1 frame was read and judged with its page.</p>');
  });
});
