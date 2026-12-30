// The gesture, drag and device-motion listeners (2.5.4, and candidates for 2.5.1 and 2.5.7; decision #190, wave 2 card 8).
// Not built yet: card 8 writes its body here and its types in shared/src/listener-facts.ts, and changes
// nothing else. Until then the reader returns nothing, so `ViewFacts.listeners` is absent and the view facts stay as they were.

import type { Page } from "playwright";
import type { ListenersFacts } from "@ally-ai/shared";
import type { CapturedTree } from "./snapshot.ts";

/** Reads the view's gesture, drag and device-motion listeners, keyed by `tree`. Undefined while it isn't built: facts.ts then leaves the group out. */
export async function readListeners(_page: Page, _tree: CapturedTree): Promise<ListenersFacts | undefined> {
  return undefined;
}
