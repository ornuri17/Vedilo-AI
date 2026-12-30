// Each link's target and the context around it (2.4.4; decision #190, wave 2 card 2).
// Not built yet: card 2 writes its body here and its types in shared/src/link-context-facts.ts, and changes
// nothing else. Until then the reader returns nothing, so `ViewFacts.linkContext` is absent and the view facts stay as they were.

import type { Page } from "playwright";
import type { LinkContextFacts } from "@ally-ai/shared";
import type { CapturedTree } from "./snapshot.ts";

/** Reads the view's links, their targets and their context, keyed by `tree`. Undefined while it isn't built: facts.ts then leaves the group out. */
export async function readLinkContext(_page: Page, _tree: CapturedTree): Promise<LinkContextFacts | undefined> {
  return undefined;
}
