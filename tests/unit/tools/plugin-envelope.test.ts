import { describe, it, expect } from "vitest";
import plugin from "../../../src/index.js";

/**
 * Regression guard for the 2026-11-29 incident: OpenClaw 2026.11.5 validates
 * every plugin tool result as MCP content blocks (`result.content` must be an
 * array). A bare object return is dropped by the host marshaller and the
 * session sees `content: undefined`.
 */

interface RegisteredTool {
  name: string;
  execute(callId: string, params: Record<string, unknown>): Promise<unknown>;
}

function collectApi(): { api: Record<string, unknown>; tools: Map<string, RegisteredTool> } {
  const tools = new Map<string, RegisteredTool>();
  const api: Record<string, unknown> = {
    pluginConfig: {},
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    },
    registerContextEngine: () => {},
    on: () => {},
    registerTool: (tool: RegisteredTool) => {
      tools.set(tool.name, tool);
    },
  };
  return { api, tools };
}

function payloadOf(result: unknown): any {
  const envelope = result as { content?: Array<{ type?: string; text?: string }> };
  expect(Array.isArray(envelope.content), "result.content must be an array").toBe(true);
  expect(envelope.content![0]?.type).toBe("text");
  expect(typeof envelope.content![0]?.text).toBe("string");
  return JSON.parse(envelope.content![0]!.text!);
}

describe("claw-ctx tool result marshalling", () => {
  it("registers the 3 contract tools", () => {
    const { api, tools } = collectApi();
    (plugin as unknown as { register(api: unknown): void }).register(api);
    expect(tools.get("ctx_compact")).toBeTruthy();
    expect(tools.get("ctx_build")).toBeTruthy();
    expect(tools.get("ctx_inject")).toBeTruthy();
  });

  it("every execute returns MCP content blocks (host marshalling contract)", async () => {
    const { api, tools } = collectApi();
    (plugin as unknown as { register(api: unknown): void }).register(api);
    const calls: Array<[string, Record<string, unknown>]> = [
      ["ctx_compact", { sessionId: "s-envelope" }],
      ["ctx_build", { sessionId: "s-envelope" }],
      ["ctx_inject", { targetSessionId: "s-envelope", content: "contract check" }],
    ];
    for (const [name, params] of calls) {
      const tool = tools.get(name)!;
      const payload = payloadOf(await tool.execute("shape", params));
      expect(payload).toBeTypeOf("object");
    }
  });
});
