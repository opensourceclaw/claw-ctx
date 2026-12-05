import { describe, it, expect, vi } from "vitest";
import { RecapLoader } from "../../src/session-resume/recap-loader.js";

function makeMockManager(results?: any[]) {
  return {
    search: vi.fn().mockResolvedValue(results ?? []),
  };
}

describe("RecapLoader", () => {
  it("returns null when no results", async () => {
    const mgr = makeMockManager();
    const loader = new RecapLoader(mgr);
    const result = await loader.load();
    expect(result.recap).toBeNull();
    expect(result.formatted).toBeNull();
  });

  // v5.11.4: parseRecap handles JSON from SummaryGenerator
  // v6.17.3: injected form is a single-line compact recap
  it("v5.11.4: parseRecap handles JSON from SummaryGenerator", async () => {
    const summaryJson = JSON.stringify({
      theme: "Implementing session continuity",
      pendingTasks: ["Fix P1 recap format", "Fix P2 pendingItems"],
      keyPoints: ["JSON.parse is now primary", "Decisions feed pendingItems"],
      timestamp: 1721660000000,
      sessionId: "sess_json_test",
      messageCount: 42,
    });

    const mgr = makeMockManager([
      {
        content: summaryJson,
        score: 0.95,
        timestamp: 1721660000000,
        metadata: { session_id: "sess_json_test" },
      },
    ]);

    const loader = new RecapLoader(mgr);
    const result = await loader.load("sess_json_test");

    expect(result.recap).not.toBeNull();
    expect(result.recap?.whatWereWeDoing).toBe("Implementing session continuity");
    expect(result.recap?.whatIsNext).toBe("Fix P1 recap format");
    expect(result.formatted).toBe(
      "Last: Implementing session continuity | Next: Fix P1 recap format",
    );
    expect(result.formatted).not.toContain("\n");
    expect(result.formatted).not.toContain("**");
  });

  it("v6.17.3: compact recap collapses embedded newlines", async () => {
    const mgr = makeMockManager([
      {
        content: JSON.stringify({
          theme: "Line one\nline two",
          pendingTasks: ["Finish step A\nthen step B"],
          timestamp: 1721660000000,
          sessionId: "sess_newlines",
        }),
        score: 0.95,
        timestamp: 1721660000000,
        metadata: { session_id: "sess_newlines" },
      },
    ]);

    const loader = new RecapLoader(mgr);
    const result = await loader.load("sess_newlines");

    expect(result.formatted).toBe("Last: Line one line two | Next: Finish step A then step B");
    expect(result.formatted).not.toContain("\n");
  });

  it("v6.17.3: compact recap truncates Last to 200 characters", async () => {
    const longTheme = "x".repeat(500);
    const mgr = makeMockManager([
      {
        content: JSON.stringify({
          theme: longTheme,
          pendingTasks: ["Ship it"],
          timestamp: 1721660000000,
          sessionId: "sess_long",
        }),
        score: 0.95,
        timestamp: 1721660000000,
        metadata: { session_id: "sess_long" },
      },
    ]);

    const loader = new RecapLoader(mgr);
    const result = await loader.load("sess_long");

    expect(result.formatted).toBe(`Last: ${"x".repeat(197)}... | Next: Ship it`);
    expect(result.formatted).not.toContain("\n");
  });

  // v5.11.4: parseRecap falls back to legacy regex for old format
  it("v5.11.4: parseRecap falls back to legacy regex for old format", async () => {
    const legacyContent = `Session Recap: Working on auth feature
Next: Complete the login flow`;

    const mgr = makeMockManager([
      {
        content: legacyContent,
        score: 0.85,
        timestamp: 1721650000000,
        metadata: { session_id: "sess_legacy" },
      },
    ]);

    const loader = new RecapLoader(mgr);
    const result = await loader.load("sess_legacy");

    expect(result.recap).not.toBeNull();
    expect(result.recap?.whatWereWeDoing).toBe("Working on auth feature");
    expect(result.recap?.whatIsNext).toBe("Complete the login flow");
    expect(result.formatted).toBe(
      "Last: Working on auth feature | Next: Complete the login flow",
    );
  });

  it("v6.17.3: fallback memories are formatted compact too", async () => {
    const mgr = {
      search: vi
        .fn()
        .mockResolvedValueOnce([]) // session_summary miss
        .mockResolvedValueOnce([
          {
            content: JSON.stringify({
              theme: "Fallback session work",
              pendingTasks: ["Resume fallback path"],
              timestamp: 1721670000000,
            }),
            score: 0.7,
            timestamp: 1721670000000,
            metadata: { session_id: "sess_fallback" },
          },
        ]),
    };

    const loader = new RecapLoader(mgr);
    const result = await loader.load("sess_fallback");

    expect(result.recap?.whatWereWeDoing).toBe("Fallback session work");
    expect(result.formatted).toBe(
      "Last: Fallback session work | Next: Resume fallback path",
    );
    expect(mgr.search).toHaveBeenNthCalledWith(1, "session_summary", undefined, 10);
    expect(mgr.search).toHaveBeenNthCalledWith(2, "session", undefined, 5);
  });

  it("filters by sessionId when provided", async () => {
    const mgr = makeMockManager([
      {
        content: JSON.stringify({ theme: "Session A", timestamp: 1 }),
        score: 0.9,
        metadata: { session_id: "sess_a" },
      },
      {
        content: JSON.stringify({ theme: "Session B", timestamp: 2 }),
        score: 0.9,
        metadata: { session_id: "sess_b" },
      },
    ]);

    const loader = new RecapLoader(mgr);
    const result = await loader.load("sess_b");

    expect(result.recap?.whatWereWeDoing).toBe("Session B");
  });

  it("sorts by timestamp (most recent first)", async () => {
    const mgr = makeMockManager([
      {
        content: JSON.stringify({ theme: "Old session", timestamp: 1000 }),
        score: 0.9,
        timestamp: 1000,
        metadata: {},
      },
      {
        content: JSON.stringify({ theme: "New session", timestamp: 2000 }),
        score: 0.9,
        timestamp: 2000,
        metadata: {},
      },
    ]);

    const loader = new RecapLoader(mgr);
    const result = await loader.load();

    // Should pick the newer one
    expect(result.recap?.whatWereWeDoing).toBe("New session");
  });
});
