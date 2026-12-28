import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  renderCompactionBrief,
  briefTokenEstimate,
  BRIEF_MAX_TOKENS,
  type BriefInput,
} from "../../src/compaction-brief.js";
import { createClawContextEngine } from "../../src/engine.js";
import { isDigestText } from "../../src/structural-digest/constants.js";
import { optimizerObserver, type IEventBus } from "../../src/obs/optimizer-observer.js";

const mockLogger = (): any => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

const golden = JSON.parse(
  fs.readFileSync(path.resolve("tests/fixtures/compaction-brief-golden.json"), "utf-8"),
) as { input: BriefInput; expected: string };

const filler = "Lorem ipsum dolor sit amet ".repeat(40);
const STRUCTURAL = "We decided to use cron-based triggers because the queue leaked state.";

function sessionHeader(): string {
  return JSON.stringify({ type: "session", version: "3", id: "briefsess", timestamp: new Date().toISOString(), cwd: "/tmp" });
}
function msgLine(id: string, content: string, role = "user"): string {
  return JSON.stringify({ type: "message", id, parentId: "briefsess", timestamp: new Date().toISOString(), message: { role, content } });
}
function mkSession(dir: string, lines: string[]): string {
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, [sessionHeader(), ...lines].join("\n") + "\n", "utf-8");
  return file;
}
function digestLines(file: string): string[] {
  return fs.readFileSync(file, "utf-8").split("\n").filter((l) => l.trim()).filter((l) => {
    try { return isDigestText(JSON.parse(l).message?.content); } catch { return false; }
  });
}
function summaryLines(file: string): string[] {
  return fs.readFileSync(file, "utf-8").split("\n").filter((l) => l.trim()).filter((l) => {
    try { return JSON.parse(l).derived?.derivedBy === "compaction-summary"; } catch { return false; }
  });
}

let tmpDir: string;
beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-brief-")); });
afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

describe("compaction brief — v6.25.0 WI-2", () => {
  it("golden fixture matches exact bytes", () => {
    expect(renderCompactionBrief(golden.input)).toBe(golden.expected);
  });

  it("is deterministic: two runs produce identical bytes", () => {
    const a = renderCompactionBrief(golden.input);
    const b = renderCompactionBrief(golden.input);
    expect(a).toBe(b);
  });

  it("omits empty sections and never prints undefined", () => {
    const out = renderCompactionBrief({ removedCount: 3 });
    expect(out).not.toContain("undefined");
    expect(out).not.toContain("Task intent:");
    expect(out).not.toContain("Done:");
    expect(out).toContain("[Compaction Brief v1 — 3 earlier messages summarized]");
    expect(out).toContain("Continue with the current task");
  });

  it("normalizes whitespace and truncates long items", () => {
    const long = "x".repeat(500);
    const out = renderCompactionBrief({
      removedCount: 1,
      done: ["a\n\t b   c", long],
    });
    expect(out).toContain("- a b c");
    expect(out).toContain(`- ${"x".repeat(199)}…`);
  });

  it("enforces the token cap by deterministic drop order", () => {
    const big = (prefix: string) => Array.from({ length: 8 }, (_, i) => `${prefix} ${i} ${"word ".repeat(40)}`);
    const input: BriefInput = {
      removedCount: 9,
      pinnedIntent: "Keep the task intent",
      done: big("done"),
      decisions: big("decision"),
      rejectedConstraints: big("reject"),
      open: big("open"),
      environment: big("env"),
      note: "note ".repeat(100),
      maxTokens: 300,
    };
    const out = renderCompactionBrief(input);
    expect(briefTokenEstimate(out)).toBeLessThanOrEqual(300);
    expect(out).toContain("Task intent: Keep the task intent");
    // Environment is dropped first.
    expect(out).not.toContain("Environment:");
  });

  it("CR-3: minimal render keeps Task intent and treats the cap as a target", () => {
    const intent = "Mandatory task intent that must survive any cap";
    const out = renderCompactionBrief({ removedCount: 1, pinnedIntent: intent, maxTokens: 1 });
    expect(out).toContain(`Task intent: ${intent}`);
    expect(out).toContain("[Compaction Brief v1 — 1 earlier messages summarized]");
    expect(out).toContain("Continue with the current task");
    expect(out).not.toContain("Done:");
    // Documented soft-target behaviour: the minimal render may exceed the cap.
    expect(briefTokenEstimate(out)).toBeGreaterThan(1);
    // Normal cap still caps all optional sections around the intent.
    const out2 = renderCompactionBrief({ removedCount: 1, pinnedIntent: intent, done: ["x".repeat(500)], maxTokens: 80 });
    expect(out2).toContain(`Task intent: ${intent}`);
  });

  it("default cap constant is 1200 and all-max input stays within it", () => {
    const items = Array.from({ length: 20 }, (_, i) => `item ${i} ${"word ".repeat(30)}`);
    const out = renderCompactionBrief({
      removedCount: 50,
      done: items, decisions: items, rejectedConstraints: items, open: items, environment: items,
      note: "n ".repeat(200),
    });
    expect(BRIEF_MAX_TOKENS).toBe(1200);
    expect(briefTokenEstimate(out)).toBeLessThanOrEqual(BRIEF_MAX_TOKENS);
  });

  it("module stays pure (no cwd / child_process / clock)", () => {
    const src = fs.readFileSync(path.resolve("src/compaction-brief.ts"), "utf-8")
      .split("\n")
      .filter((line) => !/^\s*(\*|\/\/)/.test(line))
      .join("\n");
    expect(src).not.toMatch(/process\.cwd\s*\(/);
    expect(src).not.toMatch(/child_process/);
    expect(src).not.toMatch(/Date\.now\s*\(/);
  });

  it("gate off: _buildSummary keeps the legacy bytes (undefined third param)", () => {
    const engine = createClawContextEngine({ workspaceDir: tmpDir, compressionStrategy: "legacy" }, mockLogger());
    const legacy = (engine as any)._buildSummary([{ message: { role: "user", content: "hello code bug" } }], 1);
    expect(legacy).toContain("[Compacted History — 1 earlier messages summarized]");
    expect(legacy).not.toContain("Compaction Brief");
    const brief = (engine as any)._buildSummary([{ message: { role: "user", content: "x" } }], 1, {
      removedCount: 1, pinnedIntent: "Do the thing",
    });
    expect(brief).toContain("[Compaction Brief v1 — 1 earlier messages summarized]");
  });

  it("gate on: brief replaces the persisted summary, digest entry written exactly once", async () => {
    const lines = [msgLine("struct-0", STRUCTURAL, "assistant"), msgLine("struct-fill", `Filler ${filler}`)];
    for (let i = 0; i < 24; i++) lines.push(msgLine(`plain-${i}`, `Msg ${i}: ${filler}`));
    const file = mkSession(tmpDir, lines);
    const engine = createClawContextEngine(
      { workspaceDir: tmpDir, compressionStrategy: "legacy", compactionBrief: { enabled: true } },
      mockLogger(),
    );
    const r = await engine.compact({ sessionId: "s-brief", sessionFile: file, tokenBudget: 4000, force: false });
    expect(r.compacted).toBe(true);

    const digests = digestLines(file);
    expect(digests).toHaveLength(1);
    const summaries = summaryLines(file);
    expect(summaries).toHaveLength(1);
    const summaryText = JSON.parse(summaries[0]).message.content as string;
    expect(summaryText.startsWith("[Compaction Brief v1 — ")).toBe(true);
    expect(summaryText).toContain(STRUCTURAL);
    // Appears once inside the brief (folded from the digest, not duplicated).
    expect(summaryText.split(STRUCTURAL).length - 1).toBe(1);
    // No serialized digest block embedded in the brief.
    expect(summaryText).not.toContain("[STRUCTURAL-DIGEST");
  });

  it("note lands in Agent note and reason/note reach the audit event", async () => {
    const events: Array<{ event: string; data: any }> = [];
    const bus: IEventBus = { emit: (event, data) => events.push({ event, data }), on: () => {}, off: () => {} };
    const previousBus = optimizerObserver.getEventBus();
    optimizerObserver.setEventBus(bus);
    try {
      const lines: string[] = [];
      for (let i = 0; i < 26; i++) lines.push(msgLine(`plain-${i}`, `Msg ${i}: ${filler}`));
      const file = mkSession(tmpDir, lines);
      const engine = createClawContextEngine(
        { workspaceDir: tmpDir, compressionStrategy: "legacy", contextTool: { enabled: true }, compactionBrief: { enabled: true } },
        mockLogger(),
      );
      const r = await engine.compact({
        sessionId: "s-audit",
        sessionFile: file,
        tokenBudget: 4000,
        force: false,
        reason: "subtask_complete",
        note: "continue with the golden tests",
      });
      expect(r.compacted).toBe(true);
      const summaryText = JSON.parse(summaryLines(file)[0]).message.content as string;
      expect(summaryText).toContain("Agent note: continue with the golden tests");
      const completed = events.find((e) => e.event === "ctx.compaction.completed" && e.data.sessionId === "s-audit");
      expect(completed?.data.reason).toBe("subtask_complete");
      expect(completed?.data.note).toBe("continue with the golden tests");
    } finally {
      optimizerObserver.setEventBus(previousBus);
    }
  });

  it("gate off: compaction summary keeps the legacy block bytes", async () => {
    const lines: string[] = [];
    for (let i = 0; i < 26; i++) lines.push(msgLine(`plain-${i}`, `Msg ${i}: ${filler}`));
    const file = mkSession(tmpDir, lines);
    const engine = createClawContextEngine({ workspaceDir: tmpDir, compressionStrategy: "legacy" }, mockLogger());
    const r = await engine.compact({ sessionId: "s-legacy", sessionFile: file, tokenBudget: 4000, force: false });
    expect(r.compacted).toBe(true);
    const summaryText = JSON.parse(summaryLines(file)[0]).message.content as string;
    expect(summaryText).toContain("[Compacted History — ");
    expect(summaryText).not.toContain("Compaction Brief");
  });

  it("gate on + semantic strategy: brief used, consistency absent (N-1), digest written once", async () => {
    const lines = [msgLine("struct-0", STRUCTURAL, "assistant"), msgLine("struct-fill", `Filler ${filler}`)];
    for (let i = 0; i < 24; i++) lines.push(msgLine(`plain-${i}`, `Msg ${i}: ${filler}`));
    const file = mkSession(tmpDir, lines);
    const engine = createClawContextEngine(
      { workspaceDir: tmpDir, compressionStrategy: "semantic", compactionBrief: { enabled: true } },
      mockLogger(),
    );
    const r = await engine.compact({ sessionId: "s-sem-brief", sessionFile: file, tokenBudget: 4000, force: false });
    expect(r.compacted).toBe(true);
    expect(digestLines(file).length).toBeLessThanOrEqual(1);
    const summaryText = JSON.parse(summaryLines(file)[0]).message.content as string;
    expect(summaryText.startsWith("[Compaction Brief v1 — ")).toBe(true);
    expect(summaryText).not.toContain("[STRUCTURAL-DIGEST");
    // Gate-off semantic still uses its own summary
    const file2 = mkSession(fs.mkdtempSync(path.join(tmpDir, "sem-")), lines);
    const engine2 = createClawContextEngine({ workspaceDir: tmpDir, compressionStrategy: "semantic" }, mockLogger());
    const r2 = await engine2.compact({ sessionId: "s-sem-off", sessionFile: file2, tokenBudget: 4000, force: false });
    expect(r2.compacted).toBe(true);
    const legacySem = JSON.parse(summaryLines(file2)[0]).message.content as string;
    expect(legacySem).not.toContain("Compaction Brief");
  });
});
