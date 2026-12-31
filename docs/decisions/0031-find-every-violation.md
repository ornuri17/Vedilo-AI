# 0031 — The product goal is finding every violation of a website

Date: 2026-12-28 · Status: Or-decided ("I don't want the installable package! Let's focus on finding 100% of the accessibility violations of a website"); the wording is Agent-decided. Waits for Or's merge: `CLAUDE.md` is protected.

**Decision.** `CLAUDE.md` states the goal, because every agent reads it, and the product manager reads it on each idea turn. Features are ranked by it. The installable package (#69) is closed.

"100%" is a goal to measure against, not a claim. It covers WCAG 2.2 A and AA, which has 55 criteria. Phase 1 covers 16 of them. Some criteria can't be settled by a browser and a model alone, such as whether a caption is accurate or what a screen reader really says. For those, Vedilo's complete answer is "needs a person", with what to check.

The spec isn't changed here. It keeps its 16 criteria and its targets until a feature proposes new ones, each in its own PR.

## Why

The benchmark's recall is 100%, but only on defects we planted, on sign-up pages, within 16 criteria. Without a written goal, planning drifts to packaging and integrations while most of the criteria have no rule.
