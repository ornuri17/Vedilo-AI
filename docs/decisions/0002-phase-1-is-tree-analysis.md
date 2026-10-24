# 0002 — Phase 1 is accessibility-tree analysis, not screen-reader coverage

Date: 2026-10-24 · Status: accepted

**Decision.** Phase 1 judges Chrome's accessibility tree, DOM, computed styles and screenshots. It is never described or sold as NVDA-verified. Phase 2 adds real NVDA speech and navigation as a separate evidence channel that judgment reconciles with the tree.

**Why.** The tree is an input to assistive technology, not a transcript of its output. Each criterion has a cap on the verdict phase 1 evidence can support (see `docs/poc-spec.md`).
