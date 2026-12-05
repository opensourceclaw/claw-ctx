/**
 * claw-ctx v6.17.3 — engine-level recap injection contract.
 *
 * The recap section must reach the real injection path as exactly one line:
 * `[Session Recap] Last: <...> | Next: <...>`. Earlier the recap branch of
 * `_buildStableSessionResume()` wrapped the already-compact section in a
 * separate `[Session Recap — hash:...]` header line, so any turn with a
 * memory hit injected two lines. These tests pin the real `assemble()`
 * output (with a memory hit) so unit tests on SessionResumeManager alone
 * cannot let that regression back in.
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ClawContextEngine } from "../src/engine";

function mockLogger(): any {
  return { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} };
}

const RECAP_LINE =
  "[Session Recap] Last: Ship compact recap | Next: Open the PR";

function recapRecord() {
  return {
    content: JSON.stringify({
      theme: "Ship compact recap",
      pendingTasks: ["Open the PR"],
      timestamp: 1721660000000,
      sessionId: "session-recap",
    }),
    score: 0.9,
    timestamp: 1721660000000,
    metadata: { session_id: "session-recap" },
  };
}

/**
 * Mock manager: recap search returns a session_summary, every other query
 * returns one ordinary memory hit so the turn exercises the stable-prefix
 * path (not the no-memory early return).
 */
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

function mkEngine(): ClawContextEngine {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-recap-"));
  return new ClawContextEngine(
    { workspaceDir: dir, sessionResume: { injectMode: "recap" } },
    mockLogger(),
    mkManager(),
  );
}

describe("engine recap injection (single-line contract)", () => {
  it("assemble() with a memory hit injects exactly one recap line", async () => {
    const engine = mkEngine();
    await engine.bootstrap({
      sessionId: "session-recap",
      sessionFile: "/tmp/session-recap.jsonl",
    });

    const result = await engine.assemble({
      sessionId: "session-recap",
      messages: [{ role: "user", content: "hello" }],
      prompt: "hello",
    });

    const addition = result.systemPromptAddition ?? "";

    // Recap is the first stable-prefix block and is byte-exact.
    expect(addition.split("\n\n")[0]).toBe(RECAP_LINE);
    // No second line from the old `[Session Recap — hash:...]` wrapper.
    expect(addition).not.toContain("[Session Recap — hash:");
    expect(addition.startsWith(`${RECAP_LINE}\n\n`)).toBe(true);
    // Ordinary memory hits still follow the recap block.
    expect(addition).toContain("[Context] Relevant information:\n- a memory hit");
  });

  it("_buildStableSessionResume() returns the exact single-line recap block", async () => {
    const engine = mkEngine();
    await engine.bootstrap({
      sessionId: "session-recap",
      sessionFile: "/tmp/session-recap.jsonl",
    });

    const stable = (engine as any)._buildStableSessionResume("session-recap");

    // Byte-exact, including the `[Session Recap]` prefix; no header line,
    // no trailing/leading whitespace, no second newline.
    expect(stable).toBe(RECAP_LINE);
    expect(stable).not.toContain("\n");
  });
});
