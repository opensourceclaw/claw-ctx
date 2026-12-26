// Copyright 2026 Peter Cheng
// v6.24.2 — release-notes line-wrap guard (house style: one paragraph per
// line). GitHub renders single newlines as breaks, so hard-wrapped prose
// (~76 cols) renders broken. check-release-cjk.mjs --file is the preflight
// also used by release-idempotency.sh and audit-seat-execution --release-precheck.

import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "check-release-cjk.mjs");

function runPreflight(content: string): { code: number | null; out: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rel-style-"));
  try {
    const file = path.join(dir, "notes.md");
    fs.writeFileSync(file, content, "utf-8");
    const r = spawnSync(process.execPath, [SCRIPT, "--file", file], {
      cwd: REPO_ROOT,
      encoding: "utf-8",
    });
    return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("release-notes hard-wrap guard (v6.24.2)", () => {
  it("passes house-style notes (one paragraph per line, long prose, bullet lists)", () => {
    const notes = [
      "# Release Highlights",
      "",
      "claw-ctx 9.9.9 is a sample release with one long paragraph per line that easily exceeds one hundred characters so the hard-wrap guard treats it as prose.",
      "",
      "# Improvements",
      "",
      "- short bullet one",
      "- short bullet two",
      "- short bullet three",
      "",
      "**Full Changelog**: https://example.invalid/compare/v1...v2",
      "",
    ].join("\n");
    const r = runPreflight(notes);
    expect(r.code).toBe(0);
    expect(r.out).toContain("cjk preflight ok");
  });

  it("flags >= 3 consecutive short prose lines as hard-wrapped", () => {
    const notes = [
      "# Release Highlights",
      "",
      "This release fixes the memory recall path so that",
      "internal records no longer leak into the generic",
      "context injection and confuse the transcript.",
      "",
    ].join("\n");
    const r = runPreflight(notes);
    expect(r.code).toBe(1);
    expect(r.out).toContain("FATAL: hard-wrapped prose found in notes file");
    expect(r.out).toContain("3 consecutive short lines starting at line 3");
    expect(r.out).toContain("one paragraph per line");
  });

  it("threshold: two short prose lines are not flagged", () => {
    const notes = "# Notes\n\nshort line one\nshort line two\n";
    const r = runPreflight(notes);
    expect(r.code).toBe(0);
  });

  it("list/heading markers reset the run (short bullets/headings are fine)", () => {
    const notes = [
      "# Heading",
      "## Another heading",
      "- short bullet one",
      "- short bullet two",
      "- short bullet three",
      "1. numbered one",
      "2. numbered two",
      "3. numbered three",
      "",
    ].join("\n");
    const r = runPreflight(notes);
    expect(r.code).toBe(0);
  });

  it("committed v6.24.0 and v6.24.1 notes pass the style guard", () => {
    for (const tag of ["v6.24.0", "v6.24.1"]) {
      const r = spawnSync(
        process.execPath,
        [SCRIPT, "--file", path.join(REPO_ROOT, "release-notes", `${tag}.md`)],
        { cwd: REPO_ROOT, encoding: "utf-8" },
      );
      expect(r.status, `${tag}: ${r.stderr}`).toBe(0);
    }
  });
});