/**
 * claw-ctx v6.23.0 — recovery bounds & lifecycle (R-9/R-10 + config plumbing,
 * pipeline claw-ctx-recap-provenance, impl ticket §二).
 *
 * Red arms on e5bf19c: T-4a/T-4c/T-5/T-6/T-6b/T-7/T-8 (no quota, no TTL
 * wiring, no passthrough, no session_end registration). T-4b is the
 * no-false-truncation guard; T-8b is the R-10 store-behavior evidence the
 * design-review Ruling 2 demands (real claw-mem instance on a temp workspace
 * — proves closeSession actually removes the session from the unclosed set).
 */
import { describe, it, expect, vi } from "vitest";
import { createRequire } from "node:module";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { CheckpointManager, assertRecoveryWithinBounds } from "../../src/session-resume/checkpoint.js";
import { ClawContextEngine } from "../../src/engine";
import plugin from "../../src/index.js";

/**
 * T-8b needs a REAL claw-mem store: it proves `closeSession` actually removes the
 * session from `sessionGetUnclosed()`. When claw-mem is absent (CI installs only
 * this package's deps), `engine.ts` substitutes a mock whose `sessionSnapshot`
 * returns `{stored:false}` — the assertion would fail for lack of a store, not
 * because the code is wrong.
 *
 * So the gate is an explicit skip, never a silent pass: `describe.skipIf` makes
 * vitest report it as skipped, which is visible in the summary. The mock-level
 * coverage for R-10 stays in T-8/T-8c above, which run everywhere.
 */
const _require = createRequire(import.meta.url);
let hasRealClawMem = false;
try {
  _require("claw-mem");
  hasRealClawMem = true;
} catch {
  try {
    // NOTE: three levels, not two. This file lives at tests/session-resume/, so
    // "../../claw-mem" would resolve to <repo>/claw-mem (does not exist) and the
    // guard would report "unavailable" even on a tree that has claw-mem as a
    // sibling checkout — a silent false skip that hides the only T-8b evidence.
    _require("../../../claw-mem/dist/src/memory_manager.js");
    hasRealClawMem = true;
  } catch {
    hasRealClawMem = false;
  }
}
if (!hasRealClawMem && process.env.CI !== "true") {
  console.warn(
    "[recovery-bounds] real claw-mem not resolvable from tests/session-resume/ " +
    "(../../../claw-mem/dist/src/memory_manager.js); T-8b will be reported as skipped.",
  );
}

const silentLogger: any = { info: () => {}, warn: () => {}, error: () => {} };

/** formatRecovery-shaped snapshot ~15 lines / ~400 chars (live measurement). */
function snap(
  sessionId: string,
  ageHours: number,
  big?: { desc?: string; progress?: string; bare?: boolean },
) {
  const now = Date.now();
  return {
    sessionId,
    startedAt: now - ageHours * 3600_000 - 60_000,
    lastActiveAt: now - ageHours * 3600_000,
    turnCount: 9,
    currentTopic: `topic-${sessionId}`,
    activeTask: {
      description: big?.desc ?? "Wire the injection bounds end to end",
      progress: big?.progress ?? "halfway, verifying gates",
    },
    recentDecisions: big?.bare ? [] : ["decide: bounds at producer", "decide: ttl mandatory", "decide: keep one-shot"],
    pendingItems: big?.bare ? [] : ["land tests", "update changelog", "close receipt", "notify review", "watch regressions"],
    keyEntities: big?.bare ? [] : ["git", "npm", "Peter"],
    isClosed: false,
  };
}

function mkMgr(sessions: any[]): any {
  return {
    sessionSnapshot: vi.fn(),
    sessionGetUnclosed: vi.fn(async () => ({ sessions })),
    sessionClose: vi.fn(async ({ sessionId }: { sessionId: string }) => ({ closed: true, sessionId })),
  };
}

async function recoveryFor(sessions: any[], config?: Record<string, unknown>, current?: string, logger?: any): Promise<string | null> {
  const cm = new CheckpointManager(mkMgr(sessions), { mode: "every_turn", ...config } as never, undefined, logger ?? silentLogger);
  await cm.getRecoveryContext(current);
  return cm.consumeRecovery();
}

describe("recovery quota & TTL (v6.23.0 R-9/R-10)", () => {
  it("T-4a: 42 unclosed sessions -> total injection <= 2000 chars, V-3 counters logged", async () => {
    const many = Array.from({ length: 42 }, (_, i) => snap(`s${i}`, i * 0.5));
    const info = vi.fn();
    const ctx = await recoveryFor(many, undefined, undefined, { info, warn: vi.fn(), error: vi.fn() });
    expect(ctx).not.toBeNull();
    expect(ctx!.length).toBeLessThanOrEqual(2000);
    // V-3: both counters must reach an info-level log, non-silent.
    const found = info.mock.calls.map((c) => c[1]).find((d: any) => d && "droppedByQuota" in d);
    expect(found).toBeTruthy();
    expect(found!.droppedByQuota).toBe(39); // 42 - maxSessions(3)
    expect(found!.droppedByTtl).toBe(0);    // all within the 48h default TTL
  });

  it("T-4b: 3 sessions of <=600 chars each stay fully intact (no false truncation)", async () => {
    const three = [snap("a1", 1), snap("b2", 2), snap("c3", 3)];
    const ctx = await recoveryFor(three);
    expect(ctx).not.toBeNull();
    expect(ctx!.length).toBeLessThanOrEqual(1500);
    expect(ctx).not.toContain("(truncated)");
    expect(ctx).not.toContain("未展示");
    // all three blocks survive whole — the oldest keeps its closing line too
    for (const id of ["a1", "b2", "c3"]) expect(ctx).toContain(`topic-${id}`);
    expect(ctx!.split("[Session Recovery]").length - 1).toBe(3);
  });

  it("T-4c: 4 sessions -> only the 3 most recent (lastActiveAt desc) appear", async () => {
    const four = [snap("old", 40), snap("mid1", 20), snap("mid2", 10), snap("new", 1)];
    const ctx = await recoveryFor(four);
    expect(ctx).not.toBeNull();
    expect(ctx!.split("[Session Recovery]").length - 1).toBe(3);
    expect(ctx).not.toContain("topic-old");
    for (const id of ["mid1", "mid2", "new"]) expect(ctx).toContain(`topic-${id}`);
  });

  it("T-5: single oversized session -> block <= 600 chars, word-boundary cut with marker", async () => {
    // ONLY activeTask.description is oversized (bare lists) so the sole
    // truncation site is its field cap — the block itself stays <600.
    const desc = "oneofakind twoofakind ".repeat(150); // ~3 KB
    const ctx = await recoveryFor([snap("huge", 1, { desc, bare: true })]);
    expect(ctx).not.toBeNull();
    expect(ctx!.length).toBeLessThanOrEqual(600);
    expect(ctx).toContain("… (truncated)");
    // not cut mid-word: the token right before the marker must exist as a
    // whole word in the description (i.e. followed by a space there)
    const cut = ctx!.slice(0, ctx!.indexOf("… (truncated)"));
    const lastToken = cut.split(/[\s]+/).filter(Boolean).pop() ?? "";
    expect(desc.includes(lastToken + " ")).toBe(true);
  });

  it("T-6: sessions older than the default 48h TTL are filtered out", async () => {
    const ctx = await recoveryFor([snap("fresh", 1), snap("stale", 49)]);
    expect(ctx).not.toBeNull();
    expect(ctx).toContain("topic-fresh");
    expect(ctx).not.toContain("topic-stale");
  });

  it("T-6b: maxRecoveryAgeHours is a LIVE knob (dead config resurrection, ruling R1 keeps default 48)", async () => {
    const ctx = await recoveryFor([snap("h2", 2), snap("h05", 0.5)], { maxRecoveryAgeHours: 1 });
    expect(ctx).not.toBeNull();
    expect(ctx).toContain("topic-h05");
    expect(ctx).not.toContain("topic-h2");
  });

  it("T-6c: current session id is still excluded (v5.11.3 semantics intact)", async () => {
    const ctx = await recoveryFor([snap("mine", 1), snap("other", 2)], undefined, "mine");
    expect(ctx).not.toContain("topic-mine");
    expect(ctx).toContain("topic-other");
  });

  it("assertRecoveryWithinBounds: exported defense line behaves as specified", () => {
    expect(assertRecoveryWithinBounds(null as never, 2000)).toEqual({ ok: true, length: 0 });
    expect(assertRecoveryWithinBounds("x".repeat(100), 2000)).toEqual({ ok: true, length: 100 });
    expect(assertRecoveryWithinBounds("x".repeat(2001), 2000)).toEqual({ ok: false, length: 2001 });
  });
});

describe("config reachability through register() (v6.23.0 R-9 keys, DV-3 lesson)", () => {
  function mkRegisterApi(pluginConfig: Record<string, unknown>, sink: (e: any) => void): any {
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("claw-ctx.shared-engine-state.v1")];
    return {
      id: "rb-api",
      config: {},
      pluginConfig,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      registerContextEngine: vi.fn((_i: string, factory: (ctx: any) => any) => sink(factory({}))),
      on: vi.fn(),
    };
  }

  it("T-7: recoveryMax* keys reach the engine config AND the CheckpointManager limits via register()", () => {
    let engine: any = null;
    plugin.register(mkRegisterApi({
      workspaceDir: fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-rb-")),
      recoveryMaxSessions: 2,
      recoveryMaxItemChars: 300,
      recoveryMaxTotalChars: 900,
    }, (e) => { engine = e; }));
    expect(engine).toBeTruthy();
    const cfg = engine.config;
    expect(cfg.recoveryMaxSessions).toBe(2);
    expect(cfg.recoveryMaxItemChars).toBe(300);
    expect(cfg.recoveryMaxTotalChars).toBe(900);
    const cmCfg = engine._checkpointManager._config;
    expect(cmCfg.recoveryLimits.maxSessions).toBe(2);
    expect(cmCfg.recoveryLimits.maxItemChars).toBe(300);
    expect(cmCfg.recoveryLimits.maxTotalChars).toBe(900);
  });

  it("T-7b: absent keys -> checkpoint limits fall back to 3/600/2000 (not undefined arithmetic)", () => {
    let engine: any = null;
    plugin.register(mkRegisterApi({ workspaceDir: fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-rb-")) }, (e) => { engine = e; }));
    const cmCfg = engine._checkpointManager._config;
    expect(cmCfg.recoveryLimits).toEqual({ maxSessions: 3, maxItemChars: 600, maxTotalChars: 2000 });
    expect(cmCfg.maxRecoveryAgeHours).toBe(48); // ruling R1: default untouched
  });

  it("T-7c: invalid numbers (<=0/NaN) are treated as unset", () => {
    let engine: any = null;
    plugin.register(mkRegisterApi({
      workspaceDir: fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-rb-")),
      recoveryMaxSessions: 0,
      recoveryMaxItemChars: Number.NaN,
      recoveryMaxTotalChars: -5,
    }, (e) => { engine = e; }));
    expect(engine._checkpointManager._config.recoveryLimits)
      .toEqual({ maxSessions: 3, maxItemChars: 600, maxTotalChars: 2000 });
  });
});

describe("session_end closes the recovery entry (v6.23.0 R-10)", () => {
  it("T-8: register() wires a session_end handler; reset closes, compaction skips, ctx fallback honored", async () => {
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("claw-ctx.shared-engine-state.v1")];
    const handlers: Record<string, (event: any, ctx: any) => Promise<void> | void> = {};
    let engine: any = null;
    const api: any = {
      id: "rb-api",
      config: {},
      pluginConfig: { workspaceDir: fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-rb-")) },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      registerContextEngine: vi.fn((_i: string, factory: (ctx: any) => any) => { engine = factory({}); }),
      on: vi.fn((name: string, h: any) => { handlers[name] = h; }),
    };
    plugin.register(api);
    // the registration itself is the e5bf19c red point
    expect(typeof handlers.session_end).toBe("function");

    const closed: string[] = [];
    engine.closeSession = async (sid: string) => { closed.push(sid); };

    await handlers.session_end({ reason: "reset", sessionId: "sx" }, {});
    expect(closed).toContain("sx");

    await handlers.session_end({ reason: "compaction", sessionId: "cy" }, {});
    expect(closed).not.toContain("cy"); // post-compact snapshot race must not close

    await handlers.session_end({}, { sessionId: "dz" });
    expect(closed).toContain("dz"); // ctx fallback spelling
    expect(closed.length).toBe(2); // sx + dz only

    await handlers.session_end({}, {}); // nothing identifiable -> no-op, no throw
    expect(closed.length).toBe(2); // unchanged: no guessing of session identity

    // closeSession throwing must never escape into the host drain (2s budget)
    engine.closeSession = async () => { throw new Error("store down"); };
    await expect(Promise.resolve(handlers.session_end({ reason: "idle", sessionId: "ex" }, {}))).resolves.toBeUndefined();
  });

  it.skipIf(!hasRealClawMem)("T-8b (behavior evidence): real claw-mem — closeSession removes the session from the unclosed set", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-rb-live-"));
    const engine: any = new ClawContextEngine({ workspaceDir: dir, sessionResume: false }, silentLogger, undefined);
    const mgr = engine.manager;
    await (mgr.init ? mgr.init() : Promise.resolve());
    const now = Date.now();
    mgr.sessionSnapshot({
      snapshot: {
        sessionId: "live-sess", startedAt: now - 60_000, lastActiveAt: now,
        turnCount: 3, currentTopic: "proof", recentDecisions: [], pendingItems: [], keyEntities: [], isClosed: false,
      },
    });
    const pre = await mgr.sessionGetUnclosed();
    expect((pre?.sessions ?? []).some((s: any) => s.sessionId === "live-sess")).toBe(true);

    await engine._checkpointManager.closeSession("live-sess");

    const post = await mgr.sessionGetUnclosed();
    expect((post?.sessions ?? []).some((s: any) => s.sessionId === "live-sess")).toBe(false);
    // and getRecoveryContext on a fresh manager would no longer see it
    const cm2 = new CheckpointManager(mgr, { mode: "every_turn" }, undefined, silentLogger);
    const ctx = await cm2.getRecoveryContext(undefined);
    expect(ctx === null || !ctx.includes("live-sess")).toBe(true);
  });
});
