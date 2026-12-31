# Wave 2 detection code starts with its types, probe names and empty readers and probes

Date: 2026-12-30 · Status: Agent-decided (tech lead on #70, "Technical plan (wave 2 detection code)", card 0; engineer, issue #190, the choices marked as the engineer's). Feature H (#70), wave 2. No rule, fixture, spec row, `NEEDS` entry, audit opt-in name or model call: those come with the rule cards.

**Decision.** One card edits every list that the wave 2 code cards (1 to 8) would share, so that those cards can run side by side and each one adds code only to its own files.

- **Types.** `packages/shared/src/` has one type file per card:
  - `image-facts.ts` (card 1);
  - `link-context-facts.ts` (card 2);
  - `link-cue-facts.ts` (card 3);
  - `language-facts.ts` (card 4);
  - `motion-facts.ts` (card 5);
  - `character-key-facts.ts` (card 6);
  - `pointer-cancel-facts.ts` (card 7);
  - `listener-facts.ts` (card 8: the listener facts and the device-motion probe's result).

  `ViewFacts` gains the optional groups `images`, `languages`, `linkContext`, `linkCues` and `listeners`. `ProbeResult` gains the four probe results by name, so a card that adds a field changes only its own file.
- **Probe names and risk.** `PROBES` gains four names:
  - `motion-watch` is a read;
  - `character-keys` and `device-motion` carry submit risk;
  - `pointer-cancel` activates its target, so it needs one and carries submit risk.
- **Readers.** `packages/capture/src/{images,languages,link-context,link-cues,listeners}.ts` each return `undefined`. `readViewFacts` calls all five and leaves out a group that gives nothing, so the view facts keep their old shape.
- **Probes.** `packages/capture/src/{motion,character-keys,pointer-cancel,device-motion}.ts` each throw `the <name> probe is not built yet`. The executor dispatches each one, and its catch turns the error into a `TestFailure` `environment_error` for that flow. It is never a crash, an observation or a finding.

**Why.** If each card added its own line to `facts.ts`, `observation.ts`, `plan.ts`, `run.ts`, `capture/src/facts.ts` and the two `index.ts` files, eight open PRs would conflict in the same lines. After this card, a reader or probe card changes only its body in `capture/src/` and its type file in `shared/src/`, plus its own tests.

## The engineer's choices

- **Each probe result is its own interface, `{ kind }` for now.** The union in `observation.ts` names `MotionWatchProbe` and the other three, which their files define. A card adds its fields there and never edits the union.
- **Each facts group holds only a "not read" count for now.** Every group in `ViewFacts` has one, past the reader's cap. A card can rename or drop it, since no code reads it yet.
- **The device-motion result goes in `listener-facts.ts`.** Card 8 owns both the listener facts and the probe, and the card lists eight type files, not nine.
- **Signatures fixed now, since `run.ts` won't change again:**
  - `observeMotion(page, context)` and `observeDeviceMotion(page, context)`;
  - `observeCharacterKeys(page, context, open)`, with the run's opener, like the clock-advance probe;
  - `observePointerCancel(page, context, key, tree)`, with the step's target, like the pointer-activation probe;
  - `readX(page, tree)` for each reader, returning `Promise<group | undefined>`.

  A card that needs another option adds a parameter with a default, which still needs no change in `run.ts`.
- **One list for submit risk.** `actionRiskFloor` had `input-change` written into its expression. It now reads `SUBMIT_RISK_PROBES` (`input-change`, `character-keys`, `device-motion`), next to `TARGET_ACTIVATING_PROBES`. The floors of the older probes are the same, and a test lists them all.
- **A test block per card.** `packages/capture/test/wave2-facts.browser.test.ts` has one `it` per facts group that checks the group is absent. `packages/executor/test/wave2-probes.browser.test.ts` has one `it` per probe that checks for the environment error. They are separated by blank lines, so each card can replace its own block without a merge conflict with another card's block.
- **Nothing in `audit`.** `NEEDS` and the opt-in names come with the rule cards, as the plan says: `needs.test.ts` checks both ways, so an entry can't land before its rule.

## Checked

- The fixture harness gives byte-identical `results.json` on main and on this branch for fx-01, fx-30, fx-37 and fx-43. No plan uses the new probes, and no facts group is added.
- An unbuilt probe in one flow ends that flow in `environment_error`, and the next flow of the same run completes.
