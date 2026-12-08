/**
 * claw-ctx v6.19.0 — default session-resume injection mode.
 *
 * Default is `recap`: cold starts / gateway reconnects inject exactly one
 * `[Session Recap] ...` line, not the full `[Session History]` block.
 * Explicit `injectMode: "full"` must still take the full-history branch.
 */
import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ClawContextEngine } from "../../src/engine";
import { SessionResumeManager } from "../../src/session-resume/bootstrap.js";
import { DEFAULT_SESSION_RESUME_CONFIG } from "../../src/session-resume/types.js";

function mockLogger(): any {
  return { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} };
}

const RECAP_LINE =
  "[Session Recap] Last: Ship default recap | Next: Open the PR";

function recapRecord() {
  return {
    content: JSON.stringify({
      theme: "Ship default recap",
      pendingTasks: ["Open the PR"],
      timestamp: 1721660000000,
      sessionId: "session-default-recap",
    }),
    score: 0.9,
    timestamp: 1721660000000,
    tags: ["session_summary"],
    metadata: { session_id: "session-default-recap" },
  };
}

function historyRecord() {
  return {
    content: JSON.stringify({
      theme: "Legacy full-history session",
      pendingTasks: ["Keep full mode working"],
      timestamp: Date.now() - 3600000,
      sessionId: "session-legacy-full",
      keyPoints: ["point"],
      messageCount: 4,
      entities: [],
    }),
    score: 0.9,
    timestamp: Date.now() - 3600000,
    tags: ["session_summary"],
    id: "mem-legacy-full",
  };
}

function mkManager(records: any[]): any {
  return {
    injectConstitution: () => {},
    store: async () => ({}),
    search: async (query: string) => (query === "session_summary" ? records : []),
  };
}

function mkEngine(
  manager: any,
  sessionResume?: Record<string, unknown>,
): ClawContextEngine {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-default-recap-"));
  return new ClawContextEngine(
    { workspaceDir: dir, ...(sessionResume ? { sessionResume } : {}) },
    mockLogger(),
    manager,
  );
}

async function bootstrapEngine(
  engine: ClawContextEngine,
  sessionId: string,
): Promise<void> {
  await engine.bootstrap({
    sessionId,
    sessionFile: `/tmp/${sessionId}.jsonl`,
  });
}

describe("session-resume default inject mode (v6.19.0)", () => {
  it("DEFAULT_SESSION_RESUME_CONFIG.injectMode is 'recap'", () => {
    expect(DEFAULT_SESSION_RESUME_CONFIG.injectMode).toBe("recap");
  });

  it("SessionResumeManager without an override inherits 'recap'", () => {
    const mgr = new SessionResumeManager(mkManager([]));
    expect(mgr.getConfig().injectMode).toBe("recap");
  });

  it("engine without sessionResume config uses 'recap' and injects one line", async () => {
    const engine = mkEngine(mkManager([recapRecord()]));
    expect((engine as any)._sessionResume.getConfig().injectMode).toBe("recap");

    await bootstrapEngine(engine, "session-default-recap");
    const stable = (engine as any)._buildStableSessionResume(
      "session-default-recap",
    );

    expect(stable).toBe(RECAP_LINE);
    expect(stable).not.toContain("\n");
    expect(stable).not.toContain("[Session History");
  });

  it("explicit injectMode 'full' still uses the [Session History] branch", async () => {
    const engine = mkEngine(mkManager([historyRecord()]), {
      injectMode: "full",
    });

    await bootstrapEngine(engine, "session-legacy-full");
    const stable = (engine as any)._buildStableSessionResume(
      "session-legacy-full",
    );

    expect(stable).toContain("[Session History");
    expect(stable).toContain("Legacy full-history session");
  });

  it("recap with an empty store injects nothing (undefined)", async () => {
    const engine = mkEngine(mkManager([]));
    await bootstrapEngine(engine, "session-empty");

    expect(
      (engine as any)._buildStableSessionResume("session-empty"),
    ).toBeUndefined();

    const mgr = new SessionResumeManager(mkManager([]));
    await mgr.bootstrap("session-empty");
    expect(mgr.assemble()).toBeNull();
  });
});
