// What tells a link inside a sentence apart from the text around it (1.4.1; decision #190, wave 2 card 3).
// Not built yet: card 3 writes its body here and its types in shared/src/link-cue-facts.ts, and changes
// nothing else. Until then the reader returns nothing, so `ViewFacts.linkCues` is absent and the view facts stay as they were.

import type { Page } from "playwright";
import type { LinkCuesFacts } from "@ally-ai/shared";
import type { CapturedTree } from "./snapshot.ts";

/** Reads the view's links inside a sentence and their cues, keyed by `tree`. Undefined while it isn't built: facts.ts then leaves the group out. */
export async function readLinkCues(_page: Page, _tree: CapturedTree): Promise<LinkCuesFacts | undefined> {
  return undefined;
}
