import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  pickPinnedIntent,
  isSubstantiveUserMessage,
  SessionStateExtractor,
} from "../../src/session-state-extractor.js";
import {
  loadPinnedIntent,
  savePinnedIntent,
  pinnedIntentPath,
} from "../../src/pinned-intent-store.js";
import { createClawContextEngine } from "../../src/engine.js";
import { renderCompactionBrief } from "../../src/compaction-brief.js";

const mockLogger = (): any => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
const filler = "Lorem ipsum dolor sit amet ".repeat(40);

function sessionHeader(): string {
  return JSON.stringify({ type: "session", version: "3", id: "pinsess", timestamp: new Date().toISOString(), cwd: "/tmp" });
}
function msgLine(id: string, content: string, role = "user"): string {
  return JSON.stringify({ type: "message", id, parentId: "pinsess", timestamp: new Date().toISOString(), message: { role, content } });
}
function mkSession(dir: string, lines: string[]): string {
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, [sessionHeader(), ...lines].join("\n") + "\n", "utf-8");
  return file;
}
function summaryTexts(file: string): string[] {
  return fs.readFileSync(file, "utf-8").split("\n").filter((l) => l.trim()).flatMap((l) => {
    try {
      const o = JSON.parse(l);
      return o.derived?.derivedBy === "compaction-summary" ? [o.message.content as string] : [];
    } catch { return []; }
  });
}

let tmpDir: string;
beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-pin-")); });
afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

describe("pinned intent helpers — v6.25.0 WI-3", () => {
  it("picks the first substantive user message (skips system/command turns)", () => {
    expect(pickPinnedIntent([
      { role: "system", content: "You are an agent." },
      { role: "user", content: "/help" },
      { role: "user", content: "HEARTBEAT" },
      { role: "user", content: "Build the compaction brief." },
      { role: "user", content: "A later message." },
    ])).toBe("Build the compaction brief.");
  });

  it("collapses whitespace/newlines into one line at capture (C-2a)", () => {
    const out = pickPinnedIntent([
      { role: "user", content: [{ type: "text", text: "Line one\nline two" }, { type: "text", text: "line three\tend" }] },
    ]);
    expect(out).toBe("Line one line two line three end");
    expect(out).not.toContain("\n");
    expect(out).not.toContain("\t");
    const brief = renderCompactionBrief({ removedCount: 1, pinnedIntent: out });
    expect(brief).toContain("Task intent: Line one line two line three end\n");
  });

  it("caps at 800 chars with an ellipsis and preserves CJK", () => {
    const cjk = "请实现上下文压缩的简报功能".repeat(100);
    const out = pickPinnedIntent([{ role: "user", content: cjk }])!;
    expect(out.length).toBe(801);
    expect(out.endsWith("…")).toBe(true);
    expect(out.startsWith("请实现上下文压缩的简报功能")).toBe(true);
    expect(pickPinnedIntent([{ role: "user", content: "需要" }])).toBe("需要");
  });

  it("returns undefined when no substantive user message exists", () => {
    expect(pickPinnedIntent([{ role: "system", content: "x" }, { role: "user", content: "   " }])).toBeUndefined();
    expect(isSubstantiveUserMessage("!")).toBe(false);
  });

  it("merge preserves pinnedIntent when present", () => {
    const prev = SessionStateExtractor.extract([{ role: "user", content: "First task" }], "s");
    prev.pinnedIntent = "First task";
    const cur = SessionStateExtractor.extract([{ role: "user", content: "Next" }], "s");
    expect(SessionStateExtractor.merge(prev, cur).pinnedIntent).toBe("First task");
  });
});

describe("pinned intent store — V2-4 guard + CR-10 collision-free filenames", () => {
  it("encodes a/b and a_b to distinct files and loads both intents", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-pinstore-"));
    try {
      expect(savePinnedIntent(ws, "a/b", "intent-a-slash-b")).toBe(true);
      expect(savePinnedIntent(ws, "a_b", "intent-a-underscore-b")).toBe(true);
      expect(pinnedIntentPath(ws, "a/b")).not.toBe(pinnedIntentPath(ws, "a_b"));
      expect(loadPinnedIntent(ws, "a/b")).toBe("intent-a-slash-b");
      expect(loadPinnedIntent(ws, "a_b")).toBe("intent-a-underscore-b");
      // Traversal-safe: slashes never escape the .claw-ctx/pinned-intent directory.
      expect(pinnedIntentPath(ws, "../../etc/passwd")).toContain(path.join(ws, ".claw-ctx", "pinned-intent"));
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  });

  it("V2-4 guard: refuses a sidecar whose stored sessionId differs from the requested one", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-pinstore-"));
    try {
      const file = pinnedIntentPath(ws, "s-guard");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ sessionId: "someone-else", pinnedIntent: "poison" }), "utf-8");
      expect(loadPinnedIntent(ws, "s-guard")).toBeUndefined();
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  });
});

describe("engine pinned intent — gate, survival, closeSession", () => {
  it("gate off: no capture, no state field, no sidecar directory", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "off-"));
    const engine = createClawContextEngine({ workspaceDir: ws }, mockLogger());
    await engine.assemble({
      sessionId: "s-off",
      messages: [{ role: "user", content: "This is the first substantive request for the off gate test." }],
      tokenBudget: 4000,
    });
    await engine.ingest({ sessionId: "s-off", message: { role: "user", content: "This is another user message long enough to ingest." } });
    const state = engine.getSessionState();
    expect(state).toBeTruthy();
    expect("pinnedIntent" in (state as any)).toBe(false);
    expect(engine.getPinnedIntent("s-off")).toBeUndefined();
    expect(fs.existsSync(path.join(ws, ".claw-ctx", "pinned-intent"))).toBe(false);
  });

  it("gate on: captures first substantive message, persists, reloads after restart", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "on-"));
    const engine = createClawContextEngine({ workspaceDir: ws, contextTool: { enabled: true } }, mockLogger());
    await engine.assemble({
      sessionId: "s-on",
      messages: [
        { role: "user", content: "/reset" },
        { role: "user", content: "Implement the CAT brief for this session." },
        { role: "user", content: "Follow-up detail." },
      ],
      tokenBudget: 4000,
    });
    expect(engine.getPinnedIntent("s-on")).toBe("Implement the CAT brief for this session.");
    // ingest creates the SessionState; the captured intent is attached to it.
    await engine.ingest({ sessionId: "s-on", message: { role: "user", content: "A later message long enough to be ingested." } });
    expect(engine.getSessionState()?.pinnedIntent).toBe("Implement the CAT brief for this session.");
    expect(loadPinnedIntent(ws, "s-on")).toBe("Implement the CAT brief for this session.");

    const engine2 = createClawContextEngine({ workspaceDir: ws, contextTool: { enabled: true } }, mockLogger());
    await engine2.bootstrap({ sessionId: "s-on", sessionFile: path.join(ws, "unused.jsonl") });
    expect(engine2.getPinnedIntent("s-on")).toBe("Implement the CAT brief for this session.");
  });

  it("C-3 / V2-2: closeSession evicts both maps; sidecar still loads afterwards", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "close-"));
    const sessionFile = path.join(ws, "session.jsonl");
    fs.writeFileSync(sessionFile, `${sessionHeader()}\n`, "utf-8");
    const engine = createClawContextEngine({ workspaceDir: ws, contextTool: { enabled: true } }, mockLogger());
    await engine.bootstrap({ sessionId: "s-close", sessionFile });
    await engine.assemble({
      sessionId: "s-close",
      messages: [{ role: "user", content: "Closing session eviction test intent." }],
      tokenBudget: 1000,
    });
    expect((engine as any)._knownSessionFiles.has("s-close")).toBe(true);
    expect((engine as any)._pinnedIntents.has("s-close")).toBe(true);
    await engine.closeSession("s-close");
    expect((engine as any)._knownSessionFiles.has("s-close")).toBe(false);
    expect((engine as any)._pinnedIntents.has("s-close")).toBe(false);
    expect((engine as any)._knownSessionFiles.size).toBe(0);
    expect((engine as any)._pinnedIntents.size).toBe(0);
    // v6.25.1 (CR-8): closeSession clears the stage-trigger milestone state.
    engine.noteMilestone("s-close", "subtask_complete");
    expect((engine as any)._stageTrigger.peekMilestone("s-close")).toBe("subtask_complete");
    await engine.closeSession("s-close");
    expect((engine as any)._stageTrigger.peekMilestone("s-close")).toBeUndefined();
    // Sidecar survives closeSession (restart survival).
    expect(loadPinnedIntent(ws, "s-close")).toBe("Closing session eviction test intent.");
    expect(engine.getPinnedIntent("s-close")).toBe("Closing session eviction test intent.");
  });

  it("CR-5 / AR-2: LRU eviction reloads the persisted intent from the sidecar", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "evict-"));
    const engine = createClawContextEngine({ workspaceDir: ws, contextTool: { enabled: true } }, mockLogger());
    const intent = "Original pinned intent for eviction reload";
    await engine.assemble({ sessionId: "s-orig", messages: [{ role: "user", content: intent }], tokenBudget: 1000 });
    expect(engine.getPinnedIntent("s-orig")).toBe(intent);
    // Fill the 256-entry LRU with other sessions to evict s-orig.
    for (let i = 0; i < 256; i++) {
      await engine.ingest({
        sessionId: `s-fill-${i}`,
        message: { role: "user", content: `Filler message for session ${i} long enough to ingest.` },
      });
    }
    expect((engine as any)._pinnedIntents.has("s-orig")).toBe(false);
    expect(engine.getPinnedIntent("s-orig")).toBe(intent);
    expect((engine as any)._pinnedIntents.has("s-orig")).toBe(true);
  });

  it("CR-6: a failed save is retried on a later call (dirty flag)", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "retry-"));
    // Block the .claw-ctx directory by making it a regular file.
    fs.writeFileSync(path.join(ws, ".claw-ctx"), "not a directory", "utf-8");
    const engine = createClawContextEngine(
      { workspaceDir: ws, contextTool: { enabled: true }, persistCompactionQuality: false },
      mockLogger(),
    );
    const intent = "Retry persistence after failure";
    await engine.assemble({ sessionId: "s-retry", messages: [{ role: "user", content: intent }], tokenBudget: 1000 });
    expect(engine.getPinnedIntent("s-retry")).toBe(intent);
    expect(loadPinnedIntent(ws, "s-retry")).toBeUndefined();
    expect((engine as any)._pinnedIntentDirty.has("s-retry")).toBe(true);
    fs.unlinkSync(path.join(ws, ".claw-ctx"));
    // Later call retries persistence from the cached value.
    await engine.assemble({ sessionId: "s-retry", messages: [{ role: "user", content: "another message" }], tokenBudget: 1000 });
    expect((engine as any)._pinnedIntentDirty.has("s-retry")).toBe(false);
    expect(loadPinnedIntent(ws, "s-retry")).toBe(intent);
  });

  it("AR-1: excluded session prefixes write no pinned-intent sidecar and read nothing", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "excluded-"));
    const engine = createClawContextEngine(
      { workspaceDir: ws, contextTool: { enabled: true }, persistCompactionQuality: false },
      mockLogger(),
    );
    await engine.assemble({
      sessionId: "internal-session-quarantined",
      messages: [{ role: "user", content: "This excluded session must not persist an intent." }],
      tokenBudget: 1000,
    });
    expect(engine.getPinnedIntent("internal-session-quarantined")).toBeUndefined();
    expect(fs.existsSync(path.join(ws, ".claw-ctx", "pinned-intent"))).toBe(false);
  });

  it("intent survives 3 consecutive compactions and appears in every brief", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "survive-"));
    const lines: string[] = [];
    for (let i = 0; i < 26; i++) lines.push(msgLine(`m0-${i}`, `Msg ${i}: ${filler}`));
    const file = mkSession(ws, lines);
    const engine = createClawContextEngine(
      { workspaceDir: ws, compressionStrategy: "legacy", contextTool: { enabled: true }, compactionBrief: { enabled: true } },
      mockLogger(),
    );
    const intent = "Keep this exact task intent across compactions 中文也算";
    await engine.assemble({
      sessionId: "s-survive",
      messages: [{ role: "user", content: intent }],
      tokenBudget: 1000,
    });
    for (let round = 0; round < 3; round++) {
      const r = await engine.compact({ sessionId: "s-survive", sessionFile: file, tokenBudget: 4000, force: false });
      expect(r.compacted).toBe(true);
      const texts = summaryTexts(file);
      const latest = texts[texts.length - 1];
      expect(latest).toContain(`Task intent: ${intent}`);
      // Append fresh messages for the next round.
      const extra = Array.from({ length: 24 }, (_, i) => msgLine(`r${round}-${i}`, `Round ${round} msg ${i}: ${filler}`));
      fs.appendFileSync(file, extra.join("\n") + "\n", "utf-8");
    }
    expect(engine.getPinnedIntent("s-survive")).toBe(intent);
    expect(summaryTexts(file)).toHaveLength(3);
  });
});
