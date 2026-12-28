// The sample the Ally AI pull-request check runs on this repository (.github/workflows/ally-pr.yml).
// It audits fixture fx-01, the accessible sign-up page, twice: the form as it opens, with the
// keyboard probe, and the errors an empty submit shows. fx-01 has no confirmed failure, so on main
// the check is green, and it turns red only when a pull request makes the audit find one.
// The page is read from fixtures/ and served with page.route; fixtures/ is never written.
// Run it from the repository root: npx tsx docs/examples/sample/sign-up.ts
// Then read a report folder it wrote: npm run ally-ai -- check ally-ai-report/sample-sign-up

import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { audit, auditStep } from "@ally-ai/audit";

const ORIGIN = "https://sample.ally-ai.test";
const html = readFileSync(new URL("../../../fixtures/fx-01/index.html", import.meta.url), "utf8");

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // Only the sample's own origin is served; any other request is refused, so nothing leaves the runner.
  await page.route("**/*", (route) =>
    route.request().url().startsWith(`${ORIGIN}/`) ? route.fulfill({ status: 200, contentType: "text/html", body: html }) : route.abort(),
  );
  await page.goto(`${ORIGIN}/sign-up`);

  const opened = await audit(page, { name: "sample-sign-up", probes: ["keyboard"] });
  console.log(opened.message);

  await page.getByRole("button", { name: "Create account" }).focus();
  const submitted = await auditStep(page, () => page.keyboard.press("Enter"), { name: "sample-sign-up-errors", via: "keyboard" });
  console.log(submitted.message);

  opened.assertNoConfirmed();
  submitted.assertNoConfirmed();
} finally {
  await browser.close();
}
