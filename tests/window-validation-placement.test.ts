/**
 * Regression tests for the context-window validation placement.
 *
 * `assemble()` used to pass the host-supplied `tokenBudget` into
 * `validateWindowStartup({ modelId, contextWindow })`. That field is NOT the
 * model's context window: the host computes it as
 *
 *   contextTokens - reserveTokens - inputTokens
 *
 * (see resolveAssemblyHistoryTokenBudget in the host bundle), i.e. the REMAINING
 * budget for this turn. Comparing it against the profile's maxTokens produced a
 * permanent bogus warning after every restart:
 *
 *   configured contextWindow 473124 differs from model profile
 *   "deepseek-v4-flash" maxTokens 1000000
 *
 * The validation belongs at startup, against the configured window.
 */

import { describe, expect, it } from "vitest";

import { validateWindowStartup } from "../src/model-profile.js";

describe("validateWindowStartup", () => {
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
    expect(warnings[0]).toContain("differs from model profile");
    expect(warnings[0]).toContain("200000");
  });

  it("warns for an unknown model", () => {
    const warnings = validateWindowStartup({ modelId: "not-a-model", contextWindow: 1234 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("no model profile");
  });

  it("warns when reserve is 0", () => {
    expect(validateWindowStartup({ reserve: 0 })).toEqual([
      "reserve is 0 — no headroom for non-message overhead",
    ]);
  });

  it("accepts a non-zero reserve silently", () => {
    expect(validateWindowStartup({ reserve: 0.1 })).toEqual([]);
  });

  // The bug: a remaining-budget value is not a context window, and feeding it
  // in produces a warning that can never be satisfied.
  it("demonstrates why a remaining token budget must never be passed as contextWindow", () => {
    // 512000 contextTokens - 38400 reserve - ~0 input => the observed value
    const remainingBudget = 473_124;
    const warnings = validateWindowStartup({
      modelId: "deepseek-v4-flash",
      contextWindow: remainingBudget,
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("473124");
    expect(warnings[0]).toContain("1000000");
  });
});
