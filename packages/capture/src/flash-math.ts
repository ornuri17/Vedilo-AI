// The flash measure for 2.3.1 Three Flashes or Below Threshold (decision #102), from WCAG 2.2's
// definitions of "general flash and red flash thresholds". Pure: recorded frames, as the mean
// linear RGB of each cell of a grid laid over the view, go in, and counts come out. Nothing here
// knows about the browser, and nothing here decides a verdict: the check compares the counts with
// the rule's thresholds.
//
// - A general flash is a pair of opposing changes in relative luminance of 0.1 or more, where the
//   darker state is below 0.80.
// - A red flash is a pair of opposing transitions where one state is a saturated red,
//   R/(R+G+B) >= 0.8, and the two states are more than 0.2 apart in the CIE 1976 UCS (u', v')
//   chromaticity diagram (WCAG 2.2's note, from ISO 9241-391).
// - Area: the flashes that happen in one same second, as a share of a 341 by 256 CSS px field (the
//   10 degree visual field of WCAG's note, at 1024 by 768).
// - Together: the cells that flash in one second flash as one area only when the mean of the cells
//   that changed, weighted by area, flashes too, as IRIS counts, and only as far as their changes
//   add up. Moving content makes each cell rise and fall out of step with the next: that counts per
//   cell, but not together.

/** The 10 degree visual field, in CSS px. */
export const FLASH_FIELD = { width: 341, height: 256 } as const;
/** A general flash's change in relative luminance, at least. */
export const GENERAL_FLASH_CHANGE = 0.1;
/** The darker state of a general flash is below this relative luminance. */
export const GENERAL_FLASH_DARKER_BELOW = 0.8;
/** A state is a saturated red when R/(R+G+B), on linear values, is at least this. */
export const SATURATED_RED_RATIO = 0.8;
/** A red flash's two states are more than this apart in (u', v'). */
export const RED_FLASH_CHROMA_CHANGE = 0.2;
/** More flashes than this in any one second, over more than MAX_FLASH_AREA of a field, breach the threshold. */
export const MAX_FLASHES_PER_SECOND = 3;
/** The share of the field that flashes may cover. */
export const MAX_FLASH_AREA = 0.25;
/**
 * Frames at most this far apart, in seconds, see every state of a flash over three a second, which
 * changes eight times a second, every 125 ms on average (decision #222).
 */
export const SEEN_GAP_S = 0.125;
/**
 * A cell that flashes more often than this a second on average, over the time its frames came at
 * most SEEN_GAP_S apart, most likely flashes more than three times in some second, so a count of
 * three or fewer may come from frames drawn late or lost, and the recording can't tell (decision
 * #222). Halfway between three and four, so a steady three a second, timed off by up to a few
 * frames, stays under.
 */
export const STEADY_UNCLEAR_PER_SECOND = 3.5;
/**
 * A cell's cycles (a change to the next one the same way) that are the page's own rhythm are at most
 * this many times the middle one, and at least that one divided by it (decision #249): a pair of
 * states lost while the page's thread stood still makes a cycle of twice the page's or more, and
 * frames stamped late and then on time squeeze one by less than this.
 */
export const CYCLE_SPREAD = 1.5;
/**
 * Below this relative luminance a state's chromaticity is taken as neutral (D65): a cell that is
 * all but black has no colour a viewer can see, and its (u', v') is dominated by rounding.
 */
export const CHROMA_FLOOR = 0.001;
/** Cells along each side of the field: a cell is 341/16 by 16 CSS px. */
export const CELLS_PER_FIELD = 16;

const D65 = { u: 0.1978, v: 0.4683 };
const EPSILON = 1e-9;

/** A grid of cells over the view, in CSS px, row by row. Edge cells may be cut by the view's edge. */
export interface FlashGrid {
  width: number;
  height: number;
  cellWidth: number;
  cellHeight: number;
  columns: number;
  rows: number;
}

export function flashGrid(width: number, height: number, cellsPerField = CELLS_PER_FIELD): FlashGrid {
  const cellWidth = FLASH_FIELD.width / cellsPerField;
  const cellHeight = FLASH_FIELD.height / cellsPerField;
  return { width, height, cellWidth, cellHeight, columns: Math.max(1, Math.ceil(width / cellWidth - EPSILON)), rows: Math.max(1, Math.ceil(height / cellHeight - EPSILON)) };
}

/** One recorded frame: its time in seconds, and each cell's mean linear R, G and B (0 to 1), three numbers per cell. */
export interface FlashFrame {
  time: number;
  cells: ArrayLike<number>;
}

/** The flashes of one kind over a recording. */
export interface FlashCount {
  /** The most flashes any one cell had in any one second. */
  worstPerSecond: number;
  /** The largest share (0 to 1) of any field that cells with more than three flashes in one same second covered. */
  area: number;
  /**
   * The largest share like `area` where those cells also flashed together: in that field placement
   * the mean of the cells that changed (weighted by area) had more than three flashes in the same
   * second, `perSecond` of them, and the share is scaled by how much of the cells' change added up
   * (see togetherFrom). Both are 0 when no field over a quarter did. Moving content makes each cell
   * rise and fall out of step with the next, so it can give `area` without this.
   */
  together: { perSecond: number; area: number };
  /** Where the second that gave `together.area` (else `area`, else `worstPerSecond`) starts, in seconds from the first frame. Null with no flash. */
  peakAt: number | null;
  /** The indexes of the two frames either side of the first change of that second's flashes, for a picture of both states. */
  peakFrames: number[];
  /**
   * The largest share (0 to 1) of any field covered by cells whose flashes the frames can't count:
   * cells that changed while frames came too far apart to see each state (over half their time in
   * gaps over SEEN_GAP_S), or that changed at over STEADY_UNCLEAR_PER_SECOND flashes a second
   * as their frames read it (see steadiness). Over MAX_FLASH_AREA, a count under the threshold may
   * be below the page's (decisions #222 and #249).
   */
  unclearArea: number;
  /**
   * The largest share (0 to 1) of any field covered by cells with at least two changes, enough for a
   * flash, but whose frames give no rate (see steadiness): too few changes, too few seen, or frames that never repeat a
   * state of a cell with more than two.
   */
  unratedArea: number;
}

export interface FlashMeasure {
  general: FlashCount;
  red: FlashCount;
  /** The share (0 to 1) of the recording's time in gaps that see each state of a flash over three a second (see seenGap). */
  seen: number;
}

/** sRGB in 0 to 1 to linear, as WCAG 2.2's relative luminance defines it. */
export function linearize(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** True when R/(R+G+B), on linear values, is at least 0.8. */
export function isSaturatedRed(r: number, g: number, b: number): boolean {
  const sum = r + g + b;
  return relativeLuminance(r, g, b) >= CHROMA_FLOOR && sum > 0 && r / sum >= SATURATED_RED_RATIO;
}

/** CIE 1976 UCS (u', v') of linear sRGB; neutral (D65) under CHROMA_FLOOR. */
export function chromaticity(r: number, g: number, b: number): { u: number; v: number } {
  if (relativeLuminance(r, g, b) < CHROMA_FLOOR) return D65;
  const x = 0.4124 * r + 0.3576 * g + 0.1805 * b;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
  const d = x + 15 * y + 3 * z;
  return { u: (4 * x) / d, v: (9 * y) / d };
}

/** One change of a cell: from the frame `from` to the frame `to`, rising or falling. */
interface Transition {
  /**
   * When the change started, at the earliest: the last frame still showing the state at `from`
   * when frames repeat (see timed), else the frame after `from`, the first that differs.
   */
  start: number;
  /** When it ended: the frame `to`. */
  end: number;
  up: boolean;
  from: number;
  to: number;
  /** How far the frames' times may be off, in seconds, from the previous change's end to this one's (see timed). */
  slack: number;
}

/**
 * Sets each transition's start and slack from how the frames came (decision 173-flash-rule).
 * `repeats(i)` is true when frame i shows the same as frame i - 1.
 *
 * The screencast sends a frame on each change and, while anything on the page animates, on every
 * frame the browser draws, even when this series shows the same again. Where the series repeats a
 * state anywhere, frames were coming without changes, so a gap between two of them is the browser
 * falling behind: the change came after the last frame before it, which is its start, and a
 * frame's time may be off by up to the gap before it. Under load the browser drew a state late and
 * the next on time, so a 3 a second flash measured four in 0.95 s. The largest gap since the
 * previous change is the slack. A second's flashes must fit with twice it added, as the frame
 * that opens the second and the one that closes it may each be off, in opposite directions (on CI a
 * single slack still let a 3 a second flash count four), so lost or late frames can only lower a
 * count, never raise it. Where no state repeats, frames came only on
 * changes, so a frame's time is the change's, and gaps say nothing: no slack.
 */
function timed(transitions: Transition[], times: number[], repeats: (index: number) => boolean): Transition[] {
  let flowing = false;
  for (let index = 1; !flowing && index < times.length; index += 1) flowing = repeats(index);
  if (!flowing) return transitions;
  let previousEnd = 0;
  for (const transition of transitions) {
    let last = transition.from;
    while (last + 1 < transition.to && repeats(last + 1)) last += 1;
    transition.start = times[last]!;
    let slack = 0;
    for (let index = previousEnd + 1; index <= transition.to; index += 1) slack = Math.max(slack, times[index]! - times[index - 1]!);
    transition.slack = slack;
    previousEnd = transition.to;
  }
  return transitions;
}

/**
 * The changes of one cell's relative luminance of at least 0.1 whose darker state is below 0.8.
 * A change runs from one extreme to the next (a zigzag with a 0.1 step), so a ramp across many
 * frames counts once, and wobbles under 0.1 don't split it.
 */
function generalTransitions(luminance: ArrayLike<number>, times: number[]): Transition[] {
  const out: Transition[] = [];
  const n = luminance.length;
  if (n < 2) return out;
  const emit = (from: number, to: number) => {
    const darker = Math.min(luminance[from]!, luminance[to]!);
    if (darker < GENERAL_FLASH_DARKER_BELOW) out.push({ start: times[from + 1]!, end: times[to]!, up: luminance[to]! > luminance[from]!, from, to, slack: 0 });
  };
  let dir = 0;
  let pivot = 0;
  let extreme = 0;
  let low = 0;
  let high = 0;
  for (let i = 1; i < n; i += 1) {
    const value = luminance[i]!;
    if (dir === 0) {
      if (value - luminance[low]! >= GENERAL_FLASH_CHANGE - EPSILON) [dir, pivot, extreme] = [1, low, i];
      else if (luminance[high]! - value >= GENERAL_FLASH_CHANGE - EPSILON) [dir, pivot, extreme] = [-1, high, i];
      else {
        if (value < luminance[low]!) low = i;
        if (value > luminance[high]!) high = i;
      }
      continue;
    }
    if (dir === 1 ? value > luminance[extreme]! : value < luminance[extreme]!) {
      extreme = i;
    } else if (Math.abs(luminance[extreme]! - value) >= GENERAL_FLASH_CHANGE - EPSILON) {
      emit(pivot, extreme);
      [pivot, extreme, dir] = [extreme, i, -dir];
    }
  }
  // The last change happened, even with no change back after it.
  if (dir !== 0) emit(pivot, extreme);
  return timed(out, times, (index) => luminance[index] === luminance[index - 1]);
}

/**
 * The transitions of one cell to and from a saturated red, more than 0.2 apart in (u', v'). Each is
 * measured against the states of the last second since the cell's previous transition, so a change
 * spread over a few frames counts once; transitions alternate, to red and from red.
 */
function redTransitions(rgb: [number, number, number][], times: number[]): Transition[] {
  const out: Transition[] = [];
  const n = rgb.length;
  if (n < 2) return out;
  const red = rgb.map(([r, g, b]) => isSaturatedRed(r, g, b));
  const uv = rgb.map(([r, g, b]) => chromaticity(r, g, b));
  const distance = (a: number, b: number) => Math.hypot(uv[a]!.u - uv[b]!.u, uv[a]!.v - uv[b]!.v);
  let inRed = red[0]!;
  let history: number[] = [0];
  for (let i = 1; i < n; i += 1) {
    history = history.filter((index) => times[i]! - times[index]! <= 1 + EPSILON);
    if (red[i] !== inRed) {
      // Entering red is measured from the non-red states, leaving it from the red ones.
      let farthest = -1;
      let best = RED_FLASH_CHROMA_CHANGE + EPSILON;
      for (const index of history) {
        if (red[index] === inRed && distance(index, i) > best) [farthest, best] = [index, distance(index, i)];
      }
      if (farthest >= 0) {
        out.push({ start: times[farthest + 1]!, end: times[i]!, up: !inRed, from: farthest, to: i, slack: 0 });
        inRed = !inRed;
        history = [i];
        continue;
      }
    }
    history.push(i);
  }
  return timed(out, times, (index) => rgb[index]!.every((value, channel) => value === rgb[index - 1]![channel]));
}

/**
 * The most flashes in [start, start + 1 s): opposing transitions paired in order, each pair wholly
 * inside even with twice the largest slack of the transitions so far added. `paired` holds both
 * transitions of each.
 */
function flashesFrom(transitions: Transition[], start: number): { count: number; first?: Transition; paired: Transition[] } {
  // The first transition that starts in the window, by bisection: transitions are in time order.
  let [index, high] = [0, transitions.length];
  while (index < high) {
    const middle = (index + high) >> 1;
    if (transitions[middle]!.start < start - EPSILON) index = middle + 1;
    else high = middle;
  }
  const paired: Transition[] = [];
  let slack = 0;
  for (; index + 1 < transitions.length; ) {
    const a = transitions[index]!;
    const b = transitions[index + 1]!;
    slack = Math.max(slack, a.slack, b.slack);
    if (b.end + 2 * slack - start >= 1 - EPSILON) break;
    if (a.up !== b.up) {
      paired.push(a, b);
      index += 2;
    } else {
      index += 1;
    }
  }
  return { count: paired.length / 2, first: paired[0], paired };
}

/**
 * True when the frames around frame `index` came close enough to see each state of a flash over
 * three a second: the gap before it and the gap before that are at most SEEN_GAP_S. The frame after
 * a stall is often stamped early, so the short gap after a long one is left out too.
 */
function seenGap(times: number[], index: number): boolean {
  const gap = (at: number) => (at >= 1 ? times[at]! - times[at - 1]! : 0);
  return gap(index) <= SEEN_GAP_S + EPSILON && gap(index - 1) <= SEEN_GAP_S + EPSILON;
}

/** Per frame, the time from the first frame to it spent in seen gaps (see seenGap), as a running sum. */
function seenTimes(times: number[]): Float64Array {
  const seen = new Float64Array(times.length);
  for (let index = 1; index < times.length; index += 1) seen[index] = seen[index - 1]! + (seenGap(times, index) ? times[index]! - times[index - 1]! : 0);
  return seen;
}

/**
 * Whether the frames can count a cell's flashes (decisions #222 and #249). Under load the screencast
 * sends frames late or not at all, and a second's count allows for the gaps (see timed), so a cell
 * that flashes four times a second can count three. Its rate over the recording isn't thrown off
 * that way, and it is read two ways, from the frames that came close enough to see each state (see
 * seenGap):
 *
 * - its changes in seen gaps, over the time of those gaps;
 * - its cycles, each from a change to the next one the same way, over the cycles whose frames were
 *   all seen: the mean of those within CYCLE_SPREAD of the middle one. The page's own thread can
 *   stop while the browser keeps sending frames (#249): the frames then show a state held, though
 *   each came soon after the last, and when the thread goes on, the page's animations and timers
 *   have moved on, so the states in between are lost. That lowers the first reading, but only
 *   stretches the cycles it falls in, which the second leaves out. It takes a mean, not the middle
 *   cycle alone, as frames far apart round each cycle to whole gaps.
 *
 * A cell can't be counted when either reading is over STEADY_UNCLEAR_PER_SECOND flashes a second,
 * or when it was seen for under half the time from its first change to its last. It has a rate
 * (`rated`) only with as many changes as one second over the threshold has, and enough of them
 * seen for one of the readings: fewer say nothing about a rate. Where frames came only on changes
 * (the series never repeats a state, so no transition has slack), a gap is the time between two
 * changes, not a lost frame, so all of the time is seen. But a series that never repeats shows
 * that only when it switches between two pictures (`twoStates`), as a step flash or a box that
 * moves between two places does: each frame is then a change. A cell that fades smoothly differs
 * at every frame however far apart they come, so its lack of repeats says nothing about lost
 * frames, and gives it no rate.
 */
function steadiness(transitions: Transition[], times: number[], seen: Float64Array, twoStates: boolean): { perSecond: number; sparse: boolean; rated: boolean } {
  const enough = 2 * (MAX_FLASHES_PER_SECOND + 1);
  const first = transitions[0]?.to ?? 0;
  const last = transitions[transitions.length - 1]?.to ?? 0;
  const span = times[last]! - times[first]!;
  if (transitions.length < enough || span <= 0) return { perSecond: 0, sparse: false, rated: false };
  if (transitions[0]!.slack === 0) return { perSecond: (transitions.length - 1) / span / 2, sparse: false, rated: twoStates };
  let changes = 0;
  for (let index = 1; index < transitions.length; index += 1) if (seenGap(times, transitions[index]!.to)) changes += 1;
  const time = seen[last]! - seen[first]!;
  const counted = changes >= enough && time > 0 ? changes / time / 2 : 0;
  // A cycle's frames were all seen when the seen time over it is all of its time.
  const cycles: number[] = [];
  for (let index = 2; index < transitions.length; index += 1) {
    const [from, to] = [transitions[index - 2]!.to, transitions[index]!.to];
    const length = times[to]! - times[from]!;
    if (length > 0 && seen[to]! - seen[from]! >= length - EPSILON) cycles.push(length);
  }
  cycles.sort((a, b) => a - b);
  const middle = cycles[cycles.length >> 1] ?? 0;
  const rhythm = cycles.filter((length) => length <= middle * CYCLE_SPREAD && length >= middle / CYCLE_SPREAD);
  // A cycle is one flash: as many as one second over the threshold has.
  const cycled = rhythm.length > MAX_FLASHES_PER_SECOND ? rhythm.length / rhythm.reduce((sum, length) => sum + length, 0) : 0;
  return { perSecond: Math.max(counted, cycled), sparse: time < span / 2, rated: counted > 0 || cycled > 0 };
}

/** A summed-area table over the grid: entry (row, column) sums the cells above and left of it. */
function summedArea(grid: FlashGrid, value: (cell: number) => number, sums: Float64Array = new Float64Array((grid.columns + 1) * (grid.rows + 1))): Float64Array {
  const { columns, rows } = grid;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      sums[(row + 1) * (columns + 1) + column + 1] = value(row * columns + column) + sums[row * (columns + 1) + column + 1]! + sums[(row + 1) * (columns + 1) + column]! - sums[row * (columns + 1) + column]!;
    }
  }
  return sums;
}

/**
 * Where a field is placed on the grid, in steps of one cell, as the indexes of its four corners in
 * a summed-area table of the grid.
 */
interface Placement {
  topLeft: number;
  topRight: number;
  bottomLeft: number;
  bottomRight: number;
}

/** What a summed-area table (at `offset` in `sums`) holds over one field placement. */
function overField(sums: Float64Array, placement: Placement, offset = 0): number {
  return sums[offset + placement.bottomRight]! - sums[offset + placement.topRight]! - sums[offset + placement.bottomLeft]! + sums[offset + placement.topLeft]!;
}

/** Every field placement on the view, in steps of one cell. */
function fieldPlacements(grid: FlashGrid): Placement[] {
  // A field's size in cells, at most the grid's.
  const fieldColumns = Math.min(grid.columns, Math.round(FLASH_FIELD.width / grid.cellWidth));
  const fieldRows = Math.min(grid.rows, Math.round(FLASH_FIELD.height / grid.cellHeight));
  const width = grid.columns + 1;
  const out: Placement[] = [];
  for (let row = 0; row + fieldRows <= grid.rows; row += 1) {
    for (let column = 0; column + fieldColumns <= grid.columns; column += 1) {
      const [top, bottom] = [row * width, (row + fieldRows) * width];
      out.push({ topLeft: top + column, topRight: top + column + fieldColumns, bottomLeft: bottom + column, bottomRight: bottom + column + fieldColumns });
    }
  }
  return out;
}

/** The share (0 to 1) of the field the marked cells cover, per placement. */
function fieldShares(placements: Placement[], markedArea: Float64Array): Float64Array {
  const fieldArea = FLASH_FIELD.width * FLASH_FIELD.height;
  return Float64Array.from(placements, (placement) => Math.min(1, overField(markedArea, placement) / fieldArea));
}

/**
 * One kind of flash: what it follows in each cell, `channels` numbers per cell and frame (relative
 * luminance for general flashes, linear R, G and B for red ones), and how it finds the transitions
 * of a series of those.
 */
interface FlashKind {
  channels: number;
  signal: Float64Array[];
  /** The transitions of a series, `channels` numbers per frame. */
  transitions(series: Float64Array, times: number[]): Transition[];
}

/** The first index whose time is at least `time`, by bisection over times in order. */
function firstAtOrAfter(times: number[], time: number): number {
  let [low, high] = [0, times.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle]! < time - EPSILON) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Summed-area tables over the cells that changed: their area, each frame's signal per channel, and
 * the size of their own change between two frames, all weighted by area. Windows that follow each
 * other share most of their frames and, mostly, the cells that changed, so the tables are kept
 * while those cells stay the same, and a frame's are let go once the windows have passed it.
 */
interface ChangedTables {
  /** Uses these cells from now on; tables of other cells are let go. */
  use(changed: Uint8Array): void;
  /** Lets go of the tables of the frames before this one. */
  forget(before: number): void;
  area(): Float64Array;
  /** True when a changed cell is a saturated red in one of the frames from `from` to before `to`. */
  anyRed(from: number, to: number): boolean;
  /** Frame `index`'s tables, one per channel, `channels * size` long. */
  frame(index: number): Float64Array;
  /** |Δ| between frames `a` and `b` (Euclidean over the channels), per cell. */
  ownChange(a: number, b: number): Float64Array;
}

function changedTables(grid: FlashGrid, kind: FlashKind, cellAreas: Float64Array): ChangedTables {
  const { channels } = kind;
  const size = (grid.columns + 1) * (grid.rows + 1);
  const frameCount = kind.signal.length;
  let changed: Uint8Array = new Uint8Array(0);
  let area: Float64Array = new Float64Array(size);
  const frames = new Map<number, Float64Array>();
  const own = new Map<number, Float64Array>();
  return {
    use(next) {
      let same = next.length === changed.length;
      for (let cell = 0; same && cell < next.length; cell += 1) same = next[cell] === changed[cell];
      if (same) return;
      changed = next;
      frames.clear();
      own.clear();
      area = summedArea(grid, (cell) => (changed[cell] ? cellAreas[cell]! : 0));
    },
    forget(before) {
      for (const index of frames.keys()) if (index < before) frames.delete(index);
      for (const key of own.keys()) if (Math.floor(key / frameCount) < before) own.delete(key);
    },
    area: () => area,
    anyRed(from, to) {
      for (let index = from; index < to; index += 1) {
        const signal = kind.signal[index]!;
        for (let cell = 0; cell < changed.length; cell += 1) if (changed[cell] && isSaturatedRed(signal[cell * 3]!, signal[cell * 3 + 1]!, signal[cell * 3 + 2]!)) return true;
      }
      return false;
    },
    frame(index) {
      let tables = frames.get(index);
      if (!tables) {
        tables = new Float64Array(channels * size);
        const signal = kind.signal[index]!;
        for (let channel = 0; channel < channels; channel += 1) {
          summedArea(grid, (cell) => (changed[cell] ? cellAreas[cell]! * signal[cell * channels + channel]! : 0), tables.subarray(channel * size, (channel + 1) * size));
        }
        frames.set(index, tables);
      }
      return tables;
    },
    ownChange(a, b) {
      const key = a * frameCount + b;
      let table = own.get(key);
      if (!table) {
        const [one, two] = [kind.signal[a]!, kind.signal[b]!];
        table = summedArea(grid, (cell) => {
          if (!changed[cell]) return 0;
          let squared = 0;
          for (let channel = 0; channel < channels; channel += 1) squared += (two[cell * channels + channel]! - one[cell * channels + channel]!) ** 2;
          return cellAreas[cell]! * Math.sqrt(squared);
        });
        own.set(key, table);
      }
      return table;
    },
  };
}

/** True when a series of a kind's mean (`channels` numbers per frame) can hold a transition at all: it spans 0.1 (general), or one of its states is a saturated red. */
function canFlash(series: Float64Array, channels: number): boolean {
  if (channels === 3) {
    for (let index = 0; index < series.length; index += 3) if (isSaturatedRed(series[index]!, series[index + 1]!, series[index + 2]!)) return true;
    return false;
  }
  let [low, high] = [Infinity, -Infinity];
  for (const value of series) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return high - low >= GENERAL_FLASH_CHANGE - EPSILON;
}

/**
 * Whether the marked cells flash together in [start, start + 1 s), in each field placement they
 * cover more than a quarter of. The mean of the cells that changed in that second (weighted by
 * area: mean luminance for general flashes, mean colour for red ones) is counted as one cell's
 * would be, which is how IRIS counts, on the pixels that changed. A flash moves the mean by the
 * cells' own step. Motion (scrolling text, a pan, a marquee) moves each cell out of step with its
 * neighbours, so the mean hardly moves. Every cell that changed is in the mean, not only the marked
 * ones: the cells whose flashes happen to fit one second are the ones nearly in step, and their mean
 * alone would flash.
 *
 * The mean can still flash when a small area flashes among a large one that moves, so the area is
 * scaled by how much of the cells' change adds up: for each change of the mean that is counted, its
 * size against the cells' own changes over the same frames, |Σ w·Δ| / Σ w·|Δ|. That is 1 when every
 * cell changes the same way, and about the flashing part's share of the changed area otherwise.
 * The changed cells' share times the least of these over the second's changes, and at most the
 * marked cells' share, is the area that flashed together. Gives the placement with the largest such
 * area, the mean's count there, and its first transition in the recording's frame indexes.
 */
function togetherFrom(kind: FlashKind, times: number[], tables: ChangedTables, placements: Placement[], shares: Float64Array, start: number): { count: number; share: number; first?: Transition } {
  // The frames a transition starting in the window can use: from the one before it to its end.
  const from = Math.max(0, firstAtOrAfter(times, start) - 1);
  const windowTimes = times.slice(from, firstAtOrAfter(times, start + 1));
  tables.forget(from);
  const { channels } = kind;
  const size = tables.area().length;
  // A mean is a saturated red only where one of its cells is (R/(R+G+B) of a sum is at most the
  // largest of its parts'), so a window with no changed red cell has no red flash together.
  if (channels === 3 && !tables.anyRed(from, from + windowTimes.length)) return { count: 0, share: 0 };
  const frameTables = windowTimes.map((_, frame) => tables.frame(from + frame));
  const fieldArea = FLASH_FIELD.width * FLASH_FIELD.height;
  // A placement's mean, `channels` numbers per frame, filled anew for each placement.
  const series = new Float64Array(frameTables.length * channels);
  let best: { count: number; share: number; first?: Transition } = { count: 0, share: 0 };
  for (let index = 0; index < placements.length; index += 1) {
    const placement = placements[index]!;
    const share = shares[index]!;
    if (share <= MAX_FLASH_AREA || share <= best.share) continue;
    const area = overField(tables.area(), placement);
    if (area <= 0) continue;
    for (let frame = 0; frame < frameTables.length; frame += 1) {
      const table = frameTables[frame]!;
      for (let channel = 0; channel < channels; channel += 1) series[frame * channels + channel] = overField(table, placement, channel * size) / area;
    }
    if (!canFlash(series, channels)) continue;
    const flashes = flashesFrom(kind.transitions(series, windowTimes), start);
    if (flashes.count <= MAX_FLASHES_PER_SECOND || !flashes.first) continue;
    let coherence = 1;
    for (const { from: a, to: b } of flashes.paired) {
      const own = overField(tables.ownChange(from + a, from + b), placement);
      const sum = area * Math.hypot(...Array.from({ length: channels }, (_, channel) => series[b * channels + channel]! - series[a * channels + channel]!));
      coherence = Math.min(coherence, own > 0 ? sum / own : 0);
    }
    const together = Math.min(share, (area / fieldArea) * coherence);
    if (together > best.share) best = { count: flashes.count, share: together, first: { ...flashes.first, from: flashes.first.from + from, to: flashes.first.to + from } };
  }
  return best;
}

/** True when one of a cell's transitions (in time order) overlaps [start, start + 1 s). */
function changesIn(transitions: Transition[], start: number): boolean {
  // The first transition that ends at the window's start or later, by bisection: ends are in order.
  let [low, high] = [0, transitions.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (transitions[middle]!.end < start - EPSILON) low = middle + 1;
    else high = middle;
  }
  return low < transitions.length && transitions[low]!.start < start + 1 - EPSILON;
}

function countKind(grid: FlashGrid, frames: FlashFrame[], kind: FlashKind, transitionsByCell: Transition[][], seen: Float64Array, twoStates: Uint8Array): FlashCount {
  const t0 = frames[0]?.time ?? 0;
  const times = frames.map((frame) => frame.time);
  const cellCount = grid.columns * grid.rows;
  const cellAreas = new Float64Array(cellCount);
  for (let cell = 0; cell < cellCount; cell += 1) {
    const column = cell % grid.columns;
    const row = Math.floor(cell / grid.columns);
    cellAreas[cell] = Math.max(0, Math.min(grid.cellWidth, grid.width - column * grid.cellWidth)) * Math.max(0, Math.min(grid.cellHeight, grid.height - row * grid.cellHeight));
  }
  // Only a cell with at least two flashes' worth of transitions can flash at all; the count over a
  // window changes only where a transition starts, so those are the windows to try.
  const active = transitionsByCell.map((transitions, cell) => ({ cell, transitions })).filter(({ transitions }) => transitions.length >= 2);
  const starts = [...new Set(active.flatMap(({ transitions }) => transitions.map((transition) => transition.start)))].sort((a, b) => a - b);
  type Peak = { start: number; first: Transition };
  let worst = 0;
  let worstAt: Peak | undefined;
  let area = 0;
  let areaAt: Peak | undefined;
  const together = { perSecond: 0, area: 0 };
  let togetherAt: Peak | undefined;
  const tables = changedTables(grid, kind, cellAreas);
  const placements = fieldPlacements(grid);
  for (const start of starts) {
    // The cells with more than three flashes in this second.
    const marked = new Uint8Array(cellCount);
    let over = false;
    let bestHere: { count: number; first?: Transition } = { count: 0 };
    for (const { cell, transitions } of active) {
      const flashes = flashesFrom(transitions, start);
      if (flashes.count > bestHere.count) bestHere = flashes;
      if (flashes.count > MAX_FLASHES_PER_SECOND) [marked[cell], over] = [1, true];
    }
    if (bestHere.count > worst && bestHere.first) [worst, worstAt] = [bestHere.count, { start, first: bestHere.first }];
    if (!over) continue;
    const markedArea = summedArea(grid, (cell) => (marked[cell] ? cellAreas[cell]! : 0));
    const shares = fieldShares(placements, markedArea);
    const share = shares.reduce((most, value) => Math.max(most, value), 0);
    if (share > area && bestHere.first) [area, areaAt] = [share, { start, first: bestHere.first }];
    // Only a second whose cells cover more of a field than any together so far can give more.
    if (share <= Math.max(MAX_FLASH_AREA, together.area)) continue;
    // The cells that changed in this second: a transition of theirs overlaps it.
    const changed = new Uint8Array(cellCount);
    for (let cell = 0; cell < cellCount; cell += 1) if (changesIn(transitionsByCell[cell]!, start)) changed[cell] = 1;
    tables.use(changed);
    const here = togetherFrom(kind, times, tables, placements, shares, start);
    if (here.share > together.area && here.first) [together.perSecond, together.area, togetherAt] = [here.count, here.share, { start, first: here.first }];
  }
  // The most of a field covered by the cells that changed, and by those the frames can't count.
  const mostOfField = (cells: number[]) => {
    const marked = new Uint8Array(cellCount);
    for (const cell of cells) marked[cell] = 1;
    return fieldShares(placements, summedArea(grid, (cell) => (marked[cell] ? cellAreas[cell]! : 0))).reduce((most, value) => Math.max(most, value), 0);
  };
  const steady = active.map(({ cell, transitions }) => ({ cell, ...steadiness(transitions, times, seen, twoStates[cell] === 1) }));
  const unratedArea = mostOfField(steady.filter(({ rated }) => !rated).map(({ cell }) => cell));
  const unclearArea = mostOfField(steady.filter(({ perSecond, sparse }) => sparse || perSecond > STEADY_UNCLEAR_PER_SECOND).map(({ cell }) => cell));
  const peak = togetherAt ?? areaAt ?? worstAt;
  return { worstPerSecond: worst, area, together, peakAt: peak ? peak.start - t0 : null, peakFrames: peak ? [peak.first.from, peak.first.to] : [], unclearArea, unratedArea };
}

/**
 * True when the frames can't tell whether the recording stays under the threshold (decisions
 * 222-flash-count-under-load and #249): no kind is over it (together or apart), but cells over more
 * than a quarter of a field changed in a way the frames can't count (`unclearArea`), or, with a
 * page found `slow` to answer, changed in a way whose frames give no rate (`unratedArea`) while
 * frames came too far apart for over half the recording. A cell whose frames give a rate is judged
 * by it, slow or not: frames that came only on the changes of a cell switching between two
 * pictures, 400 ms apart on a slow machine, are its changes (#249). A fade seen through frames that
 * far apart is not. A count over the threshold stands as it is: a late or lost
 * frame can only lower it.
 */
export function cannotTell(measure: FlashMeasure, slow: boolean): boolean {
  const over = (perSecond: number, area: number) => perSecond > MAX_FLASHES_PER_SECOND && area > MAX_FLASH_AREA;
  const kinds = [measure.general, measure.red];
  if (kinds.some((count) => over(count.together.perSecond, count.together.area) || over(count.worstPerSecond, count.area))) return false;
  return kinds.some((count) => count.unclearArea > MAX_FLASH_AREA || (slow && measure.seen < 0.5 && count.unratedArea > MAX_FLASH_AREA));
}

/** Whether a cell's frames show it in at most two exact colours: compared as numbers, as this runs for every changing cell. */
function atMostTwoColours(rgb: [number, number, number][]): boolean {
  const same = (a: [number, number, number], b: [number, number, number]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  const first = rgb[0];
  let other: [number, number, number] | undefined;
  for (const colour of rgb) {
    if (!first || same(colour, first)) continue;
    if (!other) other = colour;
    else if (!same(colour, other)) return false;
  }
  return true;
}

/** Counts the general and red flashes of a recording, frames in time order. */
export function measureFlashes(grid: FlashGrid, frames: FlashFrame[]): FlashMeasure {
  const cellCount = grid.columns * grid.rows;
  for (const frame of frames) if (frame.cells.length !== cellCount * 3) throw new Error(`a frame has ${frame.cells.length / 3} cells, the grid ${cellCount}`);
  const times = frames.map((frame) => frame.time);
  const luminance = frames.map((frame) => Float64Array.from({ length: cellCount }, (_, cell) => relativeLuminance(frame.cells[cell * 3]!, frame.cells[cell * 3 + 1]!, frame.cells[cell * 3 + 2]!)));
  const general: FlashKind = { channels: 1, signal: luminance, transitions: generalTransitions };
  const red: FlashKind = { channels: 3, signal: frames.map((frame) => Float64Array.from(frame.cells)), transitions: (series, at) => redTransitions(Array.from({ length: series.length / 3 }, (_, frame) => [series[frame * 3]!, series[frame * 3 + 1]!, series[frame * 3 + 2]!]), at) };
  const generalByCell: Transition[][] = [];
  const redByCell: Transition[][] = [];
  // 1 for a cell whose frames show it in at most two exact colours (see steadiness): the frames are
  // lossless, and the same picture decodes to the same cells.
  const twoStates = new Uint8Array(cellCount);
  for (let cell = 0; cell < cellCount; cell += 1) {
    // A cell that never changes has no transition.
    const still = frames.every((frame) => [0, 1, 2].every((channel) => Math.abs(frame.cells[cell * 3 + channel]! - frames[0]!.cells[cell * 3 + channel]!) < 1e-6));
    if (still) {
      generalByCell.push([]);
      redByCell.push([]);
      continue;
    }
    const rgb = frames.map((frame) => [frame.cells[cell * 3]!, frame.cells[cell * 3 + 1]!, frame.cells[cell * 3 + 2]!] as [number, number, number]);
    twoStates[cell] = atMostTwoColours(rgb) ? 1 : 0;
    generalByCell.push(generalTransitions(luminance.map((values) => values[cell]!), times));
    redByCell.push(redTransitions(rgb, times));
  }
  const seen = seenTimes(times);
  const span = times.length > 1 ? times[times.length - 1]! - times[0]! : 0;
  return { general: countKind(grid, frames, general, generalByCell, seen, twoStates), red: countKind(grid, frames, red, redByCell, seen, twoStates), seen: span > 0 ? seen[seen.length - 1]! / span : 1 };
}
