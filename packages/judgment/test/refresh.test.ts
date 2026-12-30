// The meta refresh check (decision #172) on hand-built facts. Its rule isn't in kb/rules yet (card
// L7), so the test defines it here, and the check is exported but kept out of CHECKS.

import { describe, expect, it } from "vitest";
import type { MetaRefreshFacts, Observation, RefreshFacts, Rule } from "@ally-ai/shared";
import { CHECKS } from "../src/index.ts";
import { metaRefresh, REFRESH_CHECKS, TWENTY_HOURS_S } from "../src/checks/refresh.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.timing.meta-refresh", version: 1, wcag: ["2.2.1"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { confirmed_failure: ["a meta refresh with a delay"], pass: ["no time limit, or the 20-hour exception"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["never"], limitations: ["test rule"], minEvidenceStrength: "dom",
};
const SNAPSHOT = fakeSnapshot([{ key: "main", role: "main", name: "" }]);

function observe(refresh: RefreshFacts | undefined, url?: string): Observation {
  const observation = fakeObservation({ scenario: "initial-state", after: url ? { ...SNAPSHOT, url } : SNAPSHOT });
  observation.browser.facts = { page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: 0 }, ...(refresh ? { refresh } : {}) };
  return observation;
}
const meta = (over: Partial<MetaRefreshFacts> = {}): RefreshFacts => ({ meta: { delaySeconds: 300, kind: "redirect", sameOrigin: true, ...over }, ignored: 0 });
const judged = (...observations: Observation[]) => metaRefresh.run(observations, RULE).map((entry) => [entry.verdict, entry.observed]);

describe("rule.timing.meta-refresh (2.2.1)", () => {
  it("is exported and not in CHECKS", () => {
    expect(REFRESH_CHECKS).toEqual([metaRefresh]);
    expect(CHECKS).not.toContain(metaRefresh);
  });

  it("confirms a redirect after 300 s (F40) and a reload after 600 s (F41)", () => {
    expect(judged(observe(meta()))).toEqual([["confirmed_failure", "a meta refresh redirects to another page of the same origin after 300 s (5 minutes), a time limit the user can't turn off, adjust or extend (W3C failure F40)"]]);
    expect(judged(observe(meta({ delaySeconds: 600, kind: "reload" })))[0]![1]).toMatch(/reloads the page after 600 s .*F41/);
    expect(judged(observe(meta({ sameOrigin: false, delaySeconds: 5 })))[0]![1]).toMatch(/a page of another origin after 5 s/);
  });

  it("confirms every delay above 0 and below 20 hours", () => {
    for (const delaySeconds of [1, 19, 3600, TWENTY_HOURS_S - 1]) expect(judged(observe(meta({ delaySeconds })))[0]![0], String(delaySeconds)).toBe("confirmed_failure");
  });

  it("passes a delay of 0, which is no time limit, and 20 hours or more, the criterion's exception", () => {
    expect(judged(observe(meta({ delaySeconds: 0 })))).toEqual([["pass", "a meta refresh redirects to another page of the same origin at once (delay 0), which is no time limit"]]);
    expect(judged(observe(meta({ delaySeconds: TWENTY_HOURS_S, kind: "reload" })))).toEqual([["pass", "a meta refresh reloads the page after 72000 s (20 hours), 20 hours or more: the criterion's exception"]]);
    expect(judged(observe(meta({ delaySeconds: 10 ** 9 })))[0]![0]).toBe("pass");
  });

  it("judges nothing without a meta refresh or without refresh facts, and each page once per run", () => {
    expect(judged(observe({ ignored: 2 }), observe(undefined, "https://other.test/"))).toEqual([]);
    expect(judged(observe(meta()), observe(meta({ delaySeconds: 0 })))).toHaveLength(1);
    expect(judged(observe(meta()), observe(meta(), "https://other.test/"))).toHaveLength(2);
  });
});
