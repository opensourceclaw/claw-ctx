/**
 * Vendored snapshot drift lock — claw-mem error-card contract (T2a, Friday 2026-09-22).
 *
 * Upgrade from substring-only (toContain) locks in error-card-injection.test.ts:
 *  (1) byte-level sha256 of the snapshot file, and
 *  (2) heading-structure full-equality (all #/##/### titles in order).
 * Existing toContain assertions remain untouched. Snapshot NOT rewritten.
 * Upgrade procedure: devclaw/docs/contracts/VENDORED_CONTRACT_STANDARD.md §(c).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const source = readFileSync(
  fileURLToPath(
    new URL("./fixtures/error-card-injection-contract.snapshot.md", import.meta.url)
  ),
  "utf-8"
);

const headings = source.split("\n").filter((line) => /^#{1,3} /.test(line));

describe("error-card-injection-contract.snapshot.md — byte + structure lock (T2a)", () => {
  it("byte sha256 matches embedded expectation", () => {
    expect(createHash("sha256").update(source).digest("hex")).toBe(
      "958890414d71d8286505a375289f74c5b5b888b7a34908c065aea5fce3f71efa"
    );
  });

  it("heading structure is locked (full equality, order-sensitive)", () => {
    expect(headings).toEqual([
      "# Error Card Injection Contract (claw-mem × claw-ctx)",
      "## 1. Query parameters (ctx → mem)",
      "## 2. Card → reminder format (mem produces, ctx injects verbatim)",
      "## 3. hit / avoided writeback (host-driven, at run settlement)",
      "## 4. Enum alignment (three-repo)",
      "## 5. Frozen surfaces",
      "## 6. v7.8.0 additive extension（dual-side card storage + strategy composition framework）",
      "### 6.1 cardType dimension (schema + query)",
      "### 6.2 Injection format (✅ line + dual-side header)",
      "### 6.3 Write-back extension (lifecycle, §3 extension fields)",
      "### 6.4 T2 placeholder",
    ]);
  });
});
