// Task book §3/§5 — M1 request pressure in assemble + M3 convergence/fold.
// These exercise the real engine (session JSONL in, compacted JSONL out).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// These fixtures deliberately use 30k–800k-char messages. js-tiktoken's pure-JS
// BPE is far too slow at that size; force the deterministic fallback counter.
// M1's absolute estimator (request-budget.ts) is host-caliber and does not use
// tiktoken, so the M1 assertions are unaffected; M3 only needs *relative* sizes.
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
import { isDerivedTranscriptEntry } from "../../src/derived-meta.js";

const silent = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

// ~4.7k tiktoken tokens per message (30k English chars).
const FIVE_K = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod. ".repeat(400);
// ~200k tiktoken tokens of one-line output.
const TWO_HUNDRED_K = "x".repeat(800_000);

function sessionFile(dir: string, entries: Array<{ id: string; role?: string; content: string }>): string {
  const file = path.join(dir, "session.jsonl");
  const lines = [
    JSON.stringify({ type: "session", version: "3", id: "s", timestamp: new Date().toISOString(), cwd: dir }),
    ...entries.map((e, i) =>
      JSON.stringify({
        type: "message",
        id: e.id,
        parentId: i === 0 ? "s" : entries[i - 1].id,
        timestamp: new Date().toISOString(),
        message: { role: e.role ?? (i % 2 === 0 ? "user" : "assistant"), content: e.content },
      }),
    ),
  ];
  fs.writeFileSync(file, lines.join("\n") + "\n", "utf-8");
  return file;
}

function engineFor(dir: string, config: Record<string, unknown> = {}) {
  return createClawContextEngine({ workspaceDir: dir, sessionResume: false, ...config } as any, silent as any);
}

function sessionEntries(file: string): any[] {
  return fs
    .readFileSync(file, "utf-8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "m1m3-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// Window for target ≈ 30k: 0.49 × window (reserve 0.3, targetRatio 0.7).
const WINDOW_30K = 61_250;
// Window for target ≈ 10k.
const WINDOW_10K = 20_410;

describe("M3.1 / M3.2 / M3.3 (UT-4/5/6/7/8/11/12)", () => {
  it("UT-4: 20 × ~5k messages + 30k target → converges and shrinks", async () => {
    const entries = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, content: `Msg ${i}: ${FIVE_K}` }));
    const file = sessionFile(dir, entries);
    const r = await engineFor(dir).compact({ sessionId: "u4", sessionFile: file, tokenBudget: WINDOW_30K });
    const details = r.result!.details as any;
    expect(r.compacted, r.reason).toBe(true);
    expect(details.targetTokens).toBeGreaterThanOrEqual(29_900);
    expect(details.tokensAfter).toBeLessThanOrEqual(details.targetTokens);
  });

  it("UT-5/UT-6: one 200k message folds to the budget with a re-fetch pointer and a derived original", async () => {
    const file = sessionFile(dir, [{ id: "huge", content: TWO_HUNDRED_K }]);
    const r = await engineFor(dir).compact({ sessionId: "u5", sessionFile: file, tokenBudget: WINDOW_30K });
    const details = r.result!.details as any;
    expect(r.compacted, r.reason).toBe(true);
    expect(details.foldedCount).toBe(1);
    expect(details.tokensAfter).toBeLessThanOrEqual(details.targetTokens);

    const entries = sessionEntries(file);
    const kept = entries.find((e) => typeof e.message?.content === "string" && e.message.content.includes("re-fetch from source"));
    expect(kept).toBeDefined();
    const derived = entries.find((e) => e.derived?.derivedBy === "fold-file");
    expect(derived).toBeDefined();
    expect(derived.message.content.startsWith("[fold original:")).toBe(true);
    expect(isDerivedTranscriptEntry(derived)).toBe(true);

    // The original really is on disk (not discarded — ADR D-1).
    const pointer = derived.message.content.replace(/^\[fold original:\s*/, "").replace(/\s*\(\d+ tokens\)\]$/, "");
    expect(fs.existsSync(path.resolve(dir, pointer))).toBe(true);
  });

  it("UT-7/UT-11: unshrinkable request → compacted=false with the host-matching reason", async () => {
    const entries = Array.from({ length: 5 }, (_, i) => ({ id: `big${i}`, content: `Big ${i}: ${"y".repeat(200_000)}` }));
    const file = sessionFile(dir, entries);
    const r = await engineFor(dir).compact({ sessionId: "u7", sessionFile: file, tokenBudget: WINDOW_10K });
    const details = r.result!.details as any;
    expect(r.compacted).toBe(false);
    expect(r.reason).toContain("estimated foreground request budget still exceeds");
    expect(r.reason).toMatch(/\(\d+ > \d+ message budget/);
    expect(details.converged).toBe(false);
    expect(details.tokensAfter).toBeGreaterThan(details.targetTokens);
  });

  it("UT-8: short messages are not folded (reverse protection)", async () => {
    const entries = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, content: `short ${i} ${"z".repeat(12_000)}` }));
    const file = sessionFile(dir, entries);
    const r = await engineFor(dir).compact({ sessionId: "u8", sessionFile: file, tokenBudget: 40_820 });
    const details = r.result!.details as any;
    expect(r.compacted, r.reason).toBe(true);
    expect(details.foldedCount).toBe(0);
  });

  it("UT-12: fold never changes removedMsgs; the summary source excludes the folded id", async () => {
    const entries = [
      ...Array.from({ length: 20 }, (_, i) => ({ id: `old${i}`, content: `old message ${i} ${"a".repeat(400)}` })),
      { id: "huge-kept", content: TWO_HUNDRED_K },
    ];
    const file = sessionFile(dir, entries);
    const r = await engineFor(dir).compact({ sessionId: "u12", sessionFile: file, tokenBudget: WINDOW_30K });
    const details = r.result!.details as any;
    expect(r.compacted, r.reason).toBe(true);
    expect(details.foldedCount).toBe(1);
    const summary = sessionEntries(file).find((e) => e.derived?.derivedBy === "compaction-summary");
    expect(summary).toBeDefined();
    expect(summary.derived.sourceEntryIds).not.toContain("huge-kept");
    // The summary covers exactly the removed set; fold never adds/removes ids.
    expect(summary.derived.sourceEntryIds).toHaveLength(details.removedCount);
    expect(details.removedCount + details.keptCount).toBe(21);

    // Without folding, the same 200k kept message cannot converge — proving the
    // folded original is charged to newTokens and is what makes this pass.
    const nofoldDir = path.join(dir, "nofold");
    fs.mkdirSync(nofoldDir, { recursive: true });
    const file3 = sessionFile(nofoldDir, entries);
    const noFold = await engineFor(nofoldDir, { foldEnabled: false }).compact({
      sessionId: "u12b",
      sessionFile: file3,
      tokenBudget: WINDOW_30K,
    });
    expect(noFold.compacted).toBe(false);
    expect(noFold.reason).toContain("estimated foreground request budget still exceeds");
  });

  it("UT-2: assemble's estimatedTokens includes the injected system prompt", async () => {
    const managerFor = (memory: string) =>
      ({
        search: async () => [{ content: memory, metadata: { retention: JSON.stringify({ score: 0.95 }) } }],
        store: () => {},
        injectConstitution: () => {},
      }) as any;

    const small = createClawContextEngine(
      { workspaceDir: dir, sessionResume: false } as any,
      silent as any,
      managerFor("short memory"),
    );
    const large = createClawContextEngine(
      { workspaceDir: dir, sessionResume: false } as any,
      silent as any,
      managerFor("injected context block ".repeat(5000)),
    );
    const req = { sessionId: "ut2", messages: [{ role: "user", content: "hello" }], prompt: "hello", tokenBudget: 200000 };
    const a = await small.assemble(req as any);
    const b = await large.assemble(req as any);
    expect(b.estimatedTokens).toBeGreaterThan(a.estimatedTokens + 5000);
    expect(b.requestOverheadTokens).toBeGreaterThan(a.requestOverheadTokens ?? 0);
  });
});
