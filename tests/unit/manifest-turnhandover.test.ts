import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const manifest = JSON.parse(readFileSync(join(process.cwd(), "openclaw.plugin.json"), "utf8")) as {
  reload?: { turnHandover?: boolean };
};

describe("openclaw manifest reload turnHandover", () => {
  it("opts into reload.turnHandover (OpenClaw 2026.11.5)", () => {
    expect(manifest.reload?.turnHandover).toBe(true);
  });
});
