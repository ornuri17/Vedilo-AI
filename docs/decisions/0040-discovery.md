# 0040 — Discovery: pattern entries, classification without a model, and approval through a file

Date: 2026-12-28 · Status: Agent-decided (tech lead, on #68, "Technical plan"; engineer, issue #105, the PR for #105). Feature F (#68), milestone 5, discovery and approval. The eight decisions below are the tech lead's, recorded here by Card 1. The pattern entry format after them is the engineer's.

**Decision.** Discovery reads the scenario-to-rule map from `kb/patterns`, as decision 0009 said it would. `packages/kb` loads those entries strictly (`loadPatterns`), classification matches a view's facts against their signals in code, and a person approves the plan through an answers file. Nothing in v1 calls a model, adds a dependency or needs a new host or secret.

## The tech lead's decisions

1. **Classification uses no model in v1.** Code matches the view's facts against the pattern entries' signals and gives a confidence score. When no pattern reaches the threshold, or two are within the margin, the person gets a question. Nothing is guessed and no model call is made, so no page text reaches a model. The model re-rank waits for a later card, filed only when a real view needs it. It would need a new request kind on the model port and recorded answers.
2. **Pattern entries name rule ids, not versions.** Discovery binds `rules.latest(id)`, the same as the reference planner, and `validatePlan` then checks that each id and version exists.
3. **"Preconditions hold" is checked in code.** Each intent has a `requires` list from a closed vocabulary over the view's facts: `has-fields`, `has-submit`, `has-auth-field`, `has-dialog-opener`, `has-role-exposed-candidate`. The rules' `preconditions` stay prose, so no rule file changes.
4. **Seed entries** are `kb/patterns/forms/{signup,login,validation}.md` and `kb/patterns/views/any-view.md`, the flows every view gets (initial state, pointer activation, keyboard traversal, dialogs). They come in their own protected card.
5. **The command line and the approval page go in a new workspace package, `packages/approval`.** It is internal, so not a new dependency. They can't go in `packages/discovery`: the executor imports discovery, so discovery can't import the executor without a cycle.
6. **v1 commands refuse URLs that are not loopback.** Opening a customer's site is milestone 6 and 7 work (authorization records, egress limits).
7. **Approval goes through an answers file.** The page exports `answers.json` (match, chosen flows, missing flows, goal). Then `approve` builds the final plan, validates it, hashes it and writes a `customer` approval with the fingerprint. The page computes no hash.
8. **Corrections are saved as labeled examples in the run folder.** Nothing is written to `kb/`; the write path is milestone 8.

## The engineer's choices for the entry format (#105)

- **One entry per file, at `<area>/<name>.md`, with id `pattern.<area>.<name>`.** The loader refuses an id that doesn't match its path, so two files can't claim one id. A flow's expectation source can then be `pattern.<area>.<name>.<scenario>`, which is the brief's example id (`pattern.forms.signup.empty-submit`). `README.md` and `.gitkeep` at the top are skipped; any other file is refused.
- **The brief's frontmatter, with three fields optional.** `id`, `scope`, `appliesTo`, `provenance`, `status` and `version` are required. `validity`, `evidence` and `lastValidated` are absent until an entry has been measured, and `validity` needs the other two. `provenance.run` is optional, since a seed entry has no run. `scope` must be `pattern`: product knowledge lives only in `kb/products` (CLAUDE.md, Agnostic).
- **A signal names one fact and a weight.** Three kinds: `fact` (a word from the `requires` vocabulary), `purpose` (a WCAG 2.2 section 7 input purpose, as an HTML autocomplete field name such as `new-password`) and `fields` (a `min` and or `max` count of fields). `weight` is in [-1, 1] and not 0. A negative weight points away from the pattern, so login can count `new-password` against itself. No signal can hold page text, a selector or a name pattern, so an entry can't refer to a customer. An entry may have no signals: that is an entry every view gets, like `views/any-view.md`. How weights add up to a confidence is Card 3's choice.
- **An intent is `scenario`, `goal`, `requires` and `rules`, and an entry names each scenario once.** `scenario` comes from `SCENARIOS` in `packages/shared`. Every rule id must be in the registry `loadRules` reads. A rule given as `{ id, version }` or with `@1` is refused with a message that says entries name ids only.
- **Verdict fields are refused at any depth,** with the same key list as guards (`VERDICT_KEYS`, now exported from `guards.ts` and shared; the file walk is `listFiles` from `load.ts`, shared too). `wcag` is one of them: an expectation's criteria come from its rule.
- **One wrong entry loads nothing.** Every problem is reported in one pass, each as `file: field: message`. A missing directory is an error, so a wrong path never reads as "no patterns"; an empty one is an empty list.

## Not in this card

Any entry under `kb/patterns/` (Card 5, protected), view facts and classification (Card 3), and the plan builder (Card 4).
