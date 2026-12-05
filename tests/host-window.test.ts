/**
 * Issue #33: host context-window resolution.
 *
 * The window must come from an actual host/config value. These tests pin the
 * precedence and the "unknown stays unknown" rule — the two failed attempts in
 * #31/#32 guessed it from tokenBudget / compactThreshold and produced false
 * warnings.
 *
 * Copyright 2026 Peter Cheng — Licensed under Apache-2.0
 */
import { describe, expect, it } from "vitest";

import { resolveHostContextWindow } from "../src/host-window.js";

function cfg(overrides: Record<string, unknown> = {}) {
  return {
    agents: { defaults: { model: { primary: "deepseek-custom/deepseek-v4-flash" }, models: {} } },
    models: {
      providers: {
        "deepseek-custom": {
          models: [
            { id: "deepseek-v4-flash", contextWindow: 1_000_000, contextTokens: 512_000 },
            { id: "deepseek-v4-pro", contextWindow: 2_000_000 },
          ],
        },
      },
    },
    ...overrides,
  };
}

describe("resolveHostContextWindow (issue #33)", () => {
  it("reads contextWindow from the provider catalog for the primary model", () => {
    expect(resolveHostContextWindow(cfg())).toEqual({
      contextWindow: 1_000_000,
      source: "provider-catalog",
      modelRef: "deepseek-custom/deepseek-v4-flash",
    });
  });

  it("falls back to contextTokens when contextWindow is absent", () => {
    const config = cfg({
      models: { providers: { "deepseek-custom": { models: [{ id: "deepseek-v4-flash", contextTokens: 512_000 }] } } },
    });
    expect(resolveHostContextWindow(config).contextWindow).toBe(512_000);
    expect(resolveHostContextWindow(config).source).toBe("provider-catalog");
  });

  it("prefers an explicit agents.defaults.models override", () => {
    const config = cfg({
      agents: {
        defaults: {
          model: { primary: "deepseek-custom/deepseek-v4-flash" },
          models: { "deepseek-custom/deepseek-v4-flash": { contextWindow: 640_000 } },
        },
      },
    });
    expect(resolveHostContextWindow(config)).toEqual({
      contextWindow: 640_000,
      source: "agents.defaults.models",
      modelRef: "deepseek-custom/deepseek-v4-flash",
    });
  });

  it("strips the setup suffix when matching catalog ids", () => {
    const config = {
      agents: { defaults: { model: { primary: "zai/glm-5.3-flash@zai:setup-abc" } } },
      models: { providers: { zai: { models: [{ id: "glm-5.3-flash", contextWindow: 200_000 }] } } },
    };
    expect(resolveHostContextWindow(config)).toEqual({
      contextWindow: 200_000,
      source: "provider-catalog",
      modelRef: "zai/glm-5.3-flash@zai:setup-abc",
    });
  });

  it("uses a provider-level window when the provider has no model list", () => {
    const config = {
      agents: { defaults: { model: { primary: "solo/one-model" } } },
      models: { providers: { solo: { contextWindow: 128_000 } } },
    };
    expect(resolveHostContextWindow(config)).toEqual({
      contextWindow: 128_000,
      source: "provider-window",
      modelRef: "solo/one-model",
    });
  });

  it("returns no window when the host config does not expose one (never guesses)", () => {
    const config = cfg({ models: { providers: { "deepseek-custom": { models: [{}] } } } });
    const resolved = resolveHostContextWindow(config);
    expect(resolved.contextWindow).toBeUndefined();
    expect(resolved.modelRef).toBe("deepseek-custom/deepseek-v4-flash");
  });

  it("returns an empty result without a model reference", () => {
    expect(resolveHostContextWindow({})).toEqual({});
  });
});
