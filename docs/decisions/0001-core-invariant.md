# 0001 — The agent never decides what counts as a failure

Date: 2026-10-24 · Status: accepted

**Decision.** The agent decides where and when to test. What counts as an accessibility failure comes only from versioned, reviewable rules in `kb/rules/`. Insufficient or contradictory evidence yields `inconclusive`; a blocked test yields a `TestFailure`.

**Why.** Product quality is the correctness of findings. An agent that invents its own assertions can execute the wrong test faithfully and report the wrong result confidently.
