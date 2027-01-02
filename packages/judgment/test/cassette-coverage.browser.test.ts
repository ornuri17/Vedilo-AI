// Which checks ask a model, pinned to the list the benchmark scores apart. The fixture suite's own
// run (`npm run fixtures:run`, every state CI runs) replays the cassettes and fails, naming the fixture,
// rule and key, on any missing, stale or invalid one (fixtures/harness/src/run-meta.ts). `bench score`
// fails when a model-judged rule misses its seeded defect or finds one on a fixture that seeds none
// (MODEL_JUDGED_RULES in packages/benchmark/src/metrics.ts). Before issue #239 this file ran the
// whole pipeline again at both desktop sizes for those two checks. Record what the harness names with
// `VEDILO_JUDGMENT_MODEL=record npm run fixtures:run -- --state <id>` (decisions 0012 and 0013),
// never by hand.

import { describe, expect, it } from "vitest";
import { MODEL_JUDGED_RULES } from "@vedilo/benchmark";
import { MODEL_FREE_CHECKS, CHECKS } from "../src/index.ts";

describe("model answers for the benchmark fixtures", () => {
  it("knows which checks ask a model, and the benchmark scores the same rules as model-judged", () => {
    const asking = CHECKS.filter((check) => check.usesModel);
    expect(asking.filter((check) => !check.modelFlagsOnly).map((check) => check.ruleId)).toEqual(MODEL_JUDGED_RULES);
    // The model only flags these findings and never changes their verdict (decision #286), so the benchmark scores them as any other rule.
    expect(asking.filter((check) => check.modelFlagsOnly).map((check) => check.ruleId)).toEqual(["rule.media.description-or-alternative", "rule.media.audio-description"]);
    expect(MODEL_FREE_CHECKS.length).toBe(CHECKS.length - asking.length);
  });
});
