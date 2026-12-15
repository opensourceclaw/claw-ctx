/**
 * F-REL-1 §2.2 — L2 ancestry failures must SELF-IDENTIFY their cause.
 * A shallow checkout (git exit 128, object absent) previously printed the same
 * "unmerged branch or stale HEAD" as a true non-ancestor (exit 1), sending
 * debuggers after the signature instead of after the checkout. Each message
 * gets its own fixture; the shallow one uses a real `git clone --depth 1`.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = path.join(REPO, "scripts", "audit-seat-execution.mjs");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const V = "8.8.8";

function git(dir: string, args: string[]): string {
  return execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf-8" }).trim();
}

/** repo with notes committed at base commit; returns {dir, base, head} */
function mkRepo(): { dir: string; base: string; head: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l2anc-"));
  git(dir, ["init", "-q"]);
  fs.mkdirSync(path.join(dir, "release-notes"), { recursive: true });
  fs.writeFileSync(path.join(dir, "release-notes", `v${V}.md`), "# notes stable body\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(dir, "extra.txt"), "x");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "head"]);
  return { dir, base, head: git(dir, ["rev-parse", "HEAD"]) };
}

function putSignature(dir: string, against: string) {
  const notes = fs.readFileSync(path.join(dir, "release-notes", `v${V}.md`));
  fs.mkdirSync(path.join(dir, "release-signatures"), { recursive: true });
  fs.writeFileSync(path.join(dir, "release-signatures", `v${V}.md`),
    `---\nsigVersion: 1\nSeat: ReleaseAgent\nversion: ${V}\nsignedAt: 2026-12-16T00:00:00Z\n` +
    `notesSha256: ${sha(notes)}\nreportSha256: ${"0".repeat(64)}\nsignedAgainstCommit: ${against}\nverdict: PASS\n---\n# s\n`);
}

function runL2(dir: string): { code: number; out: string } {
  try {
    return { code: 0, out: execFileSync(process.execPath, [SCRIPT, "--verify-l2", V, "--project", dir], { encoding: "utf-8" }) };
  } catch (e: any) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

describe("L2 ancestry error classification (F-REL-1)", () => {
  it("full history + true ancestor → accepted (control)", () => {
    const r = mkRepo();
    putSignature(r.dir, r.base);
    const out = runL2(r.dir);
    expect(out.code).toBe(0);
    expect(out.out).toContain("is an ancestor of HEAD");
    fs.rmSync(r.dir, { recursive: true, force: true });
  });

  it("full history + unrelated commit → 'NOT an ancestor' (exit 1 path)", () => {
    const r = mkRepo();
    // commit-tree fabricates an unreachable-but-valid object — no branch dance,
    // no dependency on the default branch name. HEAD stays exactly where it is.
    const tree = git(r.dir, ["rev-parse", "HEAD^{tree}"]);
    const orphan = git(r.dir, ["commit-tree", tree, "-m", "unrelated root"]);
    putSignature(r.dir, orphan);
    const out = runL2(r.dir);
    expect(out.code).not.toBe(0);
    expect(out.out).toContain("NOT an ancestor of HEAD");
    expect(out.out).not.toContain("probably shallow");
    fs.rmSync(r.dir, { recursive: true, force: true });
  });

  it("shallow clone (object absent) → 'probably shallow / fetch-depth: 0' (exit 128 path)", () => {
    const r = mkRepo();
    putSignature(r.dir, r.base);
    expect(runL2(r.dir).code).toBe(0); // precondition: valid in full clone
    git(r.dir, ["add", "-A"]);
    git(r.dir, ["commit", "-qm", "carry signature for shallow clone"]);
    const shallow = path.join(os.tmpdir(), `l2shallow-${process.pid}`);
    fs.rmSync(shallow, { recursive: true, force: true });
    execFileSync("git", ["clone", "--depth", "1", "--quiet", `file://${r.dir}`, shallow]);
    const out = runL2(shallow);
    expect(out.code).not.toBe(0);
    expect(out.out).toContain("cannot be resolved in this checkout (git exit 128)");
    expect(out.out).toContain("fetch-depth: 0");
    expect(out.out).not.toContain("unmerged branch"); // must NOT misattribute
    fs.rmSync(shallow, { recursive: true, force: true });
    fs.rmSync(r.dir, { recursive: true, force: true });
  });
});
