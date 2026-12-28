import { describe, it, expect, vi, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return { ...actual, writeSync: vi.fn(actual.writeSync) };
});

import { appendCompactionRecord, briefHash } from "../../../src/obs/compaction-trajectory.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-traj-w-"));
afterEach(() => vi.clearAllMocks());

describe("compaction trajectory — single write per line (V-6)", () => {
  it("appends one JSONL line with exactly one writeSync() call", () => {
    const ws = tmp();
    const record = {
      ts: "2026-12-28T00:00:00.000Z",
      sessionId: "s-w",
      triggerReason: "explicit" as const,
      reason: "manual" as const,
      tokensBefore: 10,
      tokensAfter: 5,
      keptCount: 2,
      removedCount: 3,
      briefTokens: 4,
      briefHash: briefHash("brief"),
      brief: "brief",
      digestRounds: null,
    };
    const writeSpy = vi.mocked(fs.writeSync);
    writeSpy.mockClear();
    const res = appendCompactionRecord(ws, record);
    expect(res.ok).toBe(true);
    expect(writeSpy).toHaveBeenCalledTimes(1);
    const line = fs.readFileSync(path.join(ws, ".claw-ctx", "trajectory", "compactions.jsonl"), "utf-8");
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line.trim())).toEqual(record);
    fs.rmSync(ws, { recursive: true, force: true });
  });

  it("CR-9: a short write returns ok:false and restores a newline boundary", () => {
    const ws = tmp();
    const record = {
      ts: "2026-12-28T00:00:00.000Z",
      sessionId: "s-short",
      triggerReason: "explicit" as const,
      reason: "manual" as const,
      tokensBefore: 10,
      tokensAfter: 5,
      keptCount: 2,
      removedCount: 3,
      briefTokens: 4,
      briefHash: briefHash("brief"),
      brief: "brief",
      digestRounds: null,
    };
    const writeSpy = vi.mocked(fs.writeSync);
    const original = writeSpy.getMockImplementation() as any;
    writeSpy.mockClear();
    writeSpy.mockImplementationOnce(((fd: number, data: any) => {
      const text = typeof data === "string" ? data : Buffer.from(data).toString("utf8");
      return original(fd, text.slice(0, 10));
    }) as any);
    const res = appendCompactionRecord(ws, record);
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain("short write");
    const file = path.join(ws, ".claw-ctx", "trajectory", "compactions.jsonl");
    expect(fs.readFileSync(file, "utf-8").endsWith("\n")).toBe(true);
    // Further appends start on a fresh line and produce a valid record.
    expect(appendCompactionRecord(ws, record).ok).toBe(true);
    const lines = fs.readFileSync(file, "utf-8").split("\n").filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1])).toEqual(record);
    fs.rmSync(ws, { recursive: true, force: true });
  });
});
