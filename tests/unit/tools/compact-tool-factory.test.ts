import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import plugin from "../../../src/index.js";
import { ContextCapability } from "../../../src/capability/context-capability.js";

const mockLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

function setup(pluginConfig: Record<string, unknown>, opts?: { capabilityResult?: any }) {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("claw-ctx.shared-engine-state.v1")];
  const registered: Record<string, any> = {};
  const api: any = {
    pluginConfig,
    logger: mockLogger(),
    registerContextEngine: vi.fn(),
    on: vi.fn(),
    registerTool: (tool: any) => {
      if (typeof tool === "function") registered.ctx_compact = tool;
      else registered[tool.name] = tool;
    },
  };
  let compactSpy: any;
  if (opts?.capabilityResult) {
    compactSpy = vi.spyOn(ContextCapability.prototype, "compact").mockResolvedValue(opts.capabilityResult);
  }
  (plugin as any).register(api);
  return { api, registered, compactSpy };
}

describe("ctx_compact registration — v6.25.0 WI-1", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("gate off: registers the exact 6.24.1 object form (required sessionId, 4 fields, old description)", () => {
    const { registered } = setup({});
    const tool = registered.ctx_compact;
    expect(typeof tool).toBe("object");
    expect(tool.description).toBe("Manually trigger context compaction for a session");
    expect(tool.parameters.required).toEqual(["sessionId"]);
    expect(Object.keys(tool.parameters.properties)).toEqual(["sessionId", "strategy", "threshold", "force"]);
  });

  it("gate on: registers a factory (function); tool has optional sessionId, reason enum, note maxLength 200", () => {
    const { registered, api } = setup({ contextTool: { enabled: true } });
    const factory = registered.ctx_compact;
    expect(typeof factory).toBe("function");
    const tool = factory({ sessionId: "host-session" });
    expect(tool.name).toBe("ctx_compact");
    expect(tool.description).toContain("Compact this conversation");
    const props = tool.parameters.properties;
    expect(props.sessionId).toBeDefined();
    expect(tool.parameters.required ?? []).not.toContain("sessionId");
    expect(Object.keys(props)).toEqual(expect.arrayContaining(["sessionId", "strategy", "threshold", "force", "reason", "note"]));
    expect((props.reason.any ?? props.reason.anyOf).map((s: any) => s.const)).toEqual([
      "subtask_complete", "strategy_switch", "error_recovery", "context_pressure", "manual",
    ]);
    expect(props.note.maxLength).toBe(200);
    // CR-2 / AR-3: wording states the brief dependency of note.
    expect(props.note.description).toContain("compactionBrief.enabled");
    expect(api.logger.warn).not.toHaveBeenCalled();
  });

  it("gate on: resolves host session, passes reason/note, returns receipt fields", async () => {
    const compactSpy = vi.spyOn(ContextCapability.prototype, "compact").mockResolvedValue({
      ok: true,
      compacted: true,
      originalTokens: 12000,
      compressedTokens: 3000,
      removedMessages: 20,
      duration: 5,
      summaryPreview: "[Compaction Brief v1 — 20 earlier messages summarized]",
    });
    const { registered } = setup({ contextTool: { enabled: true } });
    const tool = registered.ctx_compact({
      sessionId: "host-session",
      memoryAudience: { kind: "conversation", agentId: "a", sessionKey: "k", sessionId: "host-session" },
    });
    const res = await tool.execute("call-1", { reason: "subtask_complete", note: "  done with A  " });
    expect(compactSpy).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "host-session",
      reason: "subtask_complete",
      note: "done with A",
    }));
    const payload = JSON.parse(res.content[0].text);
    expect(payload).toMatchObject({
      ok: true,
      compacted: true,
      tokensBefore: 12000,
      tokensAfter: 3000,
      reason: "subtask_complete",
      summaryPreview: "[Compaction Brief v1 — 20 earlier messages summarized]",
      originalTokens: 12000,
      compressedTokens: 3000,
    });
  });

  it("gate on: conflicting host ids are refused with a reason string (capability not called)", async () => {
    const compactSpy = vi.spyOn(ContextCapability.prototype, "compact");
    const { registered, api } = setup({ contextTool: { enabled: true } });
    const tool = registered.ctx_compact({
      sessionId: "s-1",
      memoryAudience: { kind: "conversation", agentId: "a", sessionKey: "k", sessionId: "s-2" },
    });
    const res = await tool.execute("call-2", {});
    const payload = JSON.parse(res.content[0].text);
    expect(payload).toMatchObject({ ok: false, compacted: false, errorCode: "host_conflict" });
    expect(typeof payload.error).toBe("string");
    expect(compactSpy).not.toHaveBeenCalled();
    expect(api.logger.warn).toHaveBeenCalledWith(expect.stringContaining("ctx_compact refused"));
  });

  it("gate on: no session id anywhere → refused missing; param fallback accepted when no host id", async () => {
    const compactSpy = vi.spyOn(ContextCapability.prototype, "compact").mockResolvedValue({ ok: true, compacted: false, reason: "below threshold" });
    const { registered } = setup({ contextTool: { enabled: true } });
    const tool = registered.ctx_compact({});
    const r1 = JSON.parse((await tool.execute("c", {})).content[0].text);
    expect(r1.errorCode).toBe("missing");
    const r2 = JSON.parse((await tool.execute("c", { sessionId: "param-session" })).content[0].text);
    expect(compactSpy).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "param-session", reason: "manual" }));
    expect(r2.ok).toBe(true);
    expect(r2.reason).toBe("manual");
    expect(r2.skipReason).toBe("below threshold");
  });
});
