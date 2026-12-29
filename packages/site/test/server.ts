// Loopback sites written in the test, each with a log of the paths it was asked for. Pages are
// written from the behaviour under test, never copied from fixtures.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface Answer {
  status?: number;
  type?: string;
  body?: string;
  headers?: Record<string, string>;
}

export type Site = Record<string, Answer | string>;

export interface TestServer {
  origin: string;
  /** Every request's path and query, in the order they came. */
  log: string[];
  /** The paths asked for, without the query. */
  paths(): string[];
  close(): Promise<void>;
}

/** A page whose body is a list of links. */
export function linksPage(hrefs: string[], title = "Page"): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1><ul>${hrefs
    .map((href, index) => `<li><a href="${href}">Link ${index + 1}</a></li>`)
    .join("")}</ul></main></body></html>`;
}

/** Serves `site` (or, for a function, its answer) on 127.0.0.1 at a free port; any other path is a 404. */
export async function serve(site: Site | ((origin: string) => Site)): Promise<TestServer> {
  const log: string[] = [];
  let pages: Site = {};
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const target = request.url ?? "/";
    log.push(target);
    const path = new URL(target, "http://site.test").pathname;
    const entry = pages[path];
    if (entry === undefined) {
      response.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    const answer: Answer = typeof entry === "string" ? { body: entry } : entry;
    response.writeHead(answer.status ?? 200, { "content-type": answer.type ?? "text/html; charset=utf-8", "cache-control": "no-store", ...answer.headers });
    response.end(answer.body ?? "");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  pages = typeof site === "function" ? site(origin) : site;
  return {
    origin,
    log,
    paths: () => log.map((entry) => new URL(entry, "http://site.test").pathname),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
