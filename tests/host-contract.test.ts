/**
 * v6.20.0 S1 — host-contract: loadDelegate() feature-probe tests.
 *
 * Covers the three host states the probe must collapse safely:
 *   1. export present and callable   → returns the function
 *   2. subpath unresolvable (old host) → resolves undefined, never throws
 *   3. export present but non-function → resolves undefined
 * plus the idempotency requirement (second call must not re-import).
 *
 * Copyright 2026 Peter Cheng — Licensed under Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const SUBPATH = "openclaw/plugin-sdk/core";

/** Re-import the contract module with fresh closure state (_probed/_delegate). */
async function freshContract(): Promise<typeof import("../src/host-contract.js")> {
  vi.resetModules();
  return await import("../src/host-contract.js");
}

describe("loadDelegate() host feature probe (v6.20.0 S1)", () => {
  beforeEach(() => {
    vi.doUnmock(SUBPATH);
  });

  it("returns the exported function when the host provides it", async () => {
    const fn = vi.fn();
    vi.doMock(SUBPATH, () => ({ delegateCompactionToRuntime: fn }));
    const hc = await freshContract();
    expect(await hc.loadDelegate()).toBe(fn);
  });

  it("resolves undefined (never throws) when the host subpath is missing", async () => {
    // Old hosts predate the ./plugin-sdk/core export map entry; resolution throws.
    vi.doMock(SUBPATH, () => {
      throw new Error(`Cannot find module '${SUBPATH}'`);
    });
    const hc = await freshContract();
    await expect(hc.loadDelegate()).resolves.toBeUndefined();
  });

  it("resolves undefined when the export exists but is not a function", async () => {
    vi.doMock(SUBPATH, () => ({ delegateCompactionToRuntime: 42 }));
    const hc = await freshContract();
    await expect(hc.loadDelegate()).resolves.toBeUndefined();
  });

  it("is idempotent: the second call does not re-import", async () => {
    const fn = vi.fn();
    let factoryCalls = 0;
    vi.doMock(SUBPATH, () => {
      factoryCalls += 1;
      if (factoryCalls > 1) throw new Error("probe re-imported the host module");
      return { delegateCompactionToRuntime: fn };
    });
    const hc = await freshContract();
    const d1 = await hc.loadDelegate();
    expect(d1).toBe(fn);

    // Drop vitest's own registry cache: a hypothetical re-import would now
    // re-run the factory (which throws → probe would swallow it and yield
    // undefined). d2 staying === fn with factoryCalls === 1 proves the
    // in-module cache short-circuits before any import happens.
    vi.resetModules();
    const d2 = await hc.loadDelegate();
    expect(d2).toBe(fn);
    expect(factoryCalls).toBe(1);
  });

  it("caches the undefined verdict too (missing host stays cheap on retry)", async () => {
    let factoryCalls = 0;
    vi.doMock(SUBPATH, () => {
      factoryCalls += 1;
      return {};
    });
    const hc = await freshContract();
    await expect(hc.loadDelegate()).resolves.toBeUndefined();
    vi.resetModules();
    await expect(hc.loadDelegate()).resolves.toBeUndefined();
    expect(factoryCalls).toBe(1);
  });
});
