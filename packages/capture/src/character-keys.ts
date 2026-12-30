// The character-keys probe (2.1.4; decision #190, wave 2 card 6): single character keys pressed with
// focus on the body, in a page of its own from the run's opener, like the clock-advance probe. Not
// built yet: card 6 writes its body here and its result's type in shared/src/character-key-facts.ts,
// and changes nothing else. Until then it throws, and the executor ends the flow in environment_error.

import type { Page } from "playwright";
import type { OpenFreshPage } from "./clock.ts";
import type { ObserveContext, Observed } from "./observe.ts";

/** The character-keys plan probe. `open` gives a fresh page from the run's opener. Throws until card 6 builds it. */
export async function observeCharacterKeys(_page: Page, _context: ObserveContext, _open: OpenFreshPage): Promise<Observed> {
  throw new Error("the character-keys probe is not built yet");
}
