/**
 * claw-ctx v6.24.0 — relevant-information internal-record filter.
 *
 * Ticket: inbox/inbox-code/task-jarvis-ctx-impl-relevant-filter-20261223.md
 * Design: docs/design/claw-ctx-relevant-internal-filter.md
 *
 * Pins the consumer-side defense-in-depth on the relevant-injection path
 * (assemble() → PromptStyleEngine.applyStyle): internal derived records never
 * reach "[Context] Relevant information:", JSON-shape session_summary records
 * collapse to the newest per session, legacy text summaries stay outside the
 * collapse, and the recap path keeps working unchanged.
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ClawContextEngine } from "../src/engine";
import { classifyInternalRecord } from "../src/internal-record";
import { RecapLoader } from "../src/session-resume/recap-loader";

function silentLogger(): any {
  return { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} };
}

const QUERY = "relevant filter query";

function snapshotRecord(sessionId: string, i: number) {
  return {
    id: `snap-${sessionId}-${i}`,
    content: `[session_snapshot] ${JSON.stringify({
      sessionId,
      startedAt: 1797057116909,
      lastActiveAt: 1797167864993,
      turnCount: i + 1,
      currentTopic: "same epoch topic",
      recentDecisions: ["decide: one epoch"],
      pendingItems: [],
      keyEntities: ["git", "engine"],
      isClosed: false,
    })}`,
    score: 0.95 - i * 0.01,
    tags: ["session_snapshot", `session:${sessionId}`],
    metadata: { sessionId, isClosed: false },
    timestamp: 1797167864900 + i,
  };
}

function jsonSummary(sessionId: string, theme: string, timestamp: number, score = 0.9) {
  return {
    id: `sum-${sessionId}-${theme}`,
    content: JSON.stringify({
      theme,
      pendingTasks: ["task for " + theme],
      keyPoints: ["point for " + theme],
      timestamp,
      sessionId,
      messageCount: 42,
      derived: { schemaVersion: 1, derivedBy: "session-summary", sourceSessionId: sessionId, sourceEntryIds: [], derivedAt: timestamp },
    }),
    score,
    tags: ["session_summary", "continuity"],
    metadata: { sessionId, timestamp },
    timestamp,
  };
}

function legacyTextSummary(text: string) {
  return {
    id: `legacy-${text.slice(0, 12)}`,
    content: `Session Recap: ${text} | Next: continue`,
    score: 0.7,
    tags: ["session_summary", "continuity"],
  };
}

function ordinary(id: string, text: string) {
  return { id, content: text, score: 0.8, tags: ["fact"] };
}

function mkManager(records: any[]): any {
  return {
    injectConstitution: vi.fn(),
    store: vi.fn().mockResolvedValue({}),
    search: vi.fn().mockImplementation(async (q: string) => (q === QUERY ? records : [])),
  };
}

function mkEngine(records: any[], extraConfig: Record<string, unknown> = {}, logger?: any): ClawContextEngine {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-relfilter-"));
  return new ClawContextEngine(
    { workspaceDir: dir, sessionResume: { injectMode: "recap" }, ...extraConfig },
    logger ?? silentLogger(),
    mkManager(records),
  );
}

async function inject(engine: ClawContextEngine, sessionId = "sess-A"): Promise<string> {
  await engine.bootstrap({ sessionId, sessionFile: `/tmp/${sessionId}.jsonl` });
  const result = await engine.assemble({
    sessionId,
    messages: [{ role: "user", content: QUERY }],
    prompt: QUERY,
  });
  return result.systemPromptAddition ?? "";
}

describe("relevant-injection internal-record filter (v6.24.0)", () => {
  it("T-1: default config — 3 snapshots + 2 JSON summaries + 1 legacy + 2 ordinary → 0 snapshots, ≤1 summary, ordinary pair intact", async () => {
    const records = [
      snapshotRecord("sess-A", 0),
      snapshotRecord("sess-A", 1),
      snapshotRecord("sess-A", 2),
      jsonSummary("sess-A", "older json theme", 4000),
      jsonSummary("sess-A", "newest json theme", 5000),
      legacyTextSummary("legacy old recap"),
      ordinary("mem-1", "ordinary memory alpha"),
      ordinary("mem-2", "ordinary memory beta"),
    ];
    const addition = await inject(mkEngine(records));

    // ordinary pair intact
    expect(addition).toContain("ordinary memory alpha");
    expect(addition).toContain("ordinary memory beta");
    // 0 raw snapshots
    expect(addition).not.toContain("[session_snapshot]");
    expect(addition).not.toContain("turnCount");
    // summaries are tag-governed: default memoryExcludeTags drops tagged ones
    expect(addition).not.toContain("json theme");
    expect(addition).not.toContain("legacy old recap");
  });

  it("T-1b: newest-only collapse when summary tags are not excluded (memoryExcludeTags: [])", async () => {
    const records = [
      snapshotRecord("sess-A", 0),
      snapshotRecord("sess-A", 1),
      snapshotRecord("sess-A", 2),
      jsonSummary("sess-A", "older json theme", 4000),
      jsonSummary("sess-A", "newest json theme", 5000),
      ordinary("mem-1", "ordinary memory alpha"),
      ordinary("mem-2", "ordinary memory beta"),
    ];
    const addition = await inject(mkEngine(records, { memoryExcludeTags: [] }));

    expect(addition).toContain("ordinary memory alpha");
    expect(addition).toContain("ordinary memory beta");
    expect(addition).not.toContain("[session_snapshot]");
    expect(addition).not.toContain("turnCount");
    // exactly the newest summary survives
    expect(addition).toContain("newest json theme");
    expect(addition).not.toContain("older json theme");
    expect(addition.split('"theme":').length - 1).toBe(1);
  });

  it("T-2: lying tag — bare snapshot JSON tagged as summary is dropped (shape beats tag)", async () => {
    const lying = {
      id: "lying-snap",
      content: JSON.stringify({
        sessionId: "sess-A",
        startedAt: 1,
        lastActiveAt: 2,
        turnCount: 5,
        currentTopic: "x",
        recentDecisions: [],
        pendingItems: [],
        keyEntities: [],
        isClosed: false,
      }),
      score: 0.99,
      tags: ["session_summary", "continuity"],
      metadata: { sessionId: "sess-A" },
    };
    expect(classifyInternalRecord(lying)).toBe("snapshot");

    const addition = await inject(mkEngine([lying, ordinary("mem-1", "ordinary memory alpha")], { memoryExcludeTags: [] }));
    expect(addition).toContain("ordinary memory alpha");
    expect(addition).not.toContain("turnCount");
    expect(addition).not.toContain("bare snapshot");
  });

  it("T-2b (V-1 both directions): snapshot tag + summary body → summary (shape authoritative)", async () => {
    const conflicting = {
      id: "snap-tag-summary-body",
      content: JSON.stringify({
        theme: "summary body under snapshot tag",
        pendingTasks: ["land V-1"],
        keyPoints: ["shape wins"],
        timestamp: 5000,
        sessionId: "sess-A",
        messageCount: 12,
        derived: { schemaVersion: 1, derivedBy: "session-summary", sourceSessionId: "sess-A", sourceEntryIds: [] },
      }),
      score: 0.9,
      tags: ["session_snapshot", "session:sess-A"],
      metadata: { sessionId: "sess-A" },
    };
    expect(classifyInternalRecord(conflicting)).toBe("summary");

    const addition = await inject(mkEngine([conflicting, ordinary("mem-1", "ordinary memory alpha")], { memoryExcludeTags: [] }));
    expect(addition).toContain("ordinary memory alpha");
    expect(addition).toContain("summary body under snapshot tag");
  });

  it("T-3: per-session independence — newest summary per session survives (2 sessions → 2 summaries)", async () => {
    const records = [
      jsonSummary("sess-A", "A-old", 1000),
      jsonSummary("sess-A", "A-new", 2000),
      jsonSummary("sess-B", "B-old", 1500),
      jsonSummary("sess-B", "B-new", 2500),
      ordinary("mem-1", "ordinary memory alpha"),
    ];
    const addition = await inject(mkEngine(records, { memoryExcludeTags: [] }));

    expect(addition).toContain("A-new");
    expect(addition).not.toContain("A-old");
    expect(addition).toContain("B-new");
    expect(addition).not.toContain("B-old");
  });

  it("T-4: pre-compact / subagent / derived records never reach relevant injection", async () => {
    const records = [
      { id: "pc", content: "[pre-compact] important summary before compaction", score: 0.9, tags: ["pre-compaction"] },
      { id: "sa", content: "[subagent] child result body", score: 0.9, tags: ["subagent"] },
      { id: "cs", content: "[Compacted History — old history body]", score: 0.9, tags: ["compaction", "post-compact", "derived"] },
      {
        id: "sd",
        content: JSON.stringify({ derived: { derivedBy: "structural-digest", sourceSessionId: "sess-A" }, digest: "body" }),
        score: 0.88,
        tags: ["derived"],
      },
      ordinary("mem-1", "ordinary memory alpha"),
    ];
    const addition = await inject(mkEngine(records, { memoryExcludeTags: [] }));

    expect(addition).toContain("ordinary memory alpha");
    expect(addition).not.toContain("[pre-compact]");
    expect(addition).not.toContain("[subagent]");
    expect(addition).not.toContain("[Compacted History");
    expect(addition).not.toContain("structural-digest");
  });

  it("T-5 (ruling 2): legacy textual summaries do NOT join the JSON-shape collapse", async () => {
    const records = [
      legacyTextSummary("legacy one"),
      legacyTextSummary("legacy two"),
      jsonSummary("sess-A", "newest json theme", 5000),
      ordinary("mem-1", "ordinary memory alpha"),
    ];
    const addition = await inject(mkEngine(records, { memoryExcludeTags: [] }));

    // Legacy text falls through to content-hash dedup only → both distinct
    // legacy lines remain; the JSON summary still collapses to its newest.
    expect(addition).toContain("legacy one");
    expect(addition).toContain("legacy two");
    expect(addition).toContain("newest json theme");
  });

  it("T-6: determinism — two runs produce identical kept-set, equal timestamps keep candidate order", async () => {
    const records = [
      jsonSummary("sess-A", "first-tie-theme", 3000),
      jsonSummary("sess-A", "second-tie-theme", 3000),
      snapshotRecord("sess-A", 0),
      ordinary("mem-1", "ordinary memory alpha"),
    ];
    const run = async () => {
      const engine = mkEngine(records, { memoryExcludeTags: [] });
      return inject(engine);
    };
    const first = await run();
    const second = await run();

    expect(first).toBe(second);
    expect(first).toContain("first-tie-theme");
    expect(first).not.toContain("second-tie-theme");
  });

  it("T-7 (C2): debug logger records the drop count", async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const records = [
      snapshotRecord("sess-A", 0),
      snapshotRecord("sess-A", 1),
      ordinary("mem-1", "ordinary memory alpha"),
    ];
    await inject(mkEngine(records, { debug: true }, logger));
    const logged = logger.info.mock.calls.map((c: any[]) => String(c[0])).join("\n");
    expect(logged).toMatch(/memory recall dropped \d+ internal record\(s\)/);
  });

  it("T-8: recap line still injected when recall filters out summaries (recap path unchanged)", async () => {
    const records = [
      jsonSummary("sess-A", "json theme", 5000),
      snapshotRecord("sess-A", 0),
    ];
    const manager = {
      injectConstitution: vi.fn(),
      store: vi.fn().mockResolvedValue({}),
      search: vi.fn().mockImplementation(async (q: string) => {
        if (q === QUERY) return records;
        if (q === "session_summary" || q === "session" || q === "theme") {
          return [
            {
              content: JSON.stringify({
                theme: "Recap theme",
                pendingTasks: ["Recap next"],
                timestamp: 5000,
                sessionId: "sess-A",
              }),
              score: 0.9,
              tags: ["session_summary", "continuity"],
              metadata: { sessionId: "sess-A", timestamp: 5000 },
            },
          ];
        }
        return [];
      }),
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-relfilter-recap-"));
    const engine = new ClawContextEngine(
      { workspaceDir: dir, sessionResume: { injectMode: "recap" } },
      silentLogger(),
      manager,
    );
    const addition = await inject(engine);
    expect(addition).toContain("[Session Recap]");
    expect(addition).toContain("Recap theme");
    expect(addition).not.toContain("[session_snapshot]");
  });
});

// ── CR-1..CR-4 external-review fixes (PR #61 fold-in) ─────────────────────

function resetHandoffRecord(sessionId: string) {
  return {
    id: "reset-handoff-1",
    content: JSON.stringify({
      theme: "HANDOFF_THEME_MARKER",
      pendingTasks: ["resume the handoff"],
      keyPoints: ["handoff key point"],
      timestamp: 6000,
      sessionId,
      messageCount: 7,
      derived: {
        schemaVersion: 1,
        derivedBy: "reset-handoff",
        sourceSessionId: sessionId,
        sourceEntryIds: ["h-1", "h-2", "h-3"],
        derivedAt: 6000,
      },
      handoffReason: "daily",
      handoffAt: 6000,
      sessionKey: null,
    }),
    score: 0.9,
    tags: ["reset-handoff", "session_summary", "continuity"],
    metadata: { sessionId, timestamp: 6000, messageCount: 7 },
  };
}

function mkRecapLoader(map: Record<string, any[]>): RecapLoader {
  const manager = { search: vi.fn(async (q: string) => map[q] ?? []) } as any;
  const silent = { info: () => {}, warn: () => {}, error: () => {} };
  return new RecapLoader(manager, silent);
}

describe("external review fixes CR-1..CR-4 (v6.24.0)", () => {
  it("CR-1a: reset-handoff summary is readable on the recap path (recap YES)", async () => {
    const sid = "sess-handoff";
    const rec = resetHandoffRecord(sid);
    expect(classifyInternalRecord(rec)).toBe("derived"); // shared classifier keeps refusing
    const loader = mkRecapLoader({ theme: [rec], session: [rec], session_summary: [rec] });
    const r = await loader.load(sid);
    expect(r.recap).not.toBeNull();
    expect(r.recap!.whatWereWeDoing).toBe("HANDOFF_THEME_MARKER");
    expect(r.formatted).toContain("HANDOFF_THEME_MARKER");
  });

  it("CR-1b: reset-handoff summary stays refused on the generic recall screen (generic NO)", async () => {
    const rec = resetHandoffRecord("sess-handoff");
    const addition = await inject(mkEngine([rec, ordinary("mem-1", "ordinary memory alpha")], { memoryExcludeTags: [] }));
    expect(addition).toContain("ordinary memory alpha");
    expect(addition).not.toContain("HANDOFF_THEME_MARKER");
    expect(addition).not.toContain("reset-handoff");
  });

  it("CR-1 (CR-1 regex fallback): malformed untagged session-summary is refused on BOTH paths", async () => {
    const malformed = {
      id: "malformed-untagged",
      // invalid JSON: unterminated, but carries the derivedBy session-summary marker
      content: '{"derivedBy":"session-summary","theme":"BROKEN_MARKER"',
      score: 0.95,
      // no tags at all
    };
    expect(classifyInternalRecord(malformed)).toBeNull(); // JSON parse fails → kind null

    // generic recall path: marker refusal runs before the kind !== "summary" early return
    const addition = await inject(mkEngine([malformed, ordinary("mem-1", "ordinary memory alpha")], { memoryExcludeTags: [] }));
    expect(addition).toContain("ordinary memory alpha");
    expect(addition).not.toContain("BROKEN_MARKER");

    // recap path: untagged full parse fails and legacy regex doesn't match
    const loader = mkRecapLoader({ session: [malformed], theme: [malformed], session_summary: [malformed] });
    const r = await loader.load("sess-A");
    expect(r.recap).toBeNull();
    expect(r.formatted).toBeNull();
  });

  it("CR-2: non-reserved lowercase bracketed token '[todo] ...' survives generic recall", async () => {
    const todo = { id: "todo-1", content: "[todo] ship release notes", score: 0.9, tags: ["fact"] };
    expect(classifyInternalRecord(todo)).toBeNull();
    const addition = await inject(mkEngine([todo, ordinary("mem-1", "ordinary memory alpha")], { memoryExcludeTags: [] }));
    expect(addition).toContain("[todo] ship release notes");
    expect(addition).toContain("ordinary memory alpha");
  });

  it("CR-3: theme-only JSON memories are not summary-classified and both survive collapse", async () => {
    const a = {
      id: "theme-only-a",
      content: JSON.stringify({ theme: "THEME_ONLY_A", fontSize: 12, sessionId: "sess-A" }),
      score: 0.9,
      tags: ["fact"],
      metadata: { sessionId: "sess-A" },
      timestamp: 1000,
    };
    const b = {
      id: "theme-only-b",
      content: JSON.stringify({ theme: "THEME_ONLY_B", fontSize: 14, sessionId: "sess-A" }),
      score: 0.8,
      tags: ["fact"],
      metadata: { sessionId: "sess-A" },
      timestamp: 2000,
    };
    expect(classifyInternalRecord(a)).toBeNull();
    expect(classifyInternalRecord(b)).toBeNull();
    const addition = await inject(mkEngine([a, b, ordinary("mem-1", "ordinary memory alpha")], { memoryExcludeTags: [] }));
    expect(addition).toContain("THEME_ONLY_A");
    expect(addition).toContain("THEME_ONLY_B");
  });

  it("CR-4: padded untagged recap JSON (keys beyond the 1024-char head probe) still parses", async () => {
    const sid = "sess-padded";
    const padded = {
      id: "padded-summary",
      content: JSON.stringify({
        padding: "z".repeat(2000),
        theme: "PADDED_RECAP_THEME",
        pendingTasks: ["padded next step"],
        keyPoints: ["padded key point"],
        timestamp: 7000,
        sessionId: sid,
      }),
      score: 0.9,
      // untagged
      metadata: { sessionId: sid, timestamp: 7000 },
    };
    // bounded head probe misses (kind null), recap reader falls back to full parse
    expect(classifyInternalRecord(padded)).toBeNull();
    const loader = mkRecapLoader({ session: [padded], theme: [padded], session_summary: [padded] });
    const r = await loader.load(sid);
    expect(r.recap).not.toBeNull();
    expect(r.recap!.whatWereWeDoing).toBe("PADDED_RECAP_THEME");
    expect(r.formatted).toContain("PADDED_RECAP_THEME");
  });

  it("hygiene: summary-tagged ordinary prose keeps tag governance (no shape collapse)", async () => {
    const prose = { id: "p1", content: "plain prose tagged as summary", score: 0.9, tags: ["session_summary", "continuity"] };
    // No JSON shape and no derived marker → not a shape summary (dead parsedSummaryKeys branch removed).
    expect(classifyInternalRecord(prose)).toBeNull();

    // Default config: tag exclusion governs (memoryExcludeTags contains session_summary).
    const def = await inject(mkEngine([prose, ordinary("mem-1", "ordinary memory alpha")]));
    expect(def).toContain("ordinary memory alpha");
    expect(def).not.toContain("plain prose tagged as summary");

    // Opted-in tags (override []): tagged prose stays ordinary candidates; two
    // same-session records are not newest-collapsed because neither is a shape summary.
    const a = { id: "a", content: "summary-tagged prose one", score: 0.9, tags: ["session_summary"], metadata: { sessionId: "sess-A" }, timestamp: 1 };
    const b = { id: "b", content: "summary-tagged prose two", score: 0.8, tags: ["session_summary"], metadata: { sessionId: "sess-A" }, timestamp: 2 };
    const over = await inject(mkEngine([a, b, ordinary("mem-1", "ordinary memory alpha")], { memoryExcludeTags: [] }));
    expect(over).toContain("summary-tagged prose one");
    expect(over).toContain("summary-tagged prose two");
  });
});