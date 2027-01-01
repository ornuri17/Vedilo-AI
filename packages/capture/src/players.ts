// Native media players (#289). The browser draws the controls of an <audio controls> or
// <video controls> element in its own shadow root: play or pause, the time scrubber, mute, volume
// and "show more media controls". They belong to the element, not to the page: their names follow
// its state (play becomes pause while it plays), and Chromium builds them a moment after load, so a
// read taken early holds only some of them (captureTree waits for them, #298). Nothing the page
// writes inside a media element is rendered, so every node under one in the tree is its player's.
// Code that compares two views of a page compares a player as one: the media element, with its
// name and state.

import type { CDPSession, Page } from "playwright";
import type { A11ySnapshot, TargetRef } from "@vedilo/shared";
import { assignKeys, MEDIA_PLAYER_ROLES, type KeyInput } from "./keys.ts";
import { evaluateIsolated } from "./states.ts";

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

// Waiting for players to build (#298). Chromium lays out a player's controls only once it knows the
// element's size, a rendering frame or two after load, so a read right after load can hold only the
// scrubber and "show more media controls", and the same page then gives other facts on the next read.
// captureTree reads again, a few frames later, until every player's control set is the same twice.

/** How long, from its first read, captureTree keeps reading again for players whose controls are still changing. */
export const PLAYER_SETTLE_CAP_MS = 500;
/** The reads again captureTree always takes for a changing player, even when one read outlasts the cap on a slow page. */
export const PLAYER_SETTLE_MIN_REREADS = 2;
/** The longest wait between two reads when the page draws no frame (a page in the background gets none). */
const FRAME_WAIT_MS = 100;

/** An audio or video element with `controls` in a captured tree: its key, and its backend id in its own document. */
export interface PlayerRef {
  key: string;
  backendId: number;
}

/** A player's id in a control-set map: its key and backend id, so a new element under the same key is a new player. */
export const playerId = (player: PlayerRef): string => `${player.key}#${player.backendId}`;

/**
 * Each player's control set: its media element's size, rounded to CSS pixels, and the roles of the
 * controls under it, in order. Roles only, so a state change that renames a control (play becomes
 * pause, mute becomes unmute) or moves a slider's value leaves it the same; a control that is built,
 * or dropped because it no longer fits, changes it. The size is there because the browser rebuilds
 * the controls a frame after the element's size changes (the viewport, the zoom or the page's CSS),
 * while the tree read lays the page out at once: the first read after a resize already has the new
 * size and still the old controls, so it never equals the set seen settled before the resize.
 */
export function playerControlSets(snapshot: A11ySnapshot, players: PlayerRef[], interactiveRoles: ReadonlySet<string>): Map<string, string> {
  const sets = new Map<string, string>();
  for (const player of players) {
    const roles: string[] = [];
    const walk = (key: string) => {
      for (const child of snapshot.nodes[key]?.children ?? []) {
        const node = snapshot.nodes[child];
        if (!node) continue;
        if (interactiveRoles.has(node.role)) roles.push(node.role);
        walk(child);
      }
    };
    walk(player.key);
    const bounds = snapshot.nodes[player.key]?.bounds;
    const size = bounds ? `${Math.round(bounds.width)}x${Math.round(bounds.height)}` : "no box";
    sets.set(playerId(player), `${size}:${roles.join(",")}`);
  }
  return sets;
}

export const sameControlSets = (a: Map<string, string>, b: Map<string, string>): boolean => a.size === b.size && [...a].every(([id, set]) => b.get(id) === set);

/**
 * The control sets last seen settled on each page, so a page pays for the wait once per player
 * build and size and not on every capture: a later capture whose sets are the same reads once, as
 * on a page with no player. A new document needs no clearing: its media elements have new backend
 * ids, so their ids are new here and the wait runs again, while a same-document navigation (a
 * single-page app's route change) that leaves the player as it was doesn't pay it again.
 */
const settled = new WeakMap<Page, Map<string, string>>();

export function settledControlSets(page: Page): Map<string, string> {
  let known = settled.get(page);
  if (!known) {
    known = new Map<string, string>();
    settled.set(page, known);
  }
  return known;
}

/**
 * Waits for the page to draw two more frames and run the tasks queued after them, where Chromium
 * lays out a player's controls, or for `FRAME_WAIT_MS` when the page draws none. Runs in an isolated
 * world, so the page's own requestAnimationFrame can't stand in.
 */
export async function nextFrames(cdp: CDPSession): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frames = evaluateIsolated(cdp, "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0))))", true);
  frames.catch(() => undefined);
  try {
    await Promise.race([frames, new Promise<void>((done) => (timer = setTimeout(done, FRAME_WAIT_MS)))]);
  } catch {
    // The world went with a navigation: the next read finds out what the page is now.
  } finally {
    clearTimeout(timer);
  }
}
