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