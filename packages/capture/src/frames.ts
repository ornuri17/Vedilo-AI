// The frames of a page, for reading them into the snapshot (decision 0051). Same-process frames are
// reached through the page's own CDP session; a frame Chromium runs in another process (a
// cross-site frame under site isolation) only through its own. Nothing here changes the page.

import type { CDPSession, Frame, Page } from "playwright";
import type { FrameEntry } from "@ally-ai/shared";
import { scrubText } from "./scrub.ts";

/** Frames inside frames inside frames inside frames are read; a fifth level is listed, not read. */
export const MAX_FRAME_DEPTH = 4;
/** Frames read per page; the rest are listed, not read. */
export const MAX_FRAMES = 30;

export interface FrameInfo {
  id: string;
  parentId?: string;
  url: string;
  /** Set when the frame's page didn't load; the frame then shows an error page. */
  unreachableUrl?: string;
  /** The session that reaches the frame's DOM and tree. */
  session: CDPSession;
}

interface CdpFrameTree {
  frame: { id: string; parentId?: string; url: string; unreachableUrl?: string };
  childFrames?: CdpFrameTree[];
}

function collect(tree: CdpFrameTree, session: CDPSession, into: Map<string, FrameInfo>, skip?: string) {
  const { id, parentId, url, unreachableUrl } = tree.frame;
  if (id !== skip && !into.has(id)) into.set(id, { id, ...(parentId !== undefined ? { parentId } : {}), url, ...(unreachableUrl ? { unreachableUrl } : {}), session });
  for (const child of tree.childFrames ?? []) collect(child, session, into, skip);
}

const ownSessions = new WeakMap<Frame, CDPSession>();

/** The frame's own CDP session when Chromium runs it in another process, or null when it shares the page's. */
async function ownSession(page: Page, frame: Frame): Promise<CDPSession | null> {
  const cached = ownSessions.get(frame);
  if (cached) return cached;
  try {
    const session = await page.context().newCDPSession(frame);
    ownSessions.set(frame, session);
    return session;
  } catch {
    return null; // "a part of the parent frame's session": a same-process frame
  }
}

async function frameTree(session: CDPSession): Promise<CdpFrameTree> {
  return ((await session.send("Page.getFrameTree")) as { frameTree: CdpFrameTree }).frameTree;
}

/** Every frame of the page but the top one, by CDP frame id, with the session that reaches it. */
export async function knownFrames(page: Page, cdp: CDPSession): Promise<{ mainId: string; frames: Map<string, FrameInfo> }> {
  const frames = new Map<string, FrameInfo>();
  const main = await frameTree(cdp);
  collect(main, cdp, frames, main.frame.id);
  const children = page.frames().filter((frame) => frame !== page.mainFrame());
  // Out-of-process frames are missing from the page's own frame tree; open their sessions only then.
  if (children.length > frames.size) {
    for (const frame of children) {
      let session = await ownSession(page, frame);
      let tree = session ? await frameTree(session).catch(() => null) : null;
      if (session && !tree) {
        ownSessions.delete(frame); // the frame moved to another process since: its old session is gone
        session = await ownSession(page, frame);
        tree = session ? await frameTree(session).catch(() => null) : null;
      }
      if (session && tree) collect(tree, session, frames);
    }
  }
  return { mainId: main.frame.id, frames };
}

/**
 * A frame's URL cut to origin and path, then scrubbed: no query, fragment, user name or password.
 * Non-web URLs keep their scheme only (about: keeps its name, such as about:srcdoc).
 */
export function cutFrameUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url.trim() ? "[unreadable url]" : "";
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") return scrubText(`${parsed.origin}${parsed.pathname}`);
  if (parsed.protocol === "about:") return scrubText(`about:${parsed.pathname}`);
  return parsed.protocol;
}

/**
 * The origin a frame's document has: "null" for a sandboxed frame without allow-same-origin (or
 * inside one), the parent's for about:blank and about:srcdoc, and the URL's own otherwise.
 */
export function frameOrigin(url: string, parentOrigin: string | undefined, sandbox?: string): string {
  if (parentOrigin === "null") return "null";
  if (sandbox !== undefined && !sandbox.toLowerCase().split(/\s+/).includes("allow-same-origin")) return "null";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "about:") return parentOrigin ?? "null";
    return parsed.origin;
  } catch {
    return "null";
  }
}

export function originLabel(origin: string, topOrigin: string): NonNullable<FrameEntry["origin"]> {
  if (origin === "null") return "opaque";
  return origin === topOrigin ? "same-origin" : "cross-origin";
}
