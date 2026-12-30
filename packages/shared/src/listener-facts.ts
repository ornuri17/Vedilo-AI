// Gesture, drag and device-motion listeners, for 2.5.4 and the 2.5.1 and 2.5.7 candidates, and the
// device-motion probe's result (decision #190, wave 2 card 8). Card 0 declares both so that card 8
// changes only this file: its reader in capture/src/listeners.ts returns nothing yet, so
// `ViewFacts.listeners` is absent, and its probe in capture/src/device-motion.ts throws.

/** The listeners of the view that 2.5.1, 2.5.4 and 2.5.7 ask about. Card 8 fills it in. */
export interface ListenersFacts {
  /** How many nodes with listeners were past the limit and not read. */
  nodesNotRead: number;
}

/** The device-motion probe (2.5.4): emulated device motion and orientation, and what they changed. Card 8 fills it in. */
export interface DeviceMotionProbe {
  kind: "device-motion";
}
