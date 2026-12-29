// The view-facts probe (decision 0060): one read-only look at the top document for what the
// accessibility snapshot doesn't hold: the title, the language on <html>, each audio and video
// element's playback state and the in-page links. It sends no input and changes nothing on the page.
// When media is playing with sound it reads again after 3 s, so judgment can tell whether the sound
// lasts more than 3 s. Media sources are never read; the title and link texts are scrubbed.

import type { Page } from "playwright";
import type { MediaFacts, PageFacts, ViewFacts } from "@ally-ai/shared";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { scrubText } from "./scrub.ts";
import { captureTree } from "./snapshot.ts";
import { readingStream } from "./walker.ts";

/** How long sound must last before 1.4.2 applies, and so how long the probe waits to read again. */
export const AUDIO_RESAMPLE_MS = 3000;
const MAX_SKIP_LINKS = 20;
const MAX_TEXT = 80;

type MediaState = NonNullable<MediaFacts["later"]>;

const audible = (media: { paused: boolean; muted: boolean; volume: number; ended: boolean }) => !media.paused && !media.ended && !media.muted && media.volume > 0;

/** Reads the page facts. `resampleMs` is the wait before the second read of media playing with sound. */
export async function readViewFacts(page: Page, { resampleMs = AUDIO_RESAMPLE_MS }: { resampleMs?: number } = {}): Promise<ViewFacts> {
  const raw = await page.evaluate(
    ({ maxLinks }) => {
      const root = document.documentElement;
      const media = Array.from(document.querySelectorAll("audio, video")).map((element) => {
        const el = element as HTMLMediaElement;
        const duration = Number.isFinite(el.duration) ? el.duration : null;
        return {
          tag: el.tagName.toLowerCase() as "audio" | "video",
          autoplay: el.autoplay,
          paused: el.paused,
          muted: el.muted,
          volume: el.volume,
          loop: el.loop,
          duration,
          stream: el.duration === Infinity,
          controls: el.controls,
          currentTime: el.currentTime,
          ended: el.ended,
          readyState: el.readyState,
          played: Array.from({ length: el.played.length }, (_, range) => el.played.end(range) - el.played.start(range)).reduce((sum, seconds) => sum + seconds, 0),
        };
      });
      const links = Array.from(document.querySelectorAll("a[href]"));
      const skipLinks = links
        .map((link, linkIndex) => ({ link, linkIndex, href: link.getAttribute("href") ?? "" }))
        .filter(({ href }) => href.startsWith("#"))
        .slice(0, maxLinks)
        .map(({ link, linkIndex, href }) => {
          let fragment = href.slice(1);
          try {
            fragment = decodeURIComponent(fragment);
          } catch {
            // A malformed escape: look the fragment up as written.
          }
          const targetExists = fragment !== "" && (document.getElementById(fragment) !== null || document.getElementsByName(fragment).length > 0);
          return { text: (link.textContent ?? "").replace(/\s+/g, " ").trim(), fragment, targetExists, linkIndex };
        });
      return {
        title: document.title.replace(/\s+/g, " ").trim(),
        hasTitleElement: document.querySelector("title") !== null,
        lang: root.getAttribute("lang"),
        xmlLang: root.getAttribute("xml:lang"),
        media,
        skipLinks,
        linkCount: links.length,
      };
    },
    { maxLinks: MAX_SKIP_LINKS },
  );

  const media: MediaFacts[] = raw.media;
  const playing = media.flatMap((entry, index) => (audible(entry) ? [index] : []));
  if (playing.length > 0) {
    // A measurement wait, not input: the page plays on its own while the probe waits.
    await page.waitForTimeout(resampleMs);
    const later = await page.evaluate((indexes) => {
      const all = Array.from(document.querySelectorAll("audio, video")) as HTMLMediaElement[];
      return indexes.map((index) => {
        const el = all[index];
        if (!el) return null;
        const played = Array.from({ length: el.played.length }, (_, range) => el.played.end(range) - el.played.start(range)).reduce((sum, seconds) => sum + seconds, 0);
        return { paused: el.paused, muted: el.muted, volume: el.volume, currentTime: el.currentTime, ended: el.ended, played };
      });
    }, playing);
    playing.forEach((index, at) => {
      const state: MediaState | null = later[at] ?? null;
      if (state) media[index]!.later = state;
    });
  }

  const pageFacts: PageFacts = {
    title: scrubText(raw.title),
    hasTitleElement: raw.hasTitleElement,
    lang: raw.lang === null ? null : scrubText(raw.lang.slice(0, MAX_TEXT)),
    xmlLang: raw.xmlLang === null ? null : scrubText(raw.xmlLang.slice(0, MAX_TEXT)),
    media,
    skipLinks: raw.skipLinks.map((link) => ({ ...link, text: scrubText(link.text.slice(0, MAX_TEXT)), fragment: scrubText(link.fragment.slice(0, MAX_TEXT)) })),
    linkCount: raw.linkCount,
  };
  return { page: pageFacts };
}

/** The view-facts plan probe: the view as it is (snapshot and reading stream) with its facts. Sends no input. */
export async function observeViewFacts(page: Page, context: ObserveContext, options: { resampleMs?: number } = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const facts = await readViewFacts(page, options);
  const tree = await captureTree(page);
  const reading = readingStream(tree.snapshot);
  const prefix = `${context.flowId}-${stepId}`;
  const evidence = [
    await context.evidence.putSnapshot(`${prefix}-after.json`, tree.snapshot),
    await context.evidence.putJson("reading_stream", `${prefix}-reading.json`, reading),
  ];
  const browser = { after: tree.snapshot, reading, probes: [], evidence, facts };
  return { observation: stepObservation(context, stepId, "read the page's title, language, media and in-page links", browser), tree };
}
