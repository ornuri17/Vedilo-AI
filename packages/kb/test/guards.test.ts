import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadGuards, type Guards } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const GUARDS = join(ROOT, "kb/guards");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function copy(): string {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-guards-"));
  dirs.push(dir);
  cpSync(GUARDS, dir, { recursive: true });
  return dir;
}

function loaded(): Guards {
  const result = loadGuards(GUARDS);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.guards;
}

describe("the guard files", () => {
  it("load", () => {
    expect(loadGuards(GUARDS)).toMatchObject({ ok: true });
  });

  it("refuse verdict fields: a guard never decides a failure", () => {
    const dir = copy();
    const file = join(dir, "risk/v1.yaml");
    writeFileSync(file, `${readFileSync(file, "utf8")}requiredEvidence:\n  confirmed_failure: [x]\n`);
    const result = loadGuards(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join("\n")).toMatch(/can't decide a verdict/);
  });

  it("refuse an invalid pattern, an unknown key and a mismatched version", () => {
    const dir = copy();
    writeFileSync(join(dir, "auth-walls/v2.yaml"), readFileSync(join(dir, "auth-walls/v1.yaml"), "utf8").replace('"\\\\bcaptcha\\\\b"', '"(unclosed"'));
    writeFileSync(join(dir, "budgets/v1.yaml"), `${readFileSync(join(dir, "budgets/v1.yaml"), "utf8")}extra: 1\n`);
    writeFileSync(join(dir, "risk/v2.yaml"), readFileSync(join(dir, "risk/v1.yaml"), "utf8"));
    const result = loadGuards(dir);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const text = result.issues.join("\n");
    expect(text).toMatch(/auth-walls\/v2\.yaml.*not a valid regular expression/);
    expect(text).toMatch(/budgets\/v1\.yaml/);
    expect(text).toMatch(/risk\/v2\.yaml: version 1 does not match/);
  });
});

describe("the risk floor", () => {
  const { risk } = loaded();

  it("infers sensitive classes from a control's name", () => {
    expect(risk.floorFor("button", "Send invites")).toBe("outbound_message");
    expect(risk.floorFor("button", "Invite your team")).toBe("outbound_message");
    expect(risk.floorFor("link", "Delete account")).toBe("delete");
    expect(risk.floorFor("button", "Change password")).toBe("account_change");
    expect(risk.floorFor("button", "Buy now")).toBe("pay");
  });

  it("takes the strictest class when several match", () => {
    expect(risk.floorFor("button", "Remove and pay")).toBe("pay");
  });

  it("leaves ordinary sign-up controls alone", () => {
    for (const name of ["Create account", "Continue", "Next", "Sign up", "Verify", "Close", "Accept all cookies", "Send code", "Cancel"]) {
      expect(risk.floorFor("button", name), name).toBeUndefined();
    }
  });

  it("applies only to activatable roles", () => {
    expect(risk.floorFor("checkbox", "Share my usage data")).toBeUndefined();
  });
});

describe("the auth-wall signals", () => {
  const { authWalls } = loaded();

  it("recognize the documented CAPTCHA loaders", () => {
    expect(authWalls.matchesCaptchaUrl("https://www.google.com/recaptcha/api.js")).toBe(true);
    expect(authWalls.matchesCaptchaUrl("https://js.hcaptcha.com/1/api.js")).toBe(true);
    expect(authWalls.matchesCaptchaUrl("https://challenges.cloudflare.com/turnstile/v0/api.js")).toBe(true);
    expect(authWalls.matchesCaptchaUrl("https://www.google.com/search")).toBe(false);
  });

  it("recognize text asking for an object-recognition or transcription test", () => {
    expect(authWalls.matchesChallengeText("Select all images with traffic lights")).toBe(true);
    expect(authWalls.matchesChallengeText("Type the characters you see in the picture")).toBe(true);
    expect(authWalls.matchesChallengeText("Complete the CAPTCHA to continue")).toBe(true);
  });

  it("ignore ordinary form text", () => {
    for (const text of ["Select your country", "Type your email address", "Choose a password with 8 characters", "Select a plan that fits your team"]) {
      expect(authWalls.matchesChallengeText(text), text).toBe(false);
    }
  });
});

describe("the model budget", () => {
  it("loads, and stays under the spec's 80 model calls per flow", () => {
    const { model, budgets } = loaded();
    expect(model).toMatchObject({ id: "guard.model-budget", version: 1 });
    expect(model.perRun.maxCalls).toBeGreaterThan(0);
    expect(model.perRun.maxCalls).toBeLessThanOrEqual(80);
    expect(model.perCall.maxQuestions).toBeGreaterThan(0);
    expect(model.perCall.maxInputBytes).toBeGreaterThan(0);
    // Budgets v1 is unchanged: no executor flow may call a model.
    expect(budgets).toMatchObject({ version: 1, perFlow: { maxLlmCalls: 0 } });
  });

  it("is refused above the spec's cap, with an unknown key, or with a verdict field", () => {
    const dir = copy();
    const file = join(dir, "model/v1.yaml");
    const text = readFileSync(file, "utf8");
    writeFileSync(file, text.replace("maxCalls: 60", "maxCalls: 81"));
    let result = loadGuards(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join("\n")).toMatch(/model\/v1\.yaml: perRun\.maxCalls: is above the spec's 80/);

    writeFileSync(file, `${text}extra: 1\n`);
    result = loadGuards(dir);
    expect(result.ok).toBe(false);

    writeFileSync(file, `${text}verdict: confirmed\n`);
    result = loadGuards(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join("\n")).toMatch(/can't decide a verdict/);
  });

  it("is required: a guard folder with no model guard fails to load", () => {
    const dir = copy();
    rmSync(join(dir, "model"), { recursive: true });
    const result = loadGuards(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join("\n")).toMatch(/model: missing/);
  });
});
