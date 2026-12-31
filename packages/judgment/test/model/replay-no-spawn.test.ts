import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelBudgetGuard } from "@vedilo/kb";
import { afterAll, describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => ({ spawnSync: vi.fn(), spawn: vi.fn(), execFileSync: vi.fn(), execSync: vi.fn() }));
vi.mock("node:child_process", () => spawned);

import { CassetteStore, createModelPort, modelPortFromEnv } from "../../src/index.ts";
import { fakeProvider, LIMITS, request } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "vedilo-replay-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const guard: ModelBudgetGuard = { id: "guard.model-budget", version: 1, description: "", perRun: { maxCalls: 5 }, perCall: { maxQuestions: 5, maxInputBytes: 4000, maxCostUsd: 0.5, timeoutMs: 1000 }, justification: ["x"] };

describe("replay never spawns a process", () => {
  it("serves hits and misses without touching child_process or a provider", () => {
    const cassettes = new CassetteStore(dir);
    createModelPort({ mode: "record", limits: LIMITS, provider: fakeProvider(), cassettes }).ask(request());
    const provider = fakeProvider();
    const complete = vi.spyOn(provider, "complete");
    const port = createModelPort({ mode: "replay", limits: LIMITS, provider, cassettes });
    expect(port.ask(request())).toMatchObject({ ok: true, source: "replay" });
    expect(port.ask(request({ promptVersion: "never-recorded" }))).toMatchObject({ ok: false, error: { kind: "no_recorded_answer" } });
    expect(port.sample(request())).toMatchObject({ ok: false });
    expect(complete).not.toHaveBeenCalled();
    for (const fn of Object.values(spawned)) expect(fn).not.toHaveBeenCalled();
  });

  it("is the default when VEDILO_JUDGMENT_MODEL is unset or empty, and a bad value is an error", () => {
    expect(modelPortFromEnv(guard, {}, new CassetteStore(dir)).mode).toBe("replay");
    expect(modelPortFromEnv(guard, { VEDILO_JUDGMENT_MODEL: "" }, new CassetteStore(dir)).mode).toBe("replay");
    expect(modelPortFromEnv(guard, { VEDILO_JUDGMENT_MODEL: "off" }, new CassetteStore(dir)).mode).toBe("off");
    expect(modelPortFromEnv(guard, { VEDILO_JUDGMENT_MODEL: "record" }, new CassetteStore(dir)).mode).toBe("record");
    expect(() => modelPortFromEnv(guard, { VEDILO_JUDGMENT_MODEL: "live" })).toThrow(/replay, record or off/);
    for (const fn of Object.values(spawned)) expect(fn).not.toHaveBeenCalled();
  });
});
