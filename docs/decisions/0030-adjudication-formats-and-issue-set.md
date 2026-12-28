# 0030 — Blind review: the formats, the issue set and the data guards

Date: 2026-12-28 · Status: Agent-decided (designer and project manager on #26, UX spec; tech lead on #26, Technical plan, "Card 1"; engineer, issue #63, the choices marked as the engineer's). Feature C, card 1 of 5.

**Decision.** The blind review of the live run ("Adjudication protocol" in `docs/poc-spec.md`) gets its own workspace package, `packages/adjudication/`, run as `npm run adjudicate -- build|merge`. It is Or's tool, not part of the `ally-ai` CLI. This card adds the five formats (`src/schema.ts`), the issue set (`src/collect.ts`), the image and path guards (`src/images.ts`, `src/paths.ts`) and the command table (`src/cli.ts`). The page, `build`, `merge` and the tie-break come in #64 to #67.

## Choices from the plan

- **Three choices on the page, four outcomes after the merge** (designer, agreed by the PM; replaces Agent-decided (pm) #2 on #26). A reviewer who can't see the source can't tell "valid extra" from "missed", so the page offers `real`, `not_real` and `out_of_scope`. The merge maps them to the protocol's outcomes with the key, which Or keeps. The merged format's outcome list also holds `vendor_not_real`, the tech lead's extra column for a vendor issue judged not real (#66 uses it).
- **The same fields for both sources** (designer, agreed by the PM). An issue is criterion, where, expected, observed, optional steps, and evidence as images plus text. Nothing only one side has reaches the page. The vendor format is strict, so a field such as a severity is refused, not dropped.
- **Fields are mapped once, in `collect.ts`** (tech lead). The agent's machine files (`tree_diff`, `computed_style`, `reading_stream` and `trace_step` JSON) and every ref, with its run id, stay off the page. No vendor issue could have them.
- **`matchedFindingId`** (tech lead). Or sets it by hand on a vendor issue the agent also reported. Matched to a confirmed or suspected finding: neither goes on the page, and the key lists the pair under `reportedByBoth`. Matched to an inconclusive result: one issue, from the vendor's text, with key source `both`. A match to a finding the report doesn't have is refused, and two vendor issues can't match one finding. There is no automatic matching.
- **Ids and order from a seed** (tech lead). The seed is 32 random bytes, kept only in the key. An issue id is `i-` plus six base-36 characters of HMAC-SHA256(seed, source and source id), the set id is `s-` plus eight characters of HMAC(seed, "set"), and the page order sorts by HMAC(seed, "order" and id). The same seed rebuilds the same ids and order, and nothing in an id names the source, the finding or the rule. A clash between two ids is refused, and the message says to build again with a new seed.

## The engineer's choices

- **One title, built the same way for both sources:** the criteria's titles, then the element (`role "name"`), or the page when there is no element. This matches the report's titles. A vendor issue has no title of its own, so a person's wording can't show in the heading.
- **Where, for an agent finding,** is its flow's scenario in words and the plan's target URL ("Initial state at https://…"). It is never a flow, step or run id. A vendor issue gives `where.page` and an optional `element: { role, name }`.
- **Criterion titles and levels come from the phase 1 table** (`getPhase1Criterion`) for both sources. A criterion outside phase 1 shows its number only.
- **Agent evidence is screenshots only.** Their captions say "With keyboard focus" or "Without keyboard focus" from the capture probe's file suffix. The file name itself never reaches the page. An agent screenshot that can't be read is left out with a warning for Or's console, while a vendor image that can't be read stops the build: Or typed that file and can fix it.
- **Everything is scrubbed with `scrubReportText`,** every string in the issues and in the key, ids included (scrubbing leaves our short ids unchanged). There are two exceptions: the image data and the seed. Both would be masked as tokens, and neither comes from the page.
- **Images are re-encoded at the container level, with no dependency.** For a PNG, only IHDR, PLTE, tRNS, IDAT and IEND are kept, each copied whole with its CRC, and anything after IEND is dropped. For a JPEG, only the frame headers, the tables (DQT, DHT, DAC), DRI, DNL and each scan with its data are kept. Every APP segment (JFIF, EXIF, XMP, ICC, Adobe) and COM is dropped, and any other marker is refused. The type is read from the bytes, never the name. The colour profile goes too, so a JPEG's colours can shift slightly. That is the safe side of the trade. Pixels are not blurred (milestone 6).
- **The repo guard follows links and ignores case on macOS and Windows.** It refuses the vendor file, each vendor image, the output folder, the key and the judgments files inside the repository this tool runs from, found by walking up to `.git` (a folder, or a worktree's file). `report.json` is not guarded: run folders are already gitignored, and the fixture reports used in tests live in the repo.
- **The CLI exits 0 on success, 1 when input or a result is refused, and 2 for a usage error.** A command listed in `USAGE` whose card hasn't landed says "isn't built yet."

## Known limits (v1)

Writing style, and evidence only one side has (steps, text, images), can still give the source away. The designer listed the first; the tech lead's risks list the second, and `build` (#64) warns when only one side has images. Or reads the vendor file before it goes out.
