# 0045 — Plan builder: which intents make a plan, how flows are built and what "validated" means

Date: 2026-12-29 · Status: Agent-decided (engineer, issue #108). Feature F (#68), Card 4. Builds on decisions 0040 (entry format) and 0041 (classification).

**Decision.** `discoverPlan(snapshot, { patterns, rules })` in `packages/discovery/src/plan.ts` classifies the view, plans the intents whose `requires` hold and returns a plan only after `checkDiscoveredPlan` passes. Otherwise it returns the classification's question or a reason with its issues. It never returns a partial plan, and it calls no model.

## Choices

1. **The intents come from the matched entry plus the entries every view gets.** Those are the active entries with no positive signal, such as `views/any-view.md` (decision 0040, 4). Classification never names them, so without this the flows every view gets would never be planned. The matched entry comes first, then the others in id order.
2. **One flow per scenario, shared by every entry that names it.** When two entries name the same scenario, the flow gets both entries' expectations. Duplicates of the same rule and criterion are dropped, and the first entry wins. Each expectation's `source` is `<entry id>.<scenario>`, for example `pattern.forms.signup.empty-submit`. The flow's goal is the first entry's.
3. **Flows mirror the reference planner.** The ids, the order, the steps, the actions, the risk classes, the budgets (1500 and 4000 ms) and the caps (10 pointer candidates, 12 dialog openers) are the same, so Card 5 can compare the two plans row by row. A test here checks that on a sign-up view whose entries are the reference planner's scenario-to-rule map. As in the reference planner, the `initial-state` intent gives the read flow plus one pointer flow per candidate, and `open-dialog` gives one flow per opener. Submits are planned only when the view has fields or a submit control.
4. **`next-step` runs as the valid submit's `onNewView`.** It is not a flow of its own. If no `valid-submit` flow is planned, it is skipped and listed with `needsScenario: "valid-submit"`.
   An intent whose `requires` hold but which gives no flow, because the view has nothing it can act on, is listed in `skipped` with `noTargets: true`. Examples are dialog openers that don't resolve to one element, or a dialog cap of 0. So every intent of the entries used ends up in `intents` or in `skipped`, and nothing is left out in silence (review of PR #125).
5. **A rule id the registry lacks stops the build** with reason `unknown-rule`. It never drops the expectation silently, unlike the reference planner. The pattern loader refuses such ids already, so this only matters for entries written in code.
6. **"Validated" is `validatePlan` plus four checks on the view the plan was built from** (brief, discovery step 5):
   - every step target and `target-resolves` precondition resolves to exactly one element (`TARGET_NOT_UNIQUE`);
   - every flow came from at least one intent, and that intent's `requires` hold (`PRECONDITION`);
   - no flow allows a sensitive action (`NO_CLEANUP`);
   - every expectation's source is `<entry id>.<scenario>` for an intent of the entries used, and its rule is one that intent names (`EXPECTATION_SOURCE`). A source that only looks like a pattern, or a rule from another intent, is refused.

   A missing stop condition, an unknown rule version and a criterion outside the rule are already caught by `validatePlan`.
7. **"Cleanup set" means the plan needs no cleanup.** The plan schema has no cleanup field. Each flow runs in a fresh browser context, so only a flow allowed to change lasting state (for example `account_change`) would need the cleanup path the customer agrees to (brief, "Leftover test data"). v1 has no such path, so discovery refuses those flows. A schema field waits until milestone 6 brings customer test accounts.
8. **Issues and reasons carry no page text.** They name pattern ids, rule ids, scenarios, plan paths, roles and resolution reasons, never an accessible name. `validatePlan`'s own messages come through unchanged. Its selector check can quote a target's name, but a plan built from `targetRefFor` names never looks like a selector.
9. **Defaults for the plan's frame.** `planId` is `discovery:<snapshot.takenAt>`, `url` is the snapshot's URL and `createdAt` is the snapshot's time, unless the caller (Card 6) passes them. `target.classification` is the matched pattern's id and `target.confidence` is its score.
