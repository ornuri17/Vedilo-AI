// The port a run uses when the caller gives none: mode from VEDILO_JUDGMENT_MODEL (replay by default),
// limits from guard.model-budget, cassettes from packages/judgment/cassettes. Also the repository's
// guards, which judgment reads but never changes.

import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadGuards, type Guards } from "@vedilo/kb";
import { scrubRequest } from "./key.ts";
import { modelPortFromEnv } from "./port.ts";
import type { ModelPort, ModelRequest } from "./types.ts";

const GUARDS_DIR = fileURLToPath(new URL("../../../../kb/guards", import.meta.url));

/** Appends each request, scrubbed, as a JSON line: the list `judge:record --requests` records from. */
export function logRequests(port: ModelPort, file: string): ModelPort {
  const log = (request: ModelRequest) => appendFileSync(file, `${JSON.stringify(scrubRequest(request))}\n`);
  return {
    mode: port.mode,
    ask: (request) => (log(request), port.ask(request)),
    recorded: (request) => (log(request), port.recorded(request)),
    sample: (request) => port.sample(request),
    ledger: () => port.ledger(),
  };
}

let guards: Guards | undefined;

/** The guards in kb/guards, loaded once. Throws when they don't load. */
export function defaultGuards(): Guards {
  if (guards) return guards;
  const loaded = loadGuards(GUARDS_DIR);
  if (!loaded.ok) throw new Error(`the guards don't load: ${loaded.issues.join("; ")}`);
  return (guards = loaded.guards);
}

export function defaultModelPort(env: NodeJS.ProcessEnv = process.env): ModelPort {
  const port = modelPortFromEnv(defaultGuards().model, env);
  const file = env["VEDILO_JUDGMENT_REQUEST_LOG"];
  return file ? logRequests(port, file) : port;
}
