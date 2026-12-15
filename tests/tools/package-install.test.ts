/**
 * Slow integration regression: the PUBLISHED artifact must carry its RUNTIME
 * dependencies (typebox incident: a runtime import sat in devDependencies,
 * every published package since 6.15.1 failed require() for standalone
 * consumers; caught by integration-test I-4, tickets
 * task-friday-clawctx-typebox-runtime-dep-fix-20261215 +
 * task-friday-clawctx-p3b-skipif-patch-20261215 RULING A).
 *
 * Verification boundary (important — do not "fix" a CI skip):
 *
 *   P-3a  asserts EVERY runtime dependency declared in package.json physically
 *         lands in a clean consumer install. This is the durable guard against
 *         the 6.15.1–6.23.0 defect class. Runs on every machine, including CI.
 *
 *   P-3b  loads the entry with host peers symlinked. It can only run where an
 *         OpenClaw gateway is installed (developer machines). On CI it SKIPS:
 *         `npm ci` installs devDependencies only and peers are host-provided.
 *         A skip here is expected; P-3a is the CI-relevant assertion.
 *
 * Runs by default. CI_SKIP_SLOW=1 exists for time-starved quick lanes only;
 * the release workflow must not set it.
 */
import { describe, it, expect, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKIP_SLOW = process.env.CI_SKIP_SLOW === "1";
const PKG = "@opensourceclaw/claw-ctx";

/** system-wide node_modules where the fleet's hosts live (fallbacks in order) */
const PEER_ROOTS = [
  "/usr/local/lib/node_modules",
  path.join(os.homedir(), ".openclaw/git-install/node_modules"),
];

function findPeerDir(name: string): string | null {
  for (const root of PEER_ROOTS) {
    const p = path.join(root, name);
    try { if (fs.existsSync(path.join(p, "package.json"))) return p; } catch { /* next */ }
  }
  return null;
}

const pkgPeers: string[] = Object.keys(
  JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf-8")).peerDependencies ?? {},
);
const hostPeersPresent = pkgPeers.some((p) => findPeerDir(p) !== null);

/** describe-scoped fixture: pack + clean install happen ONCE for both cases */
let work: string | null = null;
let tgz = "";
let consumer = "";
function fixture(): { consumer: string } {
  if (!work) {
    work = fs.mkdtempSync(path.join(os.tmpdir(), "pkginstall-"));
    execFileSync("npm", ["pack", "--pack-destination", work], { cwd: REPO, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
    const found = fs.readdirSync(work).find((f) => f.endsWith(".tgz"));
    if (!found) throw new Error("P-1: npm pack produced no tarball");
    tgz = path.join(work, found);
    // P-2: clean install of the TARBALL — never `file:` (it resolves devDeps
    // and fakes success). legacy-peer-deps: peers are host-provided by design.
    consumer = path.join(work, "consumer");
    fs.mkdirSync(consumer, { recursive: true });
    execFileSync("npm", ["install", tgz, "--no-audit", "--no-fund", "--legacy-peer-deps"],
      { cwd: consumer, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
  }
  return { consumer };
}

afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

describe("slow: published package install (P-1..P-5)", () => {
  // NOTE: vitest 4.1.12 `skipIf` is a CHAIN modifier — an options-object
  // `{ skipIf }` is silently ignored (proven by the CI simulation in the
  // p3b-skipif ticket: P-3b RAN and FAILED instead of skipping).
  it.skipIf(SKIP_SLOW)("clean install carries every declared runtime dependency; internals stay out", {
    timeout: 1_200_000,
  }, () => {
    const { consumer: c } = fixture();
    expect(fs.existsSync(tgz), "P-1 tarball").toBe(true);

    // P-3a CORE: every declared runtime dependency physically landed.
    // Regression pinned: typebox was runtime-imported but dev-declared.
    const pkgDir = path.join(c, "node_modules", "@opensourceclaw", "claw-ctx");
    const deps: string[] = Object.keys(JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf-8")).dependencies ?? {});
    expect(deps.length).toBeGreaterThan(0); // a package with imports must declare deps
    for (const dep of deps) {
      expect(fs.existsSync(path.join(c, "node_modules", dep)),
        `runtime dependency ${dep} missing from clean install`).toBe(true);
    }

    // P-4/P-5: internals never ship.
    const listing = execFileSync("tar", ["-tzf", tgz], { encoding: "utf-8" });
    expect(listing).not.toContain("audit-seat-execution");
    expect(listing).not.toMatch(/^package\/tests\//m);
    expect(listing).not.toMatch(/^package\/src\//m);
  });

  // P-3b: host-context load. See boundary block at the top of the file.
  it.skipIf(SKIP_SLOW || !hostPeersPresent)("P-3b: entry loads with host peers linked", {
    timeout: 600_000,
  }, () => {
    const { consumer: c } = fixture();
    const pkgDir = path.join(c, "node_modules", "@opensourceclaw", "claw-ctx");
    const peers: string[] = Object.keys(JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf-8")).peerDependencies ?? {});
    for (const p of peers) {
      const dir = findPeerDir(p);
      const at = path.join(c, "node_modules", p);
      if (dir && !fs.existsSync(at)) {
        fs.mkdirSync(path.dirname(at), { recursive: true });
        fs.symlinkSync(dir, at);
      }
    }
    const out = execFileSync(process.execPath, ["-e",
      `import('${PKG}').then(m => { const d = m.default ?? m;` +
      "  if (typeof d.register !== 'function') { console.error('no register export'); process.exit(3); }" +
      "  console.log('package loads, register ok'); })"],
      { cwd: c, encoding: "utf-8" });
    expect(out).toContain("register ok");
  });
});
