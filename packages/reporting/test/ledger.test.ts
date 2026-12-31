// The criteria ledger: how the static statuses and a run's coverage combine, on a small synthetic
// list and registry, and on the repo's own kb/criteria and kb/rules.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { countStatuses, createRegistry, criterionStatuses, loadCriteria, loadRules } from "@vedilo/kb";
import type { CoverageEntry, CriteriaList, Phase1Criterion, Rule } from "@vedilo/shared";
import { RUN_STATES } from "@vedilo/shared";
import { CLEAN_RESULT, DESKTOP_ONLY, LEDGER_STATUSES, NOT_BUILT, NO_COVERAGE, SIZE_NOT_RECORDED, buildLedger, ledgerClause, ledgerInputFrom, ledgerSchema, ledgerSummary, testedIn, type LedgerInput } from "../src/index.ts";
import { coverage } from "./helpers.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const URL_BASE = "https://www.w3.org/WAI/WCAG22/Understanding/";

const LIST: CriteriaList = {
  format: "ally-ai.criteria/v1",
  version: 3,
  criteria: [
    { id: "1.2.1", title: "Audio-only and Video-only (Prerecorded)", level: "A", url: `${URL_BASE}a`, vediloCan: "flag", rules: [], personReason: "A person judges the transcript.", lookAt: "Each audio element and its transcript." },
    { id: "1.3.1", title: "Info and Relationships", level: "A", url: `${URL_BASE}b`, vediloCan: "settle", rules: ["rule.forms.label-exposed"] },
    { id: "1.3.2", title: "Meaningful Sequence", level: "A", url: `${URL_BASE}c`, vediloCan: "settle", rules: ["rule.reading.order-matches"] },
    { id: "1.4.3", title: "Contrast (Minimum)", level: "AA", url: `${URL_BASE}d`, vediloCan: "settle", rules: [] },
    { id: "2.3.1", title: "Three Flashes or Below Threshold", level: "A", url: `${URL_BASE}e`, vediloCan: "flag", rules: ["rule.motion.flash-count"], personReason: "A person judges the flashes.", lookAt: "Each video and animation." },
  ],
};

/** The caps the synthetic list's two phase 1 criteria have: 1.3.2 can at most be suspected. */
const PHASE1: Phase1Criterion[] = [
  { id: "1.3.1", title: "Info and Relationships", level: "A", method: "synthetic", cap: "confirmed_failure" },
  { id: "1.3.2", title: "Meaningful Sequence", level: "A", method: "synthetic", cap: "suspected_failure" },
];

function rule(id: string, wcag: string[]): Rule {
  return {
    id,
    version: 1,
    wcag,
    appliesWhen: ["a synthetic condition"],
    preconditions: [],
    requiredEvidence: { suspected_failure: ["synthetic evidence"], pass: ["synthetic pass"] },
    acceptedImplementations: [],
    notThisRule: [],
    inconclusiveWhen: [],
    limitations: [],
    minEvidenceStrength: "dom",
  };
}

const RULES = [rule("rule.forms.label-exposed", ["1.3.1"]), rule("rule.reading.order-matches", ["1.3.2"]), rule("rule.motion.flash-count", ["2.3.1"])];

const input = (rules: Rule[] = RULES): LedgerInput => ({ version: LIST.version, statuses: criterionStatuses(LIST, createRegistry(rules), PHASE1) });

/** Coverage in which every rule of the synthetic registry tested and found nothing. */
const CLEAN: CoverageEntry[] = [
  coverage({ wcag: "1.3.1", ruleId: "rule.forms.label-exposed" }),
  coverage({ wcag: "1.3.2", ruleId: "rule.reading.order-matches" }),
  coverage({ wcag: "2.3.1", ruleId: "rule.motion.flash-count" }),
];

const statusOf = (ledger: ReturnType<typeof buildLedger>, id: string) => ledger.rows.find((row) => row.id === id)!;

describe("buildLedger", () => {
  it("gives every criterion a status in words, in the list's order, and never a pass", () => {
    const ledger = buildLedger(input(), CLEAN);
    expect(ledgerSchema.safeParse(ledger).success).toBe(true);
    expect(ledger.criteriaVersion).toBe(3);
    expect(ledger.rows.map((row) => [row.id, row.status])).toEqual([
      ["1.2.1", "needs a person"],
      ["1.3.1", "settled"],
      ["1.3.2", "settled"],
      ["1.4.3", "not built yet"],
      ["2.3.1", "flagged only"],
    ]);
    expect(ledger.counts).toEqual({ settled: 2, "flagged only": 1, "needs a person": 1, "not built yet": 1, "not tested in this run": 0 });
    for (const row of ledger.rows) {
      expect(LEDGER_STATUSES).toContain(row.status);
      expect(`${row.status} ${row.reason}`).not.toMatch(/\bpass/i);
    }
  });

  it("says a clean settled criterion found nothing in what was tested, and leaves the rest to a person", () => {
    const ledger = buildLedger(input(), CLEAN);
    expect(statusOf(ledger, "1.3.1").reason).toBe(CLEAN_RESULT);
    expect(CLEAN_RESULT).toBe("Nothing found in what was tested; a person checks the rest.");
  });

  it("gives a flag criterion its person's reason and what to look at, and a capped one its strongest verdict", () => {
    const ledger = buildLedger(input(), CLEAN);
    expect(statusOf(ledger, "1.2.1")).toMatchObject({ reason: "A person judges the transcript.", lookAt: "Each audio element and its transcript." });
    expect(statusOf(ledger, "2.3.1")).toMatchObject({ reason: "A person judges the flashes.", lookAt: "Each video and animation." });
    expect(statusOf(ledger, "1.3.2").strongestVerdict).toBe("suspected_failure");
    expect(statusOf(ledger, "1.3.1").strongestVerdict).toBeUndefined();
    expect(statusOf(ledger, "1.3.1").lookAt).toBeUndefined();
    expect(statusOf(ledger, "1.4.3").reason).toBe(NOT_BUILT);
  });

  it("moves a criterion's status and the counts when a rule is added to the registry", () => {
    const before = buildLedger(input(), CLEAN);
    const contrast = rule("rule.color.text-contrast", ["1.4.3"]);
    const after = buildLedger(input([...RULES, contrast]), [...CLEAN, coverage({ wcag: "1.4.3", ruleId: contrast.id })]);
    expect(statusOf(before, "1.4.3").status).toBe("not built yet");
    expect(statusOf(after, "1.4.3").status).toBe("settled");
    expect(after.counts.settled).toBe(before.counts.settled + 1);
    expect(after.counts["not built yet"]).toBe(before.counts["not built yet"] - 1);

    // A rule for a flag criterion turns "needs a person" into "flagged only".
    const transcript = rule("rule.media.transcript-present", ["1.2.1"]);
    const flagged = buildLedger(input([...RULES, transcript]), [...CLEAN, coverage({ wcag: "1.2.1", ruleId: transcript.id })]);
    expect(statusOf(flagged, "1.2.1").status).toBe("flagged only");
    expect(flagged.counts["needs a person"]).toBe(0);
  });

  it("reads 'not tested in this run', with its reasons, for a criterion whose entries are all not_tested", () => {
    const coverageEntries = [
      coverage({ wcag: "1.3.1", ruleId: "rule.forms.label-exposed", outcome: "not_tested", reason: "the form never appeared" }),
      coverage({ wcag: "1.3.1", ruleId: "rule.forms.label-exposed", scenario: "other", outcome: "not_tested", reason: "the page timed out" }),
      coverage({ wcag: "1.3.1", ruleId: "rule.forms.label-exposed", scenario: "third", outcome: "not_tested", reason: "the form never appeared" }),
      ...CLEAN.slice(1),
    ];
    const ledger = buildLedger(input(), coverageEntries);
    expect(statusOf(ledger, "1.3.1")).toEqual({ id: "1.3.1", title: "Info and Relationships", level: "A", status: "not tested in this run", reason: "Not tested in this run: the form never appeared; the page timed out." });
    expect(ledger.counts).toMatchObject({ settled: 1, "not tested in this run": 1 });
  });

  it("reads 'not tested in this run' for a built criterion the run has no coverage for", () => {
    const ledger = buildLedger(input(), []);
    for (const id of ["1.3.1", "1.3.2", "2.3.1"]) expect(statusOf(ledger, id)).toMatchObject({ status: "not tested in this run", reason: NO_COVERAGE });
    // The flag criterion keeps what to look at; a cap isn't shown on a criterion that wasn't tested.
    expect(statusOf(ledger, "2.3.1").lookAt).toBe("Each video and animation.");
    expect(statusOf(ledger, "1.3.2").strongestVerdict).toBeUndefined();
  });

  it("keeps the static status when one entry tested the criterion and another didn't", () => {
    const ledger = buildLedger(input(), [coverage({ wcag: "1.3.1", ruleId: "rule.forms.label-exposed", scenario: "other", outcome: "not_tested", reason: "skipped" }), ...CLEAN]);
    expect(statusOf(ledger, "1.3.1")).toMatchObject({ status: "settled", reason: CLEAN_RESULT });
  });

  it("reads 'needs a person' when an entry says needs_person and nothing tested the criterion", () => {
    const toPerson = coverage({ wcag: "1.3.1", ruleId: "rule.forms.label-exposed", outcome: "not_tested", reason: "whether the label describes the field is a person's call", reasonCode: "needs_person" });
    const ledger = buildLedger(input(), [toPerson, ...CLEAN.slice(1)]);
    expect(statusOf(ledger, "1.3.1")).toMatchObject({ status: "needs a person", reason: "whether the label describes the field is a person's call." });
    expect(ledger.counts["needs a person"]).toBe(2);
    // Once anything tested the criterion, needs_person on another entry doesn't change it.
    expect(statusOf(buildLedger(input(), [toPerson, ...CLEAN]), "1.3.1").status).toBe("settled");
  });

  it("says when the run found a failure or an inconclusive result for a settled criterion", () => {
    const failed = buildLedger(input(), [coverage({ wcag: "1.3.1", ruleId: "rule.forms.label-exposed", outcome: "confirmed_failure", findingIds: ["f-1"] }), ...CLEAN.slice(1)]);
    expect(statusOf(failed, "1.3.1")).toMatchObject({ status: "settled", reason: "1 check found a failure in this run; see the findings. A person checks the rest." });
    const unsure = buildLedger(input(), [coverage({ wcag: "1.3.1", ruleId: "rule.forms.label-exposed", outcome: "inconclusive" }), ...CLEAN.slice(1)]);
    expect(statusOf(unsure, "1.3.1").reason).toBe("Nothing found in what was tested, but 1 check was inconclusive; a person checks the rest.");
  });
});

describe("Tested in", () => {
  const label = (state?: string, outcome: CoverageEntry["outcome"] = "pass") => coverage({ wcag: "1.3.1", ruleId: "rule.forms.label-exposed", outcome, ...(state ? { state } : {}) });
  const desktop = { viewport: { width: 1280, height: 800 } };

  it("reads 'tested on desktop only' when every tested entry was a desktop size", () => {
    expect(DESKTOP_ONLY).toBe("tested on desktop only");
    expect(testedIn([label("desktop-1280"), label("desktop-1440"), label("desktop-1280")])).toEqual({ states: ["desktop-1280", "desktop-1440"], text: "tested on desktop only" });
    const ledger = buildLedger(input(), [label("desktop-1280"), ...CLEAN.slice(1).map((entry) => ({ ...entry, state: "desktop-1440" }))]);
    expect(ledgerSchema.safeParse(ledger).success).toBe(true);
    for (const id of ["1.3.1", "1.3.2", "2.3.1"]) expect(statusOf(ledger, id).testedIn?.text).toBe(DESKTOP_ONLY);
  });

  it("names small-320, and lists every state of a mixed criterion in the order the run used them", () => {
    expect(testedIn([label("small-320")])).toEqual({ states: ["small-320"], text: "tested in small-320" });
    expect(testedIn([label("desktop-1280"), label("small-320")])).toEqual({ states: ["desktop-1280", "small-320"], text: "tested in desktop-1280 and small-320" });
    expect(testedIn([label("small-320"), label("desktop-1280"), label("zoom-200")])?.text).toBe("tested in small-320, desktop-1280 and zoom-200");
    // zoom-200 and text-spacing keep the desktop window but aren't desktop sizes as a person uses them.
    for (const state of ["zoom-200", "text-spacing", "portrait"]) expect(testedIn([label(state)])?.text).toBe(`tested in ${state}`);
  });

  it("falls back to the environment for a legacy entry without a state", () => {
    expect(testedIn([label()], desktop)).toEqual({ states: ["desktop-1280"], text: DESKTOP_ONLY });
    expect(testedIn([label()], { viewport: { width: 1280, height: 720 } })).toEqual({ states: ["1280 by 720 pixels"], text: DESKTOP_ONLY });
    expect(testedIn([label()], { viewport: { width: 390, height: 844 } })).toEqual({ states: ["390 by 844 pixels"], text: "tested in 390 by 844 pixels" });
    expect(testedIn([label()], { viewport: { width: 320, height: 568 }, state: RUN_STATES["small-320"] })).toEqual({ states: ["small-320"], text: "tested in small-320" });
    expect(testedIn([label(), label("small-320")], desktop)?.text).toBe("tested in desktop-1280 and small-320");
    // With no environment either, it says so and never claims desktop only.
    expect(SIZE_NOT_RECORDED).toBe("a window size not recorded");
    expect(testedIn([label()])).toEqual({ states: [SIZE_NOT_RECORDED], text: "tested in a window size not recorded" });
  });

  it("counts a state the code doesn't name as desktop only when the run recorded it as a desktop size", () => {
    const wide = { id: "team-wide", viewport: { width: 1600, height: 900 } };
    expect(testedIn([label("team-wide")], { viewport: wide.viewport, state: wide })?.text).toBe(DESKTOP_ONLY);
    expect(testedIn([label("team-wide")], { viewport: wide.viewport, state: { ...wide, zoom: 2 } })?.text).toBe("tested in team-wide");
    expect(testedIn([label("team-wide")], desktop)?.text).toBe("tested in team-wide");
  });

  it("leaves out not_tested entries, and a criterion not tested has no value and reads as before", () => {
    expect(testedIn([label("small-320", "not_tested"), label("desktop-1280")])?.text).toBe(DESKTOP_ONLY);
    expect(testedIn([label("small-320", "not_tested")])).toBeUndefined();
    const ledger = buildLedger(input(), [label("small-320", "not_tested")], desktop);
    expect(statusOf(ledger, "1.3.1")).toEqual({ id: "1.3.1", title: "Info and Relationships", level: "A", status: "not tested in this run", reason: "Not tested in this run; the run gave no reason." });
    for (const id of ["1.2.1", "1.4.3"]) expect(statusOf(ledger, id).testedIn).toBeUndefined();
  });

  it("changes no status, reason or count: the rows are the same without their Tested in", () => {
    const strip = (ledger: ReturnType<typeof buildLedger>) => ({ ...ledger, rows: ledger.rows.map(({ testedIn: _, ...row }) => row) });
    const entries = [label("small-320"), coverage({ wcag: "1.3.2", ruleId: "rule.reading.order-matches", outcome: "suspected_failure", state: "desktop-1280" }), CLEAN[2]!];
    expect(strip(buildLedger(input(), entries, desktop))).toEqual(strip(buildLedger(input(), entries.map(({ state: _, ...entry }) => entry))));
  });

  it("still validates an old ledger whose rows have no Tested in, and refuses an empty one", () => {
    const ledger = buildLedger(input(), CLEAN, desktop);
    const old = { ...ledger, rows: ledger.rows.map(({ testedIn: _, ...row }) => row) };
    expect(ledgerSchema.safeParse(old).success).toBe(true);
    const empty = { ...ledger, rows: ledger.rows.map((row) => (row.testedIn ? { ...row, testedIn: { states: [], text: "tested in" } } : row)) };
    expect(ledgerSchema.safeParse(empty).success).toBe(false);
  });
});

describe("the ledger's sentences", () => {
  const ledger = buildLedger(input(), CLEAN);

  it("gives the summary line of the report", () => {
    expect(ledgerSummary(ledger)).toBe("2 of 5 settled by Vedilo, 1 flagged only, 1 needs a person, 1 not built yet.");
    expect(ledgerSummary(buildLedger(input(), []))).toBe("0 of 5 settled by Vedilo, 0 flagged only, 1 needs a person, 1 not built yet, 3 not tested in this run.");
  });

  it("gives the clause the 'not a pass' message gains", () => {
    expect(ledgerClause(ledger)).toBe("of the 5 criteria, 2 are settled by Vedilo, 1 is flagged only, 1 needs a person and 1 is not built yet");
    expect(ledgerClause(buildLedger(input(), []))).toBe("of the 5 criteria, 0 are settled by Vedilo, 1 needs a person, 1 is not built yet and 3 were not tested in this run");
  });
});

describe("the repo's own list", () => {
  it("has the static counts of the list when every rule tested something", () => {
    const rules = loadRules(join(ROOT, "kb", "rules")).registry;
    const list = loadCriteria(join(ROOT, "kb", "criteria"));
    if (!list.ok) throw new Error(JSON.stringify(list.issues));
    const statuses = criterionStatuses(list.list, rules);
    const everyRule = rules.ids().flatMap((ruleId) => rules.latest(ruleId)!.wcag.map((wcag) => coverage({ wcag, ruleId })));
    const ledger = buildLedger({ version: list.list.version, statuses }, everyRule);
    expect(ledger.total).toBe(55);
    expect(ledger.counts).toEqual({ ...countStatuses(statuses), "not tested in this run": 0 });
    expect(ledger.counts["needs a person"]).toBe(list.list.criteria.filter((criterion) => criterion.vediloCan === "flag" && criterion.rules.length === 0).length);
  });

  it("shows 2.3.1 as flagged only with its person's reason after a breach, and as needing a person after a clean recording, never settled (issue #173)", () => {
    const rules = loadRules(join(ROOT, "kb", "rules")).registry;
    const list = loadCriteria(join(ROOT, "kb", "criteria"));
    if (!list.ok) throw new Error(JSON.stringify(list.issues));
    const statuses = criterionStatuses(list.list, rules);
    const flash = list.list.criteria.find((criterion) => criterion.id === "2.3.1")!;
    if (flash.vediloCan !== "flag") throw new Error("2.3.1 is a flag criterion");
    expect(statuses.find((entry) => entry.criterion.id === "2.3.1")?.status).toBe("flagged only");
    const rowAfter = (entry: CoverageEntry) => buildLedger({ version: list.list.version, statuses }, [entry]).rows.find((row) => row.id === "2.3.1")!;
    const ruleId = "rule.flash.three-flashes";
    expect(rowAfter(coverage({ wcag: "2.3.1", ruleId, outcome: "confirmed_failure" }))).toMatchObject({ status: "flagged only", reason: flash.personReason, lookAt: flash.lookAt });
    const clean = coverage({ wcag: "2.3.1", ruleId, outcome: "not_tested", reasonCode: "needs_person", reason: "recorded the view for 10.0 s (600 frames): at most 3 general and 0 red flashes in any one second" });
    expect(rowAfter(clean)).toMatchObject({ status: "needs a person", reason: flash.personReason, lookAt: flash.lookAt });
  });

  it("shows 1.2.1 to 1.2.5 as flagged only with their person's reason after a suspected finding, and as needing a person after a track is found, never settled (issue #179)", () => {
    const rules = loadRules(join(ROOT, "kb", "rules")).registry;
    const list = loadCriteria(join(ROOT, "kb", "criteria"));
    if (!list.ok) throw new Error(JSON.stringify(list.issues));
    const statuses = criterionStatuses(list.list, rules);
    const cases: [string, string, string | null][] = [
      ["1.2.1", "rule.media.alternative-present", null],
      ["1.2.2", "rule.media.captions-present", "the page's 1st video element has a captions track"],
      ["1.2.3", "rule.media.description-or-alternative", "the page's 1st video element has a descriptions track"],
      ["1.2.4", "rule.media.live-captions", "the page's 1st video element has a captions track"],
      ["1.2.5", "rule.media.description-or-alternative", "the page's 1st video element has a descriptions track"],
      ["1.2.5", "rule.media.audio-description", "the page's 1st video element has a descriptions track"],
    ];
    for (const [wcag, ruleId, passReason] of cases) {
      const criterion = list.list.criteria.find((entry) => entry.id === wcag)!;
      if (criterion.vediloCan !== "flag") throw new Error(`${wcag} is a flag criterion`);
      expect(statuses.find((entry) => entry.criterion.id === wcag)?.status, wcag).toBe("flagged only");
      const rowAfter = (entry: CoverageEntry) => buildLedger({ version: list.list.version, statuses }, [entry]).rows.find((row) => row.id === wcag)!;
      expect(rowAfter(coverage({ wcag, ruleId, outcome: "suspected_failure" })), wcag).toMatchObject({ status: "flagged only", reason: criterion.personReason, lookAt: criterion.lookAt });
      // 1.2.1 has no pass: a clean check never reads pass (decision #172).
      if (passReason) expect(rowAfter(coverage({ wcag, ruleId, outcome: "not_tested", reasonCode: "needs_person", reason: passReason })), wcag).toMatchObject({ status: "needs a person", reason: criterion.personReason });
    }
  });
});

describe("ledgerInputFrom", () => {
  const rules = () => loadRules(join(ROOT, "kb", "rules")).registry;

  it("loads the repo's list with the statuses criterionStatuses gives", () => {
    const list = loadCriteria(join(ROOT, "kb", "criteria"));
    if (!list.ok) throw new Error(JSON.stringify(list.issues));
    const registry = rules();
    const input = ledgerInputFrom(join(ROOT, "kb", "criteria"), registry);
    expect(input.version).toBe(list.list.version);
    expect(input.statuses).toEqual(criterionStatuses(list.list, registry));
  });

  it("throws the caller's error type, naming the folder, when the list doesn't load", () => {
    class NamedError extends Error {}
    const dir = mkdtempSync(join(tmpdir(), "vedilo-criteria-"));
    writeFileSync(join(dir, "list.yaml"), "format: wrong\n");
    expect(() => ledgerInputFrom(dir, rules(), NamedError)).toThrow(NamedError);
    expect(() => ledgerInputFrom(dir, rules(), NamedError)).toThrow(`the criteria list in ${dir} doesn't load: `);
  });
});
