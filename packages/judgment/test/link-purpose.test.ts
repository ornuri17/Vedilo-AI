// The 2.4.4 link purpose check (decision #192) on hand-built link context facts. Its rule isn't in
// kb/rules yet (the rule card), so the test defines it here, and the check is exported but kept out
// of CHECKS. Built pages read by the real reader, and the fixtures, are in
// packages/capture/test/link-context.browser.test.ts.

import { describe, expect, it } from "vitest";
import type { LinkContext, LinkContextEntry, LinkContextFacts, Observation, Rule } from "@ally-ai/shared";
import { CHECKS } from "../src/index.ts";
import { contextRelation, LINK_PURPOSE_CHECKS, linkPurpose, targetRelation } from "../src/checks/link-purpose.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.links.purpose-in-context", version: 1, wcag: ["2.4.4"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["same-name links to different places that their context doesn't tell apart"], pass: ["their context tells them apart"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the target or context is unknown"], limitations: ["test rule"], minEvidenceStrength: "dom",
};

const context = (over: Partial<LinkContext> = {}): LinkContext => ({
  block: { kind: "listitem", id: 0, text: "Read more", cut: false },
  sentence: { text: "Read more", cut: false },
  headers: [],
  heading: "",
  description: "",
  ...over,
});
let blockId = 0;
/** A link to path `place` (the whole URL `exact`, by default the same), in a block of its own unless the context says otherwise. */
function link(key: string, place: number | null, over: Partial<LinkContext> | null = {}, name = "Read more", exact = place): LinkContextEntry {
  const entry: LinkContextEntry = {
    key, name, target: place === null ? { kind: "other" } : { kind: "page", page: `/p${place}` },
    goesTo: place === null ? null : { place, exact: exact! },
  };
  if (over) entry.context = context({ block: { kind: "listitem", id: (blockId += 1), text: "Read more", cut: false }, ...over });
  return entry;
}

function observe(links: LinkContextEntry[], linksNotRead = 0, url?: string): Observation {
  const snapshot = fakeSnapshot(links.map(({ key, name }) => ({ key, role: "link", name })));
  const observation = fakeObservation({ scenario: "initial-state", after: url ? { ...snapshot, url } : snapshot });
  const linkContext: LinkContextFacts = { links, linksNotRead };
  observation.browser.facts = { page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: links.length }, linkContext };
  return observation;
}
const judged = (...observations: Observation[]) => linkPurpose.run(observations, RULE).map((entry) => [entry.element?.key, entry.verdict]);
const observedOf = (observation: Observation) => linkPurpose.run([observation], RULE).map((entry) => entry.observed);

describe("rule.links.purpose-in-context (2.4.4)", () => {
  it("is exported and not in CHECKS", () => {
    expect(LINK_PURPOSE_CHECKS).toEqual([linkPurpose]);
    expect(CHECKS).not.toContain(linkPurpose);
    expect(linkPurpose.emits).toEqual(["suspected_failure", "inconclusive", "pass"]);
  });

  it("suspects two links of one name to different pages with nothing in their context to tell them apart", () => {
    const observation = observe([link("a", 0), link("b", 1)]);
    expect(judged(observation)).toEqual([["a", "suspected_failure"], ["b", "suspected_failure"]]);
    expect(observedOf(observation)[0]).toBe(
      'the 1st link "Read more" goes to another page than the 2nd link of that name, and nothing in their context tells them apart: the same sentence "Read more", no table headers, heading before them none, description none',
    );
    const [entry] = linkPurpose.run([observation], RULE);
    expect(entry!.strength).toBe("dom");
    expect(entry!.criteria).toEqual(["2.4.4"]);
    expect(entry!.assumptions[0]).toMatch(/ambiguous to users in general/);
  });

  it("compares names as a screen reader says them: case and spacing aside", () => {
    expect(judged(observe([link("a", 0, {}, "Read more"), link("b", 1, {}, "read  MORE")])).map(([, verdict]) => verdict)).toEqual(["suspected_failure", "suspected_failure"]);
  });

  it("passes the same two links when any part of their context tells them apart", () => {
    const apart: [string, Partial<LinkContext>, Partial<LinkContext>][] = [
      ["the heading before them", { heading: "Cats" }, { heading: "Dogs" }],
      ["their cells' headers", { headers: ["Cats"] }, { headers: ["Dogs"] }],
      ["a description", { description: "about cats" }, {}],
      ["their blocks' texts", { block: { kind: "paragraph", id: 1, text: "Cats purr. Read more", cut: false } }, { block: { kind: "paragraph", id: 2, text: "Dogs bark. Read more", cut: false } }],
      ["their sentences, in one block", { block: { kind: "paragraph", id: 9, text: "x", cut: false }, sentence: { text: "Read more about cats.", cut: false } }, { block: { kind: "paragraph", id: 9, text: "x", cut: false }, sentence: { text: "Read more about dogs.", cut: false } }],
    ];
    for (const [what, a, b] of apart) expect(judged(observe([link("a", 0, a), link("b", 1, b)])), what).toEqual([["a", "pass"], ["b", "pass"]]);
  });

  it("doesn't count one block's text when both links are in it: only the sentence tells them apart there", () => {
    const shared = { kind: "paragraph" as const, id: 7, text: "Cats purr. Read more. Dogs bark. Read more.", cut: false };
    expect(judged(observe([link("a", 0, { block: shared, sentence: { text: "Read more.", cut: false } }), link("b", 1, { block: shared, sentence: { text: "Read more.", cut: false } })])).map(([, verdict]) => verdict)).toEqual(["suspected_failure", "suspected_failure"]);
  });

  it("gives no verdict to links of one name that all go to the same place, to a name used once, or to a link with no name", () => {
    expect(judged(observe([link("a", 0), link("b", 0), link("c", 1, {}, "Contact"), link("d", 2, {}, ""), link("e", 3, {}, "  ")]))).toEqual([]);
  });

  it("judges each link against those that may go elsewhere: two to one page and a third to another", () => {
    expect(judged(observe([link("a", 0), link("b", 0), link("c", 1)]))).toEqual([["a", "suspected_failure"], ["b", "suspected_failure"], ["c", "suspected_failure"]]);
    const observed = observedOf(observe([link("a", 0), link("b", 0), link("c", 1)]));
    expect(observed[2]).toMatch(/^the 3rd link "Read more" goes to another page than the 1st link of that name \(and 1 more\)/);
  });

  it("is inconclusive for a link whose target is unknown (javascript:, no href), and for the link it shares its name with", () => {
    const observation = observe([link("a", null), link("b", 1)]);
    expect(judged(observation)).toEqual([["a", "inconclusive"], ["b", "inconclusive"]]);
    expect(observedOf(observation)[0]).toMatch(/the target of one of them is unknown/);
    expect(judged(observe([link("a", null), link("b", null)]))).toEqual([["a", "inconclusive"], ["b", "inconclusive"]]);
    // Told apart by their context, an unknown target doesn't matter.
    expect(judged(observe([link("a", null, { heading: "Cats" }), link("b", 1, { heading: "Dogs" })]))).toEqual([["a", "pass"], ["b", "pass"]]);
  });

  it("is inconclusive for targets that differ only in the query or the fragment", () => {
    const observation = observe([link("a", 0, {}, "Read more", 0), link("b", 0, {}, "Read more", 1)]);
    expect(judged(observation)).toEqual([["a", "inconclusive"], ["b", "inconclusive"]]);
    expect(observedOf(observation)[0]).toMatch(/differ only in the query or the fragment/);
  });

  it("is inconclusive when a context couldn't be read, or what would tell them apart was cut", () => {
    expect(judged(observe([link("a", 0, null), link("b", 1)]))).toEqual([["a", "inconclusive"], ["b", "inconclusive"]]);
    const long = { kind: "other" as const, text: "A long block", cut: true };
    const cutBlocks = observe([link("a", 0, { block: { ...long, id: 31 } }), link("b", 1, { block: { ...long, id: 32 } })]);
    expect(judged(cutBlocks).map(([, verdict]) => verdict)).toEqual(["inconclusive", "inconclusive"]);
    expect(observedOf(cutBlocks)[0]).toMatch(/cut at the reader's limit/);
    const oneBlock = { ...long, id: 40, cut: false };
    expect(judged(observe([link("a", 0, { block: oneBlock, sentence: { text: "Read more", cut: true } }), link("b", 1, { block: oneBlock })])).map(([, verdict]) => verdict)).toEqual(["inconclusive", "inconclusive"]);
  });

  it("reports the worst verdict over a link's rivals: a failure over an inconclusive over a pass", () => {
    expect(judged(observe([link("a", 0), link("b", 1, { heading: "Dogs" }), link("c", null), link("d", 2)])).map(([key, verdict]) => `${key}:${verdict}`)).toEqual([
      "a:suspected_failure", "b:pass", "c:inconclusive", "d:suspected_failure",
    ]);
  });

  it("says on a pass when some links weren't compared", () => {
    const [entry] = linkPurpose.run([observe([link("a", 0, { heading: "Cats" }), link("b", 1, { heading: "Dogs" })], 3)], RULE);
    expect(entry!.verdict).toBe("pass");
    expect(entry!.assumptions).toEqual(["3 links past the reader's limit or in a frame weren't compared"]);
  });

  it("judges each page once per run, and nothing without link context facts", () => {
    const facts = () => [link("a", 0), link("b", 1)];
    expect(judged(observe(facts()), observe(facts()))).toHaveLength(2);
    expect(judged(observe(facts()), observe(facts(), 0, "https://other.test/"))).toHaveLength(4);
    const bare = fakeObservation({ scenario: "initial-state", after: fakeSnapshot([]) });
    expect(judged(bare, observe([]))).toEqual([]);
  });

  it("compares targets and contexts pairwise", () => {
    expect([targetRelation(link("a", 0), link("b", 0)), targetRelation(link("a", 0), link("b", 1)), targetRelation(link("a", 0, {}, "x", 0), link("b", 0, {}, "x", 1)), targetRelation(link("a", null), link("b", 0))]).toEqual(["same", "different", "unknown", "unknown"]);
    expect([contextRelation(link("a", 0), link("b", 1)), contextRelation(link("a", 0, { heading: "A" }), link("b", 1)), contextRelation(link("a", 0, null), link("b", 1))]).toEqual(["alike", "apart", "unknown"]);
  });
});
