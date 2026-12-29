# Decisions

One Markdown file per decision.

## Naming

- **`<issue>-<slug>.md`,** after the number of the issue you work on, with no zeros in front: `92-widget-probes.md`. Two decisions from one issue take the same number and different slugs.
- **`<slug>.md`** when there is no issue.
- **In code, docs and PRs,** write `decision #92`. Where an issue has more than one decision, or there is none, write the file's name without `.md`: `decision 92-widget-probes`.
- **The title** is `# <what was decided>`, with no number in it.

Don't take a next free number any more. An issue number belongs to one piece of work, so two open PRs can't take the same one.

## The numbered files

Files that start with a zero, like `0001-core-invariant.md`, were numbered in order. They keep their names, because code and docs refer to them, and `decision 0022` still means `0022-….md`. Numbers with zeros in front are always from that series, so `decision 0059` and `decision #59` are different things.

Two PRs could take the same next number, and it happened eight times by 0059 (0012, 0017, 0038, 0040, 0041, 0050, 0057 and 0058). For these, write the file's name: `decision 0057-ledger-states`.

A PR that was opened with a numbered file before this rule can merge with it, also when the number is taken. The file names still differ, so it's no reason to ask for changes.

## Format

```markdown
# <What was decided>

Date: YYYY-MM-DD · Status: Agent-decided | Or-decided (<who>, issue #<n>)

**Decision.** <what was decided>

**Why.** <the reason>
```

Or decided on this naming on 29 December 2026.
