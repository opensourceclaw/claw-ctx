/**
 * claw-ctx v6.20.2 — recap one-shot consumption (WI: recap-once).
 *
 * Symptom (Peter): after 6.19.0 made injectMode="recap" the default, every
 * turn re-injected the same `[Session Recap]` line — the recap branch of
 * assemble() had no consumption semantics, unlike checkpoint recovery
 * (`consumeRecovery()` + "recovery context consumed"). These tests call
 * assemble() repeatedly on the SAME engine and pin the one-shot contract,
 * plus re-arming on bootstrap()/reset(), and that full/compact/disabled
 * paths are untouched.
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ClawContextEngine } from "../../src/engine";
import { SessionResumeManager } from "../../src/session-resume/bootstrap.js";

/**
 * S-4/S-4b were REWRITTEN on 2026-12-12 per the F-6 ruling appended to ticket
 * task-friday-clawctx-recap-shown-map-20261212.md §三 (Jarvis, 票面缺陷自纠):
 * the old assertions ("re-bootstrap / reset re-arms one injection") encoded
 * v6.20.2 semantics that 6.20.3 exists to eliminate — the host calls
 * engine.bootstrap() EVERY turn, so re-arm == per-turn re-injection == Peter's
 * symptom. New semantics: once per session per PROCESS, surviving
 * reset()/re-bootstrap(). Kept on the manager direct-call surface per ruling.
 */
function mkManagerDirect(sessions: string[]): SessionResumeManager {
  const gens = new Map<string, number>(sessions.map((s) => [s, 0]));
  const inner = {
    injectConstitution: () => {},
    store: async () => ({}),
    search: async (query: string) => {
      if (query === "session_summary") {
        return [...gens.keys()].map((s) => {
          const n = (gens.get(s) ?? 0) + 1;
          gens.set(s, n);
          return {
            content: JSON.stringify({
              theme: `theme-${s}-${n}`,
              pendingTasks: [`pending-${s}-${n}`],
              timestamp: 1721660000000 + n,
              sessionId: s,
            }),
            score: 0.9,
            timestamp: 1721660000000 + n,
            metadata: { session_id: s },
          };
        });
      }
      return [{ content: "a memory hit", score: 0.9 }];
    },
  };
  return new SessionResumeManager(inner as never, { injectMode: "recap" });
}

function mockLogger(): any {
  return { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} };
}

const RECAP_MARKER = "[Session Recap]";

function recapRecord() {
  return {
    content: JSON.stringify({
      theme: "Ship compact recap",
      pendingTasks: ["Open the PR"],
      timestamp: 1721660000000,
      sessionId: "session-recap-once",
    }),
    score: 0.9,
    timestamp: 1721660000000,
    metadata: { session_id: "session-recap-once" },
  };
}

function mkManager(): any {
  return {
    injectConstitution: vi.fn(),
    store: vi.fn().mockResolvedValue({}),
    search: vi.fn().mockImplementation(async (query: string) => {
      if (query === "session_summary") return [recapRecord()];
      return [{ content: "a memory hit", score: 0.9 }];
    }),
  };
}

function mkEngine(sessionResume: Record<string, unknown>): ClawContextEngine {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-recap-once-"));
  return new ClawContextEngine({ workspaceDir: dir, sessionResume }, mockLogger(), mkManager());
}

async function additionOf(engine: ClawContextEngine): Promise<string> {
  const result = await engine.assemble({
    sessionId: "session-recap-once",
    messages: [{ role: "user", content: "hello" }],
    prompt: "hello",
  });
  return result.systemPromptAddition ?? "";
}

describe("recap one-shot semantics (v6.20.2)", () => {
  it("S-1: second assemble() in the same session must NOT re-inject the recap line", async () => {
    const engine = mkEngine({ injectMode: "recap" });
    await engine.bootstrap({
      sessionId: "session-recap-once",
      sessionFile: "/tmp/session-recap-once.jsonl",
    });

    const first = await additionOf(engine);
    expect(first).toContain(RECAP_MARKER); // baseline: first turn injects

    const second = await additionOf(engine);
    expect(second).not.toContain(RECAP_MARKER); // one-shot: second turn must not
    // other stable content (memory hits) must survive untouched
    expect(second).toContain("a memory hit");
  });

  it("S-4 (6.20.3 semantics, F-6 ruling 2026-12-12): re-bootstrap for the SAME session does NOT re-inject", async () => {
    const mgr = mkManagerDirect(["session-recap-once"]);
    await mgr.bootstrap("session-recap-once");
    expect(mgr.assemble()).toContain(RECAP_MARKER); // first turn injects
    expect(mgr.assemble()).toBeNull(); // same-lifecycle one-shot (v6.20.2, retained)
    await mgr.bootstrap("session-recap-once"); // NEW lifecycle, same session
    expect(mgr.assemble()).toBeNull(); // v6.20.3: shown map survives bootstrap
  });

  it("S-4b (6.20.3 semantics, F-6 ruling 2026-12-12): reset() keeps the shown map; other sessions keep their own first injection", async () => {
    const mgr = mkManagerDirect(["session-recap-once", "session-other"]);
    await mgr.bootstrap("session-recap-once");
    expect(mgr.assemble()).toContain(RECAP_MARKER);
    expect(mgr.assemble()).toBeNull();

    mgr.reset(); // must NOT clear the process-level shown map
    await mgr.bootstrap("session-recap-once");
    expect(mgr.assemble()).toBeNull(); // survives reset + re-bootstrap

    await mgr.bootstrap("session-other"); // different session…
    expect(mgr.assemble()).toContain(RECAP_MARKER); // …still gets exactly its own first
    expect(mgr.assemble()).toBeNull();
  });

  it("S-5: full mode keeps injecting its history block on every turn (not one-shot)", async () => {
    const manager = {
      injectConstitution: vi.fn(),
      store: vi.fn().mockResolvedValue({}),
      search: vi.fn().mockResolvedValue([
        {
          content: "earlier decision",
          score: 0.9,
          timestamp: 1721660000000,
          metadata: { session_id: "session-recap-once" },
        },
      ]),
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-full-"));
    const engine = new ClawContextEngine(
      { workspaceDir: dir, sessionResume: { injectMode: "full" } },
      mockLogger(),
      manager as any,
    );
    await engine.bootstrap({ sessionId: "session-recap-once", sessionFile: "/tmp/x.jsonl" });
    const a1 = await additionOf(engine);
    const a2 = await additionOf(engine);
    // S-5 intent: full mode is NOT one-shot — identical repeat injection,
    // asserted behaviorally (exact block format is another ticket's contract).
    expect(a1.length).toBeGreaterThan(0);
    expect(a2).toBe(a1);
  });

  it("S-5b: disabled mode never injects", async () => {
    const engine = mkEngine({ injectMode: "disabled" });
    await engine.bootstrap({ sessionId: "session-recap-once", sessionFile: "/tmp/x.jsonl" });
    expect(await additionOf(engine)).not.toContain(RECAP_MARKER);
  });

  // ── v6.23.0 append (recovery-bounds impl ticket, recap-once 仅追加) ──
  // R-7 §3: the one-shot semantics must survive the recap-provenance query
  // change. This fixture mimics the LIVE store (summary reachable ONLY via the
  // "theme" query, never via "session_summary"), so on e5bf19c the loader
  // finds nothing and the first-turn injection assertion is RED; after the
  // change it is green AND still strictly one-shot.
  it("S-6 (v6.23.0): recap reachable only via the theme query still injects exactly once", async () => {
    const themeManager = {
      injectConstitution: vi.fn(),
      store: vi.fn().mockResolvedValue({}),
      search: vi.fn(async (query: string) => {
        if (query === "theme") {
          return [{
            content: JSON.stringify({
              theme: "Bounds recap",
              pendingTasks: ["Close the receipt"],
              timestamp: 1721660000000,
              sessionId: "session-recap-once",
            }),
            score: 0.9,
            timestamp: 1721660000000,
            tags: ["session_summary", "continuity"],
            metadata: { session_id: "session-recap-once" },
          }];
        }
        return [{ content: "a memory hit", score: 0.9 }];
      }),
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-recap-s6-"));
    const engine = new ClawContextEngine(
      { workspaceDir: dir, sessionResume: { injectMode: "recap" } },
      mockLogger(),
      themeManager as any,
    );
    await engine.bootstrap({ sessionId: "session-recap-once", sessionFile: "/tmp/s6.jsonl" });

    const first = await additionOf(engine);
    expect(first).toContain(RECAP_MARKER); // theme-query path finds the recap
    expect(first).toContain("Bounds recap");

    const second = await additionOf(engine);
    expect(second).not.toContain(RECAP_MARKER); // one-shot untouched by 6.23.0
    expect(second).toContain("a memory hit");
  });
});
