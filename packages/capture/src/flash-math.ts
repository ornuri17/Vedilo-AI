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
  /** Where the second that gave `area` (or, with no area, `worstPerSecond`) starts, in seconds from the first frame. Null with no flash. */
  peakAt: number | null;
  /** The indexes of the two frames either side of the first change of that second's flashes, for a picture of both states. */
  peakFrames: number[];
}

export interface FlashMeasure {
  general: FlashCount;
  red: FlashCount;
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
  /** When the change started: the frame after `from`, the first that differs. */
  start: number;
  /** When it ended: the frame `to`. */
  end: number;
  up: boolean;
  from: number;
  to: number;
}

/**
 * The changes of one cell's relative luminance of at least 0.1 whose darker state is below 0.8.
 * A change runs from one extreme to the next (a zigzag with a 0.1 step), so a ramp across many
 * frames counts once, and wobbles under 0.1 don't split it.
 */
function generalTransitions(luminance: number[], times: number[]): Transition[] {
  const out: Transition[] = [];
  const n = luminance.length;
  if (n < 2) return out;
  const emit = (from: number, to: number) => {
    const darker = Math.min(luminance[from]!, luminance[to]!);
    if (darker < GENERAL_FLASH_DARKER_BELOW) out.push({ start: times[from + 1]!, end: times[to]!, up: luminance[to]! > luminance[from]!, from, to });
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
  return out;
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
        out.push({ start: times[farthest + 1]!, end: times[i]!, up: !inRed, from: farthest, to: i });
        inRed = !inRed;
        history = [i];
        continue;
      }
    }
    history.push(i);
  }
  return out;
}

/** The most flashes in [start, start + 1 s): opposing transitions paired in order, each pair wholly inside. */
function flashesFrom(transitions: Transition[], start: number): { count: number; first?: Transition } {
  // The first transition that starts in the window, by bisection: transitions are in time order.
  let [index, high] = [0, transitions.length];
  while (index < high) {
    const middle = (index + high) >> 1;
    if (transitions[middle]!.start < start - EPSILON) index = middle + 1;
    else high = middle;
  }
  let count = 0;
  let first: Transition | undefined;
  for (; index + 1 < transitions.length; ) {
    const a = transitions[index]!;
    const b = transitions[index + 1]!;
    if (b.end - start >= 1 - EPSILON) break;
    if (a.up !== b.up) {
      count += 1;
      first ??= a;
      index += 2;
    } else {
      index += 1;
    }
  }
  return { count, first };
}

/** The largest weighted share of any field covered by the marked cells. */
function largestFieldShare(grid: FlashGrid, marked: Uint8Array, cellAreas: Float64Array): number {
  const { columns, rows } = grid;
  // A summed-area table of the marked cells' areas.
  const sums = new Float64Array((columns + 1) * (rows + 1));
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const cell = row * columns + column;
      sums[(row + 1) * (columns + 1) + column + 1] = (marked[cell] ? cellAreas[cell]! : 0) + sums[row * (columns + 1) + column + 1]! + sums[(row + 1) * (columns + 1) + column]! - sums[row * (columns + 1) + column]!;
    }
  }
  const fieldColumns = Math.min(columns, Math.round(FLASH_FIELD.width / grid.cellWidth));
  const fieldRows = Math.min(rows, Math.round(FLASH_FIELD.height / grid.cellHeight));
  const fieldArea = FLASH_FIELD.width * FLASH_FIELD.height;
  let best = 0;
  for (let row = 0; row + fieldRows <= rows; row += 1) {
    for (let column = 0; column + fieldColumns <= columns; column += 1) {
      const at = (r: number, c: number) => sums[r * (columns + 1) + c]!;
      const covered = at(row + fieldRows, column + fieldColumns) - at(row, column + fieldColumns) - at(row + fieldRows, column) + at(row, column);
      best = Math.max(best, covered / fieldArea);
    }
  }
  return Math.min(1, best);
}

function countKind(grid: FlashGrid, frames: FlashFrame[], transitionsByCell: Transition[][]): FlashCount {
  const t0 = frames[0]?.time ?? 0;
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
  let worst = 0;
  let worstAt: { start: number; first: Transition } | undefined;
  let area = 0;
  let areaAt: { start: number; first: Transition } | undefined;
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
    if (over) {
      const share = largestFieldShare(grid, marked, cellAreas);
      if (share > area && bestHere.first) [area, areaAt] = [share, { start, first: bestHere.first }];
    }
  }
  const peak = areaAt ?? worstAt;
  return { worstPerSecond: worst, area, peakAt: peak ? peak.start - t0 : null, peakFrames: peak ? [peak.first.from, peak.first.to] : [] };
}

/** Counts the general and red flashes of a recording, frames in time order. */
export function measureFlashes(grid: FlashGrid, frames: FlashFrame[]): FlashMeasure {
  const cellCount = grid.columns * grid.rows;
  for (const frame of frames) if (frame.cells.length !== cellCount * 3) throw new Error(`a frame has ${frame.cells.length / 3} cells, the grid ${cellCount}`);
  const times = frames.map((frame) => frame.time);
  const general: Transition[][] = [];
  const red: Transition[][] = [];
  for (let cell = 0; cell < cellCount; cell += 1) {
    // A cell that never changes has no transition.
    const still = frames.every((frame) => [0, 1, 2].every((channel) => Math.abs(frame.cells[cell * 3 + channel]! - frames[0]!.cells[cell * 3 + channel]!) < 1e-6));
    if (still) {
      general.push([]);
      red.push([]);
      continue;
    }
    const rgb = frames.map((frame) => [frame.cells[cell * 3]!, frame.cells[cell * 3 + 1]!, frame.cells[cell * 3 + 2]!] as [number, number, number]);
    general.push(generalTransitions(rgb.map(([r, g, b]) => relativeLuminance(r, g, b)), times));
    red.push(redTransitions(rgb, times));
  }
  return { general: countKind(grid, frames, general), red: countKind(grid, frames, red) };
}
