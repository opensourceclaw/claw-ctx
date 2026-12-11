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

  it("S-4: re-bootstrap (new session lifecycle) re-arms exactly one injection", async () => {
    const engine = mkEngine({ injectMode: "recap" });
    const params = { sessionId: "session-recap-once", sessionFile: "/tmp/session-recap-once.jsonl" };
    await engine.bootstrap(params);
    expect(await additionOf(engine)).toContain(RECAP_MARKER);
    expect(await additionOf(engine)).not.toContain(RECAP_MARKER);

    await engine.bootstrap(params); // same manager, new lifecycle start
    expect(await additionOf(engine)).toContain(RECAP_MARKER);
    expect(await additionOf(engine)).not.toContain(RECAP_MARKER);
  });

  it("S-4b: explicit reset() re-arms, and the recap content is re-loaded on bootstrap", async () => {
    const engine = mkEngine({ injectMode: "recap" });
    const params = { sessionId: "session-recap-once", sessionFile: "/tmp/session-recap-once.jsonl" };
    await engine.bootstrap(params);
    expect(await additionOf(engine)).toContain(RECAP_MARKER);
    expect(await additionOf(engine)).not.toContain(RECAP_MARKER);

    (engine as any)._sessionResume.reset();
    // after reset without re-bootstrap, recap data is gone (null) — no injection either way
    expect(await additionOf(engine)).not.toContain(RECAP_MARKER);

    await engine.bootstrap(params); // re-bootstrap re-arms
    expect(await additionOf(engine)).toContain(RECAP_MARKER);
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
});
