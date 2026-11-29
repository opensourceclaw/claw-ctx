// R-3 — the proactive controller is the single decision point, fed by M1's
// request-level threshold. It must honour the override (small windows) while
// keeping its cooldown / per-session cap.
import { describe, it, expect } from "vitest";
import { ProactiveCompactionController } from "../../src/proactive-compaction-controller.js";

describe("ProactiveCompactionController (R-3 wiring)", () => {
  it("thresholdOverride is authoritative over the legacy minTokens floor", () => {
    const c = new ProactiveCompactionController(undefined, {
      useModelThresholds: false,
      minTokens: 50_000,
    });
    const r = c.shouldCompact("s", "m", 100, undefined, undefined, { thresholdOverride: 100 });
    expect(r.shouldCompact).toBe(true);
    expect(r.threshold).toBe(100);
  });

  it("cooldown still vetoes a second compaction in the same session", () => {
    const c = new ProactiveCompactionController(undefined, {
      useModelThresholds: false,
      minTokens: 0,
      cooldownMs: 60_000,
    });
    const first = c.shouldCompact("s", "m", 1_000, undefined, undefined, { thresholdOverride: 100 });
    expect(first.shouldCompact).toBe(true);
    c.recordCompaction("s", 1_000, 500, 100, 100);
    const second = c.shouldCompact("s", "m", 1_000, undefined, undefined, { thresholdOverride: 100 });
    expect(second.shouldCompact).toBe(false);
    expect(second.reason).toContain("Cooldown");
  });

  it("per-session cap is a hard stop", () => {
    const c = new ProactiveCompactionController(undefined, {
      useModelThresholds: false,
      minTokens: 0,
      cooldownMs: 0,
      maxCompactionsPerSession: 1,
    });
    expect(c.shouldCompact("s", "m", 1_000, undefined, undefined, { thresholdOverride: 100 }).shouldCompact).toBe(true);
    c.recordCompaction("s", 1_000, 500, 100, 100);
    const second = c.shouldCompact("s", "m", 1_000, undefined, undefined, { thresholdOverride: 100 });
    expect(second.shouldCompact).toBe(false);
    expect(second.reason).toContain("limit");
  });
});
