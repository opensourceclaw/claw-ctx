/**
 * claw-ctx v6.23.0 — recap provenance (R-1/R-2/R-3/R-8, pipeline
 * claw-ctx-recap-provenance, ticket task-friday-clawctx-recap-recovery-bounds-impl-20261214 §二).
 *
 * Record shapes are copied from the live-store measurement pinned in
 * docs/design/claw-ctx-recap-recovery-bounds.md §Q2 (2026-12-13, claw-mem
 * 8.0.0-rc.2, workspace ~/.openclaw): snapshot records carry top-level
 * tags ["session_snapshot","session:<sid>"] with content prefixed
 * `[session_snapshot] `; summaries are JSON objects (theme/pendingTasks/…)
 * tagged ["session_summary","continuity"]. Real BM25 indexes ONLY content,
 * so `search("session_summary")` hits 0 in production (D-1) while
 * `search("theme")` hits 50/50 summaries (Q2 evidence: 17 for the target sid).
 *
 * T-1 / T-1b / T-2 / T-3 / T-3b are MUST-RED on e5bf19c (ticket table).
 * T-9 is a behavior lock (legacy text format must survive).
 */
import { describe, it, expect, vi } from "vitest";
import { RecapLoader } from "../../src/session-resume/recap-loader.js";

const SID = "5c85cc37-831f-41db-8ceb-849f4b8b6de5";
const OTHER = "77f1c2d3-0a1b-4c5d-8e9f-0123456789ab";

const silentLogger: any = { info: () => {}, warn: () => {}, error: () => {} };

/** Live-verified snapshot record shape (design §Q2 REC0). */
function snapshotRecord(sessionId = SID) {
  return {
    content: `[session_snapshot] ${JSON.stringify({
      sessionId,
      startedAt: 1797057116909,
      lastActiveAt: 1797167864993,
      turnCount: 9,
      currentTopic: "fix, memory, context",
      recentDecisions: ["decide: pin the bounds"],
      pendingItems: [],
      keyEntities: ["git", "engine"],
      isClosed: false,
    })}`,
    score: 0.9,
    tags: ["session_snapshot", `session:${sessionId}`],
    metadata: { sessionId, isClosed: false, lastActiveAt: 1797167864993 },
    timestamp: "2026-12-13T15:49:23.625Z",
  };
}

/** Summary record as SummaryGenerator stores it (live store: tags present). */
function summaryRecord(sessionId = SID, theme = "This session theme") {
  return {
    content: JSON.stringify({
      theme,
      pendingTasks: ["Land T-4"],
      keyPoints: ["keep semantics"],
      timestamp: 1797176963605,
      sessionId,
      messageCount: 42,
    }),
    score: 0.8,
    tags: ["session_summary", "continuity"],
    metadata: { session_id: sessionId },
    timestamp: "2026-12-13T15:49:23.625Z",
  };
}

function mkLoader(map: Record<string, any[]>): RecapLoader {
  const manager = {
    search: vi.fn(async (q: string) => (map[q] ?? [])),
  } as any;
  return new RecapLoader(manager, silentLogger);
}

describe("recap provenance guards (v6.23.0 R-1/R-2/R-3/R-8)", () => {
  it("T-1: snapshot-body record never yields a [session_snapshot] injection line", async () => {
    // The live dirty-recap path: primary misses, fallback "session" returns
    // the snapshot — e5bf19c substring(0,100)s it into the prompt.
    const loader = mkLoader({ session: [snapshotRecord()] });
    const r = await loader.load(SID);
    expect(r.recap).toBeNull();
    expect(r.formatted).toBeNull();
  });

  it("T-1b: non-JSON content with an internal [lowercase] prefix is refused (no substring fallback)", async () => {
    const loader = mkLoader({
      session: [{
        content: "[session_snapshot] just prose that is not json at all but starts like an internal record body",
        score: 0.9,
        tags: ["session_snapshot", `session:${SID}`],
        metadata: { session_id: SID },
      }],
    });
    const r = await loader.load(SID);
    expect(r.formatted).toBeNull();
  });

  it("T-2: no readable summary anywhere → the recap line is absent entirely", async () => {
    const loader = mkLoader({
      theme: [snapshotRecord(), snapshotRecord(OTHER)],
      session: [snapshotRecord()],
    });
    const r = await loader.load(SID);
    expect(r.recap).toBeNull();
    expect(r.formatted).toBeNull();
  });

  it("T-3: session WITH summaries — primary query returns THIS session's summary (live repro: 0 on e5bf19c)", async () => {
    const loader = mkLoader({
      // live BM25 truth: the literal token never appears in summary content
      session_summary: [],
      session: [],
      theme: [summaryRecord(OTHER, "Other session theme"), summaryRecord(SID, "This session theme")],
    });
    const r = await loader.load(SID);
    expect(r.recap).not.toBeNull();
    expect(r.recap!.whatWereWeDoing).toBe("This session theme");
    expect(r.formatted).toContain("This session theme");
    // must not degrade to another session's summary (R-8: 降级到别的会话 = 失败)
    expect(r.formatted).not.toContain("Other session theme");
  });

  it("T-3b: bare snapshot JSON (no prefix, lying summary tags) is refused by the shape guard", async () => {
    const bare = {
      content: JSON.stringify({
        sessionId: SID, startedAt: 1797057116909, lastActiveAt: 1797167864993,
        turnCount: 5, currentTopic: "x", recentDecisions: [], pendingItems: [], keyEntities: [], isClosed: false,
      }),
      score: 0.9,
      tags: ["session_summary", "continuity"],
      metadata: { session_id: SID },
    };
    const loader = mkLoader({ session: [bare] });
    const r = await loader.load(SID);
    expect(r.recap).toBeNull();
  });

  it("T-9 (behavior lock): pre-5.11 textual summaries still parse via the fallback", async () => {
    const legacy = {
      content: "Session Recap: Debug the loader\nNext: Write the receipt",
      score: 0.7,
      tags: ["session_summary"],
      metadata: { session_id: SID },
    };
    const loader = mkLoader({ session: [legacy] });
    const r = await loader.load(SID);
    expect(r.recap).not.toBeNull();
    expect(r.recap!.whatWereWeDoing).toBe("Debug the loader");
    expect(r.recap!.whatIsNext).toBe("Write the receipt");
  });
});
