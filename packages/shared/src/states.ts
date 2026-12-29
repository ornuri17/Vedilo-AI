// Run states: the screen size, browser zoom and user text spacing a page is captured in (decision
// 0042). A state is an option of a run, recorded on the environment and on every coverage entry it
// produced, so a verdict always says what it was tested in. Capture applies and measures states
// (packages/capture/src/states.ts); this file only names them.

/** User text spacing, each value a multiple of the element's font size (WCAG 1.4.12). */
export interface TextSpacing {
  lineHeight: number;
  /** Space after each paragraph. */
  paragraphSpacing: number;
  letterSpacing: number;
  wordSpacing: number;
}

export interface RunState {
  id: string;
  /** The window size in CSS pixels before any zoom, as the browser window would be. */
  viewport: { width: number; height: number };
  /** Browser zoom as a factor: 2 is 200%. Absent means 100%. */
  zoom?: number;
  /** Absent means the page's own spacing. */
  textSpacing?: TextSpacing;
}

/** The spacing values 1.4.12 names: line height 1.5, paragraphs 2, letters 0.12 and words 0.16 times the font size. */
export const WCAG_TEXT_SPACING: TextSpacing = { lineHeight: 1.5, paragraphSpacing: 2, letterSpacing: 0.12, wordSpacing: 0.16 };

const DESKTOP = { width: 1280, height: 800 };

/**
 * The named states. The two desktop sizes are the ones every benchmark run uses. small-320 is 320
 * CSS pixels wide, as 1280 at 400% zoom is (1.4.10), on the smallest common phone height. portrait
 * is the desktop size turned on its side (1.3.4). zoom-200 and text-spacing keep the desktop size.
 */
export const RUN_STATES = {
  "desktop-1280": { id: "desktop-1280", viewport: DESKTOP },
  "desktop-1440": { id: "desktop-1440", viewport: { width: 1440, height: 900 } },
  "small-320": { id: "small-320", viewport: { width: 320, height: 568 } },
  portrait: { id: "portrait", viewport: { width: DESKTOP.height, height: DESKTOP.width } },
  "zoom-200": { id: "zoom-200", viewport: DESKTOP, zoom: 2 },
  "text-spacing": { id: "text-spacing", viewport: DESKTOP, textSpacing: WCAG_TEXT_SPACING },
} as const satisfies Record<string, RunState>;

export type RunStateId = keyof typeof RUN_STATES;
export const RUN_STATE_IDS = Object.keys(RUN_STATES) as RunStateId[];
export const DESKTOP_STATE_IDS: readonly RunStateId[] = ["desktop-1280", "desktop-1440"];

/** The named state with this id, or undefined for any other id. */
export function runState(id: string): RunState | undefined {
  return Object.hasOwn(RUN_STATES, id) ? RUN_STATES[id as RunStateId] : undefined;
}

/** A state in words, for a report: "zoom-200: 1280 by 800 pixels at 200% zoom". */
export function describeState(state: RunState): string {
  const parts = [`${state.viewport.width} by ${state.viewport.height} pixels`];
  if (state.zoom !== undefined && state.zoom !== 1) parts.push(`at ${Math.round(state.zoom * 100)}% zoom`);
  if (state.textSpacing) {
    const s = state.textSpacing;
    parts.push(`with text spacing (line height ${s.lineHeight}, paragraphs ${s.paragraphSpacing}, letters ${s.letterSpacing}, words ${s.wordSpacing} times the font size)`);
  }
  return `${state.id}: ${parts.join(" ")}`;
}
