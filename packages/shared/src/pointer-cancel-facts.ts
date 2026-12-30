// The pointer-cancel probe's result, for 2.5.2 (decision #190, wave 2 card 7). Card 0 declares it so
// that card 7 changes only this file: the probe in capture/src/pointer-cancel.ts throws until then.

/** The pointer-cancel probe (2.5.2): what pressing the pointer down did before release, and whether moving off undid it. Card 7 fills it in. */
export interface PointerCancelProbe {
  kind: "pointer-cancel";
}
