// Media alternatives in the view facts (decision #172): for each audio and video element of the top
// document, its text tracks (kind, language, whether labelled; never a src or a label's text), whether
// it is live, whether it has sound and a picture, and the links, buttons and ARIA references near it
// that may lead to a transcript, captions or a described version, as keys of the tree. One
// Runtime.evaluate reads the page and hands back the elements to key; one Runtime.getProperties and
// one DOM.describeNode per element turn them into tree keys. It runs only on a page with media, sends
// no input and changes nothing on the page: no media is played, loaded or seeked.

import type { Page } from "playwright";
import type { MediaAlternativesFacts, MediaElementFacts, MediaTrackFacts } from "@vedilo/shared";
import { cdpSession, release } from "./cdp.ts";
import type { CapturedTree } from "./snapshot.ts";

/**
 * The Chromium launch arguments the media facts need: AudioVideoTracks lists a file's audio and video
 * tracks, so a video's sound is known (decision #172). Without it a video with no decoded sound reads
 * unknown, and the 1.2.2, 1.2.3 and 1.2.5 rules read inconclusive.
 */
export const MEDIA_LAUNCH_ARGS: readonly string[] = ["--enable-blink-features=AudioVideoTracks"];

const MAX_MEDIA = 20;
const MAX_TRACKS = 20;
const MAX_NEARBY = 10;
const MAX_REFERENCES = 10;
/** A language tag's shape; anything else in `srclang` is page text and isn't kept. */
const LANGUAGE_SHAPE = /^[A-Za-z0-9]{1,8}(-[A-Za-z0-9]{1,8})*$/;
const TRACK_KINDS = new Set<MediaTrackFacts["kind"]>(["subtitles", "captions", "descriptions", "chapters", "metadata"]);

interface InPageTrack {
  kind: string;
  language: string;
  labelled: boolean;
  empty: boolean;
}

/** One media element as the page function reads it. Element numbers point into the array handed back with it. */
interface InPageMedia extends Omit<MediaElementFacts, "key" | "tracks" | "nearby" | "describedBy" | "details"> {
  element: number;
  tracks: InPageTrack[];
  nearby: number[];
  describedBy: number[];
  details: number[];
}

interface InPageResult {
  media: InPageMedia[];
  notRead: number;
}

/**
 * Runs in the page. Returns an array: its first item the facts as JSON, the rest the elements they
 * number, so each can be turned into a tree key. Reads properties and attributes only.
 */
function inPage(options: { maxMedia: number; maxTracks: number; maxNearby: number; maxReferences: number }): unknown[] {
  const SECTION_TAGS = new Set(["figure", "section", "article", "aside", "nav", "main", "header", "footer", "details", "dialog"]);
  const SECTION_ROLES = new Set(["figure", "region", "article", "complementary", "navigation", "main", "banner", "contentinfo", "dialog", "alertdialog"]);
  const ACTION = "a[href], area[href], button, summary, input[type=button i], input[type=submit i], input[type=reset i], input[type=image i], [role~=link], [role~=button]";
  const elements: Element[] = [];
  const numberOf = (element: Element) => {
    elements.push(element);
    return elements.length;
  };
  const parentOf = (node: Element): Element | null => node.parentElement ?? ((node.getRootNode() as ShadowRoot).host ?? null);
  const firstRole = (element: Element) => (element.getAttribute("role") ?? "").trim().toLowerCase().split(/\s+/)[0] ?? "";
  const isSection = (element: Element) => SECTION_TAGS.has(element.localName) || SECTION_ROLES.has(firstRole(element));
  /** Every element under `root`, open shadow roots included, in tree order. */
  const within = (root: Element | ShadowRoot, selector: string, out: Element[] = []): Element[] => {
    for (const element of Array.from(root.querySelectorAll("*"))) {
      if (element.matches(selector)) out.push(element);
      if (element.shadowRoot) within(element.shadowRoot, selector, out);
    }
    return out;
  };
  const referenced = (element: Element, attribute: string) => {
    const root = element.getRootNode() as Document | ShadowRoot;
    const ids = (element.getAttribute(attribute) ?? "").split(/\s+/).filter((id) => id !== "");
    return [...new Set(ids)].flatMap((id) => {
      const target = root.getElementById?.(id) ?? null;
      return target ? [target] : [];
    });
  };

  const all = Array.from(document.querySelectorAll("audio, video")) as HTMLMediaElement[];
  const media = all.slice(0, options.maxMedia).map((el, index): InPageMedia => {
    const tag = el.localName as "audio" | "video";
    const source = el.srcObject;
    const stream = typeof MediaStream !== "undefined" && source instanceof MediaStream ? source : null;
    const tracked = el as HTMLMediaElement & { audioTracks?: { length: number }; videoTracks?: { length: number }; webkitAudioDecodedByteCount?: number };
    let hasAudio: boolean | "unknown" = "unknown";
    let hasVideo: boolean | "unknown" = tag === "audio" ? false : "unknown";
    if (stream) {
      hasAudio = stream.getAudioTracks().length > 0;
      if (tag === "video") hasVideo = stream.getVideoTracks().length > 0;
    } else if (el.readyState >= HTMLMediaElement.HAVE_METADATA) {
      if (tracked.audioTracks) hasAudio = tracked.audioTracks.length > 0;
      if (tag === "video") hasVideo = tracked.videoTracks ? tracked.videoTracks.length > 0 : (el as HTMLVideoElement).videoWidth > 0;
    }
    // Decoded audio bytes show there is sound, with or without the AudioVideoTracks feature.
    if (hasAudio !== true && (tracked.webkitAudioDecodedByteCount ?? 0) > 0) hasAudio = true;

    const trackElements = Array.from(el.children).filter((child): child is HTMLTrackElement => child.localName === "track");
    const empty = new Set(trackElements.filter((track) => (track.getAttribute("src") ?? "").trim() === "").map((track) => track.track));
    const tracks = Array.from(el.textTracks).slice(0, options.maxTracks).map((track) => ({ kind: track.kind, language: track.language, labelled: track.label.trim() !== "", empty: empty.has(track) }));

    let section: Element | null = parentOf(el);
    while (section && !isSection(section)) section = parentOf(section);
    const scope = section ?? document.body ?? document.documentElement;
    const actions = within(scope, ACTION).filter((action) => !el.contains(action));

    const hidden = el.closest('[aria-hidden="true" i]') !== null || ["none", "presentation"].includes(firstRole(el));
    const noSource = !stream && (el.networkState === HTMLMediaElement.NETWORK_EMPTY || el.networkState === HTMLMediaElement.NETWORK_NO_SOURCE);
    return {
      tag,
      index,
      element: numberOf(el),
      controls: el.controls,
      autoplay: el.autoplay,
      muted: el.muted,
      loop: el.loop,
      hidden,
      noSource,
      stream: stream !== null,
      live: stream !== null || el.duration === Infinity,
      hasAudio,
      hasVideo,
      tracks,
      // A sectioning tag, or the landmark role: never the tag of another element, which the page names.
      section: !section ? "body" : SECTION_TAGS.has(section.localName) ? section.localName : `role=${firstRole(section)}`,
      nearby: actions.slice(0, options.maxNearby).map(numberOf),
      nearbyNotRead: Math.max(0, actions.length - options.maxNearby),
      describedBy: referenced(el, "aria-describedby").slice(0, options.maxReferences).map(numberOf),
      details: referenced(el, "aria-details").slice(0, options.maxReferences).map(numberOf),
    };
  });
  const result: InPageResult = { media, notRead: Math.max(0, all.length - options.maxMedia) };
  return [JSON.stringify(result), ...elements];
}

/** The in-page function as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
const IN_PAGE_SOURCE = `function (...args) { const __name = (target) => target; return (${inPage.toString()}).apply(this, args); }`;

/**
 * Reads the media alternatives of the view's top document. `tree` is the view's tree, which the
 * elements are keyed by. readViewFacts calls it only for a page that has audio or video.
 */
export async function readMediaAlternatives(page: Page, tree: CapturedTree): Promise<MediaAlternativesFacts> {
  const cdp = await cdpSession(page);
  const group = `vedilo-media-${Math.random().toString(36).slice(2)}`;
  try {
    const options = { maxMedia: MAX_MEDIA, maxTracks: MAX_TRACKS, maxNearby: MAX_NEARBY, maxReferences: MAX_REFERENCES };
    const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression: `(${IN_PAGE_SOURCE})(${JSON.stringify(options)})`, objectGroup: group, returnByValue: false });
    if (exceptionDetails || !result.objectId) throw new Error(`media facts failed in the page: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? "no result"}`);
    const { result: items } = await cdp.send("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
    const at = new Map(items.flatMap((item) => (/^\d+$/.test(item.name) && item.value ? [[Number(item.name), item.value] as const] : [])));
    const raw = JSON.parse(String(at.get(0)?.value ?? "null")) as InPageResult | null;
    if (!raw) throw new Error("media facts failed in the page: no facts");
    // Each element number to its tree key, when it is in the tree.
    const keys = new Map<number, string>();
    await Promise.all(
      [...at].map(async ([number, object]) => {
        if (number === 0 || !object.objectId) return;
        const described = await cdp.send("DOM.describeNode", { objectId: object.objectId }).catch(() => null);
        const key = described ? tree.keyForBackendId.get(described.node.backendNodeId) : undefined;
        if (key !== undefined) keys.set(number, key);
      }),
    );
    const neighbour = (number: number) => {
      const key = keys.get(number);
      return key === undefined ? {} : { key };
    };
    const elements: MediaElementFacts[] = raw.media.map(({ element, tracks, nearby, describedBy, details, ...rest }) => {
      const key = keys.get(element);
      return {
        ...rest,
        ...(key === undefined ? {} : { key }),
        tracks: tracks.map((track) => ({
          kind: TRACK_KINDS.has(track.kind as MediaTrackFacts["kind"]) ? (track.kind as MediaTrackFacts["kind"]) : "metadata",
          srclang: track.language.length <= 35 && LANGUAGE_SHAPE.test(track.language) ? track.language : null,
          labelled: track.labelled,
          empty: track.empty,
        })),
        nearby: nearby.map(neighbour),
        describedBy: describedBy.map(neighbour),
        details: details.map(neighbour),
      };
    });
    return { elements, elementsNotRead: raw.notRead };
  } finally {
    await release(cdp, group);
  }
}
