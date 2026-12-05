/**
 * Regression tests for where context-window validation happens.
 *
 * History of this file (two rejected attempts, both real bugs):
 *
 *   1. `assemble()` passed the host's per-turn `tokenBudget` into
 *      `validateWindowStartup({ modelId, contextWindow })`. That value is the
 *      REMAINING budget (`contextTokens - reserve - input`), not a window, so
 *      it logged e.g. `configured contextWindow 473124 differs from model
 *      profile "deepseek-v4-flash" maxTokens 1000000` after every restart.
 *
 *   2. The replacement validated `config.compactThreshold` against every model
 *      profile. `compactThreshold` is a compaction trigger (default 100000),
 *      not a window, so that produced 37 startup warnings instead of 1.
 *
 * Conclusion enforced here: claw-ctx has no window-sized configuration value to
 * validate, so startup validates only `reserve`, and `assemble()` validates
 * nothing. These tests assert the engine's actual behaviour, not just the
 * helper, which is what let attempts 1 and 2 through.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { ClawContextEngine } from "../src/engine.js";
import { validateWindowStartup } from "../src/model-profile.js";

const noopLogger = { info() {}, warn() {}, error() {}, debug() {} } as never;

describe("validateWindowStartup helper", () => {
  it("reports nothing for a matching configured window", () => {
    expect(
      validateWindowStartup({ modelId: "deepseek-v4-flash", contextWindow: 1_000_000 }),
    ).toEqual([]);
  });

  it("reports a mismatch for a wrong configured window", () => {
    const warnings = validateWindowStartup({
      modelId: "deepseek-v4-flash",
      contextWindow: 200_000,
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("200000");
  });

  it("warns for an unknown model", () => {
    expect(validateWindowStartup({ modelId: "not-a-model", contextWindow: 1 })[0]).toContain(
      "no model profile",
    );
  });

  it("warns only when reserve is 0", () => {
    expect(validateWindowStartup({ reserve: 0 })).toEqual([
      "reserve is 0 — no headroom for non-message overhead",
    ]);
    expect(validateWindowStartup({ reserve: 0.1 })).toEqual([]);
  });
});

describe("engine startup does not emit window-profile mismatches", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  function emitted(): string[] {
    return warnSpy.mock.calls.map((call) => String(call[0]));
  }

  it("emits no 'differs from model profile' warning for the live compactThreshold", () => {
    new ClawContextEngine({ compactThreshold: 100_000 }, noopLogger);
    expect(emitted().filter((line) => line.includes("differs from model profile"))).toEqual([]);
  });

  it("emits no window warnings at all with the live configuration", () => {
    new ClawContextEngine({ compactThreshold: 100_000, reserveRatio: 0.1 }, noopLogger);
    const windowish = emitted().filter(
      (line) => line.includes("differs from model profile") || line.includes("no model profile"),
    );
    expect(windowish).toEqual([]);
  });

  it("still reports a zero reserve", () => {
    new ClawContextEngine({ reserveRatio: 0 }, noopLogger);
    expect(emitted().some((line) => line.includes("reserve is 0"))).toBe(true);
  });
});

describe("host model window injection (issue #33)", () => {
  it("exposes a configured modelContextWindow without inferring one", () => {
    const engine = new ClawContextEngine({ modelContextWindow: 200_000 }, noopLogger);
    expect(engine.getModelContextWindow()).toBe(200_000);
  });

  it("stays undefined when neither config nor host injected a window", () => {
    const engine = new ClawContextEngine({ compactThreshold: 100_000 }, noopLogger);
    expect(engine.getModelContextWindow()).toBeUndefined();
  });

  it("prefers the per-turn host injection over the startup config", async () => {
    const engine = new ClawContextEngine({ modelContextWindow: 200_000 }, noopLogger);
    await engine.assemble({ sessionId: "issue-33", messages: [], modelContextWindow: 500_000 });
    expect(engine.getModelContextWindow()).toBe(500_000);
  });

  it("ignores invalid per-turn values", async () => {
    const engine = new ClawContextEngine({ modelContextWindow: 200_000 }, noopLogger);
    await engine.assemble({ sessionId: "issue-33", messages: [], modelContextWindow: 0 });
    expect(engine.getModelContextWindow()).toBe(200_000);
  });
});
