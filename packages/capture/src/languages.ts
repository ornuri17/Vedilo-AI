// The language attributes below <html> (3.1.2; decision #190, wave 2 card 4).
// Not built yet: card 4 writes its body here and its types in shared/src/language-facts.ts, and changes
// nothing else. Until then the reader returns nothing, so `ViewFacts.languages` is absent and the view facts stay as they were.

import type { Page } from "playwright";
import type { LanguagesFacts } from "@ally-ai/shared";
import type { CapturedTree } from "./snapshot.ts";

/** Reads the view's language attributes below <html>, keyed by `tree`. Undefined while it isn't built: facts.ts then leaves the group out. */
export async function readLanguages(_page: Page, _tree: CapturedTree): Promise<LanguagesFacts | undefined> {
  return undefined;
}
