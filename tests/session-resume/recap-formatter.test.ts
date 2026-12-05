import { describe, it, expect } from "vitest";
import { RecapFormatter } from "../../src/session-resume/recap-formatter.js";
import type { Recap } from "../../src/session-resume/types.js";

function makeRecap(overrides: Partial<Recap> = {}): Recap {
  return {
    whatWereWeDoing: "Implementing session continuity",
    whatIsNext: "Fix the recap format",
    timestamp: 1721660000000,
    sessionId: "sess_formatter",
    ...overrides,
  };
}

describe("RecapFormatter", () => {
  it("defaults to compact single-line output", () => {
    const formatter = new RecapFormatter();
    const text = formatter.format(makeRecap());

    expect(text).toBe(
      "Last: Implementing session continuity | Next: Fix the recap format",
    );
    expect(text).not.toContain("\n");
    expect(text).not.toContain("**");
    expect(text).not.toContain("📋");
  });

  it("collapses newlines and repeated whitespace in both fields", () => {
    const formatter = new RecapFormatter({ style: "compact" });
    const text = formatter.format(
      makeRecap({
        whatWereWeDoing: "  First line\n\nsecond\tline  ",
        whatIsNext: "Step one\r\nStep two",
      }),
    );

    expect(text).toBe("Last: First line second line | Next: Step one Step two");
    expect(text).not.toContain("\n");
    expect(text).not.toContain("\r");
    expect(text).not.toContain("\t");
  });

  it("truncates whatWereWeDoing to the default 200-char budget", () => {
    const formatter = new RecapFormatter();
    const text = formatter.format(
      makeRecap({ whatWereWeDoing: "a".repeat(500) }),
    );

    const last = text.slice("Last: ".length, text.indexOf(" | Next: "));
    expect(last).toHaveLength(200);
    expect(last.endsWith("...")).toBe(true);
    expect(text).toBe(`Last: ${"a".repeat(197)}... | Next: Fix the recap format`);
  });

  it("does not truncate content at exactly the 200-char budget", () => {
    const formatter = new RecapFormatter();
    const exact = "b".repeat(200);
    const text = formatter.format(makeRecap({ whatWereWeDoing: exact }));

    expect(text).toBe(`Last: ${exact} | Next: Fix the recap format`);
    expect(text).not.toContain("...");
  });

  it("honours a custom maxLength", () => {
    const formatter = new RecapFormatter({ maxLength: 20 });
    const text = formatter.format(makeRecap({ whatWereWeDoing: "c".repeat(50) }));

    expect(text).toBe(`Last: ${"c".repeat(17)}... | Next: Fix the recap format`);
  });

  it("still supports friendly and detailed styles on request", () => {
    const friendly = new RecapFormatter({ style: "friendly" }).format(makeRecap());
    expect(friendly).toContain("**What we were doing:**");
    expect(friendly).toContain("**Next step:**");

    const detailed = new RecapFormatter({ style: "detailed" }).format(makeRecap());
    expect(detailed).toContain("## Session Recap");
    expect(detailed).toContain("### What We Were Doing");
  });
});
