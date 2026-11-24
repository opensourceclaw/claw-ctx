// CODE-REVIEW B-1/B-2 — the ONLY path that may report `compacted: true` while
// the transcript is still over target is `digestCapped`, and only when the
// *non-fold* fixed derived content alone cannot fit the target. These tests pin
// both directions, so the exception cannot silently widen later.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Large fixtures: deterministic fallback counter (see other M1/M3 tests).
vi.mock("js-tiktoken", () => ({
  getEncoding: () => {
    throw new Error("fallback counter for large-fixture speed");
  },
  encodingForModel: () => {
    throw new Error("fallback counter for large-fixture speed");
  },
  getEncodingNameForModel: () => {
    throw new Error("fallback counter for large-fixture speed");
  },
}));

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createClawContextEngine } from "../../src/engine.js";

const WINDOW = 21_500; // reserve 0.3, targetRatio 0.7 → target 10,535

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "digest-capped-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

type Entry = { id: string; content: string; derivedBy?: "compaction-summary" | "fold" };

function writeSession(entries: Entry[]): string {
  const file = path.join(dir, "session.jsonl");
  const lines = [
    JSON.stringify({ type: "session", version: "3", id: "s", timestamp: new Date().toISOString(), cwd: dir }),
    ...entries.map((e, i) =>
      JSON.stringify({
        type: "message",
        id: e.id,
        parentId: i === 0 ? "s" : entries[i - 1].id,
        timestamp: new Date().toISOString(),
        ...(e.derivedBy
          ? {
              derived: {
                schemaVersion: 1,
                derivedBy: e.derivedBy,
                sourceSessionId: "s",
                sourceEntryIds: [],
                derivedAt: Date.now(),
              },
            }
          : {}),
        message: { role: "user", content: e.content },
      }),
    ),
  ];
  fs.writeFileSync(file, lines.join("\n") + "\n", "utf-8");
  return file;
}

function engineAndWarns() {
  const warns: string[] = [];
  const engine = createClawContextEngine({ workspaceDir: dir, sessionResume: false } as any, {
    info: () => {},
    debug: () => {},
    error: () => {},
    warn: (m: any) => warns.push(String(m)),
  } as any);
  return { engine, warns };
}

describe("digestCapped exception (B-1 / B-2)", () => {
  it("UT-14: non-fold derived content alone exceeds target → compacted true, convergence=digest-capped, warn emitted", async () => {
    // 45k-char existing compaction summary ≈ 12.5k tokens > target 10,535.
    const file = writeSession([
      { id: "sum0", content: "S".repeat(45_000), derivedBy: "compaction-summary" },
      { id: "a0", content: `a ${"x".repeat(46_000)}` },
      { id: "a1", content: `b ${"x".repeat(500)}` },
      { id: "a2", content: `c ${"x".repeat(500)}` },
      { id: "a3", content: `d ${"x".repeat(500)}` },
    ]);
    const { engine, warns } = engineAndWarns();
    const r = await engine.compact({ sessionId: "u14", sessionFile: file, tokenBudget: WINDOW });
    const details = r.result!.details as any;

    expect(r.compacted, r.reason).toBe(true);
    expect(details.convergence).toBe("digest-capped");
    expect(details.converged).toBe(true);
    expect(details.tokensAfter).toBeGreaterThan(details.targetTokens);
    expect(warns.some((w) => w.includes("digest-capped"))).toBe(true);
    expect(warns.some((w) => w.includes("fixed derived content alone"))).toBe(true);
  });

  it("UT-15a: over target with NO fixed derived content → compacted false (never digest-capped)", async () => {
    const file = writeSession(
      Array.from({ length: 5 }, (_, i) => ({ id: `b${i}`, content: `${i} ${"y".repeat(200_000)}` })),
    );
    const { engine } = engineAndWarns();
    const r = await engine.compact({ sessionId: "u15a", sessionFile: file, tokenBudget: WINDOW });
    const details = r.result!.details as any;

    expect(r.compacted).toBe(false);
    expect(r.reason).toContain("estimated foreground request budget still exceeds");
    expect(details.convergence).toBeUndefined();
    expect(details.converged).toBe(false);
  });

  it("UT-15b (B-2): fold-derived originals are reclaimable and must not justify digest-capped", async () => {
    // A prior round's fold original (~15k tokens) + five oversized messages.
    // If fold-derived content counted as fixed, digestFloor ≥ target → digest-capped
    // (compacted:true). B-2 excludes it, so the honest answer is false.
    const file = writeSession([
      { id: "fold0", content: "F".repeat(60_000), derivedBy: "fold" },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, content: `${i} ${"z".repeat(200_000)}` })),
    ]);
    const { engine, warns } = engineAndWarns();
    const r = await engine.compact({ sessionId: "u15b", sessionFile: file, tokenBudget: WINDOW });
    const details = r.result!.details as any;

    expect(r.compacted).toBe(false);
    expect(r.reason).toContain("estimated foreground request budget still exceeds");
    expect(details.convergence).toBeUndefined();
    expect(details.converged).toBe(false);
    expect(warns.some((w) => w.includes("digest-capped"))).toBe(false);
  });
});
