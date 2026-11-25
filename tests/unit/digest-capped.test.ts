// CODE-REVIEW B-1/B-2 — the ONLY path that may report `compacted: true` while
// the transcript is still over target is `digestCapped`, and only when the
// *non-fold* fixed derived content alone cannot fit the target. These tests pin
// both directions, so the exception cannot silently widen later.
//
// UT-15 is the load-bearing one: it is the test that turns red if anyone widens
// the exception (e.g. by folding reclaimable fold originals back into
// `digestFloor`). UT-14 must not be made easier at UT-15's expense.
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

type Entry = { id: string; content: string; derivedBy?: "compaction-summary" | "fold" | "fold-file" };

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

  it("UT-15 (spec-literal): over target with real shrinkable volume → compacted false, host-matching reason", async () => {
    // ~3.5× the target, no foldable middle, and 20 messages so the removal is a
    // real compaction (not the "too few messages" early exit): the survivors
    // stay far over target with nothing fixed to blame. `digestFloor` is
    // 0 < targetTokens → the gate must refuse to claim success.
    const hex = Array.from({ length: 66_000 }, (_, i) => "0123456789abcdef"[(i * 7 + 3) % 16]).join("");
    const file = writeSession(
      Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, content: `${i} ${hex}` })),
    );
    const { engine, warns } = engineAndWarns();
    const r = await engine.compact({ sessionId: "u15", sessionFile: file, tokenBudget: WINDOW });
    const details = r.result!.details as any;

    expect(r.compacted).toBe(false);
    expect(r.reason).toContain("estimated foreground request budget still exceeds");
    expect(details.converged).toBe(false);
    expect(details.convergence).toBeUndefined();
    // The refusal is real volume, not a fixed artifact: transcript still over
    // target AND no digest-capped warning was logged.
    expect(details.tokensAfter).toBeGreaterThan(details.targetTokens);
    expect(warns.some((w) => w.includes("digest-capped"))).toBe(false);
  });

  it("UT-15c (B-2): many fold-FILE pointers are excluded from digestFloor (M-3 mutation-sensitive)", async () => {
    // A prior round spilled originals to `.claw-ctx/folds/`: the transcript keeps
    // short pointers, not the originals. One pointer is only ~18 tokens — well
    // below the 10,535 target — but the classification must hold **in aggregate**:
    // with enough pointers, counting them as fixed would alone cross the target
    // and wrongly turn the verdict into `digest-capped`.
    //
    // Measured with the deterministic fallback counter: 18–19 tokens/pointer.
    //   300 pointers ≈ 5,600  < 10,535  → mutation would stay green (tautology)
    //   600 pointers ≈ 11,200 > 10,535  → deleting the `fold-file` exclusion
    //                                      flips the verdict, reddening this test
    // The five oversized messages keep the transcript over target and make the
    // refusal real (they fold to file pointers; the transcript stays over budget).
    const POINTERS = 600;
    const pointer = (i: number) => `[fold original: .claw-ctx/folds/u15c/orig-${i}.txt (184320 tokens)]`;
    const file = writeSession([
      ...Array.from({ length: POINTERS }, (_, i) => ({ id: `ff${i}`, content: pointer(i), derivedBy: "fold-file" as const })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `f${i}`, content: `${i} ${"k ".repeat(100_000)}` })),
    ]);
    const { engine, warns } = engineAndWarns();
    const r = await engine.compact({ sessionId: "u15c", sessionFile: file, tokenBudget: WINDOW });
    const details = r.result!.details as any;

    // Normal code: the pointers leave the fixed floor (0 < target) → the
    // unshrinkable gate refuses honestly. Under M-3 (`fold-file` removed from
    // the exclusion) the floor becomes ≥ target → digest-capped → compacted:true.
    expect(r.compacted).toBe(false);
    expect(r.reason).toContain("estimated foreground request budget still exceeds");
    expect(details.convergence).toBeUndefined();
    expect(warns.some((w) => w.includes("digest-capped"))).toBe(false);
  });

  it("UT-16 (B-2 direct): provenance alone removes the artifact from the digest floor", async () => {
    // Identical bytes, identical size; only `derivedBy` differs. This is the
    // narrowest possible statement of B-2: provenance alone decides whether the
    // derived entry is allowed to justify the exception.
    // The artifact is ~7.7k tokens as a non-fold summary (dense hex, ~1.65
    // tok/char). With the 45k-char summary (~12.4k) it forms a floor of ~20.1k
    // ≥ target — capped. Re-tagged as a fold original it leaves the floor, which
    // falls to that summary's ~12.4k: still over target, so the verdict stays
    // `digest-capped`, but the artifact no longer pays for it.
    const body = Array.from({ length: 28_000 }, (_, i) => "0123456789abcdef"[(i * 7 + 3) % 16]).join("");
    const fixed = [
      { id: "s0", content: "S".repeat(45_000), derivedBy: "compaction-summary" as const },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `g${i}`, content: `${i} ${"z".repeat(200_000)}` })),
    ];
    const asSummary = writeSession([{ id: "d0", content: body, derivedBy: "compaction-summary" }, ...fixed]);
    const asFold = path.join(dir, "fold-variant.jsonl");
    fs.copyFileSync(asSummary, asFold);
    // Rewrite only the provenance of the first derived entry.
    const lines = fs.readFileSync(asFold, "utf-8").split("\n").filter((l) => l.trim());
    const first = JSON.parse(lines[1]);
    first.derived.derivedBy = "fold";
    lines[1] = JSON.stringify(first);
    fs.writeFileSync(asFold, lines.join("\n") + "\n", "utf-8");

    const a = engineAndWarns();
    const sumRun = await a.engine.compact({ sessionId: "u16a", sessionFile: asSummary, tokenBudget: WINDOW });
    const b = engineAndWarns();
    const foldRun = await b.engine.compact({ sessionId: "u16b", sessionFile: asFold, tokenBudget: WINDOW });

    expect((sumRun.result!.details as any).convergence).toBe("digest-capped");
    expect(sumRun.compacted).toBe(true);
    const foldDetails = foldRun.result!.details as any;
    expect(foldDetails.convergence).toBe("digest-capped");
    // Provenance alone moved the floor from ~20.1k down to ~12.4k (the summary
    // it still has). The 7.7k artifact stopped justifying the exception; the
    // 12.4k summary still does, which is the honest reading.
    const sumFloor = Number(/(\d+) tokens/.exec(a.warns.find((w) => w.includes("fixed derived content alone"))!)?.[1]);
    const foldFloor = Number(/(\d+) tokens/.exec(b.warns.find((w) => w.includes("fixed derived content alone"))!)?.[1]);
    expect(sumFloor).toBeGreaterThanOrEqual(19_000);
    expect(foldFloor).toBeGreaterThanOrEqual(12_000);
    expect(foldFloor).toBeLessThanOrEqual(13_000);
    expect(foldFloor).toBeLessThan(sumFloor - 7_000);
  });
});
