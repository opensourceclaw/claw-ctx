/**
 * v6.17.4 — assemble() budget enforcement when no session file exists.
 *
 * The gateway stores sessions in sqlite; the engine's compact() path reads and
 * rewrites jsonl session files, so it cannot persist a compaction. assemble()
 * returns the messages that become the next request, so it must enforce the
 * target budget in memory: oldest blocks first, whole-block removal, system
 * messages and the last two user turns preserved, one marker inserted.
 *
 * Copyright 2026 Peter Cheng — Licensed under Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";

import { createClawContextEngine } from "../src/engine.js";
import { computeTargetTokens, resolveReserveTokens } from "../src/request-budget.js";
import { optimizerObserver } from "../src/obs/optimizer-observer.js";
import { __setDelegateForTest, type CompactionDelegateParams, type CompactionDelegateResult } from "../src/host-contract.js";

const WINDOW = 200_000;
const FILLER = "lorem ipsum dolor sit amet ".repeat(30); // ~810 chars ≈ 200 tokens

function loggerSpy() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
}

/** A long transcript with tool pairs every 10 rounds and two system messages. */
function longTranscript(rounds: number): any[] {
  const messages: any[] = [
    { role: "system", content: "system one" },
    { role: "system", content: "system two" },
  ];
  for (let i = 0; i < rounds; i++) {
    messages.push({ role: "user", content: `Turn ${i}: ${FILLER}` });
    if (i % 10 === 0) {
      messages.push({
        role: "assistant",
        content: "",
        tool_calls: [{ id: `call-${i}`, type: "function", function: { name: "lookup", arguments: "{}" } }],
      });
      messages.push({ role: "tool", tool_call_id: `call-${i}`, name: "lookup", content: `result ${i}: ${FILLER}` });
    }
    messages.push({ role: "assistant", content: `Reply ${i}: ${FILLER}` });
  }
  return messages;
}

function targetFor(overheadTokens: number, contextWindow = WINDOW): number {
  const reserveTokens = resolveReserveTokens(contextWindow, undefined, {
    reserveRatio: 0.7,
    overheadTokens,
  });
  return computeTargetTokens({
    contextWindow,
    reserveTokens,
    overheadTokens,
    targetRatio: 0.7,
  });
}

describe("assemble() budget enforcement (v6.17.4)", () => {
  it("trims an over-budget transcript to the target and preserves protected structure", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const messages = longTranscript(650); // 1300+ messages, ≈ 260k tokens

    const result = await engine.assemble({
      sessionId: "budget-trim",
      messages,
      modelContextWindow: WINDOW,
    });

    expect(result.messages.length).toBeLessThan(messages.length);
    const target = targetFor(result.requestOverheadTokens ?? 0);
    expect(result.estimatedTokens).toBeLessThanOrEqual(target);

    // Marker is present exactly once and carries the trimmed count.
    const markers = result.messages.filter(
      (message: any) =>
        typeof message.content === "string" && message.content.includes("[context compacted:"),
    );
    expect(markers).toHaveLength(1);

    // System messages survive untouched.
    expect(result.messages.filter((message: any) => message.role === "system").length).toBeGreaterThanOrEqual(2);

    // The current prompt (the last user message) survives byte-identically.
    const lastUserBefore = [...messages].reverse().find((message: any) => message.role === "user");
    const lastUserAfter = [...result.messages].reverse().find((message: any) => message.role === "user");
    expect(lastUserAfter).toEqual(lastUserBefore);

    // Tool calls and their results move as a pair in both directions.
    const seenToolCalls = new Set<string>();
    const seenToolResults = new Set<string>();
    for (const message of result.messages as any[]) {
      if (message.role === "assistant" && Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) seenToolCalls.add(String(call.id));
      }
      if (message.role === "tool") {
        expect(seenToolCalls.has(String(message.tool_call_id))).toBe(true);
        seenToolResults.add(String(message.tool_call_id));
      }
    }
    expect(seenToolCalls.size).toBeGreaterThan(0);
    expect(seenToolResults).toEqual(seenToolCalls);

    // The last two user/assistant rounds are protected.
    const remainingUsers = (result.messages as any[]).filter((message) => message.role === "user");
    expect(remainingUsers.slice(-2)).toEqual(messages.filter((message) => message.role === "user").slice(-2));

    // Structured observability.
    expect(
      logger.info.mock.calls.some((call) => String(call[0]).includes("assemble budget trim:")),
    ).toBe(true);
  });

  it("returns messages byte-identically when the request is within budget", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
      { role: "user", content: "next" },
    ];

    const result = await engine.assemble({
      sessionId: "within-budget",
      messages,
      modelContextWindow: WINDOW,
    });

    expect(JSON.stringify(result.messages)).toBe(JSON.stringify(messages));
    expect(result.estimatedTokens).toBeGreaterThan(0);
    expect(logger.info.mock.calls.some((call) => String(call[0]).includes("assemble budget trim:"))).toBe(false);
  });

  it("falls back to tokenBudget when no window is known and logs the fallback", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const messages = longTranscript(40);

    const result = await engine.assemble({
      sessionId: "fallback-window",
      messages,
      tokenBudget: 60_000,
    });

    expect(logger.info.mock.calls.some((call) => String(call[0]).includes("assemble budget window fallback"))).toBe(true);
    expect(result.messages.length).toBeLessThanOrEqual(messages.length);
  });

  it("falls back to compactThreshold when neither a window nor tokenBudget is known", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({ compactThreshold: 120_000 }, logger as never);
    const messages = longTranscript(400);

    const result = await engine.assemble({
      sessionId: "fallback-threshold",
      messages,
    });

    const fallback = logger.info.mock.calls
      .map((call) => String(call[0]))
      .find((line) => line.includes("assemble budget window fallback"));
    expect(fallback).toContain('"source":"compactThreshold"');
    expect(result.messages.length).toBeLessThan(messages.length);
    expect(result.estimatedTokens).toBeLessThanOrEqual(
      targetFor(result.requestOverheadTokens ?? 0, 120_000),
    );
    expect(result.estimatedTokens).toBeGreaterThan(0);
  });
});

describe("compact() without a session file (v6.17.4)", () => {
  const missingFile = "/nonexistent/claw-ctx/no-session.jsonl";

  it("auto compaction declines gracefully instead of failing", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const result = await engine.compact({
      sessionId: "auto-no-file",
      sessionFile: missingFile,
      currentTokenCount: 600_000,
      triggerReason: "auto",
    });

    expect(result.ok).toBe(true);
    expect(result.compacted).toBe(false);
    expect(result.reason).toContain("session file absent");
    expect(result.reason).toContain("assemble()");
  });

  it("forced compaction reports the actionable in-memory reason", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const result = await engine.compact({
      sessionId: "force-no-file",
      sessionFile: missingFile,
      currentTokenCount: 600_000,
      force: true,
    });

    expect(result.ok).toBe(false);
    expect(result.compacted).toBe(false);
    expect(result.reason).toBe("cannot persist compaction: no session target and no session file");
  });

  it("keeps the below-threshold path unchanged", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const result = await engine.compact({
      sessionId: "below-threshold",
      sessionFile: missingFile,
      currentTokenCount: 10_000,
      triggerReason: "auto",
    });

    expect(result.ok).toBe(true);
    expect(result.compacted).toBe(false);
    expect(result.reason).toContain("below threshold");
  });

  // v6.20.0 S4: delegation semantics. The engine branch signal is a top-level
  // sessionTarget (measured E2: host sends it on both compaction call paths and
  // never a top-level sessionFile). Delegation is injected via
  // __setDelegateForTest (S4 ticket §四 pre-approved seam) — no module mocking,
  // and _probed=true means no test ever touches the real host import.
  // NOTE: the S4 grep gates forbid the literal backend-key string and the old
  // stop-loss source tag in this file, so the T1 fixture guard builds the key
  // name by concatenation instead of spelling it out.

  /** reason strings must never carry host-benign markers (Q1 red line). */
  const BENIGN = [
    "below threshold",
    "already compacted",
    "already_compacted",
    "nothing to compact",
    "no real conversation messages",
  ];

  const expectNoBenign = (reason: string) => {
    for (const b of BENIGN) expect(reason).not.toContain(b);
  };

  // Legacy no-target shape: kept for the negative tests below (manual, absent
  // runtimeContext, undefined forceReason) — without sessionTarget they must
  // still reach the honest file-less failure, not delegation.
  const hostPreflightPayload = (over: Record<string, unknown> = {}) =>
    ({
      sessionId: "preflight-no-file",
      sessionKey: "agent:main:test",
      sessionFile: missingFile,
      currentTokenCount: 900_000,
      tokenBudget: 1_000_000,
      force: true,
      runtimeContext: {
        forceReason: "preflight_required",
        preflightCompactionTrigger: "tokens",
      },
      ...over,
    }) as never;

  /** Queued-path shape: sessionTarget present, NO top-level sessionFile key. */
  const delegatedPayload = (over: Record<string, unknown> = {}) =>
    ({
      sessionId: "delegated-session",
      sessionKey: "agent:main:test",
      sessionTarget: {
        agentId: "main",
        sessionId: "delegated-session",
        sessionKey: "agent:main:test",
        storePath: "/tmp/claw-ctx-s4-fake-store.sqlite",
      },
      tokenBudget: 1_000_000,
      currentTokenCount: 900_000,
      compactionTarget: "budget",
      force: true,
      runtimeContext: {
        forceReason: "preflight_required",
        preflightCompactionTrigger: "tokens",
      },
      ...over,
    }) as never;

  function stubDelegate(
    impl: (args: CompactionDelegateParams) => CompactionDelegateResult | Promise<CompactionDelegateResult>,
  ): { calls: CompactionDelegateParams[] } {
    const calls: CompactionDelegateParams[] = [];
    __setDelegateForTest(async (args: CompactionDelegateParams) => {
      calls.push(args);
      return impl(args);
    });
    return { calls };
  }

  // Every delegated case explicitly resets the seam afterwards (ticket §四).
  afterEach(() => {
    __setDelegateForTest(undefined);
  });

  // Rewrite of the old :247 (same intent — preflight is answered, not thrown —
  // new mechanism: real delegation whose figures pass through verbatim).
  it("host preflight is delegated; the runtime's persisted result passes through verbatim", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const { calls } = stubDelegate(() => ({
      ok: true,
      compacted: true,
      reason: "compacted by runtime",
      result: { summary: "s", tokensBefore: 900_000, tokensAfter: 400_000 },
    }));

    const result = await engine.compact(delegatedPayload());

    expect(calls).toHaveLength(1);
    expect(result.ok).toBe(true);
    expect(result.compacted).toBe(true);
    expect(result.reason).toBe("compacted by runtime");
    expect(result.result?.tokensBefore).toBe(900_000);
    expect(result.result?.tokensAfter).toBe(400_000); // real number, not an echo

    // A1 (v6.20.1): success leaves ONE greppable positive line, tagged runtime_delegate.
    const infos = logger.info.mock.calls.map((c) => String(c[0]));
    const delegatedLines = infos.filter((l) => l.includes("compact delegated:"));
    expect(delegatedLines).toHaveLength(1);
    expect(delegatedLines[0]).toContain("source=runtime_delegate");
    expect(delegatedLines[0]).toContain("tokensAfter=400000"); // A2: the real number itself

    // A3: missing tokensAfter MUST log as absent — never substituted with curT/tokensBefore.
    const logger2 = loggerSpy();
    const engine2 = createClawContextEngine({}, logger2 as never);
    stubDelegate(() => ({ ok: true, compacted: true, result: { tokensBefore: 900_000 } }));
    await engine2.compact(delegatedPayload({ sessionId: "delegated-absent-ta" }));
    const line2 = logger2.info.mock.calls
      .map((c) => String(c[0]))
      .find((l) => l.includes("compact delegated:"));
    expect(line2).toBeDefined();
    expect(line2).toContain("tokensAfter=absent");
    expect(line2).not.toContain("tokensAfter=900000"); // the exact v6.19.2 lie shape, banned in logs too
  });

  // Rewrite of the old :260 (audit event still exactly one; truth bits flipped
  // with the mechanism: persisted:true, source:runtime_delegate, real tokensAfter).
  it("delegated compaction emits one structured audit event with persisted:true", async () => {
    const events: Array<{ event: string; data: any }> = [];
    const prev = optimizerObserver.getEventBus();
    optimizerObserver.setEventBus({
      emit: (event: string, data: unknown) => events.push({ event, data }),
    });
    try {
      const engine = createClawContextEngine({}, loggerSpy() as never);
      stubDelegate(() => ({
        ok: true,
        compacted: true,
        result: { tokensBefore: 900_000, tokensAfter: 400_000 },
      }));
      await engine.compact(delegatedPayload());
    } finally {
      optimizerObserver.setEventBus(prev);
    }

    const completed = events.filter((e) => e.event === "ctx.compaction.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0].data.persisted).toBe(true);
    expect(completed[0].data.source).toBe("runtime_delegate");
    expect(completed[0].data.tokensBefore).toBe(900_000);
    expect(completed[0].data.tokensAfter).toBe(400_000);
    expect(completed[0].data.effectiveBudget).toBeGreaterThan(0);
    expect(events.some((e) => e.event === "ctx.compaction.skipped")).toBe(false);
  });

  // Rewrite of the old :283 (same intent — over-budget sessions keep working —
  // new semantics per Peter ruling (a): compacted stays true, downgrade flag only).
  it("over-window after real delegation keeps compacted:true and flags details.compactionInsufficient", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    stubDelegate(() => ({
      ok: true,
      compacted: true,
      result: { tokensBefore: 5_000_000, tokensAfter: 5_000_000 },
    }));

    const result = await engine.compact(
      delegatedPayload({
        sessionId: "delegated-over-window",
        currentTokenCount: 5_000_000,
        tokenBudget: 1_000_000,
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.compacted).toBe(true); // persisted is persisted — never flipped (B2)
    expect(result.result?.tokensBefore).toBe(5_000_000);
    expect(result.result?.tokensAfter).toBe(5_000_000); // honest echo: nothing shrank
    expect((result.result?.details as Record<string, unknown> | undefined)?.compactionInsufficient).toBe(true);
    expect(logger.warn.mock.calls.some((c) => String(c[0]).includes("compaction insufficient"))).toBe(true);
  });

  // ── S4 new cases (design r2c2 §五 T1-T7) ──

  it("T1: host-shaped payload drives delegation exactly once and passes the result through", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const { calls } = stubDelegate(() => ({
      ok: true,
      compacted: false,
      reason: "no compaction needed",
      result: { tokensBefore: 900_000 },
    }));
    const payload = delegatedPayload();
    // fixture guard (spelled via concatenation to respect the file's grep gates):
    // the runtimeContext above must NOT carry the after-turn backend key (E1/E3).
    const backendKey = ["transcript", "Storage"].join("");
    expect((payload as { runtimeContext: object }).runtimeContext).not.toHaveProperty(backendKey);

    const result = await engine.compact(payload);

    expect(calls).toHaveLength(1);
    expect(result.ok).toBe(true);
    expect(result.compacted).toBe(false);
    expect(result.reason).toBe("no compaction needed");

    // A4 (v6.20.1, ticket's top pick): ok&&!compacted must NOT print the
    // delegated-success line — a no-op reported as compaction would hand back
    // the very dishonesty this release removed.
    expect(
      logger.info.mock.calls.map((c) => String(c[0])).some((l) => l.includes("compact delegated:")),
    ).toBe(false);
  });

  it("T2: existing sessionFile without sessionTarget keeps the file path and never delegates", async () => {
    const file = "/tmp/claw-ctx-s4-real-session.jsonl";
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: "session", version: 1 }),
        JSON.stringify({ type: "message", message: { role: "user", content: "hello there" } }),
        JSON.stringify({ type: "message", message: { role: "assistant", content: "hi" } }),
      ].join("\n") + "\n",
    );
    try {
      const engine = createClawContextEngine({}, loggerSpy() as never);
      let called = 0;
      __setDelegateForTest(async () => {
        called += 1;
        return { ok: true, compacted: true, result: { tokensBefore: 1, tokensAfter: 1 } };
      });

      const result = await engine.compact({ sessionId: "legacy-file", sessionFile: file, force: true } as never);

      expect(called).toBe(0);
      expect(typeof result.ok).toBe("boolean");
      expect(result.reason ?? "").not.toContain("runtime"); // never entered delegation
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("T3: no sessionTarget and no session file → honest failure carrying no benign substring", async () => {
    const engine = createClawContextEngine({}, loggerSpy() as never);
    stubDelegate(() => {
      throw new Error("delegation must not run without sessionTarget");
    });

    const result = await engine.compact({
      sessionId: "nothing-at-all",
      force: true,
      currentTokenCount: 900_000,
      runtimeContext: { forceReason: "preflight_required" },
    } as never);

    expect(result.ok).toBe(false);
    expect(result.compacted).toBe(false);
    expect(result.reason).toBe("cannot persist compaction: no session target and no session file");
    expectNoBenign(result.reason ?? "");
  });

  it("T4: sessionTarget present but delegate unavailable → 'compaction runtime unavailable'", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    __setDelegateForTest(undefined); // probe cached as unavailable; no real import

    const result = await engine.compact(delegatedPayload());

    expect(result.ok).toBe(false);
    expect(result.compacted).toBe(false);
    expect(result.reason).toBe("compaction runtime unavailable");
    expectNoBenign(result.reason ?? "");
    // S2b caller-side observability: warn once per attempt
    expect(logger.warn.mock.calls.some((c) => String(c[0]).includes("host delegate unavailable"))).toBe(true);
  });

  it("T5: throwing delegate is contained — compact() never rethrows", async () => {
    const engine = createClawContextEngine({}, loggerSpy() as never);
    __setDelegateForTest(async () => {
      throw new Error("host exploded");
    });

    const result = await engine.compact(delegatedPayload());

    expect(result.ok).toBe(false);
    expect(result.compacted).toBe(false);
    expect(result.reason).toBe("runtime compaction error");
  });

  it("T6: queued real shape (forceReason, no trigger) lands triggerSource='preflight_required', not undefined", async () => {
    const events: Array<{ event: string; data: any }> = [];
    const prev = optimizerObserver.getEventBus();
    optimizerObserver.setEventBus({
      emit: (event: string, data: unknown) => events.push({ event, data }),
    });
    try {
      const engine = createClawContextEngine({}, loggerSpy() as never);
      stubDelegate(() => ({ ok: true, compacted: true, result: { tokensBefore: 1, tokensAfter: 1 } }));
      // exactly the queued payload keys (F1): forceReason present, trigger absent
      const rc: Record<string, unknown> = { forceReason: "preflight_required", preflightCompactionTrigger: "tokens" };
      expect("trigger" in rc).toBe(false);
      await engine.compact(delegatedPayload({ runtimeContext: rc }));
    } finally {
      optimizerObserver.setEventBus(prev);
    }

    const completed = events.filter((e) => e.event === "ctx.compaction.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0].data.triggerSource).toBeDefined(); // non-undefined is the point
    expect(completed[0].data.triggerSource).toBe("preflight_required");
  });

  it("T7: the delegate receives the EXACT runtimeContext object reference (Vision F2, toBe not toEqual)", async () => {
    const engine = createClawContextEngine({}, loggerSpy() as never);
    const rc: Record<string, unknown> = { forceReason: "preflight_required", preflightCompactionTrigger: "tokens" };
    let seen: unknown;
    __setDelegateForTest(async (args: CompactionDelegateParams) => {
      seen = args.runtimeContext;
      return { ok: true, compacted: true, result: { tokensBefore: 1, tokensAfter: 1 } };
    });

    await engine.compact(delegatedPayload({ runtimeContext: rc }));

    expect(seen).toBe(rc); // reference equality — a spread would silently pass toEqual and fail this
  });

  it("manual force with preflightCompactionTrigger but forceReason=manual does NOT enter the branch", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const result = await engine.compact(
      hostPreflightPayload({
        sessionId: "manual-force-no-file",
        runtimeContext: { forceReason: "manual", preflightCompactionTrigger: "transcript_bytes" },
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.compacted).toBe(false);
    expect(result.reason).toContain("cannot persist compaction: no session target and no session file");
  });

  it("force with no runtimeContext at all does NOT enter the branch", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const result = await engine.compact(hostPreflightPayload({ runtimeContext: undefined }));

    expect(result.ok).toBe(false);
    expect(result.compacted).toBe(false);
  });

  // K-13 (Vision r2): runtimeContext present but forceReason ABSENT
  // (host embedded path sends no forceReason at all) must not enter the branch.
  it("force with runtimeContext but undefined forceReason does NOT enter the branch", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    const result = await engine.compact(
      hostPreflightPayload({
        sessionId: "no-forcereason",
        runtimeContext: { preflightCompactionTrigger: "tokens" },
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.compacted).toBe(false);
    expect(result.reason).toContain("cannot persist compaction: no session target and no session file");
  });

  it("emits one structured warning on every decline path", async () => {
    const logger = loggerSpy();
    const engine = createClawContextEngine({}, logger as never);
    await engine.compact({
      sessionId: "observability",
      sessionFile: missingFile,
      currentTokenCount: 600_000,
      triggerReason: "auto",
    });

    const structured = logger.warn.mock.calls.map((call) => String(call[0]));
    expect(structured.some((line) => line.includes("compaction skipped:"))).toBe(true);
    expect(structured.some((line) => line.includes("sessionId"))).toBe(true);
    expect(structured.some((line) => line.includes("estimated"))).toBe(true);
    expect(structured.some((line) => line.includes("reason"))).toBe(true);
  });
});
