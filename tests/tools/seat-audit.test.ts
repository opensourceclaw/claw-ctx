/**
 * claw-ctx v6.23.1 unit-test ticket — automated protection for
 * scripts/audit-seat-execution.mjs, the release-path gate.
 *
 * Why this file exists (ticket §二): a broken --verify-l2 can fail OPEN in
 * the worst way — silent exit 0 means anyone can publish while the barrier
 * looks alive. Manual evening verification is not protection; these tests are.
 *
 * Fixture policy (ticket §2.4 note): every case builds a REAL temp git repo
 * and computes expected hashes INDEPENDENTLY in-test (node:crypto) — the
 * script never grades its own arithmetic. Nothing touches the real repo's
 * release-signatures/ (RULING 2) or live .devclaw state.
 *
 * Portability: T-7 needs the sibling devclaw registry; T-9..T-11 need
 * scripts/check-release-cjk.mjs (copied into the fixture). Both are
 * skipIf-guarded with a visible skip line (a bare CI clone lacks the sibling
 * checkout) — while the gate-critical T-1..T-6 need only node+git and can
 * never self-skip.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const SCRIPT = path.join(REPO, "scripts", "audit-seat-execution.mjs");
const DEVCLAW = path.join(REPO, "..", "devclaw");
const REG_AVAILABLE = fs.existsSync(path.join(DEVCLAW, "dist_ts", "src", "process", "SubStageRegistry.js"));

const sha256 = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");

function run(args: string[], project: string): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args, "--project", project], {
      encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, out };
  } catch (e: any) {
    return { code: typeof e.status === "number" ? e.status : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

function git(dir: string, args: string[]): string {
  // trim: consumers feed results back as object names (commit-tree <tree>);
  // a trailing newline is an "invalid object name" (found by T-6).
  return execFileSync("git", ["-c", "user.email=test@local", "-c", "user.name=seat-audit-fixture", ...args],
    { cwd: dir, encoding: "utf-8" }).trim();
}

/** temp project: git repo with one empty commit for a stable HEAD */
function mkProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-audit-"));
  git(dir, ["init", "-q"]);
  git(dir, ["commit", "--allow-empty", "-qm", "init"]);
  return dir;
}

function writeSig(dir: string, V: string, over: Partial<Record<string, string>> = {}) {
  const notes = path.join(dir, "release-notes", `v${V}.md`);
  fs.mkdirSync(path.dirname(notes), { recursive: true });
  if (!fs.existsSync(notes)) fs.writeFileSync(notes, `# v${V} notes\nplain ascii body\n`);
  const fields: Record<string, string> = {
    sigVersion: "1",
    Seat: "ReleaseAgent",
    version: V,
    signedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    notesSha256: sha256(fs.readFileSync(notes)),
    reportSha256: "f".repeat(64),
    signedAgainstCommit: git(dir, ["rev-parse", "HEAD"]).trim(),
    verdict: "PASS",
    ...over,
  };
  const sigPath = path.join(dir, "release-signatures", `v${V}.md`);
  fs.mkdirSync(path.dirname(sigPath), { recursive: true });
  fs.writeFileSync(sigPath, `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n# signature\n`);
  return { notes, sigPath };
}

describe("seat-audit --verify-l2 (release gate, must never fail open)", () => {
  it("T-1: valid signature + untouched notes → exit 0, ACCEPTED, boundary NOTE present", () => {
    const dir = mkProject();
    writeSig(dir, "1.0.0");
    const r = run(["--verify-l2", "1.0.0"], dir);
    expect(r.code).toBe(0);
    expect(r.out).toContain("ACCEPTED v1.0.0");
    expect(r.out).toContain("report integrity verified locally only"); // C-2 visibility, not silence
  });

  it("T-2: ONE byte added to notes → exit 1 with actual AND declared hashes (RULING 1 core)", () => {
    const dir = mkProject();
    const { notes } = writeSig(dir, "1.0.0");
    fs.appendFileSync(notes, "X");
    const r = run(["--verify-l2", "1.0.0"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/notesSha256 mismatch \(actual [0-9a-f]{12}… declared [0-9a-f]{12}…\)/);
    // the recomputed hash must equal what the TEST independently derived:
    expect(r.out).toContain(sha256(fs.readFileSync(notes)).slice(0, 12));
  });

  it("T-3: missing signature → exit 1, message contains L1 command guidance", () => {
    const dir = mkProject();
    fs.mkdirSync(path.join(dir, "release-signatures"), { recursive: true });
    const r = run(["--verify-l2", "1.0.0"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("--release-precheck 1.0.0");
    expect(r.out).toContain("--sign 1.0.0");
  });

  it("T-4: wrong seat → exit 1 and the READ value is printed", () => {
    const dir = mkProject();
    writeSig(dir, "1.0.0", { Seat: "ArchitectAgent" });
    const r = run(["--verify-l2", "1.0.0"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('seat is "ArchitectAgent", required ReleaseAgent');
  });

  it("T-5: missing field → exit 1 naming the exact key", () => {
    const dir = mkProject();
    const { sigPath } = writeSig(dir, "1.0.0");
    fs.writeFileSync(sigPath, fs.readFileSync(sigPath, "utf-8").replace(/^verdict: PASS\n/m, ""));
    const r = run(["--verify-l2", "1.0.0"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("missing/blank fields: verdict");
  });

  it("T-6: signedAgainstCommit unrelated commit → exit 1, NOT-ancestor message", () => {
    const dir = mkProject();
    // F-REL-1 classification made the old all-zeros fixture land on the
    // exit-128 "cannot resolve" path; a REAL-but-unrelated object (commit-tree)
    // is what the exit-1 ancestry verdict needs. Commit a real file first —
    // the empty commit's tree (4b825dc…) is not a materialized object.
    fs.writeFileSync(path.join(dir, "seed.txt"), "seed\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "seed tree"]);
    const tree = git(dir, ["rev-parse", "HEAD^{tree}"]);
    const unrelated = git(dir, ["commit-tree", tree, "-m", "unrelated"]);
    writeSig(dir, "1.0.0", { signedAgainstCommit: unrelated });
    const r = run(["--verify-l2", "1.0.0"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("NOT an ancestor of HEAD");
  });

  it("T-6b: unresolvable commit (zeros) → exit 1 with the shallow/128-class message", () => {
    const dir = mkProject();
    writeSig(dir, "1.0.0", { signedAgainstCommit: "0".repeat(40) });
    const r = run(["--verify-l2", "1.0.0"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("cannot be resolved in this checkout (git exit 128)");
  });

  it("T-6b: unsupported sigVersion → exit 1 (forward-compat gate)", () => {
    const dir = mkProject();
    writeSig(dir, "1.0.0", { sigVersion: "2" });
    const r = run(["--verify-l2", "1.0.0"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("unsupported sigVersion");
  });
});

describe("seat-audit table modes (synthetic fixtures, deterministic)", () => {
  it.skipIf(!REG_AVAILABLE)("T-7: --strict flags exactly the seeded mismatches and only those", () => {
    const dir = mkProject();
    const sub = (stage: string, name: string, header: string, substage: string) => {
      const p = path.join(dir, ".devclaw", "substage", stage, name);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, `---\n${header}\nSubStage: ${substage}\n---\nbody\n`);
    };
    sub("build", "integration-test-report-v9.0.0.md", "From: Karen (TestAgent)", "integration-test");      // declared friday → mismatch
    sub("release", "l25-autopr-report-v9.0.0.md", "**From**: Jarvis (ProductAgent)", "l25-autopr");         // BOLD header variant (pit3) + declared edith → mismatch
    sub("build", "security-scan-report-v9.0.0.md", "From: Friday (CodeAgent)", "security-scan");            // correct → clean
    const r = run(["--strict", "--devclaw", DEVCLAW], dir);
    expect(r.code).toBe(1);
    const lines = r.out.split("\n").filter((l) => l.includes("MISMATCH:"));
    expect(lines.length).toBe(2); // exactly the seeded violations, no over-flagging, no silence
    expect(r.out).toContain("integration-test");
    expect(r.out).toContain("l25-autopr");
    expect(r.out).not.toContain("MISMATCH: security-scan");
  });

  it("T-8: --tickets surfaces unreported sensitive commits and orphan refs", () => {
    const dir = mkProject();
    fs.writeFileSync(path.join(dir, "package.json"), "{}\n");
    fs.writeFileSync(path.join(dir, "exists.md"), "ticket\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "chore: sensitive change with no ticket anywhere"]);          // → UNREPORTED
    fs.writeFileSync(path.join(dir, "readme.txt"), "docs\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "docs: benign", "-m", "Ticket: exists.md"]);                   // → clean ref
    git(dir, ["commit", "--allow-empty", "-qm", "feat: ghost ref", "-m", "Ticket: nowhere/missing.md"]); // → ORPHAN
    const r = run(["--tickets", "--since", "10"], dir);
    expect(r.code).toBe(0); // advisory-first by design
    expect(r.out).toContain("UNREPORTED:");
    expect(r.out).toContain("ORPHAN:");
    expect(r.out).toContain("nowhere/missing.md");
  });
});

describe("seat-audit --sign (L1-gated generator)", () => {
  /** full L1-green fixture: versions, notes, CJK script, seat report */
  function mkSignableProject(V = "9.9.9"): string {
    const dir = mkProject();
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture", version: V }));
    fs.writeFileSync(path.join(dir, "openclaw.plugin.json"), JSON.stringify({ id: "fixture", version: V }));
    fs.mkdirSync(path.join(dir, "release-notes"), { recursive: true });
    fs.writeFileSync(path.join(dir, "release-notes", `v${V}.md`), `# v${V}\nEnglish only notes body.\n`);
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.copyFileSync(path.join(REPO, "scripts", "check-release-cjk.mjs"), path.join(dir, "scripts", "check-release-cjk.mjs"));
    fs.mkdirSync(path.join(dir, "configs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "configs", "role-mapping.json"), JSON.stringify({
      agents: { Edith: "ReleaseAgent", Friday: "DevAgent", Karen: "TestAgent", Jarvis: "ProductAgent" },
    }));
    const rep = path.join(dir, ".devclaw", "substage", "release", `github-release-v${V}.md`);
    fs.mkdirSync(path.dirname(rep), { recursive: true });
    fs.writeFileSync(rep, `---\nFrom: Edith (ReleaseAgent)\n---\nrelease executed\n`);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "fixture state"]);
    return dir;
  }

  it("T-9: L1 red → REFUSED, nothing written", () => {
    const dir = mkProject();
    const r = run(["--sign", "9.9.9"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("REFUSED");
    expect(fs.existsSync(path.join(dir, "release-signatures", "v9.9.9.md"))).toBe(false);
  });

  it("T-10: L1 green → writes signature whose hashes match INDEPENDENT recomputation; --verify-l2 then accepts it", () => {
    const dir = mkSignableProject();
    const r = run(["--sign", "9.9.9"], dir);
    expect(r.code).toBe(0);
    const sigPath = path.join(dir, "release-signatures", "v9.9.9.md");
    const sig = fs.readFileSync(sigPath, "utf-8");
    expect(sig).toContain(`notesSha256: ${sha256(fs.readFileSync(path.join(dir, "release-notes", "v9.9.9.md")))}`);
    expect(sig).toContain(`reportSha256: ${sha256(fs.readFileSync(path.join(dir, ".devclaw", "substage", "release", "github-release-v9.9.9.md")))}`);
    expect(sig).toContain(git(dir, ["rev-parse", "HEAD"]).trim());
    // chain property: what --sign produces must satisfy --verify-l2 in the same fixture
    const v = run(["--verify-l2", "9.9.9"], dir);
    expect(v.code).toBe(0);
    expect(v.out).toContain("ACCEPTED v9.9.9");
  });

  it("T-11: R-2 blacklist — persona in note → REFUSED before write (no post-hoc redaction)", () => {
    const dir = mkSignableProject();
    const r = run(["--sign", "9.9.9", "--note", "approved personally by Edith"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("REFUSED: signature content violates R-2");
    expect(fs.existsSync(path.join(dir, "release-signatures", "v9.9.9.md"))).toBe(false);
  });
});
