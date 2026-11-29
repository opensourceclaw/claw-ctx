// M3.2 (task book §5.2) — fold unit behavior: head/tail + pointer, never a
// silent truncation, and the reverse-protection rule (short messages untouched).
import { describe, it, expect } from "vitest";
import {
  FOLD_POINTER_PREFIX,
  buildFilePointer,
  buildFoldMarker,
  foldMessage,
  foldTokens,
  isFoldedText,
  parseFilePointer,
} from "../../src/fold.js";

const longText = (lines: number) =>
  Array.from({ length: lines }, (_, i) => `line ${i}: ${"payload ".repeat(40)}`).join("\n");

describe("foldMessage (UT-5 / UT-8)", () => {
  it("folds a large message to the budget, keeping head and tail", () => {
    const text = longText(400);
    const originalTokens = foldTokens(text);
    const result = foldMessage(text, 200, { entryId: "ctxc-abc", toolName: "read" });
    expect(result).not.toBeNull();
    expect(result!.originalTokens).toBe(originalTokens);
    expect(result!.foldedTokens).toBeLessThan(originalTokens);
    expect(result!.folded).toContain("re-fetch from source rather than reconstruct.");
    expect(result!.folded).toContain("ctxc-abc");
    expect(result!.folded).toContain("tool=read");
    expect(result!.folded.startsWith(text.slice(0, 10))).toBe(true);
    expect(result!.folded.endsWith(text.slice(-10))).toBe(true);
    expect(isFoldedText(result!.folded)).toBe(true);
  });

  it("UT-8: a message that already fits is never folded", () => {
    const text = "a short ordinary message";
    expect(foldMessage(text, foldTokens(text) + 10)).toBeNull();
    expect(foldMessage(text, 1000)).toBeNull();
  });

  it("refuses a fold that cannot fit the marker (no fake savings)", () => {
    const text = longText(100);
    expect(foldMessage(text, 8, { entryId: "x" })).toBeNull();
  });

  it("is deterministic for the same input", () => {
    const text = longText(300);
    const a = foldMessage(text, 300, { entryId: "e" })!;
    const b = foldMessage(text, 300, { entryId: "e" })!;
    expect(a.folded).toBe(b.folded);
  });

  it("marker and file pointer shapes match the task book", () => {
    const marker = buildFoldMarker({ originalTokens: 184320, entryId: "ctxc-1" });
    expect(marker.startsWith(FOLD_POINTER_PREFIX)).toBe(true);
    expect(marker).toContain("184320 tokens");
    expect(marker).toContain("re-fetch from source");

    const pointer = buildFilePointer(".claw-ctx/folds/s/e.txt", 184320);
    expect(parseFilePointer(pointer)).toBe(".claw-ctx/folds/s/e.txt");
    expect(parseFilePointer("not a pointer")).toBeNull();
  });
});
