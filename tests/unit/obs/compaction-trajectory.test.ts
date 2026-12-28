import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  appendCompactionRecord,
  briefHash,
  trajectoryPath,
  TRAJECTORY_MAX_BYTES,
  TRAJECTORY_MAX_ROTATIONS,
  type CompactionTrajectoryRecord,
} from "../../../src/obs/compaction-trajectory.js";
import { createClawContextEngine } from "../../../src/engine.js";

const mockLogger = (): any => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
const filler = "Lorem ipsum dolor sit amet ".repeat(40);

const rec = (i = 0): CompactionTrajectoryRecord => ({
  ts: `2026-12-28T00:00:0${i}.000Z`,
  sessionId: `s-${i}`,
  triggerReason: "explicit",
  reason: "subtask_complete",
  tokensBefore: 12000,
  tokensAfter: 3000,
  keptCount: 8,
  removedCount: 20,
  briefTokens: 120,
  briefHash: briefHash(`brief-${i}`),
  brief: `brief-${i}`,
  digestRounds: 1,
});

function sessionLines(lines: string[]): string {
  return [
    JSON.stringify({ type: "session", version: "3", id: "traj", timestamp: new Date().toISOString(), cwd: "/tmp" }),
    ...lines,
  ].join("\n") + "\n";
}
function msg(id: string, content: string): string {
  return JSON.stringify({ type: "message", id, parentId: "traj", timestamp: new Date().toISOString(), message: { role: "user", content } });
}
function readRecords(ws: string): any[] {
  return fs.readFileSync(trajectoryPath(ws), "utf-8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

let tmpDir: string;
beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-traj-")); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

describe("compaction trajectory module — v6.25.0 WI-5", () => {
  it("exact 12-field schema and stable sha256 hash", () => {
    expect(briefHash("hello")).toBe(briefHash("hello"));
    expect(briefHash("hello")).toMatch(/^[0-9a-f]{64}$/);
    const r = rec(1);
    const w = appendCompactionRecord(tmpDir, r);
    expect(w.ok).toBe(true);
    const [stored] = readRecords(tmpDir);
    expect(Object.keys(stored).sort()).toEqual([
      "brief", "briefHash", "briefTokens", "digestRounds", "keptCount",
      "reason", "removedCount", "sessionId", "tokensAfter", "tokensBefore",
      "triggerReason", "ts",
    ]);
    expect(stored).toEqual(r);
  });

  it("rotates by size and stays bounded", () => {
    const maxBytes = 400;
    const maxRotations = 3;
    for (let i = 0; i < 12; i++) {
      const res = appendCompactionRecord(tmpDir, rec(i), { maxBytes, maxRotations });
      expect(res.ok).toBe(true);
    }
    const dir = path.join(tmpDir, ".claw-ctx", "trajectory");
    const files = fs.readdirSync(dir).sort();
    expect(files).toEqual(["compactions.jsonl", "compactions.jsonl.1", "compactions.jsonl.2", "compactions.jsonl.3"]);
    expect(fs.existsSync(path.join(dir, "compactions.jsonl.4"))).toBe(false);
    for (const f of files) {
      expect(fs.statSync(path.join(dir, f)).size).toBeLessThanOrEqual(maxBytes);
    }
    expect(TRAJECTORY_MAX_BYTES).toBe(10_485_760);
    expect(TRAJECTORY_MAX_ROTATIONS).toBe(3);
  });

  it("never throws on append failure (returns ok:false)", () => {
    const badWs = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-traj-bad-"));
    try {
      fs.writeFileSync(path.join(badWs, ".claw-ctx"), "not a directory", "utf-8");
      const res = appendCompactionRecord(badWs, rec(1));
      expect(res.ok).toBe(false);
      expect(typeof res.error).toBe("string");
    } finally { fs.rmSync(badWs, { recursive: true, force: true }); }
  });
});

describe("engine trajectory wiring — v6.25.0 WI-5", () => {
  function mkEngineFile(dir: string): string {
    const lines: string[] = [];
    for (let i = 0; i < 26; i++) lines.push(msg(`m-${i}`, `Msg ${i}: ${filler}`));
    const file = path.join(dir, "session.jsonl");
    fs.writeFileSync(file, sessionLines(lines), "utf-8");
    return file;
  }

  it("writes one record on compact; none on skip; gate off writes no file", async () => {
    const ws1 = fs.mkdtempSync(path.join(tmpDir, "on-"));
    const file1 = mkEngineFile(ws1);
    const engine = createClawContextEngine(
      { workspaceDir: ws1, contextTool: { enabled: true, trajectoryLog: true }, persistCompactionQuality: false },
      mockLogger(),
    );
    const r = await engine.compact({ sessionId: "s-on", sessionFile: file1, tokenBudget: 4000, force: false, reason: "strategy_switch" });
    expect(r.compacted).toBe(true);
    const records = readRecords(ws1);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      sessionId: "s-on",
      triggerReason: "explicit",
      reason: "strategy_switch",
      tokensAfter: r.result?.tokensAfter,
    });
    expect(typeof records[0].brief).toBe("string");
    expect(records[0].briefHash).toBe(briefHash(records[0].brief));

    // Skip (already under target) writes no second record.
    const rSkip = await engine.compact({ sessionId: "s-skip", sessionFile: file1, tokenBudget: 1000000, force: false });
    expect(rSkip.compacted).toBe(false);
    expect(readRecords(ws1)).toHaveLength(1);

    // Gate off: no file / directory at all.
    const ws2 = fs.mkdtempSync(path.join(tmpDir, "off-"));
    const file2 = mkEngineFile(ws2);
    const engine2 = createClawContextEngine({ workspaceDir: ws2, persistCompactionQuality: false }, mockLogger());
    const r2 = await engine2.compact({ sessionId: "s-off", sessionFile: file2, tokenBudget: 4000, force: false });
    expect(r2.compacted).toBe(true);
    expect(fs.existsSync(path.join(ws2, ".claw-ctx", "trajectory"))).toBe(false);
  });

  it("V2-5: trajectory brief is whatever the producer emitted (legacy block with brief gate off)", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "legacy-"));
    const file = mkEngineFile(ws);
    const engine = createClawContextEngine(
      { workspaceDir: ws, contextTool: { enabled: true, trajectoryLog: true }, persistCompactionQuality: false },
      mockLogger(),
    );
    await engine.compact({ sessionId: "s-legacy", sessionFile: file, tokenBudget: 4000, force: false });
    const [record] = readRecords(ws);
    expect(record.brief).toContain("[Compacted History — ");
    expect(record.reason).toBe("manual");
  });

  it("V-6: append failure does not fail compaction", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "fail-"));
    const file = mkEngineFile(ws);
    // Block the trajectory directory by making .claw-ctx a regular file.
    fs.writeFileSync(path.join(ws, ".claw-ctx"), "not a directory", "utf-8");
    const engine = createClawContextEngine(
      { workspaceDir: ws, contextTool: { enabled: true, trajectoryLog: true }, persistCompactionQuality: false },
      mockLogger(),
    );
    const r = await engine.compact({ sessionId: "s-fail", sessionFile: file, tokenBudget: 4000, force: false });
    expect(r.ok).toBe(true);
    expect(r.compacted).toBe(true);
  });
});
