// Read-only facts about the page that the accessibility tree doesn't carry: the URLs of scripts and
// frames, and which of a given set of class names are present. The executor's auth-wall guard reads
// them. Nothing here changes the page or sends input.

import type { Page } from "playwright";

export interface PageResources {
  url: string;
  scriptUrls: string[];
  frameUrls: string[];
  /** The class names from `classNames` that some element carries. */
  classesPresent: string[];
}

export async function pageResources(page: Page, classNames: string[]): Promise<PageResources> {
  const read = await page.evaluate((names: string[]) => ({
    scriptUrls: Array.from(document.scripts, (script) => script.src).filter(Boolean),
    frameUrls: Array.from(document.querySelectorAll("iframe"), (frame) => frame.src).filter(Boolean),
    classesPresent: names.filter((name) => document.getElementsByClassName(name).length > 0),
  }), classNames);
  return { url: page.url(), ...read, frameUrls: [...new Set([...read.frameUrls, ...page.frames().map((frame) => frame.url()).filter((url) => url && url !== "about:blank" && url !== page.url())])] };
}
