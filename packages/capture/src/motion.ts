// The motion-watch probe (2.2.2; decision #190, wave 2 card 5): what moves or updates by itself over
// 5.5 s, with no input. Not built yet: card 5 writes its body here and its result's type in
// shared/src/motion-facts.ts, and changes nothing else. Until then it throws, and the executor ends
// the flow in environment_error.

import type { Page } from "playwright";
import type { ObserveContext, Observed } from "./observe.ts";

/** The motion-watch plan probe. Throws until card 5 builds it. */
export async function observeMotion(_page: Page, _context: ObserveContext): Promise<Observed> {
  throw new Error("the motion-watch probe is not built yet");
}
