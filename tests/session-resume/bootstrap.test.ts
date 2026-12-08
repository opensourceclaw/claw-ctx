import { describe, it, expect, vi } from "vitest";
import { SessionResumeManager } from "../../src/session-resume/bootstrap.js";

function makeMockManager() {
  return {
    search: vi.fn().mockResolvedValue([]),
    store: vi.fn().mockResolvedValue({}),
  };
}

function makeMessage(content: string, role = "user") {
  return { role, content };
}

describe("SessionResumeManager", () => {
  it("bootstrap loads history", async () => {
    const mgr = new SessionResumeManager(makeMockManager());
    const result = await mgr.bootstrap("session-1");
    expect(typeof result.historyLoaded).toBe("boolean");
    expect(typeof result.sessionCount).toBe("number");
  });

  it("assemble returns null when no history", () => {
    const mgr = new SessionResumeManager(makeMockManager());
    expect(mgr.assemble()).toBeNull();
  });

  it("assemble returns null in disabled mode", async () => {
    const mgr = new SessionResumeManager(makeMockManager(), { injectMode: "disabled" });
    await mgr.bootstrap("session-1");
    expect(mgr.assemble()).toBeNull();
  });

  it("v6.17.3: recap mode assembles a single-line section", async () => {
    const mockMgr = {
      search: vi.fn().mockResolvedValue([
        {
          content: JSON.stringify({
            theme: "Ship the compact recap",
            pendingTasks: ["Open the PR"],
            timestamp: 1721660000000,
            sessionId: "session-recap",
          }),
          score: 0.9,
          timestamp: 1721660000000,
          metadata: { session_id: "session-recap" },
        },
      ]),
      store: vi.fn().mockResolvedValue({}),
    };

    const mgr = new SessionResumeManager(mockMgr, { injectMode: "recap" });
    await mgr.bootstrap("session-recap");
    const out = mgr.assemble();

    expect(out).toBe(
      "[Session Recap] Last: Ship the compact recap | Next: Open the PR",
    );
    expect(out).not.toContain("\n");
    expect(out).not.toContain("**");
  });

  it("afterTurn generates and stores summary", async () => {
    const mockMgr = makeMockManager();
    const mgr = new SessionResumeManager(mockMgr);
    const msgs = Array.from({ length: 5 }, (_, i) => makeMessage(`message ${i} about deploy`));
    const result = await mgr.afterTurn("session-1", msgs);
    expect(result.stored).toBe(true);
    expect(result.summary).not.toBeNull();
    expect(result.summary!.sessionId).toBe("session-1");
    expect(mockMgr.store).toHaveBeenCalledWith(
      expect.stringContaining("session-1"),
      "episodic",
      expect.arrayContaining(["session_summary", "continuity"]),
      expect.objectContaining({ sessionId: "session-1" }),
    );
  });

  it("afterTurn tags the stored session summary with DerivedMeta lineage", async () => {
    const mockMgr = makeMockManager();
    const mgr = new SessionResumeManager(mockMgr);
    const msgs = Array.from({ length: 5 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `message ${i} about deploy`,
      id: `entry-${i}`,
    }));
    const result = await mgr.afterTurn("session-1", msgs);
    expect(result.stored).toBe(true);
    expect(result.summary!.derived).toMatchObject({
      schemaVersion: 1,
      derivedBy: "session-summary",
      sourceSessionId: "session-1",
      sourceEntryIds: ["entry-0", "entry-1", "entry-2", "entry-3", "entry-4"],
    });
    const stored = JSON.parse((mockMgr.store.mock.calls[0] as any[])[0] as string);
    expect(stored.derived.derivedBy).toBe("session-summary");
  });

  it("afterTurn skips for < 3 messages", async () => {
    const mockMgr = makeMockManager();
    const mgr = new SessionResumeManager(mockMgr);
    const msgs = [makeMessage("hi")];
    const result = await mgr.afterTurn("session-1", msgs);
    expect(result.stored).toBe(false);
    expect(mockMgr.store).not.toHaveBeenCalled();
  });

  it("afterTurn skips when storeOnEveryTurn false", async () => {
    const mockMgr = makeMockManager();
    const mgr = new SessionResumeManager(mockMgr, { storeOnEveryTurn: false });
    const msgs = Array.from({ length: 5 }, () => makeMessage("test"));
    const result = await mgr.afterTurn("session-1", msgs);
    expect(result.stored).toBe(false);
    expect(mockMgr.store).not.toHaveBeenCalled();
  });

  it("getHistory returns loaded history", async () => {
    // getHistory() is the full/compact history surface; recap uses _recap.
    const mgr = new SessionResumeManager(makeMockManager(), { injectMode: "full" });
    expect(mgr.getHistory()).toBeNull();
    await mgr.bootstrap("session-1");
    expect(mgr.getHistory()).not.toBeNull();
  });

  it("reset clears state", () => {
    const mgr = new SessionResumeManager(makeMockManager());
    expect(mgr.getHistory()).toBeNull();
  });

  it("updateConfig changes behavior", async () => {
    const mgr = new SessionResumeManager(makeMockManager(), { injectMode: "full" });
    await mgr.bootstrap("session-1");
    // After bootstrap with no results, assemble should return null
    expect(mgr.assemble()).toBeNull();

    // Switch to disabled
    mgr.updateConfig({ injectMode: "disabled" });
    expect(mgr.assemble()).toBeNull();
  });

  it("getConfig returns current config", () => {
    const mgr = new SessionResumeManager(makeMockManager(), { maxHistorySessions: 5 });
    const config = mgr.getConfig();
    expect(config.maxHistorySessions).toBe(5);
    // v6.19.0: recap is the default inject mode.
    expect(config.injectMode).toBe("recap");
  });
});
