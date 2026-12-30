// The motion-watch probe's result, for 2.2.2 (decision #190, wave 2 card 5). Card 0 declares it so
// that card 5 changes only this file: the probe in capture/src/motion.ts throws until then.

/** The motion-watch probe (2.2.2): what moves or updates by itself over 5.5 s, with no input. Card 5 fills it in. */
export interface MotionWatchProbe {
  kind: "motion-watch";
}
