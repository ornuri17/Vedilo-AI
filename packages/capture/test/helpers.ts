// Inline test pages served from a fake secure origin, so clipboard permissions apply. Pages are
// written from the behaviour under test, never copied from fixtures.

import { chromium, type Browser, type Page } from "playwright";
import type { A11yNode, A11ySnapshot } from "@ally-ai/shared";

export const ORIGIN = "https://capture.test";

export function launch(): Promise<Browser> {
  return chromium.launch();
}

export async function openHtml(browser: Browser, body: string, viewport = { width: 1000, height: 700 }): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
  const page = await context.newPage();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/`);
  return { page, close: () => context.close() };
}

/** The single node with this role and name (or text, when the name is empty). */
export function node(snapshot: A11ySnapshot, role: string, name: string): A11yNode {
  const matches = Object.values(snapshot.nodes).filter((entry) => entry.role === role && (entry.name === name || (!entry.name && entry.text === name)));
  if (matches.length !== 1) throw new Error(`expected one ${role} "${name}", found ${matches.length}`);
  return matches[0]!;
}

export function keyOf(snapshot: A11ySnapshot, role: string, name: string): string {
  return node(snapshot, role, name).key;
}
