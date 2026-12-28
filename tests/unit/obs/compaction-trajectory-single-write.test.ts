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
});
