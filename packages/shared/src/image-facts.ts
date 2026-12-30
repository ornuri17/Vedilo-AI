// The images of a view, for 1.1.1 and the 1.4.5 candidates (decision #190, wave 2 card 1). Card 0
// declares the group so that card 1 changes only this file: its reader in capture/src/images.ts
// returns nothing yet, so `ViewFacts.images` is absent. Never an image's source.

/** The view's images of every kind (`img`, `role=img`, image input, `area`, `svg`, `canvas`). Card 1 fills it in. */
export interface ImagesFacts {
  /** How many images were past the limit and not read. */
  imagesNotRead: number;
}
