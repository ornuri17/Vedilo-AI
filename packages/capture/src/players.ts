// Native media players (#289). The browser draws the controls of an <audio controls> or
// <video controls> element in its own shadow root: play or pause, the time scrubber, mute, volume
// and "show more media controls". They belong to the element, not to the page: their names follow
// its state (play becomes pause while it plays), and Chromium builds them a moment after load, so a
// snapshot taken early holds only some of them. Nothing the page writes inside a media element is
// rendered, so every node under one in the tree is its player's. Code that compares two views of a
// page compares a player as one: the media element, with its name and state.

import type { A11ySnapshot, TargetRef } from "@vedilo/shared";
import { assignKeys, MEDIA_PLAYER_ROLES, type KeyInput } from "./keys.ts";

const MEDIA_TAGS = new Set(["audio", "video"]);

/** True when `key` is a media element: an audio or video element, whose subtree is its player. */
export function isMediaElement(snapshot: A11ySnapshot, key: string): boolean {
  return MEDIA_TAGS.has(snapshot.nodes[key]?.dom?.tag ?? "");
}

/** The key of the media element `key` is, or sits inside the player of; undefined for any other node. */
export function mediaElementOf(snapshot: A11ySnapshot, key: string): string | undefined {
  for (let current: string | undefined = key; current; current = snapshot.nodes[current]?.parent) if (isMediaElement(snapshot, current)) return current;
  return undefined;
}

const PROBE_ID = "\u0000player-control";

/**
 * The media element in `snapshot` whose player held a control with `target`'s role and name and
 * the key `key` when that key was taken, though the control may be missing or renamed now. It is
 * proved, not guessed: the keys of the snapshot's top document are worked out again with such a
 * control added to each media element's player, and it is that element when the control's key comes
 * out as `key`. A media element is a structural ancestor in keys.ts, so only a control inside that
 * same player (same element, same role and name, same place among its like) has that key: a page
 * control next to the player doesn't. Undefined when no media element's player gives that key, or
 * the snapshot's keys can't be worked out again. Media elements inside frames are not tried.
 */
export function playerHolding(snapshot: A11ySnapshot, target: TargetRef, key: string): string | undefined {
  // Keys inside a frame are the frame element's key, "_", and the key in the frame's own document.
  const top = snapshot.order.filter((candidate) => !candidate.includes("_"));
  const inputs: KeyInput[] = top.map((candidate) => {
    const node = snapshot.nodes[candidate]!;
    const input: KeyInput = { id: candidate, role: node.role, name: node.name };
    if (node.parent !== undefined) input.parent = node.parent;
    if (node.text !== undefined) input.text = node.text;
    return input;
  });
  const control: KeyInput = { id: PROBE_ID, role: target.role, name: target.name };
  if (target.text !== undefined) control.text = target.text;
  // The snapshot's own keys must come out as they are, or nothing the added control's key gives is proof.
  const { keyFor: again } = assignKeys(inputs);
  if (inputs.some((input) => again.get(input.id) !== input.id)) return undefined;
  // Only a media element keyed as a structural ancestor (its own role, not one the page gave it) proves anything.
  for (const media of top.filter((candidate) => isMediaElement(snapshot, candidate) && MEDIA_PLAYER_ROLES.has(snapshot.nodes[candidate]!.role))) {
    // The added control goes after the player's last node: only the nodes before it count for its index.
    let last = top.indexOf(media);
    while (last + 1 < top.length && mediaElementOf(snapshot, top[last + 1]!) === media) last += 1;
    const { keyFor } = assignKeys([...inputs.slice(0, last + 1), { ...control, parent: media }]);
    if (keyFor.get(PROBE_ID) === key) return media;
  }
  return undefined;
}
