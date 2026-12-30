// The `lang` and `xml:lang` attributes below <html>, for 3.1.2 (decision #190, wave 2 card 4). Card 0
// declares the group so that card 4 changes only this file: its reader in capture/src/languages.ts
// returns nothing yet, so `ViewFacts.languages` is absent.

/** The language attributes below <html>. Card 4 fills it in. */
export interface LanguagesFacts {
  /** How many elements with a language attribute were past the limit and not read. */
  languagesNotRead: number;
}
