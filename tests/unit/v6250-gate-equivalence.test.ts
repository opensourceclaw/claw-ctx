import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createClawContextEngine } from "../../src/engine.js";

const mockLogger = (): any => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
const filler = "Lorem ipsum dolor sit amet ".repeat(40);

function sessionFile(dir: string): string {
  const lines = [JSON.stringify({ type: "session", version: "3", id: "eq", timestamp: new Date().toISOString(), cwd: "/tmp" })];
  for (let i = 0; i < 26; i++) {
    lines.push(JSON.stringify({
      type: "message", id: `m-${i}`, parentId: "eq", timestamp: new Date().toISOString(),
      message: { role: i % 2 ? "assistant" : "user", content: `Msg ${i}: ${filler}` },
    }));
  }
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, lines.join("\n") + "\n", "utf-8");
  return file;
}

let tmpDir: string;
beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-eq-")); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

describe("v6.25.0 gate-off byte equivalence", () => {
  it("legacy _buildSummary bytes identical with undefined third param", () => {
    const engine = createClawContextEngine({ workspaceDir: tmpDir, compressionStrategy: "legacy" }, mockLogger());
    const oldMsgs = [
      { message: { role: "user", content: "Please fix the code bug in parser" } },
      { message: { role: "assistant", content: "Implemented the fix for the config issue" } },
    ];
    const expected = "[Compacted History — 2 earlier messages summarized]\nTopics: code, bug, fix, config\nKey requests: \"Please fix the code bug in parser\"\n\nContinue with the current task using the remaining recent context below.";
    expect((engine as any)._buildSummary(oldMsgs, 2)).toBe(expected);
  });

  it("semantic compressor 3-arg call unchanged", async () => {
    const { SemanticCompressor } = await import("../../src/semantic-compressor.js");
    const c = new SemanticCompressor();
    const msgs = Array.from({ length: 5 }, (_, i) => ({ message: { role: "user", content: `Message ${i}: ${filler}` } }));
    const tokens = msgs.map(() => 100);
    const r = c.compress(msgs, tokens, 2000);
    expect(r.summary).toContain("[Compacted History - ");
    expect(r.consistency).toBeUndefined();
  });

  it("assembled context string identical between default config and explicit all-gates-off", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "a-"));
    const engineDefault = createClawContextEngine({ workspaceDir: ws }, mockLogger());
    const engineExplicit = createClawContextEngine(
      {
        workspaceDir: ws,
        contextTool: { enabled: false, cue: false, trajectoryLog: false },
        compactionBrief: { enabled: false },
      },
      mockLogger(),
    );
    const input = {
      sessionId: "s-eq",
      messages: [{ role: "user", content: "hello context" }],
      tokenBudget: 4000,
    };
    const a = await engineDefault.assemble(input);
    const b = await engineExplicit.assemble(input);
    expect(JSON.stringify({
      messages: a.messages, estimatedTokens: a.estimatedTokens, memorySelectionTokens: a.memorySelectionTokens,
      systemPromptAddition: a.systemPromptAddition, autoCompact: a.autoCompact,
    })).toBe(JSON.stringify({
      messages: b.messages, estimatedTokens: b.estimatedTokens, memorySelectionTokens: b.memorySelectionTokens,
      systemPromptAddition: b.systemPromptAddition, autoCompact: b.autoCompact,
    }));
    expect(a.systemPromptAddition ?? "").not.toContain("[context]");
  });

  it("gate off: getSessionState has no pinnedIntent and no CAT files are created", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "state-"));
    const engine = createClawContextEngine({ workspaceDir: ws, persistCompactionQuality: false }, mockLogger());
    await engine.ingest({ sessionId: "s-shape", message: { role: "user", content: "A long enough user message for state extraction." } });
    const state = engine.getSessionState()!;
    expect("pinnedIntent" in state).toBe(false);
    expect(Object.keys(state).sort()).toEqual([
      "actions", "decisions", "entities", "lastUpdated", "messageCount", "sessionId", "startedAt", "topics",
    ]);
    const file = sessionFile(fs.mkdtempSync(path.join(tmpDir, "f-")));
    const r = await engine.compact({ sessionId: "s-shape", sessionFile: file, tokenBudget: 4000 });
    expect(r.compacted).toBe(true);
    expect(fs.existsSync(path.join(ws, ".claw-ctx", "trajectory"))).toBe(false);
    expect(fs.existsSync(path.join(ws, ".claw-ctx", "pinned-intent"))).toBe(false);
  });

  it("CR-4: gate-off compact success result has no summaryPreview; gate-on retains it", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "cr4-"));
    const file = sessionFile(ws);
    const engine = createClawContextEngine({ workspaceDir: ws, persistCompactionQuality: false }, mockLogger());
    const r = await engine.compact({ sessionId: "s-cr4-off", sessionFile: file, tokenBudget: 4000, force: false });
    expect(r.compacted).toBe(true);
    expect(Object.keys(r.result ?? {}).sort()).toEqual(["details", "summary", "tokensAfter", "tokensBefore"]);
    expect("summaryPreview" in (r.result ?? {})).toBe(false);

    const ws2 = fs.mkdtempSync(path.join(tmpDir, "cr4-on-"));
    const file2 = sessionFile(ws2);
    const engine2 = createClawContextEngine(
      { workspaceDir: ws2, persistCompactionQuality: false, contextTool: { enabled: true } },
      mockLogger(),
    );
    const r2 = await engine2.compact({ sessionId: "s-cr4-on", sessionFile: file2, tokenBudget: 4000, force: false });
    expect(r2.compacted).toBe(true);
    expect(typeof r2.result?.summaryPreview).toBe("string");
  });

  it("V2-1: compact() locator fallback gated — gate off never looks up the map (6.24.1 envelopes)", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "v21-"));
    const file = sessionFile(ws);
    const engine = createClawContextEngine({ workspaceDir: ws, persistCompactionQuality: false }, mockLogger());
    await engine.bootstrap({ sessionId: "s-v21", sessionFile: file });
    expect((engine as any)._knownSessionFiles.has("s-v21")).toBe(true);
    const getSpy = vi.spyOn((engine as any)._knownSessionFiles, "get");

    const skip = await engine.compact({ sessionId: "s-v21", sessionFile: "", force: false });
    expect(skip).toEqual({
      ok: true,
      compacted: false,
      reason: "below threshold (50000 < 100000)",
      result: { tokensBefore: 50000, tokensAfter: 50000 },
    });

    const force = await engine.compact({ sessionId: "s-v21", sessionFile: "", force: true });
    expect(force).toEqual({
      ok: false,
      compacted: false,
      reason: "cannot persist compaction: no session target and no session file",
      result: { tokensBefore: 50000, tokensAfter: 50000 },
    });
    expect(getSpy).not.toHaveBeenCalled();
  });

  it("gate on: locator fallback resolves the recorded session file (same setup compacts)", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "v21-on-"));
    const file = sessionFile(ws);
    const engine = createClawContextEngine(
      { workspaceDir: ws, persistCompactionQuality: false, contextTool: { enabled: true } },
      mockLogger(),
    );
    await engine.bootstrap({ sessionId: "s-v21-on", sessionFile: file });
    const r = await engine.compact({ sessionId: "s-v21-on", sessionFile: "", tokenBudget: 4000, force: true, reason: "manual" });
    expect(r.ok).toBe(true);
    expect(r.compacted).toBe(true);
  });
});
