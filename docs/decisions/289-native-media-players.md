# A native media player is compared as its media element

Date: 2027-01-01 · Status: Agent-decided (engineer, issue #289). Part of #70. Nothing protected changes: no fixture, rule, spec or benchmark.

**Decision.** The controls Chromium draws for `<audio controls>` and `<video controls>` (play or pause, the time scrubber, volume, mute, "show more media controls") are the media element's, not the page's. Code that compares two views, or checks that the page is back, treats them as one control:

- **Keys.** The media element (Chromium's `Audio` and `Video` roles) is a structural ancestor in `packages/capture/src/keys.ts`, like a group. A player control's key now says which player it is in, and a page button next to the player can't share its key. No fixture has a native player, so no fixture key changes.
- **Approval check** (`packages/executor/src/run.ts`). A fingerprinted target that no longer resolves, or resolves to another key, is no change when `playerHolding` (`packages/capture/src/players.ts`) proves the key belonged to a control of a media element that is still there. It proves it, rather than guessing from the name: it works out the live snapshot's keys again with that control added to each player, and checks that the control gets the approved key. A real control that is gone, and a media element that is gone, still void the plan.
- **Widget-keys probe** (`packages/capture/src/widgets.ts`). A node inside a media element is not a widget of the page, like a native select. The player's "show more media controls" button opens a menu, but Tab can't confirm focus on it: focus inside the player reads as the media element.
- **Dialog openers** (`packages/discovery/src/view.ts`). A player's buttons are not planned as dialog openers. They open no dialog of the page, the trap probe's Enter on play would start the sound, and a flow's fresh page often had no play or mute node yet, so its precondition failed as `site_changed` (in 7 of 12 runs of the card's two test pages after the two fixes above, 0 of 12 with this one). The card didn't name this file; it is the same cause, and the card's acceptance asks for no `site_changed`.
- **`returnFocus`** (`packages/capture/src/focus.ts`). Tab has gone round only when it left the element of its first stop and came back to it. Before, a second stop on the same element ended the walk, and every stop in a player is the same element.

**Why.** On a page with a player, the harness failed every time (#289). Chromium builds the player's play, volume and mute nodes a moment after load and renames play to pause while it plays, so the approval snapshot and the run's snapshot disagreed and every flow was voided (`site_changed`). And the widget-keys probe Tabbed into the player looking for its menu button, then `returnFocus` stopped at the player's second stop, so the step ended in `environment_error` for focus.

## Choices

- **Keys, not names.** A list of the player's control names ("play", "pause", "mute" …) would be Chromium's own words in English and would also match a page's own "Play" button. The key, with the player as a structural ancestor, tells them apart.
- **No wait for the player in capture.** Waiting until every player has built its controls has no event to wait for, and would still leave play and pause apart. Comparing the player as one covers both.
- **Players inside frames** are not tried by `playerHolding`: a fingerprint entry there still voids the approval when it changes, as before.
- **A page where Tab stays on one element** now takes `maxPresses` Tabs before `returnFocus` gives up, rather than two. The limit is the one the callers already set (2 × focusable + 10).
