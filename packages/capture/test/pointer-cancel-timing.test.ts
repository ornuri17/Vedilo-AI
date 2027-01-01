// readsAround, the pointer-cancel probe's match of a press's reads after the leave (the one after the
// release and the late one) with its control's reads (decision #262), on simulated timelines with no
// browser: a hover menu that closes D ms after the leave, reads of the tree that take from 0 to 700 ms
// each (the slow ones as under heavy load), a press whose own timer runs up to TIMER_SLACK_MS early or
// late against the control's, and a read that sees the page at any instant of its window.

import { describe, expect, it } from "vitest";
import type { A11ySnapshot } from "@vedilo/shared";
import { lateAlone, OFF_POLL_MS, POINTER_CANCEL_DEFAULTS, readsAround, settledAt, TIMER_SLACK_MS, type OffRead, type ReadWindow } from "../src/pointer-cancel.ts";

/** A stand-in tree that only says whether the menu was open. */
const tree = (open: boolean) => ({ open }) as unknown as A11ySnapshot;
const isOpen = (snapshot: A11ySnapshot) => (snapshot as unknown as { open: boolean }).open;

const WAIT_MS = 250;
const CLOSES = Array.from({ length: 141 }, (_, index) => index * 25); // 0 to 3500 ms, past the late reads
const READ_LENGTHS = [[5], [40, 10, 120], [350], [0, 350, 20, 200], [600], [700, 50, 500]];
const AT_FRACTIONS = [0, 0.5, 1];
const SKEWS = [-TIMER_SLACK_MS, 0, TIMER_SLACK_MS];
const LATE_READS: ReadWindow[] = [[2500, 2510], [2500, 2850], [2640, 2690], [3100, 3200]];
/** The press's read after the release: at least the probe's wait after the leave, as fast or slow as the control's. */
const RELEASED_READS: ReadWindow[] = [[250, 255], [250, 600], [400, 410], [900, 1600]];
/** The control's last tree with the pointer on the target, read before the leave: the menu is open. */
const ON = tree(true);

/**
 * The control's reads as the probe makes them: right after the leave, at each wait, then every
 * OFF_POLL_MS until one starts after the press's late read ended. Each read sees the page at
 * `fraction` of its window; the menu is open before `close`.
 */
function controlReads(close: number, lengths: number[], fraction: number, late: ReadWindow): OffRead[] {
  const reads: OffRead[] = [];
  let now = 3;
  for (let index = 0; ; index++) {
    const length = lengths[index % lengths.length]!;
    const window: ReadWindow = [now, now + length];
    reads.push({ tree: tree(now + length * fraction < close), window });
    if (now >= late[1] + TIMER_SLACK_MS) return reads;
    now = index < 3 ? Math.max((index + 1) * WAIT_MS, window[1]) : window[1] + OFF_POLL_MS;
  }
}

describe("readsAround", () => {
  it("always holds the state the hover alone showed at each of the press's reads, and tells a pinned menu apart when the hover closes early enough", () => {
    // The cases that go wrong, asserted once at the end: one expect per case would take seconds.
    const misses: string[] = [];
    let cases = 0;
    let pinnedChecked = 0;
    for (const close of CLOSES) {
      for (const lengths of READ_LENGTHS) {
        for (const fraction of AT_FRACTIONS) {
          for (const late of LATE_READS) {
            const reads = controlReads(close, lengths, fraction, late);
            const around = readsAround(reads, late, ON).map(isOpen);
            for (const read of [...RELEASED_READS, late]) {
              const seen = readsAround(reads, read, ON).map(isOpen);
              for (const skew of SKEWS) {
                for (const at of AT_FRACTIONS) {
                  // A hover menu, no press: the press read the menu as its own timer had it then.
                  const pressOpen = read[0] + (read[1] - read[0]) * at < close + skew;
                  cases += 1;
                  if (!seen.includes(pressOpen)) misses.push(`close ${close}, reads ${lengths}, at ${fraction}, press read ${read} at ${at}, skew ${skew}`);
                }
              }
            }
            // A pinned menu: open in the press whatever the time. Reported when no read around shows it open.
            const longest = Math.max(...lengths);
            if (close + TIMER_SLACK_MS + OFF_POLL_MS + 2 * longest <= late[0]) {
              pinnedChecked += 1;
              if (around.includes(true)) misses.push(`pinned, close ${close}, reads ${lengths}, at ${fraction}, late ${late}`);
            }
          }
        }
      }
    }
    expect(misses).toEqual([]);
    expect(cases).toBe(CLOSES.length * READ_LENGTHS.length * AT_FRACTIONS.length * LATE_READS.length * (RELEASED_READS.length + 1) * SKEWS.length * AT_FRACTIONS.length);
    expect(pinnedChecked).toBeGreaterThan(800);
    // So with the default late read, a menu pinned open is reported whenever its hover closes within 1.5 s, with reads of up to 350 ms.
    expect(1500 + TIMER_SLACK_MS + OFF_POLL_MS + 2 * 350).toBeLessThanOrEqual(POINTER_CANCEL_DEFAULTS.lateMs);
    expect(LATE_READS.every(([start]) => start >= POINTER_CANCEL_DEFAULTS.lateMs)).toBe(true);
  });

  it("never takes the hover's own late state for the press's, and always reports a menu the press pins open once the control saw the hover close, however long the reads take", () => {
    // lateAlone on the same grid, with the press made again when it says to (recheckAfter), read late
    // once the control had settled, as the probe does. Only the control's coverage limits it: a hover
    // that closes after its last read can't be told from a pin.
    const misses: string[] = [];
    let hoverCases = 0;
    let pinnedCases = 0;
    let rechecks = 0;
    for (const close of CLOSES) {
      for (const lengths of READ_LENGTHS) {
        for (const fraction of AT_FRACTIONS) {
          for (const late of LATE_READS) {
            const states = controlReads(close, lengths, fraction, late).map(({ tree: read, window }) => ({ tree: isOpen(read), window }));
            const again = (recheckAfter: number): ReadWindow => {
              const start = Math.max(POINTER_CANCEL_DEFAULTS.lateMs, recheckAfter + TIMER_SLACK_MS + OFF_POLL_MS);
              return [start, start + (late[1] - late[0])];
            };
            for (const skew of SKEWS) {
              for (const at of AT_FRACTIONS) {
                const openAt = (read: ReadWindow) => read[0] + (read[1] - read[0]) * at < close + skew;
                hoverCases += 1;
                const first = lateAlone(openAt(late), late, states, true);
                if (!first.alone) misses.push(`hover, close ${close}, reads ${lengths}, at ${fraction}, late ${late} at ${at}, skew ${skew}`);
                if (first.recheckAfter !== null) {
                  rechecks += 1;
                  const read = again(first.recheckAfter);
                  if (!lateAlone(openAt(read), read, states, true).alone) misses.push(`hover recheck, close ${close}, reads ${lengths}, at ${fraction}, late ${read} at ${at}, skew ${skew}`);
                }
              }
            }
            // A pinned menu is open in the press whatever the time.
            if (states.at(-1)!.tree) continue;
            pinnedCases += 1;
            const first = lateAlone(true, late, states, true);
            const reported = first.recheckAfter === null ? !first.alone : !lateAlone(true, again(first.recheckAfter), states, true).alone;
            if (!reported) misses.push(`pinned, close ${close}, reads ${lengths}, at ${fraction}, late ${late}`);
          }
        }
      }
    }
    expect(misses).toEqual([]);
    expect(hoverCases).toBe(CLOSES.length * READ_LENGTHS.length * AT_FRACTIONS.length * LATE_READS.length * SKEWS.length * AT_FRACTIONS.length);
    // Every close the control saw within 1.5 s, at every read length, is among the pinned cases; and some needed the press again.
    expect(pinnedCases).toBeGreaterThanOrEqual(CLOSES.filter((close) => close <= 1500).length * READ_LENGTHS.length * AT_FRACTIONS.length * LATE_READS.length);
    expect(rechecks).toBeGreaterThan(0);
  });

  it("settles at the end of the first read of the last run of states", () => {
    const at = (state: string, window: ReadWindow | null) => ({ tree: state, window });
    expect(settledAt([at("open", [0, 300]), at("closed", [350, 900]), at("closed", [950, 1000])], "open")).toBe(900);
    expect(settledAt([at("open", [0, 300]), at("open", [350, 900])], "open")).toBe(0);
    expect(settledAt([at("closed", [0, 300]), at("closed", [350, 900])], "open")).toBe(300);
    expect(settledAt([at("open", [0, 300]), at("closed", null)], "open")).toBeNull();
    expect(settledAt([], "open")).toBeNull();
    // Cleared when it is the state the control settled in; the press's when the control had settled before the read; else a recheck.
    const reads = [at("open", [0, 300]), at("open", [350, 900]), at("closed", [950, 2400]), at("closed", [2450, 2700])];
    expect(lateAlone("closed", [2500, 2550], reads, "open")).toEqual({ alone: true, recheckAfter: null });
    expect(lateAlone("open", [2600, 2650], reads, "open")).toEqual({ alone: false, recheckAfter: null });
    expect(lateAlone("open", [2450, 2500], reads, "open")).toEqual({ alone: true, recheckAfter: 2400 });
    expect(lateAlone("sent", [2450, 2500], reads, "open")).toEqual({ alone: false, recheckAfter: null });
    expect(lateAlone("open", null, reads, "open")).toEqual({ alone: false, recheckAfter: null });
  });

  it("takes the last read when the press's late read has no time, and goes on to the last when no read is after it", () => {
    const reads: OffRead[] = [
      { tree: tree(true), window: [0, 20] },
      { tree: tree(true), window: null },
      { tree: tree(false), window: [600, 620] },
    ];
    expect(readsAround(reads, null).map(isOpen)).toEqual([false]);
    expect(readsAround(reads, [1000, 1010]).map(isOpen)).toEqual([false]);
    expect(readsAround(reads, [400, 410]).map(isOpen)).toEqual([true, true, false]);
    expect(readsAround(reads, [1000, 2000]).length).toBe(1);
    expect(readsAround([], [0, 1])).toEqual([]);
    // No read ended before the press's: the reads start from the tree read with the pointer still on the target.
    expect(readsAround(reads, [10, 20], ON).map(isOpen)).toEqual([true, true, true, false]);
    expect(readsAround(reads, [400, 410], ON).map(isOpen)).toEqual([true, true, false]);
    expect(readsAround([], [0, 1], ON)).toEqual([ON]);
  });
});
