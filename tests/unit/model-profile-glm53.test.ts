// R-6 / UT-10 — GLM 5.3 family + provider-qualified id resolution.
import { describe, it, expect } from "vitest";
import {
  BUILTIN_MODEL_PROFILES,
  modelProfileRegistry,
  validateWindowStartup,
} from "../../src/model-profile.js";

describe("GLM 5.3 profiles (UT-10 / R-6)", () => {
  it("resolve() handles the provider-qualified id", () => {
    const p = modelProfileRegistry.resolve("zai/glm-5.3-flash");
    expect(p).toBeDefined();
    expect(p!.id).toBe("glm-5.3-flash");
  });

  it("resolve() handles glm-5.3 directly", () => {
    expect(modelProfileRegistry.resolve("glm-5.3")?.id).toBe("glm-5.3");
  });

  it("both are registered as built-ins", () => {
    const ids = BUILTIN_MODEL_PROFILES.map((p) => p.id);
    expect(ids).toContain("glm-5.3");
    expect(ids).toContain("glm-5.3-flash");
  });

  it("validateWindowStartup accepts the qualified id at its profile window", () => {
    expect(validateWindowStartup({ modelId: "zai/glm-5.3-flash", contextWindow: 200000 })).toEqual([]);
  });

  it("validateWindowStartup warns once for an unrecognised configured model", () => {
    const warnings = validateWindowStartup({ modelId: "unknown/model-x" });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("no model profile");
  });
});
