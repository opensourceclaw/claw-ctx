// M1 (task book §3): request-level budget alignment.
// These pin the host-aligned estimator to the constants the host actually uses
// (openclaw@2026.11.5 dist/context-token-pressure). Changing a constant here
// without re-diffing the host is exactly the drift this suite is meant to catch.
import { describe, it, expect } from "vitest";
import {
  ESTIMATED_CHARS_PER_TOKEN,
  IMAGE_BLOCK_TOKENS,
  JSON_PAYLOAD_CHARS_PER_TOKEN,
  MAX_COMPACTION_RESERVE_RATIO,
  MESSAGE_BOUNDARY_OVERHEAD_TOKENS,
  SAFETY_MARGIN,
  TOOL_RESULT_CHARS_PER_TOKEN,
  computeTargetTokens,
  estimateMessagePressure,
  estimateRequestPressure,
  estimateStringChars,
  estimateStringTokenPressure,
  estimateToolSchemaTokens,
  estimateToolNameTokens,
  resolveReserveTokens,
} from "../../src/request-budget.js";

const schema = (i: number) => ({
  name: `tool_${i}`,
  description: `Tool number ${i} — performs an operation on the workspace and returns a result.`,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Absolute path" },
      limit: { type: "number", description: "Max entries" },
      recursive: { type: "boolean" },
    },
    required: ["path"],
  },
});

describe("request-budget — host constants", () => {
  it("mirrors the host constant set", () => {
    expect(SAFETY_MARGIN).toBe(1.2);
    expect(ESTIMATED_CHARS_PER_TOKEN).toBe(4);
    expect(TOOL_RESULT_CHARS_PER_TOKEN).toBe(2);
    expect(JSON_PAYLOAD_CHARS_PER_TOKEN).toBe(3);
    expect(MESSAGE_BOUNDARY_OVERHEAD_TOKENS).toBe(12);
    expect(IMAGE_BLOCK_TOKENS).toBe(2000);
    expect(MAX_COMPACTION_RESERVE_RATIO).toBe(0.25);
  });

  it("counts CJK characters with the host weighting (4x for common ideographs)", () => {
    expect(estimateStringChars("abc")).toBe(3);
    expect(estimateStringChars("中文")).toBe(8); // 2 × weight 4
    expect(estimateStringTokenPressure("中文")).toBe(2); // 8 / 4
  });

  it("uses the 2 chars/token floor for tool results", () => {
    const text = "x".repeat(400);
    expect(estimateStringTokenPressure(text, 4, "general")).toBe(100);
    expect(estimateStringTokenPressure(text, 4, "tool-result")).toBe(200);
  });
});

describe("request-budget — message pressure", () => {
  it("charges a boundary overhead per message", () => {
    expect(estimateMessagePressure({ role: "user", content: "" })).toBe(MESSAGE_BOUNDARY_OVERHEAD_TOKENS);
  });

  it("skips excludeFromContext messages", () => {
    expect(estimateMessagePressure({ role: "user", content: "x".repeat(4000), excludeFromContext: true })).toBe(0);
  });

  it("charges image blocks at the host image constant", () => {
    const withImage = estimateMessagePressure({ role: "user", content: [{ type: "image" }] });
    expect(withImage).toBe(MESSAGE_BOUNDARY_OVERHEAD_TOKENS + IMAGE_BLOCK_TOKENS);
  });

  it("counts assistant tool calls (name + arguments)", () => {
    const plain = estimateMessagePressure({ role: "assistant", content: "ok" });
    const withCall = estimateMessagePressure({
      role: "assistant",
      content: [{ type: "toolCall", name: "read", arguments: { path: "/tmp/x".repeat(50) } }],
    });
    expect(withCall).toBeGreaterThan(plain + 6);
  });

  it("counts tool results with the toolName identifier", () => {
    const result = estimateMessagePressure({ role: "toolResult", toolName: "exec", content: "y".repeat(1000) });
    expect(result).toBeGreaterThanOrEqual(MESSAGE_BOUNDARY_OVERHEAD_TOKENS + 500);
  });
});

describe("request-budget — request pressure", () => {
  it("UT-1: 120 tool schemas + 8k system prompt ⇒ overhead ≥ 5000", () => {
    const tools = Array.from({ length: 120 }, (_, i) => schema(i));
    const systemPrompt = "You are an agent. 上下文约束 长提示 段落 ".padEnd(8000, "x");
    expect(systemPrompt.length).toBe(8000);

    const pressure = estimateRequestPressure({
      messages: [{ role: "user", content: "hello" }],
      systemPrompt,
      toolSchemas: tools,
    });

    expect(pressure.overheadTokens).toBeGreaterThanOrEqual(5000);
    expect(pressure.overheadSource).toBe("schemas");
    // The tool catalog alone is tens of thousands of tokens at this size.
    expect(pressure.overheadParts.toolCatalog).toBeGreaterThanOrEqual(5000);
    expect(pressure.estimatedPromptTokens).toBeGreaterThan(pressure.messageTokens);
    expect(estimateToolSchemaTokens(tools)).toBe(pressure.overheadParts.toolCatalog);
  });

  it("names-only tool overhead is non-zero and flagged", () => {
    const names = Array.from({ length: 120 }, (_, i) => `tool_${i}`);
    const pressure = estimateRequestPressure({ messages: [], toolNames: names });
    expect(pressure.overheadSource).toBe("names-only");
    expect(pressure.overheadParts.toolCatalog).toBeGreaterThan(0);
    expect(pressure.overheadParts.toolCatalog).toBe(estimateToolNameTokens(names));
  });

  it("reports overheadSource=none when no tool info is available", () => {
    const pressure = estimateRequestPressure({ messages: [] });
    expect(pressure.overheadSource).toBe("none");
    expect(pressure.overheadTokens).toBe(0);
  });

  it("includes runtime context structurally", () => {
    const pressure = estimateRequestPressure({
      messages: [],
      runtimeContext: { currentTokenCount: 1234, model: "zai/glm-5.3-flash", tools: ["a", "b"] },
    });
    expect(pressure.overheadParts.runtimeContext).toBeGreaterThan(MESSAGE_BOUNDARY_OVERHEAD_TOKENS);
  });

  it("applies SAFETY_MARGIN and the calibration factor", () => {
    const input = { messages: [{ role: "user", content: "x".repeat(4000) }] };
    const base = estimateRequestPressure(input);
    const raw = base.messageTokens + base.overheadTokens;
    expect(base.estimatedPromptTokens).toBe(Math.ceil(raw * SAFETY_MARGIN));
    expect(base.calibration).toBe(1);

    const calibrated = estimateRequestPressure(input, 1.3);
    expect(calibrated.estimatedPromptTokens).toBe(Math.ceil(raw * SAFETY_MARGIN * 1.3));
    expect(calibrated.calibration).toBe(1.3);
  });

  it("ignores an invalid calibration value", () => {
    for (const bad of [0, -1, Number.NaN]) {
      expect(estimateRequestPressure({ messages: [] }, bad).calibration).toBe(1);
    }
  });
});

describe("request-budget — reserve and target", () => {
  it("target is below window × 0.75 at the host reserve ratio (UT-3 core)", () => {
    const window = 200_000;
    const reserve = resolveReserveTokens(window, null, { reserveRatio: 0.7 });
    expect(reserve).toBe(60_000); // 200k × (1 − 0.7)

    const target = computeTargetTokens({ contextWindow: window, reserveTokens: reserve, overheadTokens: 20_000, targetRatio: 0.7 });
    expect(target).toBeLessThan(window * 0.75);
    expect(target).toBe(Math.floor((200_000 - 60_000 - 20_000) * 0.7));
  });

  it("prefers host runtimeSettings.limits over config ratio", () => {
    const reserve = resolveReserveTokens(200_000, { limits: { promptTokenBudget: 160_000 } }, { reserveRatio: 0.7 });
    expect(reserve).toBe(40_000); // 200k − 160k
  });

  it("reserve is never smaller than the known overhead", () => {
    const reserve = resolveReserveTokens(100_000, { limits: { promptTokenBudget: 99_000 } }, { overheadTokens: 30_000 });
    expect(reserve).toBeGreaterThanOrEqual(30_000);
  });

  it("falls back to the host default ratio when no limits and no config", () => {
    expect(resolveReserveTokens(200_000)).toBe(50_000); // 200k × 0.25
  });

  it("computeTargetTokens returns ≤ 0 when the window cannot host overhead", () => {
    expect(computeTargetTokens({ contextWindow: 1000, reserveTokens: 900, overheadTokens: 500, targetRatio: 0.7 })).toBeLessThanOrEqual(0);
  });
});
