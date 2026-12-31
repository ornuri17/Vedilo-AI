// The benchmark fixture pages, for the tests that read every one of them (decision #221). The list
// comes from the folder, so a new page is read as soon as it is added, and the check that it is whole
// comes from fixtures.lock.json, so no test holds a page count that the next page breaks.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const FIXTURES_DIR = fileURLToPath(new URL("../../../fixtures/", import.meta.url));

const PAGE_ID = /^fx-\d+$/;
const byNumber = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** Every fixture page in the folder, in number order (fx-99 before fx-100). */
export function fixturePageIds(): string[] {
  return readdirSync(FIXTURES_DIR).filter((name) => PAGE_ID.test(name)).sort(byNumber);
}

/** The pages that fixtures.lock.json freezes: every one of them must be in the folder and be read. */
export function lockedPageIds(): string[] {
  const lock = JSON.parse(readFileSync(`${FIXTURES_DIR}fixtures.lock.json`, "utf8")) as { files: Record<string, string> };
  const ids = new Set(Object.keys(lock.files).map((path) => path.split("/")[0]!).filter((id) => PAGE_ID.test(id)));
  return [...ids].sort(byNumber);
}
