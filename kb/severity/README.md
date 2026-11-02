# Severity

`v<N>.yaml` gives each finding its severity: `critical`, `serious`, `moderate` or `minor`. Severity ranks impact for reporting and for the benchmark's critical-and-serious recall. It never decides what counts as a failure; only the rules in `kb/rules` do.

- `defaults` maps every rule id to the severity of a finding under that rule.
- `escalations.blocksKeyboardCompletion` replaces the default when the defect stops a keyboard user completing the flow. Judgment applies it only when it has that evidence: a required target that keyboard can't reach, or a keyboard trap.

The highest version is used. Like rules, a published version is never edited; a change is a new file. `packages/kb` loads it with `loadSeverity`, and validates that every severity is one of the four values and that every rule in `kb/rules` has a default.
