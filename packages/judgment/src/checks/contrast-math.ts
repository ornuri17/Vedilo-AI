// WCAG 2.2 relative luminance and contrast ratio (decision #94), as the WCAG 2.2 definitions give
// them: sRGB channels linearised with the 0.04045 threshold, weighted 0.2126, 0.7152 and 0.0722, and
// the ratio (L1 + 0.05) / (L2 + 0.05). Pure: no rounding, so 4.499:1 never passes as 4.5:1.

import type { Rgba } from "@ally-ai/shared";

/** Normal text needs 4.5:1 (1.4.3). */
export const TEXT_RATIO = 4.5;
/** Large text needs 3:1 (1.4.3). */
export const LARGE_TEXT_RATIO = 3;
/** A component's boundary needs 3:1 against what is next to it (1.4.11). */
export const NON_TEXT_RATIO = 3;

const linear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

/** The relative luminance of an opaque sRGB colour: 0 for black, 1 for white. Alpha is ignored. */
export function relativeLuminance(color: Pick<Rgba, "r" | "g" | "b">): number {
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/** The contrast ratio of two relative luminances, from 1 to 21, in either order. */
export function luminanceRatio(one: number, two: number): number {
  const [light, dark] = one >= two ? [one, two] : [two, one];
  return (light + 0.05) / (dark + 0.05);
}

/** The contrast ratio of two opaque colours, from 1 to 21. */
export function contrastRatio(one: Pick<Rgba, "r" | "g" | "b">, two: Pick<Rgba, "r" | "g" | "b">): number {
  return luminanceRatio(relativeLuminance(one), relativeLuminance(two));
}

/**
 * Large text (WCAG 2.2): at least 18 point, or 14 point and bold. A CSS point is 4/3 px, so 24 px,
 * or 18.67 px at a weight of 700 or more.
 */
export function isLargeText(fontSizePx: number, fontWeight: number): boolean {
  const points = (fontSizePx * 3) / 4;
  const EPSILON = 1e-9;
  return points >= 18 - EPSILON || (points >= 14 - EPSILON && fontWeight >= 700);
}

/** The ratio 1.4.3 asks of text at this size and weight. */
export function requiredTextRatio(fontSizePx: number, fontWeight: number): number {
  return isLargeText(fontSizePx, fontWeight) ? LARGE_TEXT_RATIO : TEXT_RATIO;
}

/**
 * True when `ratio` reaches `required`. The tolerance only absorbs floating-point error in a ratio
 * that is exactly at the threshold; it is far below what any 8-bit colour change makes.
 */
export function meetsRatio(ratio: number, required: number): boolean {
  return ratio >= required - 1e-9;
}

/** A ratio as text, cut (never rounded up) to two decimals: 4.499 reads 4.49:1. */
export function formatRatio(ratio: number): string {
  return `${(Math.floor(ratio * 100 + 1e-7) / 100).toFixed(2)}:1`;
}

/** An opaque colour as #rrggbb, channels rounded. */
export function hex(color: Pick<Rgba, "r" | "g" | "b">): string {
  return `#${[color.r, color.g, color.b].map((channel) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, "0")).join("")}`;
}
