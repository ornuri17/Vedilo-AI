// Serves fixture pages for runs and self-checks. Only fx-NN/index.html is served: never
// expected.json, the harness or anything else, because the agent under test must not be able
// to fetch the answers from the origin it is testing.

import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

const PAGE_PATH = /^\/(fx-\d{2})\/(?:index\.html)?$/;

export interface FixtureServer {
  origin: string;
  /** The URL of a fixture's page, such as http://127.0.0.1:port/fx-04/index.html. */
  pageUrl(fixture: string): string;
  close(): Promise<void>;
}

export async function startFixtureServer(fixturesDir: string): Promise<FixtureServer> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://fixtures").pathname;
    const match = request.method === "GET" ? PAGE_PATH.exec(path) : null;
    const file = match ? join(fixturesDir, match[1]!, "index.html") : null;
    if (!file || !existsSync(file)) {
      response.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    pageUrl: (fixture) => `${origin}/${fixture}/index.html`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}
