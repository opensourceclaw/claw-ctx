/**
 * claw-ctx v6.20.3 — recap shown-map (process-level once per session).
 *
 * v6.20.2's _recapEmitted re-arms on every bootstrap(), and the host calls
 * engine.bootstrap() per turn (E-1: "Loaded N previous session(s)" fires only
 * from that call site; 12 hits in one gateway day, 6 within one process
 * lifetime) — so recap re-injected every turn, the very echo Peter reported.
 * 6.20.3 adds a process-level `_recapShown` LRU keyed by sessionId that
 * SURVIVES reset()/bootstrap(). Evidence chain in receipt §E-1..E-3.
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ClawContextEngine } from "../../src/engine";

function mockLogger(): any {
  return { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} };
}

const RECAP_MARKER = "[Session Recap]";

/**
 * Mock manager whose session_summary search returns one record PER KNOWN
 * SESSION with a per-session generation counter — RecapLoader filters by
 * metadata.session_id, so each session sees only its own, ever-fresher recap.
 */
function mkManager(sessions: string[]): any {
  const gens = new Map<string, number>(sessions.map((s) => [s, 0]));
  return {
    injectConstitution: vi.fn(),
    store: vi.fn().mockResolvedValue({}),
    search: vi.fn().mockImplementation(async (query: string) => {
      if (query === "session_summary") {
        return [...gens.keys()].map((s) => {
          const n = (gens.get(s) ?? 0) + 1;
          gens.set(s, n);
          return {
            content: JSON.stringify({
              theme: `recap-${s}-gen${n}`,
              pendingTasks: [`task-${s}-${n}`],
              timestamp: 1721660000000 + n * 1000,
              sessionId: s,
            }),
            score: 0.9,
            timestamp: 1721660000000 + n * 1000,
            metadata: { session_id: s },
          };
        });
      }
      return [{ content: "a memory hit", score: 0.9 }];
    }),
  };
}

function mkEngine(sessions: string[]): ClawContextEngine {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-shown-"));
  return new ClawContextEngine(
    { workspaceDir: dir, sessionResume: { injectMode: "recap" } },
    mockLogger(),
    mkManager(sessions),
  );
}

async function turn(engine: ClawContextEngine, sessionId: string): Promise<string> {
  await engine.bootstrap({ sessionId, sessionFile: "/tmp/none.jsonl" });
  const result = await engine.assemble({
    sessionId,
    messages: [{ role: "user", content: "hello" }],
    prompt: "hello",
  });
  await engine.afterTurn({
    sessionId,
    messages: [{ role: "user", content: "hello" }],
    prePromptMessageCount: 1,
  });
  return result.systemPromptAddition ?? "";
}

const managerOf = (engine: ClawContextEngine): any => (engine as any)._sessionResume;

describe("recap shown-map across host per-turn lifecycles (v6.20.3)", () => {
  it("F-1: three host-style turns (bootstrap→assemble→afterTurn) inject the recap ONLY on turn one", async () => {
    const engine = mkEngine(["sess-x"]);
    const t1 = await turn(engine, "sess-x");
    const t2 = await turn(engine, "sess-x");
    const t3 = await turn(engine, "sess-x");
    expect(t1).toContain(RECAP_MARKER);
    expect(t2).not.toContain(RECAP_MARKER);
    expect(t3).not.toContain(RECAP_MARKER);
  });

  it("F-2: shown memory survives explicit reset() (the v6.20.2 boundary)", async () => {
    const engine = mkEngine(["sess-y"]);
    await turn(engine, "sess-y");
    expect(managerOf(engine)._recapShown.has("sess-y")).toBe(true);
    managerOf(engine).reset(); // must NOT wipe the shown map (6.20.3 vs 6.20.2 line)
    expect(managerOf(engine)._recapShown.has("sess-y")).toBe(true);
  });

  it("F-3: not-shown still means not-unloaded — bootstrap reloads fresh recap even when injection is suppressed", async () => {
    const engine = mkEngine(["sess-z"]);
    await turn(engine, "sess-z"); // turn 1: shown, gen1 loaded
    // turn 2 lifecycle: bootstrap FIRST — data must be fresh (gen2) even though
    // the injection will be suppressed. Probe BEFORE assemble/afterTurn because
    // afterTurn legitimately resets _recap (that's the v6.20.2 re-arm path).
    await engine.bootstrap({ sessionId: "sess-z", sessionFile: "/tmp/none.jsonl" });
    const loaded = managerOf(engine)._recap?.formatted ?? "";
    expect(loaded).toContain("recap-sess-z-gen"); // loader re-ran (freshness red line, C-2 §2.3)
    const addition = await (async () => {
      const r = await engine.assemble({ sessionId: "sess-z", messages: [{ role: "user", content: "hi" }], prompt: "hi" });
      return r.systemPromptAddition ?? "";
    })();
    expect(addition).not.toContain(RECAP_MARKER); // suppressed despite fresh data
    expect(loaded).not.toBe(""); // and NOT by way of the data having vanished
  });

  it("F-4: two sessions on one engine each get exactly their own first injection", async () => {
    const engine = mkEngine(["sess-A", "sess-B"]);
    expect(await turn(engine, "sess-A")).toContain(RECAP_MARKER);
    expect(await turn(engine, "sess-B")).toContain(RECAP_MARKER);
    expect(await turn(engine, "sess-A")).not.toContain(RECAP_MARKER);
    expect(await turn(engine, "sess-B")).not.toContain(RECAP_MARKER);
  });

  it("F-5: LRU cap 512, size never exceeds, eviction fails OPEN", async () => {
    const sessions = Array.from({ length: 513 }, (_, i) => `bulk-${i}`);
    const engine = mkEngine(sessions);
    const manager = managerOf(engine);
    for (const s of sessions) {
      await turn(engine, s);
      expect(manager._recapShown.size).toBeLessThanOrEqual(512);
    }
    // bulk-0 was evicted (bulk-1..bulk-512 fill the window) → may show once more
    expect(manager._recapShown.has("bulk-0")).toBe(false);
    expect(await turn(engine, "bulk-0")).toContain(RECAP_MARKER); // fail-open, never fail-closed
    expect(await turn(engine, "bulk-0")).not.toContain(RECAP_MARKER); // once only, again
    expect(manager._recapShown.size).toBeLessThanOrEqual(512);
  });
});
