// claw-ctx — OpenClaw 2026.11.5 requires every tool result to be an MCP
// content-block envelope (`result.content` array). Bare execute() returns are
// dropped by the host marshaller. Drive the real plugin registration.
import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import plugin from "../../../src/index";

interface Tool {
  name: string;
  execute(id: string, params: Record<string, unknown>): Promise<unknown>;
}

function registerFake(): Tool[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-marshal-"));
  const tools: Tool[] = [];
  const api = {
    registerTool: (tool: Tool) => tools.push(tool),
    on: () => {},
    registerService: () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    config: { workspaceDir: dir },
    pluginConfig: { workspaceDir: dir },
  };
  (plugin as any).register(api);
  return tools;
}

describe("claw-ctx tool marshalling", () => {
  it("registers the 3 contract tools", () => {
    expect(registerFake().map((t) => t.name).sort()).toEqual(["ctx_build", "ctx_compact", "ctx_inject"]);
  });

  it("every execute returns MCP content blocks (host marshalling contract)", async () => {
    const tools = registerFake();
    const calls: Array<[string, Record<string, unknown>]> = [
      ["ctx_compact", { sessionId: "shape", force: false }],
      ["ctx_build", { sessionId: "shape" }],
      ["ctx_inject", { targetSessionId: "shape", content: "shape check", position: "append" }],
    ];
    for (const [name, params] of calls) {
      const envelope = (await tools.find((t) => t.name === name)!.execute("shape", params)) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      expect(Array.isArray(envelope.content), `${name}.content`).toBe(true);
      expect(envelope.content).toHaveLength(1);
      expect(envelope.content![0].type).toBe("text");
      expect(() => JSON.parse(envelope.content![0].text!)).not.toThrow();
    }
  });
});
