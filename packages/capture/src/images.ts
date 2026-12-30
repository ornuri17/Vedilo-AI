// The view's images and their text alternatives (1.1.1, and candidates for 1.4.5; decision #190, wave 2 card 1).
// Not built yet: card 1 writes its body here and its types in shared/src/image-facts.ts, and changes
// nothing else. Until then the reader returns nothing, so `ViewFacts.images` is absent and the view facts stay as they were.

import type { Page } from "playwright";
import type { ImagesFacts } from "@ally-ai/shared";
import type { CapturedTree } from "./snapshot.ts";

/** Reads the view's images, keyed by `tree`. Undefined while it isn't built: facts.ts then leaves the group out. */
export async function readImages(_page: Page, _tree: CapturedTree): Promise<ImagesFacts | undefined> {
  return undefined;
}
