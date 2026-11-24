// IT-1 (task book §4.4 / §7) — the ONLY evidence for M2: a turn whose first
// provider call pushes the request over budget must compact BEFORE the second
// model request. The host calls assemble() per request and afterTurn() between
// steps, so assert the event order: assemble → compact → assemble.
//
// This is a timing assertion by design. "Did not crash by the end" is explicitly
// forbidden as a substitute (task book §7 反模式警戒).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Large fixtures: force the deterministic fallback counter (js-tiktoken is too
// slow at this size). M1's absolute estimator does not use tiktoken.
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

const silent = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const FIVE_K = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod. ".repeat(400);

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "it1-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

it("IT-1: compacts after the first large request, before the second assemble", async () => {
  const messages = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: `Msg ${i}: ${FIVE_K}`,
  }));
  const file = path.join(dir, "session.jsonl");
  const lines = [
    JSON.stringify({ type: "session", version: "3", id: "s", timestamp: new Date().toISOString(), cwd: dir }),
    ...messages.map((m, i) =>
      JSON.stringify({
        type: "message",
        id: `m${i}`,
        parentId: i === 0 ? "s" : `m${i - 1}`,
        timestamp: new Date().toISOString(),
        message: m,
      }),
    ),
  ];
  fs.writeFileSync(file, lines.join("\n") + "\n", "utf-8");
  const beforeLines = lines.length;

  const engine = createClawContextEngine({ workspaceDir: dir, sessionResume: false } as any, silent as any);
  const events: string[] = [];
  const realAssemble = engine.assemble.bind(engine);
  const realCompact = engine.compact.bind(engine);
  vi.spyOn(engine, "assemble").mockImplementation(async (p: any) => {
    events.push("assemble");
    return realAssemble(p);
  });
  vi.spyOn(engine, "compact").mockImplementation(async (p: any) => {
    events.push("compact");
    return realCompact(p);
  });

  const base = { sessionId: "it1", sessionFile: file, tokenBudget: 61_250 };

  // Request #1 of the turn.
  await engine.assemble({ ...base, messages } as any);

  // Provider reports the first call consumed over the target; the host runs
  // afterTurn between the steps.
  await engine.afterTurn({
    ...base,
    messages,
    prePromptMessageCount: messages.length, // skip ingest
    runtimeContext: { currentTokenCount: 45_000 },
  } as any);

  // Request #2 of the same turn.
  await engine.assemble({ ...base, messages } as any);

  expect(events).toEqual(["assemble", "compact", "assemble"]);
  expect(events.indexOf("compact")).toBeLessThan(events.lastIndexOf("assemble"));

  const afterLines = fs
    .readFileSync(file, "utf-8")
    .split("\n")
    .filter((l) => l.trim()).length;
  expect(afterLines).toBeLessThan(beforeLines);
});
