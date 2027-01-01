// One Chrome DevTools Protocol session per page, reused by every capture call on that page.

import type { CDPSession, Page } from "playwright";

const sessions = new WeakMap<Page, Promise<CDPSession>>();

export function cdpSession(page: Page): Promise<CDPSession> {
  let session = sessions.get(page);
  if (!session) {
    const crashed = crashOf(page);
    session = page.context().newCDPSession(page).then((created) => failOnCrash(created, crashed));
    sessions.set(page, session);
  }
  return session;
}

/** Rejects once `page` crashes. */
function crashOf(page: Page): Promise<never> {
  const crashed = new Promise<never>((_, reject) => page.once("crash", () => reject(new Error("Target crashed"))));
  crashed.catch(() => undefined);
  return crashed;
}

/**
 * Makes every call on `session` fail once its page crashes. A call on a CDP session of a crashed
 * page never gets an answer (Playwright's own page calls fail with "Target crashed"), so a probe
 * waiting on one would wait for ever, as when the system kills a renderer that is out of memory
 * (decision #223).
 */
function failOnCrash(session: CDPSession, crashed: Promise<never>): CDPSession {
  const send = session.send.bind(session);
  session.send = ((method, params) => Promise.race([send(method, params), crashed])) as CDPSession["send"];
  return session;
}

/** Resolves backend DOM node ids to remote objects in one group, released by `release`. */
export async function resolveNodes(cdp: CDPSession, backendIds: number[], group: string): Promise<(string | undefined)[]> {
  return Promise.all(
    backendIds.map(async (backendNodeId) => {
      try {
        const { object } = await cdp.send("DOM.resolveNode", { backendNodeId, objectGroup: group });
        return object.objectId;
      } catch {
        return undefined; // the node went away between the tree read and now
      }
    }),
  );
}

export async function release(cdp: CDPSession, group: string): Promise<void> {
  await cdp.send("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => undefined);
}

/**
 * Calls `fn` in the page with the given objects as arguments and returns its JSON result.
 * Reads only: capture never changes the page or dispatches events from page scripts.
 */
export async function callWithObjects<T>(cdp: CDPSession, fn: string, objectIds: string[]): Promise<T> {
  const [first] = objectIds;
  if (!first) throw new Error("callWithObjects needs at least one object");
  const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
    functionDeclaration: fn,
    objectId: first,
    arguments: objectIds.map((objectId) => ({ objectId })),
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error(`page function failed: ${exceptionDetails.text}`);
  return result.value as T;
}

/** Calls `fn` on the node with `backendId` and returns its JSON result, or null when the node is gone. */
export async function callOn<T>(cdp: CDPSession, backendId: number, fn: string): Promise<T | null> {
  const group = `vedilo-call-${Math.random().toString(36).slice(2)}`;
  try {
    const [objectId] = await resolveNodes(cdp, [backendId], group);
    return objectId ? await callWithObjects<T>(cdp, fn, [objectId]) : null;
  } finally {
    await release(cdp, group);
  }
}
