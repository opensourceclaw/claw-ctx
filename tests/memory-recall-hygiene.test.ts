/**
 * claw-ctx v6.21.0 — generic memory recall hygiene.
 *
 * session-resume persists each turn's continuity snapshot as a serialized JSON
 * blob tagged `session_summary`. The recap/history path reads it on purpose and
 * formats Pending Tasks / Key Points; the generic recall path (assemble()) used
 * to return the same blobs verbatim, so the prompt-style template printed
 * multi-KB JSON into the transcript.
 *
 * These tests pin the real assemble() output:
 *   1. a session_summary record never reaches the injected prompt;
 *   2. ordinary memories still do (the filter is not a blanket drop);
 *   3. an oversized item is truncated at the configured cap;
 *   4. the recap path still injects its single line (filter must not starve it).
 */
import { describe, it, expect, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ClawContextEngine } from "../src/engine";
import plugin from "../src/index.js";

function mockLogger(): any {
  return { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} };
}

const RECAP_LINE = "[Session Recap] Last: Ship recall hygiene | Next: Open the PR";

/** The shape session-resume/bootstrap.ts stores: JSON.stringify(SessionSummary). */
function summaryBlob(): string {
  return JSON.stringify({
    theme: "recall hygiene",
    pendingTasks: ["Open the PR", "Watch CI"],
    keyPoints: ["filter session summaries from generic recall"],
    messageCount: 1498,
    sessionId: "internal-session-effects",
    timestamp: 1796947000000,
    derived: {
      derivedBy: "session-summary",
      sourceSessionId: "internal-session-effects",
    },
  });
}

function summaryRecord() {
  return {
    content: summaryBlob(),
    score: 0.95,
    tags: ["session_summary", "continuity"],
  };
}

function mkManager(searchImpl?: (query: string) => Promise<any[]>): any {
  return {
    injectConstitution: vi.fn(),
    store: vi.fn().mockResolvedValue({}),
    search: vi.fn().mockImplementation(
      searchImpl ??
        (async (query: string) => {
          if (query === "session_summary") {
            return [
              {
                content: JSON.stringify({
                  theme: "Ship recall hygiene",
                  pendingTasks: ["Open the PR"],
                  timestamp: 1796947000000,
                  sessionId: "session-recap",
                }),
                score: 0.9,
              },
            ];
          }
          return [
            { content: "a memory hit", score: 0.9, tags: ["fact"] },
            summaryRecord(),
          ];
        }),
    ),
  };
}

function mkEngine(extraConfig: Record<string, unknown> = {}, manager?: any): ClawContextEngine {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-recall-"));
  return new ClawContextEngine(
    { workspaceDir: dir, sessionResume: { injectMode: "recap" }, ...extraConfig },
    mockLogger(),
    manager ?? mkManager(),
  );
}

async function assembleWith(engine: ClawContextEngine, prompt: string) {
  await engine.bootstrap({ sessionId: "session-recall", sessionFile: "/tmp/session-recall.jsonl" });
  return engine.assemble({
    sessionId: "session-recall",
    messages: [{ role: "user", content: prompt }],
    prompt,
  });
}

describe("generic memory recall hygiene (v6.21.0)", () => {
  it("drops a tagged session_summary record from the injected prompt", async () => {
    const result = await assembleWith(mkEngine(), "hello");
    const addition = result.systemPromptAddition ?? "";

    // The ordinary hit survives ...
    expect(addition).toContain("a memory hit");
    // ... the continuity blob does not.
    expect(addition).not.toContain('"derivedBy":"session-summary"');
    expect(addition).not.toContain("messageCount");
  });

  it("drops an untagged record by its serialized session-summary shape", async () => {
    const untagged = {
      injectConstitution: vi.fn(),
      store: vi.fn().mockResolvedValue({}),
      search: vi.fn().mockImplementation(async (query: string) => {
        if (query === "session_summary") return [];
        // No tags at all: only the payload identifies it.
        return [{ content: summaryBlob(), score: 0.9 }];
      }),
    };
    const result = await assembleWith(mkEngine({}, untagged), "hello");
    const addition = result.systemPromptAddition ?? "";

    expect(addition).not.toContain('"derivedBy":"session-summary"');
  });

  it("keeps ordinary memories (filter is not a blanket drop)", async () => {
    const result = await assembleWith(mkEngine(), "hello");
    const addition = result.systemPromptAddition ?? "";
    expect(addition).toContain("[Context] Relevant information:\n- a memory hit");
  });

  it("truncates an oversized memory item at the configured cap", async () => {
    const huge = "x".repeat(9000);
    const manager = {
      injectConstitution: vi.fn(),
      store: vi.fn().mockResolvedValue({}),
      search: vi.fn().mockImplementation(async (query: string) => {
        if (query === "session_summary") return [];
        return [{ content: huge, score: 0.9, tags: ["fact"] }];
      }),
    };
    const result = await assembleWith(mkEngine({ memoryMaxItemChars: 500 }, manager), "hello");
    const addition = result.systemPromptAddition ?? "";

    expect(addition).toContain("[truncated 8500 chars]");
    // The injected body carries the cap, not the original 9000 chars.
    expect(addition).not.toContain("x".repeat(501));
  });

  it("leaves the recap line intact when the filter removes the only recall hit", async () => {
    // Recall returns nothing but summaries; recap still comes from the recap path.
    const onlySummaries = {
      injectConstitution: vi.fn(),
      store: vi.fn().mockResolvedValue({}),
      search: vi.fn().mockImplementation(async (query: string) => {
        if (query === "session_summary") {
          return [
            {
              content: JSON.stringify({
                theme: "Ship recall hygiene",
                pendingTasks: ["Open the PR"],
                timestamp: 1796947000000,
                sessionId: "session-recall",
              }),
              score: 0.9,
              // Real records carry the metadata bootstrap.afterTurn passes.
              metadata: { sessionId: "session-recall", timestamp: 1796947000000 },
            },
          ];
        }
        return [summaryRecord()];
      }),
    };
    const result = await assembleWith(mkEngine({}, onlySummaries), "hello");
    const addition = result.systemPromptAddition ?? "";

    expect(addition.split("\n\n")[0]).toBe(RECAP_LINE);
    expect(addition).not.toContain('"derivedBy":"session-summary"');
  });

  it("honours memoryExcludeTags as an override", async () => {
    const manager = {
      injectConstitution: vi.fn(),
      store: vi.fn().mockResolvedValue({}),
      search: vi.fn().mockImplementation(async (query: string) => {
        if (query === "session_summary") return [];
        return [{ content: "SECRET-MARKER content", score: 0.9, tags: ["noise"] }];
      }),
    };
    const result = await assembleWith(
      mkEngine({ memoryExcludeTags: ["noise"] }, manager),
      "hello",
    );
    const addition = result.systemPromptAddition ?? "";
    expect(addition).not.toContain("SECRET-MARKER");
  });
});

// ── v6.21.1 (RECALL-NOISE): raw-evidence default drop + content-hash dedup ──
//
// Basis notes (ticket §验收.2): the reversed-order counterexample (same id with
// different tags) is NOT observable on real data — measured same-id repeats = 0 —
// so no case constructs it. Duplicate shape replicates Peter's library probe:
// SAME content under DIFFERENT ids, 6-7 copies per top-10 (B1).
const RECALL_DUP = "tool-call evidence blob ".repeat(30);

describe("recall noise hygiene (v6.21.1)", () => {
  it("drops raw-evidence records from generic recall by default", async () => {
    const engine = mkEngine({}, mkManager(async () => [
      { content: "useful memory", score: 0.9, tags: [] },
      { content: '{"tool":{"name":"exec"}}', score: 0.95, tags: ["raw-evidence"] },
    ]));
    const addition = (await assembleWith(engine, "hello")).systemPromptAddition ?? "";
    expect(addition).toContain("useful memory");
    expect(addition).not.toContain('"tool"');
  });

  it("memoryExcludeTags: [] opts raw-evidence back in (override honoured)", async () => {
    const engine = mkEngine(
      { memoryExcludeTags: [] },
      mkManager(async () => [{ content: '{"tool":{"name":"exec"}}', score: 0.95, tags: ["raw-evidence"] }]),
    );
    const addition = (await assembleWith(engine, "hello")).systemPromptAddition ?? "";
    expect(addition).toContain('"tool"');
  });

  it("collapses seven same-content records with different ids into one injected item (B1 shape)", async () => {
    const copies = Array.from({ length: 7 }, (_, i) => ({
      content: RECALL_DUP,
      score: 0.5 + i * 0.05,
      tags: [],
    }));
    const engine = mkEngine({}, mkManager(async () => [
      { content: "another memory", score: 0.4, tags: [] },
      ...copies,
    ]));
    const addition = (await assembleWith(engine, "hello")).systemPromptAddition ?? "";
    expect(addition.split(RECALL_DUP).length - 1).toBe(1);
    expect(addition).toContain("another memory");
  });

  it("passes contentless records through dedup without erasing neighbours", async () => {
    const engine = mkEngine({}, mkManager(async () => [
      { score: 0.9, tags: [] },
      { content: "", score: 0.9, tags: [] },
      { content: "kept memory", score: 0.9, tags: [] },
      { content: "kept memory", score: 0.9, tags: [] },
    ]));
    const addition = (await assembleWith(engine, "hello")).systemPromptAddition ?? "";
    expect(addition.split("kept memory").length - 1).toBe(1); // duplicates still collapse
    expect(addition).toContain("kept memory"); // unhashable records did not poison the pass
  });

  it("dedups before budget selection so a unique tail survives heavy duplication (B2)", async () => {
    const dups = Array.from({ length: 6 }, () => ({ content: RECALL_DUP, score: 0.8, tags: [] }));
    const engine = mkEngine({}, mkManager(async () => [
      ...dups,
      { content: "unique tail", score: 0.79, tags: [] },
    ]));
    const addition = (await assembleWith(engine, "hello")).systemPromptAddition ?? "";
    expect(addition).toContain("unique tail");
    expect(addition.split(RECALL_DUP).length - 1).toBe(1);
  });
});

// ── v6.22.0 DV-a: manifest default must mirror the engine default ──
//
// The host fills missing config from openclaw.plugin.json's `default`, and an
// explicit array reaching the engine OVERRIDES DEFAULT_MEMORY_EXCLUDE_TAGS
// (src/engine.ts:210, currently ["session_summary", "raw-evidence"]). If the
// manifest keeps a stale copy, the raw-evidence drop silently regresses for
// every user who never set the key. This expectation MUST be kept equal to
// DEFAULT_MEMORY_EXCLUDE_TAGS in src/engine.ts — a drift here is the point.
const ENGINE_DEFAULT_EXCLUDE_TAGS = ["session_summary", "raw-evidence"];

describe("manifest default guards engine default (v6.22.0 DV-a)", () => {
  it("memoryExcludeTags schema default equals the engine default (no silent override)", () => {
    const manifestPath = new URL("../openclaw.plugin.json", import.meta.url);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
      configSchema: { properties: { memoryExcludeTags?: { default?: unknown } } };
    };
    const manifestDefault = manifest.configSchema.properties.memoryExcludeTags?.default;
    try {
      expect(manifestDefault).toEqual(ENGINE_DEFAULT_EXCLUDE_TAGS);
    } catch (e) {
      throw new Error(
        `configSchema.memoryExcludeTags.default drifted from src/engine.ts ` +
        `DEFAULT_MEMORY_EXCLUDE_TAGS — manifest=${JSON.stringify(manifestDefault)} ` +
        `engine=${JSON.stringify(ENGINE_DEFAULT_EXCLUDE_TAGS)}. ` +
        `The stale manifest default would override the engine default with an ` +
        `explicit value, silently re-enabling raw-evidence recall noise.`,
        { cause: e },
      );
    }
  });
});

// ── v6.22.0 (INTERNAL-SESSION QUARANTINE): write-side gates + read-side stock defense ──
//
// Host-internal effect runs carry sessionId "internal-session-effects-*". They
// have no readers and the host removes them with the run lifecycle, yet they
// occupied ~91% of the long-term memory pool. Three record classes are written
// by three independent mechanisms — raw-evidence (engine.ingest/ingestBatch),
// session_summary (session-resume afterTurn), session_snapshot (checkpoint
// manager) — hence the three separate red arms below (design-review C-1: a
// single afterTurn arm cannot locate the ingest gap).
const INTERNAL_SID = "internal-session-effects-testrun0000-a1b2c3d4e5f60718";
// Matches the /internal|system|service[-_]/ heuristic but is NOT in the default
// exclusion table — the lazy self-check must warn exactly once for it.
const SUSPECT_SID = "system-effects-run42-9f8e7d6c";

/** Manager stub that records every write channel the arms assert on. */
function mkQManager(): any {
  return {
    injectConstitution: vi.fn(),
    store: vi.fn().mockResolvedValue({}),
    search: vi.fn().mockImplementation(async (q: string) => (q === "session_summary" ? [] : [])),
    sessionSnapshot: vi.fn().mockResolvedValue(true),
    sessionGetUnclosed: vi.fn().mockResolvedValue(null),
  };
}

/** store() calls tagged with this sessionId in their metadata (4th arg). */
function storeCallsFor(manager: any, sessionId: string) {
  return manager.store.mock.calls.filter((c: any[]) => c[3]?.sessionId === sessionId);
}
/** sessionSnapshot() calls whose snapshot carries this sessionId. */
function snapshotCallsFor(manager: any, sessionId: string) {
  return manager.sessionSnapshot.mock.calls.filter((c: any[]) => c[0]?.snapshot?.sessionId === sessionId);
}

function mkQEngine(extraConfig: Record<string, unknown>, manager: any, warnSpy?: any): ClawContextEngine {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-quarantine-"));
  const logger = {
    info: () => {},
    error: () => {},
    warn: warnSpy ?? (() => {}),
    debug: () => {},
  };
  return new ClawContextEngine(
    { workspaceDir: dir, sessionResume: { injectMode: "recap" }, ...extraConfig },
    logger as any,
    manager,
  );
}

/** Three turn-shaped messages so afterTurn's internal ingest loop is active. */
function turnMessages() {
  return [
    { role: "user", content: "Quarantine the internal effects session writes for good measure." },
    { role: "assistant", content: "Agreed, the predicate will gate every write entry before storing." },
    { role: "user", content: "Also cover the read side so stock records never rank again." },
  ];
}

async function runAfterTurn(engine: ClawContextEngine, sessionId: string) {
  await engine.afterTurn({
    sessionId,
    sessionFile: `/tmp/${sessionId}.jsonl`,
    messages: turnMessages(),
    prePromptMessageCount: 0,
  });
}

describe("internal-session quarantine (v6.22.0)", () => {
  it("R-1: engine.ingest with internal sessionId stores zero raw-evidence", async () => {
    const manager = mkQManager();
    const engine = mkQEngine({}, manager);
    const r = await engine.ingest({
      sessionId: INTERNAL_SID,
      message: { role: "user", content: "internal effects payload that must never be stored as raw evidence." },
    });
    expect(r.ingested).toBe(false);
    expect(storeCallsFor(manager, INTERNAL_SID).length).toBe(0);
    expect(manager.store.mock.calls.filter((c: any[]) => (c[2] ?? []).includes("raw-evidence")).length).toBe(0);
  });

  it("R-1b: engine.ingestBatch with internal sessionId stores zero raw-evidence", async () => {
    const manager = mkQManager();
    const engine = mkQEngine({}, manager);
    const r = await engine.ingestBatch({ sessionId: INTERNAL_SID, messages: turnMessages() });
    expect(r.ingestedCount).toBe(0);
    expect(storeCallsFor(manager, INTERNAL_SID).length).toBe(0);
  });

  it("R-2: engine.afterTurn with internal sessionId stores zero summary/compaction records", async () => {
    const manager = mkQManager();
    const engine = mkQEngine({}, manager);
    await engine.bootstrap({ sessionId: "control-user-session", sessionFile: "/tmp/control-user.jsonl" });
    manager.store.mockClear();
    await runAfterTurn(engine, INTERNAL_SID);
    expect(storeCallsFor(manager, INTERNAL_SID).length).toBe(0);
  });

  it("R-3: afterTurn/checkpoint for internal sessionId writes zero session_snapshot", async () => {
    const manager = mkQManager();
    const engine = mkQEngine({}, manager);
    await engine.bootstrap({ sessionId: "control-user-session", sessionFile: "/tmp/control-user.jsonl" });
    await runAfterTurn(engine, INTERNAL_SID);
    expect(snapshotCallsFor(manager, INTERNAL_SID).length).toBe(0);
  });

  it("ordinary sessions keep all three record classes (no false quarantine)", async () => {
    const manager = mkQManager();
    const engine = mkQEngine({}, manager);
    await engine.bootstrap({ sessionId: "user-chat-9", sessionFile: "/tmp/user-chat-9.jsonl" });
    await runAfterTurn(engine, "user-chat-9");
    const calls = storeCallsFor(manager, "user-chat-9");
    expect(calls.filter((c: any[]) => (c[2] ?? []).includes("raw-evidence")).length).toBeGreaterThan(0);
    expect(manager.sessionSnapshot.mock.calls.length).toBeGreaterThan(0);
  });

  it("memoryExcludeSessionPrefixes: [] opts internal records back in (C-5)", async () => {
    const manager = mkQManager();
    const engine = mkQEngine({ memoryExcludeSessionPrefixes: [] }, manager);
    const r = await engine.ingest({
      sessionId: INTERNAL_SID,
      message: { role: "user", content: "opt back in and this internal payload is stored again verbatim." },
    });
    expect(r.ingested).toBe(true);
    expect(storeCallsFor(manager, INTERNAL_SID).length).toBeGreaterThan(0);
  });

  it("custom prefix list excludes what it names and nothing else (not hardcoded)", async () => {
    const manager = mkQManager();
    const engine = mkQEngine({ memoryExcludeSessionPrefixes: ["system-effects-"] }, manager);
    await engine.ingest({
      sessionId: SUSPECT_SID,
      message: { role: "user", content: "system effects payload that the custom prefix must gate out here." },
    });
    await engine.ingest({
      sessionId: INTERNAL_SID,
      message: { role: "user", content: "internal payload is no longer listed, so it writes again now." },
    });
    expect(storeCallsFor(manager, SUSPECT_SID).length).toBe(0);
    expect(storeCallsFor(manager, INTERNAL_SID).length).toBe(1);
  });

  it("lazy self-check warns once per unlisted suspect prefix, zero extra IO (C-4)", async () => {
    const warn = vi.fn();
    const manager = mkQManager();
    const engine = mkQEngine({}, manager, warn);
    const msg = { role: "user", content: "a suspect unlisted session payload that should trip exactly one warning." };
    await engine.ingest({ sessionId: SUSPECT_SID, message: msg });
    await engine.ingest({ sessionId: "system-effects-another-run", message: msg });
    await engine.ingest({ sessionId: SUSPECT_SID, message: msg });
    const suspectWarns = warn.mock.calls.filter((c: any[]) => String(c[0]).includes("memoryExcludeSessionPrefixes"));
    expect(suspectWarns.length).toBe(1);
    // no scanning happened without a write attempting to trigger it
    expect(manager.sessionGetUnclosed.mock.calls.length).toBe(0);
  });

  it("host config reaches the engine through register() — DV-3 patch (append v6.22.0)", () => {
    // The gap DV-3 closes: plugin.json declared the key and the engine reads it,
    // but src/index.ts never passed pluginConfig.memoryExcludeSessionPrefixes
    // through — a user setting [] in openclaw.json was silently ignored.
    // This case goes through the REAL register() path, not a direct construct.
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("claw-ctx.shared-engine-state.v1")];
    const mkApi = (pluginConfig: Record<string, unknown>, sink: (e: any) => void): any => ({
      id: "dv3-api",
      config: {},
      pluginConfig,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      registerContextEngine: vi.fn((_id: string, factory: (ctx: any) => any) => sink(factory({}))),
      on: vi.fn(),
    });
    let optedOut: any = null;
    plugin.register(mkApi({ memoryExcludeSessionPrefixes: [] }, (e) => { optedOut = e; }));
    expect(optedOut).toBeTruthy();
    // the empty array arrives verbatim (undefined would mean "swallowed"),
    expect((optedOut as any).config.memoryExcludeSessionPrefixes).toEqual([]);
    // and it is honored end-to-end: internal ids are writable again.
    expect(optedOut.isExcludedSession(INTERNAL_SID)).toBe(false);
    // absent key: engine-level default still quarantines through the host path.
    let byDefault: any = null;
    plugin.register(mkApi({}, (e) => { byDefault = e; }));
    expect((byDefault as any).config.memoryExcludeSessionPrefixes).toBeUndefined();
    expect(byDefault.isExcludedSession(INTERNAL_SID)).toBe(true);
  });

  it("read-side stock defense: internal-tagged recall hits never rank (C-3 phrasing-safe)", async () => {
    const manager = {
      injectConstitution: vi.fn(),
      store: vi.fn().mockResolvedValue({}),
      search: vi.fn().mockImplementation(async (query: string) => {
        if (query === "session_summary") return [];
        return [
          { content: "kept ordinary memory", score: 0.9, tags: ["fact"] },
          // Stock record written before the gate: ordinary tags, internal session id.
          { content: "QUARANTINE-MARKER stock hit", score: 0.95, tags: ["fact"], metadata: { session_id: INTERNAL_SID } },
        ];
      }),
    };
    const engine = mkQEngine({}, manager);
    await engine.bootstrap({ sessionId: "session-recall", sessionFile: "/tmp/session-recall.jsonl" });
    const addition = (await engine.assemble({
      sessionId: "session-recall",
      messages: [{ role: "user", content: "hello" }],
      prompt: "hello",
    })).systemPromptAddition ?? "";
    expect(addition).toContain("kept ordinary memory");
    expect(addition).not.toContain("QUARANTINE-MARKER");
  });
});