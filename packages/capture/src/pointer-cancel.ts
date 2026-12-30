// The pointer-cancel probe (2.5.2; decision #190, wave 2 card 7): the pointer pressed down on the
// step's target, then moved off before release. Not built yet: card 7 writes its body here and its
// result's type in shared/src/pointer-cancel-facts.ts, and changes nothing else. Until then it
// throws, and the executor ends the flow in environment_error.

import type { Page } from "playwright";
import type { ObserveContext, Observed } from "./observe.ts";
import type { CapturedTree } from "./snapshot.ts";

/** The pointer-cancel plan probe on the node `key` of `tree`. Throws until card 7 builds it. */
export async function observePointerCancel(_page: Page, _context: ObserveContext, _key: string, _tree: CapturedTree): Promise<Observed> {
  throw new Error("the pointer-cancel probe is not built yet");
}
