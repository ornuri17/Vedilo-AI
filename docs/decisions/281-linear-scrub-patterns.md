# The scrub patterns take linear time and mask exactly what they masked before

Date: 2027-01-01 · Status: Agent-decided (engineer, issue #281). Part of #76. Nothing protected changes: no fixture, rule, spec, benchmark or test outside `packages/capture`.

**Decision.** In `packages/capture/src/scrub.ts`, the email, JWT and opaque-token patterns skip the start positions that can't match, so a scrub takes linear time. What they mask stays the same. `scrubText` still runs JWT, OPAQUE, email and CODE, in that order.

- **Email:** a run of local-part characters is tried once, at its start, through the lookbehind `(?<![A-Z0-9._%+-])`. Right after an address the old pattern is also tried once at that position (a sticky copy), because an address can end inside a run: in `a@b.co_x@y.io` the old pattern masks both addresses, and the lookbehind alone misses the second.
- **JWT:** tried only at the first `\beyJ` in a run of `[A-Za-z0-9_-]`, through the lazy lookbehind `(?<!\beyJ[A-Za-z0-9_-]*?)`. It stops at the nearest earlier `eyJ`, so each run is read about twice.
- **OPAQUE:** tried only at the first word character of a run, through `(?<=(?:^|[^A-Za-z0-9_-])-*)`. In `a-a-a-…` every character is a word boundary, and the digit lookahead used to rescan the run at each one.
- **CODE** and the `SECRET_KEY` test in `maskSecrets` stay as they are. CODE matches at most 8 digits. `SECRET_KEY` is anchored at both ends and only tests key names. Both took under 20 ms on every shape tried.

**Why.** A regex that fails at every position of a long run rescans the rest of the run each time. The email pattern took 1.8 s on 32 KB of `x` and 29 s on 128 KB. Every model request is scrubbed, so this made `frames.test.ts`'s 16 MiB test (32 KB of `x`, scrubbed twice) take 3.6 s, and it timed out at 5 s under load. Measured at 32 KB with the old patterns, OPAQUE on `a-` repeated took 1.9 s and JWT on `eyJ-` repeated took 0.45 s. A page with a long token or base64 run would stall a real run in the same way.

## Why the skips change nothing

For each of the three, whether a match starts at a position depends only on the run it is in: where the run ends and what follows it. Also, when the run's first candidate fails, every later one in the run fails too: it has fewer characters and the same ending. The old pattern takes the earliest start that matches, so trying only the first candidate gives the same match. The one exception is a position right after a match, which the old global search also tries. For email it can be inside a run, so it is tried explicitly. For JWT and OPAQUE, a match takes its run to the end (or only dashes are left), so nothing after it in the run can match.

## Choices

- **Not the card's single lookbehind for email.** It gave the card's six samples correctly, but it changed the output for an address right after another one with no separator (`a@b.co_x@y.io`, `a@b.co1x@y.io`, `a@b.com-x@y.io`). The card's scope is "without changing what it matches".
- **Proof by comparison, not only by argument.** `scrub-linear.test.ts` keeps the old patterns as the reference. It compares against them on the card's samples, on addresses that end inside a run, on the start of every long shape, and on 6,000 seeded random texts made of address, token and code pieces (over 200 of each kind of match). With scratch edits (not committed), the comparison fails when the email sticky retry is dropped or when OPAQUE uses a plain `(?<![A-Za-z0-9_-])`. The timing tests fail when any of the three goes back to the old pattern: JWT took 7 s on `eyJ-` repeated, OPAQUE 29 s on `a-` repeated, and the email run passed the 300 s cap it was given.
- **Time limit 250 ms per 128 KB shape.** Each takes under 10 ms here, and the old patterns took 7 to 29 s on the shapes they were slow on, so the limit leaves room for a slow CI machine and still fails at once on a quadratic pattern.
