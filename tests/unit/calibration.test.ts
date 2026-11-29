// M4 (task book §6.2.0, ADR-002 D-4) — calibration factor = actual / estimated.
// UT-9: the lower bound is 0.5 (0.8 is the废弃 value that used to saturate).
import { describe, it, expect } from "vitest";
import { EstimateCalibration, readReportedPromptTokens } from "../../src/calibration.js";

describe("EstimateCalibration (UT-9)", () => {
  it("pins ALPHA=0.5, MIN=0.5, MAX=1.5, NEUTRAL=1", () => {
    expect(EstimateCalibration.ALPHA).toBe(0.5);
    expect(EstimateCalibration.MIN).toBe(0.5);
    expect(EstimateCalibration.MAX).toBe(1.5);
    expect(EstimateCalibration.NEUTRAL).toBe(1);
  });

  it("① toolResult-dense ratio 0.53 converges to 0.53 ± 0.03", () => {
    const c = new EstimateCalibration();
    let factor = 1;
    for (let i = 0; i < 10; i++) factor = c.observe("s", 530, 1000);
    expect(factor).toBeGreaterThanOrEqual(0.53 - 0.03);
    expect(factor).toBeLessThanOrEqual(0.53 + 0.03);
  });

  it("② English/code ratio 0.71 converges to 0.71 ± 0.03", () => {
    const c = new EstimateCalibration();
    let factor = 1;
    for (let i = 0; i < 10; i++) factor = c.observe("s", 710, 1000);
    expect(factor).toBeGreaterThanOrEqual(0.71 - 0.03);
    expect(factor).toBeLessThanOrEqual(0.71 + 0.03);
  });

  it("③ ratio 0.3 clamps at MIN=0.5 and does not go lower", () => {
    const c = new EstimateCalibration();
    let factor = 1;
    for (let i = 0; i < 20; i++) factor = c.observe("s", 300, 1000);
    expect(factor).toBe(0.5);
    expect(factor).toBeGreaterThanOrEqual(EstimateCalibration.MIN);
  });

  it("④ ratio 3.0 clamps at MAX=1.5", () => {
    const c = new EstimateCalibration();
    let factor = 1;
    for (let i = 0; i < 20; i++) factor = c.observe("s", 3000, 1000);
    expect(factor).toBe(1.5);
    expect(factor).toBeLessThanOrEqual(EstimateCalibration.MAX);
  });

  it("⑤ missing / zero / invalid observations leave the factor untouched", () => {
    const c = new EstimateCalibration();
    expect(c.factor("s")).toBe(1);
    expect(c.observe("s", 0, 1000)).toBe(1);
    expect(c.observe("s", Number.NaN, 1000)).toBe(1);
    expect(c.observe("s", 1000, 0)).toBe(1);
    expect(c.observe("", 1000, 500)).toBe(1);
    expect(c.factor("s")).toBe(1);
  });

  it("tracks sessions independently and resets", () => {
    const c = new EstimateCalibration();
    c.observe("a", 500, 1000);
    expect(c.factor("a")).toBeLessThan(1);
    expect(c.factor("b")).toBe(1);
    c.reset("a");
    expect(c.factor("a")).toBe(1);
    expect(c.has("a")).toBe(false);
  });

  it("reads provider-reported prompt tokens only when finite and > 0", () => {
    expect(readReportedPromptTokens({ currentTokenCount: 1234 })).toBe(1234);
    expect(readReportedPromptTokens({ currentTokenCount: 0 })).toBe(0);
    expect(readReportedPromptTokens({ currentTokenCount: -1 })).toBe(0);
    expect(readReportedPromptTokens({ currentTokenCount: "1234" })).toBe(0);
    expect(readReportedPromptTokens(undefined)).toBe(0);
    expect(readReportedPromptTokens({})).toBe(0);
  });
});
