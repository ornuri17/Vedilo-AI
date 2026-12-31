// The device-motion probe (2.5.4; decision #190, wave 2 card 8): the browser's emulated device motion
// and orientation, set through CDP and cleared again. Not built yet: card 8 writes its body here and
// its result's type in shared/src/listener-facts.ts, and changes nothing else. Until then it throws,
// and the executor ends the flow in environment_error.

import type { Page } from "playwright";
import type { ObserveContext, Observed } from "./observe.ts";

/** The device-motion plan probe. Throws until card 8 builds it. */
export async function observeDeviceMotion(_page: Page, _context: ObserveContext): Promise<Observed> {
  throw new Error("the device-motion probe is not built yet");
}
