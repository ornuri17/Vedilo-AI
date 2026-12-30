// Each link's target and the context around it, for 2.4.4 (decision #190, wave 2 card 2). Card 0
// declares the group so that card 2 changes only this file: its reader in capture/src/link-context.ts
// returns nothing yet, so `ViewFacts.linkContext` is absent.

/** The view's links and their context. Card 2 fills it in. */
export interface LinkContextFacts {
  /** How many links were past the limit and not read. */
  linksNotRead: number;
}
