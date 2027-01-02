// The observation contract from the architecture brief ("Capture"): what capture records for each
// step, shared by every capture provider. Phase 1 fills the browser evidence from Chrome's
// accessibility tree; the assistive-technology part is defined now and stays empty until phase 2.

import type { CharacterKeysProbe } from "./character-key-facts.ts";
import type { ViewFacts } from "./facts.ts";
import type { DeviceMotionProbe } from "./listener-facts.ts";
import type { MotionWatchProbe } from "./motion-facts.ts";
import type { PointerCancelProbe } from "./pointer-cancel-facts.ts";
import type { RunState } from "./states.ts";
import type { EvidenceRef } from "./types.ts";

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a node's accessible name came from, as Chromium's name computation reports it. */
export type NameSource = "label" | "labelledby" | "aria-label" | "contents" | "placeholder" | "title" | "other" | "none";

/** A node an ARIA relation points to: its key when it is in the snapshot, and its text when known. */
export interface RelationTarget {
  key?: string;
  text?: string;
}

export interface NodeStates {
  focused?: true;
  focusable?: true;
  disabled?: true;
  invalid?: true;
  required?: true;
  checked?: true | "mixed";
  expanded?: boolean;
  busy?: true;
  modal?: true;
  editable?: true;
  readonly?: true;
}

/**
 * How capture knows an element handles clicks:
 * - own-listener: a click or pointer listener registered on the element itself
 * - react-delegated: a handler React stores on the element and runs from its root listener
 * - solid-delegated: a handler Solid stores on the element and runs from its document listener
 * - svelte-delegated: a handler Svelte 5 stores on the element and runs from its root listener
 */
export type ClickSignal = "own-listener" | "react-delegated" | "solid-delegated" | "svelte-delegated";

/** Allow-listed facts about the DOM element behind a node. Never values or free text. */
export interface DomFacts {
  tag: string;
  /** Only id, type, autocomplete, tabindex, href, role and inputmode. */
  attributes: Record<string, string>;
  pointerCursor: boolean;
  /** Every signal that shows the element handles clicks; empty when none was found. */
  clickSignals: ClickSignal[];
  /** position: fixed or sticky on the element itself. */
  fixedOrSticky: boolean;
}

export interface A11yNode {
  /** Semantic key: stable across re-renders while the node's meaning and place stay the same. */
  key: string;
  role: string;
  name: string;
  description: string;
  /** Text content, recorded for unnamed nodes so they stay identifiable (decision 0004). */
  text?: string;
  nameSource: NameSource;
  /** A form control's current value. Scrubbed before anything is persisted. */
  value?: string;
  states: NodeStates;
  /** Set on the root of a live region. */
  live?: { politeness: "polite" | "assertive"; atomic: boolean; relevant?: string };
  relations: { labelledBy: RelationTarget[]; describedBy: RelationTarget[]; errorMessage: RelationTarget[]; controls: RelationTarget[] };
  dom?: DomFacts;
  bounds?: Bounds;
  /** Heading level. */
  level?: number;
  parent?: string;
  children: string[];
  /** Human-readable path of structural ancestors, such as main/form/textbox[Work email]. */
  treePath: string;
}

/**
 * Why capture didn't read a frame (decision 0051):
 * - load-failed: the frame's page didn't load (the site refused to be framed, or the request failed);
 * - not-loaded: the frame had no page yet (a lazy or slow frame still on its first blank document);
 * - hidden: the frame exists but its element isn't in the accessibility tree;
 * - no-session: an out-of-process frame whose own CDP session couldn't be opened;
 * - read-failed: reading the frame's tree failed;
 * - too-deep, too-many: past capture's limits on nesting and on frames per page.
 */
export const FRAME_NOT_READ_REASONS = ["load-failed", "not-loaded", "hidden", "no-session", "read-failed", "too-deep", "too-many"] as const;
export type FrameNotReadReason = (typeof FRAME_NOT_READ_REASONS)[number];

/** One frame of the page, read into the snapshot or not (decision 0051). */
export interface FrameEntry {
  /** The key of the frame's element (role Iframe) in this snapshot. Absent when the element isn't in the tree. */
  key?: string;
  /** Cut to origin and path (no query, fragment or credentials), then scrubbed. */
  url: string;
  /** True when the frame's nodes are in the snapshot, under its element, with keys prefixed by it. */
  read: boolean;
  /** Why it wasn't read. Absent when it was. */
  reason?: FrameNotReadReason;
  /** The frame's origin next to the top page's: opaque is a sandboxed frame without allow-same-origin. */
  origin?: "same-origin" | "cross-origin" | "opaque";
}

export interface A11ySnapshot {
  url: string;
  takenAt: string;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number };
  /** The focused node's key; the root's key when focus is on the document itself. */
  focusedKey: string;
  rootKey: string;
  nodes: Record<string, A11yNode>;
  /** Every node's key in document order. */
  order: string[];
  /** Every frame of the page, read or not. Absent on a page with no frame, as on every snapshot before frames. */
  frames?: FrameEntry[];
  /**
   * The native media players (audio or video with `controls`) whose controls were still being built
   * when capture stopped waiting for them (#298): the keys of their media elements. Their controls in
   * this snapshot may be only some of the player's. Absent when every player was finished, or there is none.
   */
  playersBuilding?: string[];
}

export interface TreeDiff {
  added: string[];
  removed: string[];
  /** Nodes present in both, with the names of the fields that changed, such as "description" or "states.invalid". */
  changed: { key: string; fields: string[] }[];
  focus: { from: string; to: string };
  /** Live regions whose text changed, with their new text. */
  liveRegionChanges: { root: string; text: string }[];
}

/** One stop of the emulated Browse Mode reading stream. */
export interface ReadingItem {
  key: string;
  kind: "text" | "control" | "heading" | "landmark-start" | "landmark-end";
  role: string;
  text: string;
  description?: string;
  bounds?: Bounds;
}

export interface ReadingStream {
  items: ReadingItem[];
  /** Keys reachable by NVDA's quick-navigation keys: H, D and F. */
  headings: string[];
  landmarks: string[];
  formFields: string[];
}

export interface SettleResult {
  /** The first signal that settled the step, "navigation" when the action loaded a new document, or null when the budget ran out without one. */
  signal: "aria-invalid" | "live-region" | "busy-cleared" | "focus" | "dom" | "navigation" | null;
  elapsedMs: number;
  budgetMs: number;
  /** True when the first budget ran out and the longer retry budget was used. */
  retried: boolean;
}

/** A form field's appearance, read before and after a step to see whether it was marked. */
export interface FieldStyle {
  borderColor: string;
  borderWidth: string;
  borderStyle: string;
  outlineStyle: string;
  outlineWidth: string;
  outlineColor: string;
  boxShadow: string;
  backgroundColor: string;
}

export interface FocusStyle {
  outlineStyle: string;
  outlineWidth: string;
  outlineColor: string;
  outlineOffset: string;
  boxShadow: string;
  borderColor: string;
  borderWidth: string;
  backgroundColor: string;
  textDecoration: string;
}

export type ProbeResult =
  /**
   * A stop's `contextChange` is set only when focus landing there changed the context (decision
   * #96, 3.2.1). `contextNotWatched` is set only when the in-page part of the watch couldn't be put
   * on the page, so focus moved inside one key press and submits weren't seen. `lastPressChange` is
   * set only when a Tab loaded a new document before the probe could read where focus went: the
   * walk ends there, and the change has no stop.
   */
  | {
      kind: "tab-sequence";
      stops: { key: string; bounds?: Bounds; contextChange?: ContextChange }[];
      cycled: boolean;
      maxStopsReached: boolean;
      contextNotWatched?: true;
      lastPressChange?: ContextChange;
      /** A modal dialog (showModal) the page opened during the walk was open when the walk ended, wherever focus was: the page behind it was inert, so its controls weren't all focused. */
      endedInModal?: true;
      /**
       * The view from before a modal dialog the page opened during the walk made the page behind it
       * inert, which the tree captured with it open leaves out: set when a stop, or the element a
       * change came from, is in it and not in the observation's view.
       */
      behindModal?: A11ySnapshot;
    }
  /**
   * screenshotChanged is null when the two shots can't be compared (different scroll or size).
   * Null is not evidence either way: judgment must treat it as inconclusive, never as a pass.
   */
  | { kind: "focus-style"; key: string; unfocused: FocusStyle; focused: FocusStyle; styleChanged: boolean; screenshotChanged: boolean | null; evidence: EvidenceRef[] }
  /** opaque is false when any covering content is translucent (opacity or background alpha below 1). */
  | { kind: "obscured"; key: string; bounds: Bounds; sampledPoints: number; coveredPoints: number; coveredBy: string[]; fullyCovered: boolean; opaque: boolean }
  | { kind: "trap"; containerKey: string; trail: string[]; escaped: boolean; escapedWith?: string; controlsTried: string[] }
  /**
   * reached is false when Tab couldn't put focus on the field, so nothing was pasted. pasted is
   * evidence only when clipboardAvailable and reached are both true.
   */
  | { kind: "paste"; key: string; clipboardAvailable: boolean; reached: boolean; pasted: boolean }
  | { kind: "pointer"; key: string; stateChanged: boolean; diff: TreeDiff }
  /**
   * A form field's appearance and validity around a step. validAfter is validity.valid (null when
   * the element has no constraint validation); requiredEmptyAfter is "required and still empty".
   */
  | {
      kind: "field-style";
      key: string;
      before: FieldStyle;
      after: FieldStyle;
      focusedBefore: boolean;
      focusedAfter: boolean;
      validAfter: boolean | null;
      requiredEmptyAfter: boolean;
    }
  /**
   * An error-summary link activated by keyboard: did focus land on the field its fragment points at?
   * skipped is set when the link was found but not activated (the probe was off): nothing is known
   * about where it moves focus, so judgment must treat the link as untested, never as a failure.
   */
  | { kind: "summary-link"; linkKey: string; targetKey: string; reached: boolean; focusedTarget: boolean; skipped?: true }
  /** Whether a step's target was reached with Tab, and in how many presses. */
  | { kind: "keyboard-reach"; key: string; reached: boolean; presses: number }
  /**
   * How a step's activation was performed and whether it changed the page. implicit-submit is Enter
   * in a form field, tried when the target itself can't be reached by keyboard; `field` is that field.
   * external is an action the team's own test performed (auditStep) without saying it was by
   * keyboard: `key` is the element that had focus before it, which the action may not have touched.
   */
  | { kind: "activation"; key: string; via: "keyboard" | "implicit-submit" | "pointer" | "external"; stateChanged: boolean; field?: string }
  /**
   * Content that appeared when the pointer moved onto `key` (via pointer) or Tab focused it (via
   * focus), and the three conditions of 1.4.13 tested on it. Each is null when it couldn't be tested:
   * - persistent: still there after `waitedMs`, with the pointer or focus left in place;
   * - hoverable: still there once the pointer moved onto its box (pointer only, so null via focus);
   * - dismissible: Escape, with the pointer and focus left in place, hid it.
   * Content that didn't persist leaves hoverable and dismissible null: nothing can tell what hid it.
   * `content` lists the outermost nodes that appeared, keys of the snapshot in `evidence`; `bounds`
   * is their union in document coordinates. `coversOther` is true when that box overlaps text or a
   * control that isn't part of the content (the exception for content that obscures nothing).
   * `reproduced` is true when the content went once the pointer or focus left, stayed gone, and came
   * back when the pointer or focus returned: evidence that the element showed it, and not a timer.
   * It is false when the content stayed once the pointer left, so nothing tells what showed it; the
   * three conditions are then all null. Content that didn't come back has no result at all.
   */
  | {
      kind: "hover-content";
      key: string;
      via: "pointer" | "focus";
      content: string[];
      bounds: Bounds;
      coversOther: boolean;
      reproduced: boolean;
      persistent: boolean | null;
      hoverable: boolean | null;
      dismissible: boolean | null;
      waitedMs: number;
      evidence: EvidenceRef[];
    }
  /**
   * One widget the widget-keys probe tried (decision 0059): reached with Tab, then only navigation
   * keys pressed in it. `key` is the tab list, listbox, combobox or menu button, in the view.
   * - items: its tabs or options, or, for a combobox or menu button, the options or menu items of the
   *   popup its opener key showed (keys of the snapshot in `evidence`; empty when nothing opened);
   * - tabReached: the items (for a combobox or menu button: the opener) the page's Tab walk focused,
   *   and tabComplete whether that walk went all the way round, so an item it missed isn't past its cap;
   * - entered: Tab put focus on the widget again, so its keys could be pressed;
   * - keyReached: items a key made current, by focus, aria-activedescendant or aria-selected;
   * - restyled: items whose look (class, style or colours) a key changed, exposed or not;
   * - popup: what the opener key did. expanded* are the opener's exposed state before, while open and
   *   after Escape; null when it exposes none.
   */
  | {
      kind: "widget-keys";
      key: string;
      widget: WidgetKind;
      items: string[];
      tabReached: string[];
      tabComplete: boolean;
      entered: boolean;
      keyReached: string[];
      restyled: string[];
      presses: WidgetPress[];
      popup?: WidgetPopup;
      evidence: EvidenceRef[];
    }
  /**
   * A dialog the dialog-focus probe opened by keyboard from `openerKey` (Enter), then closed with
   * Escape (decision 0059). focusInside: focus was in the dialog once it opened. closedByEscape: it
   * was gone after Escape. focusReturned: focus was back on the opener then; null when it didn't close.
   * focusAfterOpen and focusAfterClose are keys of the snapshots in `evidence` (open, then closed).
   */
  | {
      kind: "dialog-focus";
      openerKey: string;
      dialogKey: string;
      modal: boolean;
      focusAfterOpen: string;
      focusInside: boolean;
      closedByEscape: boolean;
      focusAfterClose: string;
      focusReturned: boolean | null;
      evidence: EvidenceRef[];
    }
  /**
   * The flash-record probe (decision #102, 2.3.1): the view recorded with Chromium's screencast,
   * each frame measured cell by cell, and the flashes counted per second against WCAG's general and
   * red flash definitions. Only numbers are kept. `evidence` holds the two frames either side of the
   * peak's first change, and only when the evidence store keeps screenshots; otherwise it is empty.
   * - windowMs: how long it recorded; frames: the frames the screencast sent, one per change on screen;
   * - stopped: `static` when nothing changed on screen in the still wait after the first frame (0.5 s)
   *   and the browser then drew a frame quickly, `limit` at the 10 s cap, `unclear` at the cap when the
   *   frames came too late or too far apart to tell whether a second held more than three flashes
   *   over more than a quarter of a field (decision #222), so the counts may be
   *   below the page's;
   * - viewport: the recorded view, in CSS px (only the view is recorded, not what is scrolled away).
   */
  | {
      kind: "flashes";
      windowMs: number;
      frames: number;
      stopped: "static" | "limit" | "unclear";
      viewport: { width: number; height: number };
      general: FlashSummary;
      red: FlashSummary;
      evidence: EvidenceRef[];
    }
  /**
   * The reflow probe (decision #143, 1.4.10): the page put in the small-320 state, 320 CSS px wide,
   * and compared with the run's own layout, then put back. `overflow` is the content past an edge
   * at 320 outside the regions allowed to scroll in two dimensions (tables, images, maps, video,
   * toolbars); `allowedOverflow` counts the content past an edge inside them. `offscreen` counts the
   * content (the outermost) parked outside the view at 320, as a closed drawer is: in a fixed,
   * absolute or transformed box wholly past the view's edge that the page doesn't scroll to, or past
   * the edge of a page that neither scrolls nor clips sideways. It is no overflow, and it counts as
   * not shown, so `lost` holds it when the run's layout showed it.
   * `documentWidth` is the page's scroll width at 320, `viewportWidth` its width without a scrollbar.
   */
  | ({ kind: "reflow"; documentWidth: number; viewportWidth: number; overflow: LayoutOverflow[]; allowedOverflow: number; offscreen: number } & LayoutComparison)
  /**
   * The orientation probe (decision #143, 1.3.4): the page put in the other orientation (portrait,
   * or a desktop landscape when the run is in portrait), and in `sameWidth`, the other orientation's
   * width in the run's orientation and shape (issue #187), then put back. The two differ in
   * orientation only: `lost` is content shown in the run's layout and in `sameWidth` and not in
   * `state`, and `addedControls` are shown in `state` and not in `sameWidth`, so content a page shows
   * or hides by width isn't counted. `reached` is true only when the page got to both views. `rotation`
   * is the largest turn, in degrees from 0 to 90, that a transform or rotate gives
   * an element carrying the page (the root, the body, or a child of the body holding more than half
   * of the content): `from` in the run's orientation (the larger of the run's layout and
   * `sameWidth`), `to` in the other one. A page that turns itself a quarter turn shows landscape on
   * a portrait screen. `evidence` has the tree in `state`, then in `sameWidth`.
   */
  | ({ kind: "orientation"; rotation: { from: number; to: number }; sameWidth: { width: number; height: number } } & LayoutComparison)
  /**
   * The text-resize probe (decision #144, 1.4.4): the page put in the zoom-200 state (200% browser
   * zoom at the desktop size), its text compared with the run's own layout, then put back.
   */
  | ({ kind: "text-resize" } & TextComparison)
  /**
   * The text-spacing probe (decision #144, 1.4.12): the page put in the text-spacing state (the
   * 1.4.12 line, paragraph, letter and word spacing, `WCAG_TEXT_SPACING`), its text compared with
   * the run's own layout, then put back.
   */
  | ({ kind: "text-spacing" } & TextComparison)
  /**
   * The clock-advance probe (decision #103, 2.2.1): the page loaded again in a context of its own,
   * with Playwright's fake clock, and its own timers fast-forwarded to 1, 5, 20, 60 and 120 minutes,
   * then every 2 hours to 20 hours, stopping at the first checkpoint where something changed. Only
   * the page's timers move; the server's don't. The page under test is never touched.
   * - stopped: `change` at the first checkpoint with a change, `limit` when nothing changed by 20 h;
   * - elapsedMs: the fake time from the end of the load to that checkpoint (or to 20 h, at the limit);
   * - sinceMs: the checkpoint before it, where nothing had changed yet: the change came in between;
   * - changes: what changed. No URL is kept, and every text in it is scrubbed;
   * - diff: the scrubbed tree diff of the fresh page from the load to the change; absent for a
   *   navigation (a new document) and at the limit.
   */
  | {
      kind: "time-limit";
      stopped: "change" | "limit";
      elapsedMs: number;
      sinceMs: number;
      changes: TimeLimitChange[];
      diff?: TreeDiff;
      evidence: EvidenceRef[];
    }
  /**
   * The view's consequence tags (decision #104, 3.3.4): the controls that would pay or delete, and
   * the forms that take card details, read from the view as it is. Nothing is pressed or focused:
   * the risk guard stops every step that would activate one. The executor adds it to the first
   * observation of each view state in a run that has a tag, and to no other.
   * - controls: the visible buttons, links and menu items whose name gets a `pay` or `delete` floor
   *   from the risk guard (`via: "name"`), and the control that submits a form with a card field
   *   (`via: "card-form"`, risk `pay`); one entry per control;
   * - forms: every form that holds a tagged control or a card field, with its card fields and its
   *   checkboxes (a confirmation checkbox is one way to meet 3.3.4).
   * Only keys of the view, roles and scrubbed names are kept, never a value.
   */
  | { kind: "consequence"; controls: ConsequenceControl[]; forms: ConsequenceForm[] }
  /**
   * The input-change probe (decision #96, 3.2.2): each select, radio group and checkbox of the view,
   * reached with Tab, changed with one key, watched for a change of context, and put back by
   * keyboard. Keys are the view's.
   * - changes: the controls it changed, in document order;
   * - skipped: the controls it didn't change, and why;
   * - navigated: a change loaded a new document, so the probe stopped there and the page couldn't be
   *   put back. Absent otherwise: every value was put back and checked (the probe throws when not);
   * - contextNotWatched: as on the tab sequence.
   */
  | { kind: "input-change"; changes: InputChange[]; skipped: InputSkip[]; navigated?: true; contextNotWatched?: true; evidence: EvidenceRef[] }
  /**
   * The wave 2 probes (decision #190), each typed in its card's own file. Each probe throws until
   * its card builds it, so no observation holds one yet: motion-watch (2.2.2, card 5),
   * character-keys (2.1.4, card 6), pointer-cancel (2.5.2, card 7) and device-motion (2.5.4, card 8).
   */
  | MotionWatchProbe
  | CharacterKeysProbe
  | PointerCancelProbe
  | DeviceMotionProbe
  | SpeechProbe
  | MediaFramesProbe;

/**
 * Why the speech-check probe didn't transcribe a media element (decision #275):
 * - no-sound: the media facts say it has no sound;
 * - no-source: it has no source to play;
 * - live: it is a live stream or a MediaStream, which the probe doesn't record;
 * - not-a-file: its source is not a file the browser fetched whole or holds in the page (a
 *   MediaSource or blob URL, which the page builds from pieces);
 * - no-control: no control Vedilo can reach starts it (it has no native controls, and no button
 *   named "Play" is near it);
 * - control-leaves-page: every button named "Play" near it submits a form or is in a link, so
 *   nothing was pressed (the probe only reads);
 * - not-reached: Tab didn't put focus on its control, so no key was pressed;
 * - autoplay-blocked: the browser refused to play it after Space on its control (the page reported
 *   a NotAllowedError, which is what the autoplay policy gives);
 * - not-started: Space on its control, with focus confirmed on it, didn't start it;
 * - media-error: the browser couldn't decode or load it;
 * - no-response: the browser's copy of the file couldn't be read: not in its recent requests, still
 *   loading after the wait, or only part of the file;
 * - too-large: the file is over the probe's size cap, so it wasn't read;
 * - bad-data-url: its data: URL doesn't decode (no comma, or base64 that isn't);
 * - not-decoded: ffmpeg found no audio it could read in the file;
 * - no-recorded-transcript: no recorded transcript for this audio, and whisper-cli wasn't used to
 *   make one (replay mode, or whisper-cli or its model isn't installed);
 * - transcriber-failed: ffmpeg or whisper-cli failed or ran out of time;
 * - past-limit: past the probe's cap on elements.
 */
export const SPEECH_NOT_TESTED_REASONS = [
  "no-sound", "no-source", "live", "not-a-file", "no-control", "control-leaves-page", "not-reached", "autoplay-blocked", "not-started", "media-error", "no-response", "too-large", "bad-data-url", "not-decoded",
  "no-recorded-transcript", "transcriber-failed", "past-limit",
] as const;
export type SpeechNotTestedReason = (typeof SPEECH_NOT_TESTED_REASONS)[number];

/**
 * One audio or video element the speech-check probe tried (decision #275). No transcript text, URL
 * or byte of the media is stored: only whether speech was found, how much and when.
 * - tag, index and key: the element, as in the media facts (`ViewFacts.media`); key is absent when
 *   it isn't in the tree;
 * - control: what Space was pressed on: the element's own controls, or a button named "Play" near it;
 * - playedMs: how far it played while the probe watched;
 * - durationMs: its length, null when the browser doesn't know it;
 * - transcribedMs: the length of the audio transcribed; partial is set when that is less than the
 *   whole (the probe's length cap);
 * - speech: "found" when the transcript has at least two words the model is sure of, "none" when the
 *   audio is silent or the transcript has no word, "unclear" when it has only words the model isn't
 *   sure of (what it makes of music or noise);
 * - words, firstWordMs and lastWordMs: the words it is sure of and when the first starts and the last
 *   ends, in ms from the start of the media. Only when speech is "found". A recorded transcript and
 *   one whisper-cli makes in the run give the same fields, so a replay gives the same result;
 * - notTested: why it wasn't transcribed. The other transcript fields are then absent.
 */
export interface SpeechElement {
  tag: "audio" | "video";
  index: number;
  key?: string;
  control?: { key: string; kind: "own-controls" | "play-button" };
  playedMs: number;
  durationMs: number | null;
  transcribedMs?: number;
  partial?: true;
  speech?: "found" | "none" | "unclear";
  words?: number;
  firstWordMs?: number;
  lastWordMs?: number;
  notTested?: SpeechNotTestedReason;
}

/** The speech-check probe (decision #275): each audio and video element of the top document, up to its cap, played by keyboard and transcribed. */
export interface SpeechProbe {
  kind: "speech";
  elements: SpeechElement[];
  evidence: EvidenceRef[];
}

/**
 * Why the frame sampler stopped (decision #272): every time was sampled (`done`); the element has no
 * data and isn't loading any (`no_data`, as with `preload="none"`: the sampler doesn't load it); it has
 * no end to seek in, as a live stream (`live`); it has no picture (`no_picture`: an <audio>, or a video
 * with no video track); its picture can't be read, because it comes from another origin without CORS
 * (`cross_origin`); it can't be sought to the time, as when its server doesn't answer range requests
 * (`not_seekable`: its picture would stay at another time than the frame says); the wait ran out; or
 * it is gone. Every stop but `done` can come with fewer frames than asked, or none.
 */
export type MediaFramesStop = "done" | "no_data" | "live" | "no_picture" | "cross_origin" | "not_seekable" | "timeout" | "gone";

/** One sampled frame as a result keeps it (decision #285): what the model call is keyed on (decision #272), never the picture. */
export interface MediaFrameRef {
  /** f1, f2, … in time order. */
  id: string;
  /** The media time it was sought to, in seconds. */
  timeSec: number;
  mediaType: "image/jpeg";
  /** The JPEG's size and sha-256. */
  bytes: number;
  sha256: string;
}

/**
 * One video element the media-frames probe looked at (decision #285). No picture, URL or page text
 * is stored: the frames are refs. The pictures are held in memory for the run's checks only
 * (capture's `heldMediaFrames`) and written only to an evidence store that keeps screenshots.
 * - tag, index and key: the element, as in the media facts; key is absent when it isn't in the tree;
 * - sound: whether it has sound, as the media facts read it: an input of the model questions;
 * - times: where the sample times came from: `speech`, spread over the speech that the speech-check
 *   probe of the same flow found in it, from its first word to its last (speechFromMs, speechToMs);
 *   else `interval`, 0 and every 2 s;
 * - frames: the frames taken, in time order; stop: why sampling ended; dropped: frames that didn't
 *   fit the size cap even at the lowest quality and were not kept;
 * - notSampled: why nothing was sampled: it is live, has no source, or is past the probe's cap.
 */
export interface SampledVideo {
  tag: "video";
  index: number;
  key?: string;
  sound: boolean | "unknown";
  times: "speech" | "interval";
  speechFromMs?: number;
  speechToMs?: number;
  frames: MediaFrameRef[];
  stop?: MediaFramesStop;
  dropped?: number;
  notSampled?: "live" | "no-source" | "past-limit";
}

/** The media-frames probe (decision #285): still frames of each video element of the top document, up to its cap. */
export interface MediaFramesProbe {
  kind: "media-frames";
  elements: SampledVideo[];
  evidence: EvidenceRef[];
}

/**
 * A change of context that a key press, or focus landing on an element, caused (decision #96). It
 * is set only when one happened, and each part is absent when it didn't happen.
 * - url: the top page's URL changed. `newDocument` is false when the page changed it itself (a
 *   fragment or the history API) and no new document loaded. No URL is kept;
 * - newPages: how many new pages or popups opened (the probe closes them);
 * - focus: focus moved without a key press, from the element the key put it on to `to` (keys of the
 *   view; `to` is the root's key when focus went to the document, null when the element isn't in
 *   the view). Focus that moves into the element it landed on isn't a change;
 * - submitted: a form was sent (a submit event whose default the page let happen, or a navigation
 *   that posts);
 * - submitHandled: a submit event whose default the page prevented, handling the submit in the page
 *   (as Turbo or a fetch does), and no form was sent. On its own it is no change of context, and
 *   the checks are inconclusive on it;
 * - unconfirmed: set when a change the document survived couldn't be tied to the press, which the
 *   probe made again from where it started (a page timer can change the context at any time):
 *   - not-reproduced: the same press didn't change the context the same way again;
 *   - page-acts-alone: in a wait with no key pressed, the page moved focus, opened a page, submitted
 *     or changed its URL by itself;
 *   - not-replayed: the probe couldn't make the press again (Tab didn't get back to where it started).
 *   A change that loaded a new document can't be made again and never has it.
 */
export interface ContextChange {
  url?: { sameOrigin: boolean; newDocument: boolean };
  newPages?: number;
  focus?: { from: string; to: string | null };
  submitted?: true;
  submitHandled?: true;
  unconfirmed?: "not-reproduced" | "page-acts-alone" | "not-replayed";
}

export type InputControl = "select" | "radio" | "checkbox";

/**
 * One control the input-change probe changed (decision #96). `press` is the key that changed it:
 * Space on a checkbox, ArrowDown or ArrowUp on a select or a radio group. `changed` is false when
 * the key left the value as it was. `described` is true when the control has an accessible
 * description, which may warn of what the change does.
 */
export interface InputChange extends LayoutItem {
  control: InputControl;
  press: string;
  changed: boolean;
  described: boolean;
  contextChange?: ContextChange;
}

/**
 * A control the input-change probe didn't change (decision #96), and why:
 * - not-reached: Tab didn't put focus on it;
 * - cannot-put-back: no key puts its value back (a radio group with nothing checked, a select with
 *   a disabled option, or none, selected, or with no other option to move to);
 * - stopped: an earlier change loaded a new document;
 * - cap: past the probe's limit of controls.
 */
export interface InputSkip extends LayoutItem {
  control: InputControl;
  reason: "not-reached" | "cannot-put-back" | "stopped" | "cap";
}

/** A control the consequence tagging found (decision #104). `formKey` is the form it is in, a key of `forms`. */
export interface ConsequenceControl extends LayoutItem {
  risk: "pay" | "delete";
  via: "name" | "card-form";
  formKey?: string;
  /** aria-haspopup on the element, other than "false": it opens a menu or dialog first. Null when it couldn't be read. */
  hasPopup: boolean | null;
}

/** A form the consequence tagging found (decision #104): its fields with a `cc-*` autocomplete token, and its checkboxes. */
export interface ConsequenceForm extends LayoutItem {
  cardFields: LayoutItem[];
  checkboxes: LayoutItem[];
}

/**
 * One change the clock-advance probe saw (decision #103). Keys are the fresh page's, not the page
 * under test's; texts are scrubbed and capped.
 * - navigation: the top frame navigated or its URL changed (a reload, a redirect, a route change);
 *   only whether it stayed on the page's origin is kept;
 * - dialog: a dialog, alertdialog or alert appeared (an alert also when its text appeared), with its
 *   name, text and the controls in it;
 * - native-dialog: the page opened a browser alert, confirm or prompt (it is dismissed);
 * - field-cleared: a field that had a value on load has none.
 */
export type TimeLimitChange =
  | { kind: "navigation"; sameOrigin: boolean }
  | { kind: "dialog"; role: "dialog" | "alertdialog" | "alert"; key: string; name: string; text: string; controls: { role: string; name: string }[] }
  | { kind: "native-dialog"; type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string }
  | { kind: "field-cleared"; key: string; role: string; name: string };

/**
 * What the reflow and orientation probes share (decision #143). The view of their observation is the
 * page as the probe found it, in the run's own layout; the page in the other state is only in
 * `evidence`, so no check that reads the view, and no model check, is fed it.
 * - state: the state compared with the run's own; the check's result carries it;
 * - runLayout: the run's layout size, in CSS px, which the page was put back to and checked at;
 * - reached and problems: whether `stateReached` measured the page in `state`, and why not. A page
 *   that didn't get there has no comparison: `overflow`, `lost` and `addedControls` are empty, and
 *   judgment must call it inconclusive, never a pass;
 * - lost: text, controls and images shown in the run's layout, both before and after the probe,
 *   and not shown in `state`: gone from the tree, or parked outside the view (keys of the view; the
 *   outermost only);
 * - addedControls: controls shown in `state` and not in the run's layout, which may reveal what
 *   was lost (keys of the snapshot in `evidence`).
 */
export interface LayoutComparison {
  state: RunState;
  runLayout: { width: number; height: number };
  reached: boolean;
  problems: string[];
  lost: string[];
  addedControls: LayoutItem[];
  evidence: EvidenceRef[];
}

/** One piece of content a layout probe names: text, a control or an image. `name` is scrubbed and cut to 80 characters. */
export interface LayoutItem {
  key: string;
  role: string;
  name: string;
}

/**
 * Content past an edge at 320 px (decision #143), a key of the snapshot in the probe's `evidence`.
 * - page: past the page's edge, and the page scrolls sideways to it;
 * - clipped: past the page's edge where the page hides what overflows (`overflow-x: hidden` or
 *   `clip` on the root, or on the body when the root's is visible), so it can't be scrolled to;
 * - fixed: past the view's edge in a box fixed to the view that starts inside it, so scrolling can't bring it in;
 * - region: past the edge of a box of its own that scrolls sideways (`regionKey`, when the box is in the tree).
 * Content in a box wholly past the view's edge that the page doesn't scroll to (a closed drawer) is
 * none of these: the reflow probe counts it in `offscreen`.
 * `past` is how far past the edge, in CSS px. `preformatted` is text inside `pre` or `code`.
 */
export interface LayoutOverflow extends LayoutItem {
  where: "page" | "clipped" | "fixed" | "region";
  regionKey?: string;
  past: number;
  preformatted: boolean;
}

/**
 * What the text-resize and text-spacing probes found (decision #144). The probe measures the same
 * text nodes of the view three times: in the run's own layout, in `state`, and once it is put back.
 * Only text shown in both run-layout reads counts, so text that changes on its own (a timer, a
 * rotating banner) isn't tied to the state. Keys are the view's; the page's tree in the state is
 * only in `evidence`, so no check that reads the view, and no model check, is fed it.
 * - state, runLayout, reached and problems: as for the layout probes (`LayoutComparison`). A page
 *   that didn't get into the state has no comparison: every count is 0 and every list is empty, and
 *   judgment must call it inconclusive, never a pass;
 * - compared: how many texts were measured in the state;
 * - clipped: text that a box, or the view's edge, cuts off in the state and not in the run's layout;
 * - overlaps: pairs of texts that overlap in the state and not in the run's layout;
 * - hidden: how many texts shown in the run's layout aren't shown in the state (no box, or not visible);
 * - unsteady: how many texts changed between the two run-layout reads, and so aren't counted;
 * - notCompared: how many texts the probe couldn't compare: the page replaced them during the
 *   probe, or they were past the probe's cap.
 */
export interface TextComparison {
  state: RunState;
  runLayout: { width: number; height: number };
  reached: boolean;
  problems: string[];
  compared: number;
  clipped: TextClip[];
  overlaps: TextOverlap[];
  hidden: number;
  unsteady: number;
  notCompared: number;
  evidence: EvidenceRef[];
}

/**
 * Text cut off in a text probe's state (decision #144), a key of the view. `hiddenShare` is the
 * share of its area (0 to 1) not shown. `by` is what cuts it off: `box`, an element that hides its
 * overflow; `view`, the edge of a page that hides its overflow, or of the view for text in a box
 * fixed to it, which no scroll brings in.
 */
export interface TextClip extends LayoutItem {
  hiddenShare: number;
  by: "box" | "view";
}

/** Two texts that overlap in a text probe's state (decision #144), in document order; `area` is how much, in square CSS px. */
export interface TextOverlap {
  first: LayoutItem;
  second: LayoutItem;
  area: number;
}

/** The flashes of one kind (general or red) the flash-record probe counted. */
export interface FlashSummary {
  /** The most flashes any one part of the view had in any one second. */
  worstPerSecond: number;
  /** The largest share (0 to 1) of any 341 by 256 CSS px field that parts with more than three flashes in one same second covered. */
  area: number;
  /**
   * The largest share like `area` where those parts also flashed together: the mean brightness (or
   * colour, for red) of the parts that changed had more than three flashes in that second,
   * `perSecond` of them, scaled by how much of their change added up. Moving
   * content (scrolling text, a pan) makes each part change out of step with the next, which gives
   * `area` but not this. Both are 0 when no field over a quarter flashed together.
   */
  together: { perSecond: number; area: number };
  /** Where the second that gave `together.area` (else `area`, else `worstPerSecond`) starts, in ms from the first frame. Absent when nothing flashed. */
  peakAtMs?: number;
}

export type WidgetKind = "tablist" | "listbox" | "combobox" | "menu-button";

/** One key the widget-keys probe pressed, and what the page exposed after it. */
export interface WidgetPress {
  /** As Playwright names it: ArrowDown, Home, Alt+ArrowDown, Enter, Escape. */
  press: string;
  /** The focused node's key after it. */
  focus: string;
  /** The node the focused element's aria-activedescendant points to, when it is in the tree. */
  activeDescendant?: string;
  /** The items with aria-selected="true" after it. */
  selected: string[];
  /** The opener's exposed expanded state after it: combobox and menu button only, null when it exposes none. */
  expanded?: boolean | null;
}

/** What a combobox's or menu button's opener key showed, and whether Escape closed it again. */
export interface WidgetPopup {
  opened: boolean;
  /** The key that showed it: Alt+ArrowDown or ArrowDown on a combobox, Enter or ArrowDown on a menu button. */
  openedWith?: string;
  /** The outermost nodes it added (a listbox, a menu). */
  keys: string[];
  expandedBefore: boolean | null;
  expandedOpen: boolean | null;
  expandedClosed: boolean | null;
  closedWithEscape: boolean;
}

export interface TargetRef {
  role: string;
  name: string;
  text?: string;
}

export interface StepAction {
  type: "keyboard" | "pointer" | "type";
  keys?: string[];
  /** Typed text. Scrubbed before anything is persisted. */
  text?: string;
}

/** Phase 2: one thing the screen reader said. */
export interface Utterance {
  text: string;
  at: string;
}

export interface Environment {
  browser: string;
  userAgent: string;
  viewport: { width: number; height: number };
  locale: string;
  timezone: string;
  featureFlags: string[];
  /** The run state the page was in (states.ts). Absent for a run that set none, as every run before states was. */
  state?: RunState;
}

export interface Observation {
  context: {
    runId: string;
    flowId: string;
    stepId: string;
    scenario: string;
    intent: string;
    action?: StepAction;
    target?: TargetRef;
    timestamp: string;
  };
  browser: {
    before?: A11ySnapshot;
    after: A11ySnapshot;
    diff?: TreeDiff;
    reading?: ReadingStream;
    settle?: SettleResult;
    probes: ProbeResult[];
    evidence: EvidenceRef[];
    /** What the view-facts probe read from the DOM (decision #93). Absent when it didn't run. */
    facts?: ViewFacts;
  };
  /** Empty in phase 1. */
  assistiveTechnology: { utterances: Utterance[] };
  environment: Environment;
}
