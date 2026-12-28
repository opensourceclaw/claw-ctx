import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { StageProgressTrigger } from "../../src/stage-progress-trigger.js";
import { ProactiveCompactionController } from "../../src/proactive-compaction-controller.js";
import { createClawContextEngine } from "../../src/engine.js";
import { estimateRequestPressure } from "../../src/request-budget.js";

const mockLogger = (): any => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });

describe("StageProgressTrigger milestone — v6.25.0 WI-4", () => {
  it("milestone disabled ⇒ noteMilestone is a no-op", () => {
    const t = new StageProgressTrigger();
    t.noteMilestone("s", "subtask_complete");
    expect(t.peekMilestone("s")).toBeUndefined();
    expect(t.adjustThreshold("s", 1000, 100000)).toBe(1000);
  });

  it("milestone discount applies only on that turn (consumed by adjustThreshold)", () => {
    const t = new StageProgressTrigger({ enabled: false }, { milestoneEnabled: true });
    t.noteMilestone("s", "subtask_complete");
    expect(t.peekMilestone("s")).toBe("subtask_complete");
    expect(t.adjustThreshold("s", 1000, 100000)).toBe(900);
    expect(t.peekMilestone("s")).toBeUndefined();
    expect(t.adjustThreshold("s", 1000, 100000)).toBe(1000);
  });

  it("milestone below minTokens floor does not discount and is consumed", () => {
    const t = new StageProgressTrigger({ enabled: false }, { milestoneEnabled: true });
    t.noteMilestone("s", "error_recovery");
    expect(t.adjustThreshold("s", 1000, 100)).toBe(1000);
    expect(t.adjustThreshold("s", 1000, 100000)).toBe(1000);
  });

  it("stage boundary + milestone both pending ⇒ one discount, both cleared", () => {
    const t = new StageProgressTrigger({ enabled: true, boundaryBonus: 0.1, minTokens: 50000 }, { milestoneEnabled: true });
    t.noteStage("s", "A");
    t.noteStage("s", "B");
    t.noteMilestone("s", "strategy_switch");
    expect(t.adjustThreshold("s", 1000, 100000)).toBe(900);
    expect(t.adjustThreshold("s", 1000, 100000)).toBe(1000);
    expect(t.peekMilestone("s")).toBeUndefined();
  });

  it("resetSession clears pending milestone", () => {
    const t = new StageProgressTrigger({ enabled: false }, { milestoneEnabled: true });
    t.noteMilestone("s", "subtask_complete");
    t.resetSession("s");
    expect(t.peekMilestone("s")).toBeUndefined();
  });

  it("CR-7: expireMilestone clears pending milestone without a threshold evaluation", () => {
    const t = new StageProgressTrigger({ enabled: false }, { milestoneEnabled: true });
    t.noteMilestone("s", "error_recovery");
    expect(t.peekMilestone("s")).toBe("error_recovery");
    t.expireMilestone("s");
    expect(t.peekMilestone("s")).toBeUndefined();
    expect(t.adjustThreshold("s", 1000, 100000)).toBe(1000);
  });
});

describe("ProactiveCompactionController.getAvailability — V-7 pure read", () => {
  it("is a pure read (does not create session state)", () => {
    const c = new ProactiveCompactionController();
    expect(c.getAvailability("never-seen")).toEqual({ allowed: true });
    expect((c as any).sessionStates.size).toBe(0);
  });

  it("CR-11: absent session state still honors maxCompactionsPerSession === 0", () => {
    const c = new ProactiveCompactionController(undefined, { maxCompactionsPerSession: 0 });
    expect(c.getAvailability("never-seen")).toEqual({ allowed: false, reason: "cap_exhausted" });
    expect((c as any).sessionStates.size).toBe(0);
  });

  it("reports cooldown_active and cap_exhausted with cap precedence", () => {
    const c = new ProactiveCompactionController();
    c.recordCompaction("s", 1000, 500);
    expect(c.getAvailability("s")).toEqual({ allowed: false, reason: "cooldown_active" });
    for (let i = 0; i < 4; i++) c.recordCompaction("s", 1000, 500);
    expect(c.getAvailability("s")).toEqual({ allowed: false, reason: "cap_exhausted" });
    expect((c as any).sessionStates.size).toBe(1);
  });
});

describe("engine context cue — v6.25.0 WI-4 / C-1 / V-7", () => {
  let tmpDir: string;
  beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-cue-")); });
  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  const bigText = (chars: number) => "a".repeat(chars);

  it("gate off ⇒ no cue even when a milestone note is attempted", async () => {
    const engine = createClawContextEngine({ workspaceDir: tmpDir }, mockLogger());
    engine.noteMilestone("s", "subtask_complete");
    const r = await engine.assemble({
      sessionId: "s",
      messages: [{ role: "user", content: bigText(212000) }, { role: "user", content: "go" }],
      tokenBudget: 128000,
    });
    expect(r.systemPromptAddition ?? "").not.toContain("[context]");
  });

  it("below floor (tokens < 50000) ⇒ cue suppressed", async () => {
    const engine = createClawContextEngine(
      { workspaceDir: tmpDir, contextTool: { enabled: true, cue: true } },
      mockLogger(),
    );
    engine.noteMilestone("s", "subtask_complete");
    const r = await engine.assemble({
      sessionId: "s",
      messages: [{ role: "user", content: "small prompt" }],
      tokenBudget: 128000,
    });
    expect(r.systemPromptAddition ?? "").not.toContain("[context]");
  });

  it("budget-exceeded ⇒ cue suppressed (realistic 128000 budget)", async () => {
    const engine = createClawContextEngine(
      { workspaceDir: tmpDir, contextTool: { enabled: true, cue: true } },
      mockLogger(),
    );
    engine.noteMilestone("s", "subtask_complete");
    const r = await engine.assemble({
      sessionId: "s",
      messages: [{ role: "user", content: bigText(466000) }, { role: "user", content: "go" }],
      tokenBudget: 128000,
    });
    expect(r.systemPromptAddition ?? "").not.toContain("[context]");
  });

  it("C-1: cue <N> uses the same caliber as returned estimatedTokens; counted once", async () => {
    const engine = createClawContextEngine(
      { workspaceDir: tmpDir, contextTool: { enabled: true, cue: true } },
      mockLogger(),
    );
    const messages = [{ role: "user", content: bigText(212000) }, { role: "user", content: "go" }];
    engine.noteMilestone("s", "subtask_complete");
    const r = await engine.assemble({ sessionId: "s", messages, tokenBudget: 128000 });
    const sys = r.systemPromptAddition ?? "";
    const m = sys.match(/\[context\] (\d+) tokens used; ctx_compact is available \(reason: subtask_complete\)/);
    expect(m).toBeTruthy();
    const n = Number(m![1]);
    const cueLine = m![0];
    const sysWithoutCue = sys === cueLine ? "" : sys.replace(`\n\n${cueLine}`, "");
    expect(sys).toContain(cueLine);

    const baseOpts = { messages, prompt: "go" as string };
    const pressureWithout = estimateRequestPressure({ ...baseOpts, systemPrompt: sysWithoutCue || undefined }, 1);
    const pressureWith = estimateRequestPressure({ ...baseOpts, systemPrompt: sys }, 1);
    const cueTokensInCaliber = pressureWith.estimatedPromptTokens - pressureWithout.estimatedPromptTokens;
    expect(n).toBe(pressureWithout.estimatedPromptTokens);
    // Returned estimatedTokens = pre-cue N + the cue's own tokens (counted once).
    expect(r.estimatedTokens).toBe(n + cueTokensInCaliber);
  });

  it("hot path emits reason context_pressure when no milestone is pending", async () => {
    const engine = createClawContextEngine(
      { workspaceDir: tmpDir, contextTool: { enabled: true, cue: true } },
      mockLogger(),
    );
    const r = await engine.assemble({
      sessionId: "s-hot",
      messages: [{ role: "user", content: bigText(212000) }, { role: "user", content: "go" }],
      tokenBudget: 128000,
    });
    expect(r.systemPromptAddition ?? "").toMatch(/\[context\] \d+ tokens used; ctx_compact is available \(reason: context_pressure\)/);
  });

  it("V-7: cooldown active suppresses the cue; pending milestone is not consumed", async () => {
    const engine = createClawContextEngine(
      { workspaceDir: tmpDir, contextTool: { enabled: true, cue: true } },
      mockLogger(),
    );
    (engine as any)._proactiveCompaction.recordCompaction("s", 1000, 500, 1000, 1000);
    engine.noteMilestone("s", "subtask_complete");
    const r = await engine.assemble({
      sessionId: "s",
      messages: [{ role: "user", content: bigText(212000) }, { role: "user", content: "go" }],
      tokenBudget: 128000,
    });
    expect(r.systemPromptAddition ?? "").not.toContain("[context]");
    expect((engine as any)._stageTrigger.peekMilestone("s")).toBe("subtask_complete");
  });

  it("V-7: cap exhausted suppresses the cue", async () => {
    const engine = createClawContextEngine(
      { workspaceDir: tmpDir, contextTool: { enabled: true, cue: true } },
      mockLogger(),
    );
    for (let i = 0; i < 5; i++) (engine as any)._proactiveCompaction.recordCompaction("s", 1000, 500, 1000, 1000);
    engine.noteMilestone("s", "subtask_complete");
    const r = await engine.assemble({
      sessionId: "s",
      messages: [{ role: "user", content: bigText(212000) }, { role: "user", content: "go" }],
      tokenBudget: 128000,
    });
    expect(r.systemPromptAddition ?? "").not.toContain("[context]");
  });

  it("CR-7: afterTurn expires a pending milestone even when the threshold evaluation is skipped", async () => {
    const engine = createClawContextEngine(
      { workspaceDir: tmpDir, contextTool: { enabled: true } },
      mockLogger(),
    );
    engine.noteMilestone("s-expire", "subtask_complete");
    expect((engine as any)._stageTrigger.peekMilestone("s-expire")).toBe("subtask_complete");
    // No tokenBudget/sessionFile/messages → the afterTurn trigger block is skipped.
    await engine.afterTurn({ sessionId: "s-expire", sessionFile: "", messages: [], prePromptMessageCount: 0 });
    expect((engine as any)._stageTrigger.peekMilestone("s-expire")).toBeUndefined();
  });

  it("recordCompaction is not double-counted on the tool path (p.reason supplied)", async () => {
    const ws = fs.mkdtempSync(path.join(tmpDir, "count-"));
    const filler = "Lorem ipsum dolor sit amet ".repeat(40);
    const lines = [JSON.stringify({ type: "session", version: "3", id: "cs", timestamp: new Date().toISOString(), cwd: "/tmp" })];
    for (let i = 0; i < 26; i++) {
      lines.push(JSON.stringify({ type: "message", id: `m-${i}`, parentId: "cs", timestamp: new Date().toISOString(), message: { role: "user", content: `Msg ${i}: ${filler}` } }));
    }
    const file = path.join(ws, "session.jsonl");
    fs.writeFileSync(file, lines.join("\n") + "\n", "utf-8");
    const engine = createClawContextEngine({ workspaceDir: ws, contextTool: { enabled: true } }, mockLogger());
    const spy = vi.spyOn((engine as any)._proactiveCompaction, "recordCompaction");
    const r = await engine.compact({ sessionId: "s-count", sessionFile: file, tokenBudget: 4000, force: true, reason: "subtask_complete" });
    expect(r.compacted).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
