// The flash measure (decision #102) on synthetic frame sequences: just above and just under each of
// WCAG's thresholds (the luminance change, the darker state, the count per second, the red ratio
// and chromaticity change, and the area), with no browser.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  cannotTell,
  chromaticity,
  CHROMA_FLOOR,
  FLASH_FIELD,
  flashGrid,
  isSaturatedRed,
  linearize,
  measureFlashes,
  relativeLuminance,
  type FlashFrame,
  type FlashGrid,
} from "../src/flash-math.ts";

type Rgb = [number, number, number];

/** A grey of this relative luminance, in linear RGB. */
const grey = (luminance: number): Rgb => [luminance, luminance, luminance];

/**
 * Frames at 60 a second for `seconds`, each cell `base` except the cells `inside` picks, which take
 * the colour `at(time)`. Frames come only when something changed, as the screencast sends them.
 */
function frames(grid: FlashGrid, seconds: number, at: (time: number) => Rgb, base: Rgb = grey(0), inside: (column: number, row: number) => boolean = () => true): FlashFrame[] {
  const out: FlashFrame[] = [];
  let last = "";
  for (let index = 0; index <= seconds * 60; index += 1) {
    const time = 100 + index / 60;
    const colour = at(index / 60);
    if (JSON.stringify(colour) === last) continue;
    last = JSON.stringify(colour);
    const cells: number[] = [];
    for (let row = 0; row < grid.rows; row += 1) for (let column = 0; column < grid.columns; column += 1) cells.push(...(inside(column, row) ? colour : base));
    out.push({ time, cells });
  }
  return out;
}

/** Frames at 60 a second for `seconds`, each cell the colour `at(time, column, row)`. */
function framesBy(grid: FlashGrid, seconds: number, at: (time: number, column: number, row: number) => Rgb): FlashFrame[] {
  const out: FlashFrame[] = [];
  for (let index = 0; index <= seconds * 60; index += 1) {
    const cells: number[] = [];
    for (let row = 0; row < grid.rows; row += 1) for (let column = 0; column < grid.columns; column += 1) cells.push(...at(index / 60, column, row));
    out.push({ time: index / 60, cells });
  }
  return out;
}

/**
 * Black and white bands, `period` px from one white band to the next, moving up `speed` px a
 * second: a cell 16 px high is as bright as the share of it that is white. Rows of cells see the
 * bands out of step with each other, as they see scrolling lines of text.
 */
const scrolling = (period: number, speed: number, light: Rgb = grey(1), dark: Rgb = grey(0)) => (time: number, _column: number, row: number): Rgb => {
  let white = 0;
  for (let y = 0; y < 16; y += 0.25) if ((((row * 16 + y + speed * time) % period) + period) % period < period / 2) white += 0.25 / 16;
  return [0, 1, 2].map((channel) => white * light[channel]! + (1 - white) * dark[channel]!) as Rgb;
};

/** Switches between a and b `perSecond` times a second (two switches make one flash), starting on a. */
const switching = (a: Rgb, b: Rgb, flashesPerSecond: number) => (time: number) => (Math.floor(time * flashesPerSecond * 2) % 2 === 0 ? a : b);

// A grid exactly one field wide and high, and a view the size WCAG's note assumes.
const FIELD = flashGrid(FLASH_FIELD.width, FLASH_FIELD.height);
const VIEW = flashGrid(1024, 768);

describe("the colour functions", () => {
  it("linearizes sRGB as WCAG 2.2 does", () => {
    expect(linearize(0)).toBe(0);
    expect(linearize(1)).toBeCloseTo(1, 12);
    expect(linearize(0.04045)).toBeCloseTo(0.04045 / 12.92, 12);
    expect(linearize(0.5)).toBeCloseTo(0.214, 3);
  });

  it("takes red as saturated at R/(R+G+B) of 0.8 and over, and not below", () => {
    expect(isSaturatedRed(0.8, 0.1, 0.1)).toBe(true);
    expect(isSaturatedRed(0.79, 0.11, 0.1)).toBe(false);
    expect(isSaturatedRed(1, 0, 0)).toBe(true);
    // Under the floor a red has no colour a viewer sees.
    expect(isSaturatedRed(CHROMA_FLOOR, 0, 0)).toBe(false);
  });

  it("gives D65's chromaticity for grey and for black", () => {
    expect(chromaticity(...grey(0.5)).u).toBeCloseTo(0.1978, 3);
    expect(chromaticity(...grey(0.5)).v).toBeCloseTo(0.4683, 3);
    expect(chromaticity(0, 0, 0)).toEqual({ u: 0.1978, v: 0.4683 });
    expect(chromaticity(1, 0, 0).u).toBeCloseTo(0.4507, 3);
  });

  it("weighs luminance as WCAG does", () => {
    expect(relativeLuminance(1, 0, 0)).toBeCloseTo(0.2126, 12);
    expect(relativeLuminance(1, 1, 1)).toBeCloseTo(1, 12);
  });
});

describe("general flashes", () => {
  const general = (sequence: FlashFrame[], grid = FIELD) => measureFlashes(grid, sequence).general;

  it("counts 4 flashes a second, just above three, and 3 a second, just at it", () => {
    const four = general(frames(FIELD, 2, switching(grey(0), grey(1), 4)));
    expect(four.worstPerSecond).toBe(4);
    expect(four.area).toBe(1);
    // The first change: the first frame at or after 0.125 s, at 60 frames a second.
    expect(four.peakAt).toBeCloseTo(8 / 60, 6);
    const three = general(frames(FIELD, 2, switching(grey(0), grey(1), 3)));
    expect(three.worstPerSecond).toBe(3);
    // Nothing flashed more than three times, so no area counts.
    expect(three.area).toBe(0);
  });

  it("counts a change of 0.1 in luminance and not one of 0.099", () => {
    expect(general(frames(FIELD, 2, switching(grey(0.3), grey(0.4), 5))).worstPerSecond).toBe(5);
    expect(general(frames(FIELD, 2, switching(grey(0.3), grey(0.399), 5))).worstPerSecond).toBe(0);
  });

  it("counts a flash whose darker state is 0.79, and not one whose darker state is 0.80", () => {
    expect(general(frames(FIELD, 2, switching(grey(0.79), grey(1), 5))).worstPerSecond).toBe(5);
    expect(general(frames(FIELD, 2, switching(grey(0.8), grey(1), 5))).worstPerSecond).toBe(0);
  });

  it("counts a fade over several frames as one change, and a slow fade as no flash in any second", () => {
    // A triangle wave, 4 cycles a second: each change spread over 7 or 8 frames.
    const triangle = (cycles: number) => (time: number): Rgb => grey(Math.round(1000 * (1 - Math.abs(((time * cycles) % 1) * 2 - 1))) / 1000);
    expect(general(frames(FIELD, 2, triangle(4))).worstPerSecond).toBe(4);
    expect(general(frames(FIELD, 4, triangle(0.5))).worstPerSecond).toBe(0);
  });

  it("doesn't take wobbles under 0.1 in a rise as changes back", () => {
    // Up in steps of 0.12 with dips of 0.05 between them: one change, no flash.
    const steps = [0, 0.12, 0.07, 0.19, 0.14, 0.26, 0.21, 0.33].map((luminance, index) => ({ time: index / 30, cells: Array.from({ length: FIELD.columns * FIELD.rows }, () => grey(luminance)).flat() }));
    expect(general(steps).worstPerSecond).toBe(0);
  });
});

describe("red flashes", () => {
  const RED: Rgb = [1, 0, 0];
  const red = (sequence: FlashFrame[]) => measureFlashes(FIELD, sequence).red;

  it("counts saturated red against a grey of equal luminance as red flashes and not general ones", () => {
    const measure = measureFlashes(FIELD, frames(FIELD, 2, switching(grey(0.2126), RED, 4)));
    expect(measure.red.worstPerSecond).toBe(4);
    expect(measure.red.area).toBe(1);
    expect(measure.general.worstPerSecond).toBe(0);
    expect(red(frames(FIELD, 2, switching(grey(0.2126), RED, 3))).worstPerSecond).toBe(3);
  });

  it("needs R/(R+G+B) of at least 0.8 on one side", () => {
    // Both against the same blue, about 0.38 from either in (u', v').
    const reddish = (ratio: number): Rgb => [ratio * 0.5, ((1 - ratio) / 2) * 0.5, ((1 - ratio) / 2) * 0.5];
    const blue: Rgb = [0, 0, 0.3];
    const far = (rgb: Rgb) => Math.hypot(chromaticity(...rgb).u - chromaticity(...blue).u, chromaticity(...rgb).v - chromaticity(...blue).v);
    expect(far(reddish(0.8))).toBeGreaterThan(0.3);
    expect(far(reddish(0.79))).toBeGreaterThan(0.3);
    expect(red(frames(FIELD, 2, switching(blue, reddish(0.8), 4))).worstPerSecond).toBe(4);
    expect(red(frames(FIELD, 2, switching(blue, reddish(0.79), 4))).worstPerSecond).toBe(0);
  });

  it("needs the two states more than 0.2 apart in (u', v')", () => {
    // A saturated red mixed toward grey until it is just over and just under 0.2 from D65.
    const mix = (share: number): Rgb => [0.2 + share * 0.8, 0.2 * (1 - share), 0.2 * (1 - share)];
    const distance = (rgb: Rgb) => Math.hypot(chromaticity(...rgb).u - 0.1978, chromaticity(...rgb).v - 0.4683);
    const shares = Array.from({ length: 1001 }, (_, index) => index / 1000).filter((share) => isSaturatedRed(...mix(share)));
    const above = shares.find((share) => distance(mix(share)) > 0.201)!;
    const under = [...shares].reverse().find((share) => distance(mix(share)) < 0.199)!;
    expect(above).toBeDefined();
    expect(under).toBeDefined();
    expect(red(frames(FIELD, 2, switching(grey(0.3), mix(above), 4))).worstPerSecond).toBe(4);
    expect(red(frames(FIELD, 2, switching(grey(0.3), mix(under), 4))).worstPerSecond).toBe(0);
  });

  it("counts black and saturated red as both kinds", () => {
    const measure = measureFlashes(FIELD, frames(FIELD, 2, switching(grey(0), RED, 4)));
    expect(measure.red.worstPerSecond).toBe(4);
    expect(measure.general.worstPerSecond).toBe(4);
  });
});

describe("area", () => {
  // The field is 16 by 16 cells, each 341/16 by 16 px; a quarter of it is 64 cells.
  const flashing = (cells: number) => (column: number, row: number) => row * 16 + column < cells;

  it("covers more than a quarter with 65 of a field's 256 cells, and a quarter with 64", () => {
    const flash = switching(grey(0), grey(1), 5);
    const over = measureFlashes(FIELD, frames(FIELD, 2, flash, grey(0), flashing(65))).general;
    expect(over.worstPerSecond).toBe(5);
    expect(over.area).toBeCloseTo(65 / 256, 6);
    expect(over.area).toBeGreaterThan(0.25);
    // Every cell changes the same way at once: all of it flashes together.
    expect(over.together.perSecond).toBe(5);
    expect(over.together.area).toBeCloseTo(65 / 256, 6);
    const quarter = measureFlashes(FIELD, frames(FIELD, 2, flash, grey(0), flashing(64))).general;
    expect(quarter.area).toBeCloseTo(0.25, 6);
    expect(quarter.area).toBeLessThanOrEqual(0.25);
    expect(quarter.together).toEqual({ perSecond: 0, area: 0 });
  });

  it("measures the field anywhere on the view, as its best placement", () => {
    // A 9 by 8 cell block flashing near the bottom right of a 1024 by 768 view: 72 cells, all inside one field.
    // (The view's last column of cells is 1 px wide, so the block stops before it.)
    const block = (column: number, row: number) => column >= VIEW.columns - 10 && column < VIEW.columns - 1 && row >= VIEW.rows - 8;
    const measure = measureFlashes(VIEW, frames(VIEW, 2, switching(grey(0), grey(1), 5), grey(0), block)).general;
    expect(measure.area).toBeCloseTo(72 / 256, 3);
  });

  it("weighs cells cut by the view's edge by what is left of them", () => {
    // A view 10 px wider than one field: its last column of cells is 10 px wide.
    const grid = flashGrid(FLASH_FIELD.width + 10, FLASH_FIELD.height);
    expect(grid.columns).toBe(17);
    const lastColumn = (column: number) => column === 16;
    const measure = measureFlashes(grid, frames(grid, 2, switching(grey(0), grey(1), 5), grey(0), lastColumn)).general;
    expect(measure.area).toBeCloseTo((10 * 256) / (341 * 256), 6);
  });

  it("counts flashes in one same second only: two areas that take turns don't add up", () => {
    // The left half flashes in the first second, the right half in the second; each is half a field.
    const left = (column: number) => column < 8;
    const sequence: FlashFrame[] = [];
    const flash = switching(grey(0), grey(1), 5);
    for (let index = 0; index <= 120; index += 1) {
      const time = index / 60;
      const colour = flash(time);
      const cells: number[] = [];
      for (let row = 0; row < 16; row += 1) for (let column = 0; column < 16; column += 1) cells.push(...((time < 1) === left(column) ? colour : grey(0)));
      sequence.push({ time, cells });
    }
    const measure = measureFlashes(FIELD, sequence).general;
    expect(measure.worstPerSecond).toBe(5);
    expect(measure.area).toBeCloseTo(0.5, 6);
  });
});

describe("flashing together, not motion", () => {
  // 40 px bands at 200 px a second: each cell goes from black to white and back 5 times a second.
  const bands = scrolling(40, 200);

  it("counts scrolling bands per cell over the whole field, but not as flashing together", () => {
    const measure = measureFlashes(FIELD, framesBy(FIELD, 2, bands)).general;
    expect(measure.worstPerSecond).toBeGreaterThanOrEqual(4);
    expect(measure.area).toBeGreaterThan(0.9);
    // The rows are out of step, so the field's mean brightness stays within 0.07 of a half.
    expect(measure.together).toEqual({ perSecond: 0, area: 0 });
  });

  it("doesn't count bands that swap black and white in place as flashing together: the mean stays put", () => {
    // Half the cells go dark as the other half go light, so the field's brightness hardly moves. The
    // count per cell still breaches, which the check says needs a person, never a pass.
    const swapping = (time: number, column: number, row: number) => bands(0, column, Math.floor(time * 10) % 2 === 0 ? row : row + 1.25);
    const measure = measureFlashes(FIELD, framesBy(FIELD, 2, swapping)).general;
    expect(measure.worstPerSecond).toBe(5);
    expect(measure.area).toBeGreaterThan(0.25);
    expect(measure.together).toEqual({ perSecond: 0, area: 0 });
  });

  it("doesn't take a small flash among scrolling bands as the whole area flashing together", () => {
    // 26 cells (10% of the field) flash black and white at 5 a second; the rest scroll.
    const small = (time: number, column: number, row: number) => (row * 16 + column < 26 ? switching(grey(0), grey(1), 5)(time) : bands(time, column, row));
    const measure = measureFlashes(FIELD, framesBy(FIELD, 2, small)).general;
    expect(measure.area).toBeGreaterThan(0.9);
    expect(measure.together.area).toBeLessThanOrEqual(0.25);
  });

  it("finds half a field flashing together beside bands scrolling in the other half", () => {
    const half = (time: number, column: number, row: number) => (row < 8 ? switching(grey(0), grey(1), 5)(time) : bands(time, column, row));
    const measure = measureFlashes(FIELD, framesBy(FIELD, 2, half)).general;
    expect(measure.together.perSecond).toBeGreaterThanOrEqual(4);
    expect(measure.together.area).toBeGreaterThan(0.4);
    expect(measure.together.area).toBeLessThanOrEqual(measure.area);
  });

  it("tells red that flashes together from red bands that scroll", () => {
    const red: Rgb = [0.6, 0, 0];
    const flash = measureFlashes(FIELD, framesBy(FIELD, 2, (time) => switching(grey(0.1278), red, 5)(time))).red;
    expect(flash.together.perSecond).toBe(5);
    expect(flash.together.area).toBeCloseTo(1, 9);
    const moving = measureFlashes(FIELD, framesBy(FIELD, 2, scrolling(40, 200, red, grey(0.1278)))).red;
    expect(moving.worstPerSecond).toBeGreaterThanOrEqual(4);
    expect(moving.area).toBeGreaterThan(0.25);
    expect(moving.together.area).toBeLessThanOrEqual(0.25);
  });
});

describe("the peak", () => {
  it("says where the worst second starts and the frames either side of its first change", () => {
    // Still for 1.5 s, then flashing.
    const late = (time: number): Rgb => (time < 1.5 ? grey(0) : switching(grey(0), grey(1), 5)(time - 1.5));
    const sequence = [{ time: 100, cells: Array.from({ length: 256 }, () => grey(0.5)).flat() }, ...frames(FIELD, 3, late).map((frame) => ({ ...frame, time: frame.time + 0.5 }))];
    const measure = measureFlashes(FIELD, sequence).general;
    expect(measure.worstPerSecond).toBe(5);
    expect(measure.peakAt).toBeCloseTo(2.1, 6);
    expect(measure.peakFrames).toHaveLength(2);
    const [before, after] = measure.peakFrames.map((index) => sequence[index]!);
    expect(relativeLuminance(...(before!.cells as number[]).slice(0, 3) as Rgb)).toBe(0);
    expect(relativeLuminance(...(after!.cells as number[]).slice(0, 3) as Rgb)).toBeCloseTo(1, 6);
  });

  it("has no peak with no flash, one frame, or none", () => {
    expect(measureFlashes(FIELD, frames(FIELD, 1, () => grey(0.4))).general).toEqual({ worstPerSecond: 0, area: 0, together: { perSecond: 0, area: 0 }, peakAt: null, peakFrames: [], unclearArea: 0, unratedArea: 0 });
    expect(measureFlashes(FIELD, []).red).toEqual({ worstPerSecond: 0, area: 0, together: { perSecond: 0, area: 0 }, peakAt: null, peakFrames: [], unclearArea: 0, unratedArea: 0 });
  });

  it("refuses a frame that doesn't fit the grid", () => {
    expect(() => measureFlashes(FIELD, [{ time: 0, cells: [0, 0, 0] }])).toThrow(/1 cells, the grid 256/);
  });
});

describe("frames that come late or not at all", () => {
  // Recorded from the screencast while seven other pages recorded at once, some with cores kept
  // busy (#173): the frames of fx-46 (3 a second), fx-47 (4 red a second) and fx-45 (5 a second)
  // as they came, irregular and with gaps up to 150 ms. Before the slack, the seven fx-46 ones each
  // counted 4: the browser drew a state late and the next on time. They are the hardest of 47 such
  // fx-46 recordings, and the fx-47 and fx-45 ones the closest to missing of 48 and 8.
  const { recordings } = JSON.parse(readFileSync(new URL("./data/flash-timings.json", import.meta.url), "utf8")) as {
    recordings: { page: string; perSecond: number; load: string; times: number[]; states: string }[];
  };
  const measured = recordings.map(measureRecording);

  it("has the recordings", () => expect(measured.map(({ page }) => page).sort()).toEqual([...Array(2).fill("fx-45"), ...Array(7).fill("fx-46"), ...Array(6).fill("fx-47")]));

  it("never counts more flashes than the page made, and still finds 4 and 5 a second over the threshold", () => {
    for (const { page, perSecond, counted, together } of measured) {
      expect({ page, over: counted > perSecond }).toEqual({ page, over: false });
      expect({ page, breach: together > 3 }).toEqual({ page, breach: perSecond > 3 });
    }
  });

  it("tells each of them: counted on its side of three, it isn't unclear (#222)", () => {
    expect(measured.filter(({ unclear }) => unclear).map(({ page }) => page)).toEqual([]);
  });
});

describe("frames that can't count the flashes (#222)", () => {
  // Recorded while two copies of the whole flash test ran at once, some with two cores kept busy,
  // before the probe could say `unclear`: 11 of the 12 fx-47 ones counted 3 or 2 red flashes where
  // the page makes 4, as on #212's run. Other recordings finishing in the same browser stalled the
  // screencast for up to a second.
  const { recordings } = JSON.parse(readFileSync(new URL("./data/flash-timings-222.json", import.meta.url), "utf8")) as {
    recordings: { page: string; perSecond: number; load: string; counted: number; times: number[]; states: string }[];
  };
  const measured = recordings.map((recording) => ({ ...measureRecording(recording), before: recording.counted, load: recording.load }));

  it("has the recordings, and fx-47 counted low in them", () => {
    expect(measured.length).toBe(29);
    expect(measured.filter(({ page, before }) => page === "fx-47" && before <= 3).length).toBeGreaterThanOrEqual(6);
  });

  it("counts each on its side of three, or says it can't tell, and never more than the page made", () => {
    for (const { page, perSecond, counted, together, unclear } of measured) {
      expect({ page, over: counted > perSecond }).toEqual({ page, over: false });
      expect({ page, told: unclear ? "unclear" : together > 3 }).toEqual({ page, told: unclear ? "unclear" : perSecond > 3 });
    }
    // Every fx-47 recording that counted three or fewer says so.
    expect(measured.filter(({ page, together, unclear }) => page === "fx-47" && together <= 3 && !unclear)).toEqual([]);
  });

  it("tells fx-46, three a second, where only other test files ran beside it, so its result stays not tested", () => {
    const light = measured.filter(({ page, load }) => page === "fx-46" && !load.includes("busy"));
    expect(light.length).toBeGreaterThan(0);
    expect(light.filter(({ unclear }) => unclear)).toEqual([]);
  });
});

describe("whether the frames can count the flashes (#222)", () => {
  // A full-view flash between black and white, sampled at the frame times given.
  const sampled = (times: number[], flashesPerSecond: number) => times.map((time) => ({ time, cells: Array.from({ length: 256 }, () => switching(grey(0), grey(1), flashesPerSecond)(time)).flat() }));
  const every = (gapS: number, seconds = 10) => Array.from({ length: Math.round(seconds / gapS) }, (_, index) => 100 + index * gapS + 0.003);

  it("counts a full-view flash at 60 frames a second, and is clear about it, at 3 and 4 a second", () => {
    for (const [perSecond, breach] of [[3, false], [4, true]] as const) {
      const measure = measureFlashes(FIELD, sampled(every(1 / 60), perSecond));
      expect({ perSecond, together: measure.general.together.perSecond > 3, unclear: cannotTell(measure, false) }).toEqual({ perSecond, together: breach, unclear: false });
    }
  });

  it("can't tell a 4 a second flash whose frames stall every 300 ms, though it counts 3 or fewer", () => {
    // 20 ms frames, then a 150 ms stall: the slack takes a second of eight changes over 1 s.
    const times: number[] = [];
    for (let time = 100.003; time < 110; ) {
      for (let frame = 0; frame < 15; frame += 1) times.push((time += 0.02));
      time += 0.15;
    }
    const measure = measureFlashes(FIELD, sampled(times, 4));
    expect(measure.general.together.perSecond).toBeLessThanOrEqual(3);
    expect(cannotTell(measure, false)).toBe(true);
    // The same at 3 a second, under the threshold, is told.
    expect(cannotTell(measureFlashes(FIELD, sampled(times, 3)), false)).toBe(false);
  });

  it("can't tell a flash seen about two frames a second, as on a machine far too busy", () => {
    // Frames 0.3 to 0.6 s apart, as they came under the card's load: some show the same state again.
    const times = [100.003];
    for (let index = 0; times.at(-1)! < 110; index += 1) times.push(times.at(-1)! + 0.3 + ((index * 7) % 11) / 36);
    const measure = measureFlashes(FIELD, sampled(times, 4));
    expect(measure.general.together.perSecond).toBeLessThanOrEqual(3);
    expect(cannotTell(measure, false)).toBe(true);
    // Frames evenly 0.47 s apart all differ, as frames that come only on changes do: only a browser
    // found slow to draw tells them apart.
    const even = measureFlashes(FIELD, sampled(every(0.47), 4));
    expect(cannotTell(even, false)).toBe(false);
    expect(cannotTell(even, true)).toBe(true);
  });

  it("tells a box that changes every 3 s among frames a caret sends twice a second, unless the browser was slow to draw", () => {
    const times = every(0.5);
    const frames = times.map((time) => ({ time, cells: Array.from({ length: 256 }, () => grey(Math.floor((time - 100) / 3) % 2)).flat() }));
    const measure = measureFlashes(FIELD, frames);
    expect(cannotTell(measure, false)).toBe(false);
    expect(cannotTell(measure, true)).toBe(true);
  });

  it("tells a flash whose frames come only on its changes, at three a second, though they are 167 ms apart", () => {
    const changes = Array.from({ length: 60 }, (_, index) => 100.003 + index / 6);
    const measure = measureFlashes(FIELD, changes.map((time, index) => ({ time, cells: Array.from({ length: 256 }, () => grey(index % 2)).flat() })));
    expect(measure.general.worstPerSecond).toBe(3);
    expect(cannotTell(measure, false)).toBe(false);
  });

  it("leaves a count over the threshold as it is: late frames only lower it", () => {
    const measure = measureFlashes(FIELD, sampled(every(0.02), 5));
    expect(measure.general.together.perSecond).toBeGreaterThan(3);
    expect(cannotTell(measure, true)).toBe(false);
  });

  it("is clear when what can't be counted covers a quarter of a field or less", () => {
    // A flash seen 2.5 frames a second on 64 of a field's 256 cells, the rest still, and on 80.
    const frames = (cells: number) => every(0.4).map((time) => ({ time, cells: Array.from({ length: 256 }, (_, cell) => (cell < cells ? switching(grey(0), grey(1), 4)(time) : grey(0))).flat() }));
    expect(cannotTell(measureFlashes(FIELD, frames(64)), true)).toBe(false);
    expect(cannotTell(measureFlashes(FIELD, frames(80)), true)).toBe(true);
  });
});

describe("fx-47 and fx-46 at every timing the frames come in (#249)", () => {
  // fx-47's pattern (a saturated red against a grey of its luminance, four flashes a second) and
  // fx-46's (black and white, three a second) over the whole field, sampled at the frame times of
  // each timing below at four phases, and a still page. A frame stamped `time` shows the page as it
  // was at `drawn(time)`: later than its stamp when the page's thread stood still.
  type Timing = { name: string; times: number[]; drawn?: (time: number) => number; slow?: boolean };
  /** Frames every `gap` s on average, up to `jitter` of it either way, from 0 to 10 s. */
  const frameTimes = (gap: number, jitter = 0.3) => {
    const times: number[] = [];
    for (let index = 0, time = 0.003; time < 10; index += 1, time += gap * (1 + jitter * wobbleOf(index))) times.push(time);
    return times;
  };
  const ms = (seconds: number) => `${Math.round(seconds * 1000)} ms`;
  const TIMINGS: Timing[] = [
    // Frames that keep coming, from 60 a second to 8.
    ...[1 / 60, 0.033, 0.05, 0.08, 0.1, 0.12].map((gap) => ({ name: `frames ${ms(gap)} apart`, times: frameTimes(gap) })),
    // No frame for 0.15 s to 1.5 s, once, at the start, a third of the way, halfway and near the end.
    ...[1 / 60, 0.05, 0.1].flatMap((gap) => [0.15, 0.3, 0.6, 1.1, 1.5].flatMap((stall) => [0.5, 3.3, 5, 8.5].map((at) => ({ name: `frames ${ms(gap)} apart, none for ${stall} s at ${at} s`, times: frameTimes(gap).filter((time) => time < at || time > at + stall) })))),
    // No frame for 0.15 s to 1.1 s, again and again.
    ...[1 / 60, 0.05, 0.1].flatMap((gap) => [0.15, 0.3, 0.6, 1.1].flatMap((stall) => [0.7, 1, 2].map((every) => ({ name: `frames ${ms(gap)} apart, none for ${stall} s after every ${every} s`, times: frameTimes(gap).filter((time) => time % (every + stall) < every) })))),
    // Lost states: the page's thread stands still for 0.15 s to 1 s while frames keep coming, then its
    // animation goes on where its clock is, as on #249's recordings (a state held 391 ms in frames 14
    // to 107 ms apart). Up to half the time.
    ...[1 / 60, 0.033, 0.05, 0.08, 0.1].flatMap((gap) =>
      [
        ...[0.15, 0.3, 0.5, 1].flatMap((stop) => [1, 2, 4].map((runs) => ({ stop, runs }))),
        { stop: 0.15, runs: 0.5 },
      ].map(({ stop, runs }) => ({
        name: `frames ${ms(gap)} apart, the page's thread still for ${stop} s after every ${runs} s`,
        times: frameTimes(gap),
        drawn: (time: number) => (time % (runs + stop) < stop ? time - (time % (runs + stop)) : time),
      })),
    ),
    // Frames stamped late, by up to the gap before them (decision 173-flash-rule), after stalls of
    // up to 0.6 s.
    ...[1 / 60, 0.05, 0.1].flatMap((gap) => [0.15, 0.3, 0.6].map((stall) => {
      const times = frameTimes(gap).filter((time) => time % (1 + stall) < 1);
      const before = new Map(times.map((time, index) => [time, index > 0 ? time - times[index - 1]! : 0]));
      return { name: `frames ${ms(gap)} apart, none for ${stall} s after every 1 s, each stamped up to the gap before it late`, times, drawn: (time: number) => time - before.get(time)! * (wobbleOf(Math.round(time * 1000)) + 1) / 2 };
    })),
    // Evenly sparse frames, 0.15 s to 0.7 s apart, as from a browser far too busy, which the probe
    // finds slow: its restarted screencast's frame comes as late as the others.
    ...[0.15, 0.2, 0.3, 0.4, 0.47, 0.6, 0.7].map((gap) => ({ name: `frames about ${ms(gap)} apart, slow`, times: frameTimes(gap, 0.2), slow: true })),
  ];
  const PICTURES: Record<"fx-47" | "fx-46" | "still", [Rgb, Rgb]> = { "fx-47": [grey(0.212), [1, 0, 0]], "fx-46": [grey(0), grey(1)], still: [grey(0.5), grey(0.5)] };
  const PER_SECOND = { "fx-47": 4, "fx-46": 3, still: 0 };
  function recordAt(page: keyof typeof PICTURES, { times, drawn = (time) => time, slow = false }: Timing, phase: number) {
    const states = times.map((time) => Math.floor((Math.max(0, drawn(time)) + phase) * PER_SECOND[page] * 2) % 2);
    const measure = measureFlashes(QUARTERS, times.map((time, index) => ({ time: 100 + time, cells: Array.from({ length: 4 }, () => PICTURES[page][states[index]!]!).flat() })));
    const kind = page === "fx-47" ? measure.red : measure.general;
    // Frames that all show one state don't reach the count: the probe calls them unclear when slow.
    return { counted: Math.max(kind.worstPerSecond, kind.together.perSecond), unclear: cannotTell(measure, slow), oneState: new Set(states).size < 2 };
  }
  const PHASES = [0, 0.031, 0.062, 0.093];
  // One field in four cells, for speed: every cell shows the page's state.
  const QUARTERS = flashGrid(FLASH_FIELD.width, FLASH_FIELD.height, 2);

  it("has the timings", () => expect(TIMINGS.length).toBe(183));

  it("counts fx-47's four red flashes a second over three, or says it can't tell, at every timing", () => {
    const low = TIMINGS.flatMap((timing) => PHASES.map((phase) => ({ timing: timing.name, phase, ...recordAt("fx-47", timing, phase) }))).filter(({ counted, unclear, oneState }) => !oneState && counted <= 3 && !unclear);
    expect(low).toEqual([]);
  });

  it("never counts more than fx-46's three flashes a second, nor any flash on a still page", () => {
    const over = TIMINGS.flatMap((timing) => PHASES.flatMap((phase) => [
      { page: "fx-46", timing: timing.name, phase, over: recordAt("fx-46", timing, phase).counted > 3 },
      { page: "still", timing: timing.name, phase, over: recordAt("still", timing, phase).counted > 0 || recordAt("still", timing, phase).unclear },
    ])).filter(({ over }) => over);
    expect(over).toEqual([]);
  });

  it("tells fx-46 where frames keep coming, stall once or are stamped a little late", () => {
    const told = TIMINGS.filter(({ name }) => /(17|33|50|80|100) ms apart$|none for 0\.(15|3) s at/.test(name));
    expect(told.length).toBeGreaterThan(20);
    expect(told.flatMap((timing) => PHASES.map((phase) => ({ timing: timing.name, phase, unclear: recordAt("fx-46", timing, phase).unclear }))).filter(({ unclear }) => unclear)).toEqual([]);
  });

  // A flash that fades, four a second (a cosine, as an eased animation or an opacity pulse), seen
  // through the sparse frames of a browser the probe finds slow: frames at random gaps in each range,
  // 20 phases each. Every frame differs, so no frame repeats though most of the flash is lost; only
  // a cell switching between two pictures has frames that are its changes (review of PR #261).
  const SPARSE_GAPS: [number, number][] = [[0.15, 0.3], [0.2, 0.45], [0.3, 0.5], [0.35, 0.45], [0.4, 0.6], [0.25, 0.7]];
  const SMOOTH: Record<string, (weight: number) => Rgb> = {
    "grey, 0 to 1 luminance": (weight) => grey(weight),
    "grey of fx-47's luminance to red": (weight) => [0.212 + 0.788 * weight, 0.212 * (1 - weight), 0.212 * (1 - weight)],
  };
  /** Frame times from 0 to 10 s at gaps from `low` to `high` s, the same for the same seed. */
  const sparseTimes = ([low, high]: [number, number], seed: number) => {
    const times: number[] = [];
    let state = seed * 2654435761 + 1;
    const random = () => ((state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32);
    for (let time = 0.003 + random() * high; time < 10; time += low + (high - low) * random()) times.push(time);
    return times;
  };

  it("never counts a smooth four-a-second flash three or fewer through sparse frames from a slow browser, nor fx-47", () => {
    const pictures: Record<string, { at: (time: number) => Rgb; red: boolean }> = {
      ...Object.fromEntries(Object.entries(SMOOTH).map(([name, colour]) => [`smooth ${name}`, { at: (time: number) => colour((1 - Math.cos(2 * Math.PI * 4 * time)) / 2), red: name.includes("red") }])),
      "fx-47": { at: (time: number) => PICTURES["fx-47"][Math.floor(time * 8) % 2]!, red: true },
    };
    const cases = Object.entries(pictures).flatMap(([page, { at, red }]) => SPARSE_GAPS.flatMap((gaps) => Array.from({ length: 20 }, (_, phase) => {
      const times = sparseTimes(gaps, phase + 1);
      const measure = measureFlashes(QUARTERS, times.map((time) => ({ time: 100 + time, cells: Array.from({ length: 4 }, () => at(time + phase / 80)).flat() })));
      const kind = red ? measure.red : measure.general;
      return { page, gaps: gaps.join(" to "), phase, counted: Math.max(kind.worstPerSecond, kind.together.perSecond), unclear: cannotTell(measure, true), noFlash: !showsAFlash(times.map((time) => at(time + phase / 80)), times, red) };
    })));
    expect(cases.length).toBe(360);
    // Sparse frames of the red fade that miss its ends show no red change of over 0.2 in (u', v')
    // within a second, so no flash at all: on main too (the PR's Debt seen line).
    expect(cases.filter(({ noFlash }) => noFlash).length).toBe(16);
    expect(cases.filter(({ counted, unclear, noFlash }) => !noFlash && counted <= 3 && !unclear)).toEqual([]);
  });
});

describe("frames recorded while the page's thread stood still (#249)", () => {
  // Recorded with the code of #222 while two to four copies of the flash test ran at once and cores
  // were kept busy. Each fx-47 one counted three red flashes or fewer, and the probe said unclear;
  // in the fx-47 frames a state was held up to 391 ms though frames came 14 to 107 ms apart.
  const { recordings } = JSON.parse(readFileSync(new URL("./data/flash-timings-249.json", import.meta.url), "utf8")) as {
    recordings: { page: string; perSecond: number; load: string; counted: number; times: number[]; states: string }[];
  };
  const measured = recordings.map((recording) => ({ ...measureRecording(recording), load: recording.load }));

  it("has the recordings", () => {
    expect(measured.filter(({ page }) => page === "fx-47").length).toBe(15);
    expect(measured.filter(({ page }) => page === "fx-46").length).toBe(43);
  });

  it("says it can't tell each fx-47 one that counted three or fewer, and counts no fx-46 one over three", () => {
    expect(measured.filter(({ page, together, unclear }) => page === "fx-47" && together <= 3 && !unclear)).toEqual([]);
    expect(measured.filter(({ page, counted }) => page === "fx-46" && counted > 3)).toEqual([]);
  });

  it("tells fx-46 with one copy of the test and its four recordings at once", () => {
    const light = measured.filter(({ page, load }) => page === "fx-46" && load.startsWith("one copy"));
    expect(light.length).toBe(5);
    expect(light.filter(({ unclear }) => unclear)).toEqual([]);
  });
});

describe("a recording on a slow machine (#249)", () => {
  // A 200 px box switching between black and white every 400 ms on a 1000 by 700 view, as in
  // screencast.browser.test.ts's "records a moving view for 10 s at most": the screencast sends a
  // frame only on its changes, so its frames are 400 ms apart and all differ. On a busy CI machine
  // the probe found the browser slow at the limit and called it unclear (Or, #249).
  const grid = flashGrid(1000, 700);
  const box = (column: number, row: number) => column * grid.cellWidth < 200 && row * grid.cellHeight < 200;
  const frames = Array.from({ length: 26 }, (_, index) => ({
    time: 100 + 0.2 + index * 0.4 + 0.003 * wobbleOf(index),
    cells: Array.from({ length: grid.columns * grid.rows }, (_, cell) => (box(cell % grid.columns, Math.floor(cell / grid.columns)) ? grey(index % 2) : grey(1))).flat(),
  }));

  it("tells a view whose frames came only on its changes, slow or not: they are its changes", () => {
    const measure = measureFlashes(grid, frames);
    expect(measure.general.worstPerSecond).toBeLessThanOrEqual(2);
    expect({ slow: cannotTell(measure, true), quick: cannotTell(measure, false) }).toEqual({ slow: false, quick: false });
  });

  it("still can't tell one with too few changes to give a rate, when slow and frames far apart", () => {
    const measure = measureFlashes(grid, frames.slice(0, 6));
    expect({ slow: cannotTell(measure, true), quick: cannotTell(measure, false) }).toEqual({ slow: true, quick: false });
  });
});

/**
 * Whether frames of one colour show it change at least twice by enough for a flash: for red, to or
 * from a saturated red by over 0.2 in (u', v') from a frame less than a second before on the other
 * side; for general flashes, any two different pictures (the pages here change by far more than 0.1).
 */
function showsAFlash(colours: Rgb[], times: number[], red: boolean): boolean {
  if (!red) return new Set(colours.map((colour) => colour.join())).size > 1;
  const isRed = colours.map((colour) => isSaturatedRed(...colour));
  const uv = colours.map((colour) => chromaticity(...colour));
  let [inRed, changes] = [isRed[0]!, 0];
  for (let index = 1; index < colours.length; index += 1) {
    if (isRed[index] === inRed) continue;
    const far = colours.some((_, before) => before < index && times[index]! - times[before]! <= 1 && isRed[before] === inRed && Math.hypot(uv[index]!.u - uv[before]!.u, uv[index]!.v - uv[before]!.v) > 0.2);
    if (far) [inRed, changes] = [!inRed, changes + 1];
  }
  return changes >= 2;
}

/** -1 to 1, the same for the same index. */
function wobbleOf(index: number): number {
  return ((index * 7919) % 101) / 50.5 - 1;
}

/** One recorded fixture page's frames, every cell showing the page's state, measured. */
function measureRecording({ page, perSecond, times, states }: { page: string; perSecond: number; times: number[]; states: string }) {
  const pictures: Record<string, [Rgb, Rgb]> = { "fx-45": [grey(0), grey(1)], "fx-46": [grey(0), grey(1)], "fx-47": [grey(0.212), [1, 0, 0]] };
  const sequence = times.map((time, index) => ({ time: time / 1000, cells: Array.from({ length: 256 }, () => pictures[page]![Number(states[index])]!).flat() }));
  const measure = measureFlashes(FIELD, sequence);
  const kind = page === "fx-47" ? measure.red : measure.general;
  return { page, perSecond, counted: Math.max(kind.worstPerSecond, kind.together.perSecond), together: kind.together.perSecond, unclear: cannotTell(measure, false) };
}
