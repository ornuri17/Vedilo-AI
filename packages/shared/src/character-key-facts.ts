// The character-keys probe's result, for 2.1.4 (decision #190, wave 2 card 6). Card 0 declares it so
// that card 6 changes only this file: the probe in capture/src/character-keys.ts throws until then.

/** The character-keys probe (2.1.4): single character keys pressed with focus on the body, and what each changed. Card 6 fills it in. */
export interface CharacterKeysProbe {
  kind: "character-keys";
}
