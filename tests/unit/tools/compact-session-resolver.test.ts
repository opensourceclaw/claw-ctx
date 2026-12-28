import { describe, it, expect } from "vitest";
import { resolveCompactSession } from "../../../openclaw_plugin/index.js";

const conversation = (sessionId: string) => ({
  kind: "conversation" as const,
  agentId: "a",
  sessionKey: "k",
  sessionId,
});
const ownerPrivate = { kind: "owner-private" as const, agentId: "a" };

describe("resolveCompactSession — v6.25.0 WI-1 / Vision V-1 matrix", () => {
  it("R1: conversation audience only → host", () => {
    expect(resolveCompactSession({ memoryAudience: conversation("s-a") }, {}))
      .toEqual({ ok: true, sessionId: "s-a", source: "host" });
  });

  it("R2: ctx.sessionId only → host", () => {
    expect(resolveCompactSession({ sessionId: "s-b" }, {}))
      .toEqual({ ok: true, sessionId: "s-b", source: "host" });
  });

  it("R3: both equal → host", () => {
    expect(resolveCompactSession({ memoryAudience: conversation("s-c"), sessionId: "s-c" }, {}))
      .toEqual({ ok: true, sessionId: "s-c", source: "host" });
  });

  it("R4: both disagree → refuse host_conflict", () => {
    const r = resolveCompactSession({ memoryAudience: conversation("s-d"), sessionId: "s-e" }, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("host_conflict");
  });

  it("R5: owner-private audience + ctx.sessionId → host", () => {
    expect(resolveCompactSession({ memoryAudience: ownerPrivate, sessionId: "s-f" }, {}))
      .toEqual({ ok: true, sessionId: "s-f", source: "host" });
  });

  it("R6: owner-private audience + no ctx id + param → param", () => {
    expect(resolveCompactSession({ memoryAudience: ownerPrivate }, { sessionId: "s-g" }))
      .toEqual({ ok: true, sessionId: "s-g", source: "param" });
  });

  it("R7: host + equal param → host", () => {
    expect(resolveCompactSession({ memoryAudience: conversation("s-h") }, { sessionId: "s-h" }))
      .toEqual({ ok: true, sessionId: "s-h", source: "host" });
  });

  it("R8: host + conflicting param → refuse param_conflict", () => {
    const r = resolveCompactSession({ memoryAudience: conversation("s-i") }, { sessionId: "s-j" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("param_conflict");
  });

  it("R9: no host + param → param (trusted back-compat, V-5)", () => {
    expect(resolveCompactSession({}, { sessionId: "s-k" }))
      .toEqual({ ok: true, sessionId: "s-k", source: "param" });
  });

  it("R10: neither → refuse missing", () => {
    const r = resolveCompactSession({}, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("missing");
  });

  it("R11: undefined ctx + param → param", () => {
    expect(resolveCompactSession(undefined, { sessionId: "s-l" }))
      .toEqual({ ok: true, sessionId: "s-l", source: "param" });
  });

  it("R12: whitespace ctx.sessionId is absent → param, no conflict", () => {
    expect(resolveCompactSession({ sessionId: "   " }, { sessionId: "s-m" }))
      .toEqual({ ok: true, sessionId: "s-m", source: "param" });
  });

  it("R13: whitespace audience sessionId is absent → ctx.sessionId wins", () => {
    expect(resolveCompactSession({ memoryAudience: conversation("  "), sessionId: "s-n" }, {}))
      .toEqual({ ok: true, sessionId: "s-n", source: "host" });
  });

  it("R14: trim before compare", () => {
    expect(resolveCompactSession({ memoryAudience: conversation("  s-o  "), sessionId: "s-o" }, { sessionId: "s-o " }))
      .toEqual({ ok: true, sessionId: "s-o", source: "host" });
  });

  it("R15: comparison is case-sensitive → host_conflict", () => {
    const r = resolveCompactSession({ memoryAudience: conversation("S-p"), sessionId: "s-p" }, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("host_conflict");
  });

  it("R16: empty param ignored", () => {
    expect(resolveCompactSession({ memoryAudience: conversation("s-q"), sessionId: "s-q" }, { sessionId: "  " }))
      .toEqual({ ok: true, sessionId: "s-q", source: "host" });
  });

  it("R17: host conflict check precedes param check", () => {
    const r = resolveCompactSession({ memoryAudience: conversation("s-r"), sessionId: "s-s" }, { sessionId: "s-t" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("host_conflict");
  });

  it("R18: equal host values + conflicting param → param_conflict", () => {
    const r = resolveCompactSession({ memoryAudience: conversation("s-u"), sessionId: "s-u" }, { sessionId: "s-v" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("param_conflict");
  });
});
