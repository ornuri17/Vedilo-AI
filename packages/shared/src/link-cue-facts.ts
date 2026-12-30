// What tells a link inside a sentence apart from the text around it, for 1.4.1 (decision #190, wave
// 2 card 3). Card 0 declares the group so that card 3 changes only this file: its reader in
// capture/src/link-cues.ts returns nothing yet, so `ViewFacts.linkCues` is absent.

/** The links inside a sentence and their cues. Card 3 fills it in. */
export interface LinkCuesFacts {
  /** How many links inside a sentence were past the limit and not read. */
  linksNotRead: number;
}
