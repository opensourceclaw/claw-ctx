// §5.2.1 — fold file lifecycle GC: age, total-size cap (oldest first to 80%),
// and "never delete a file a live transcript still points at".
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { FoldStore, collectFoldReferences } from "../../src/fold-store.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "fold-store-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function writeFold(store: FoldStore, session: string, id: string, bytes: number, ageDays = 0): string {
  const ref = store.write(session, id, "x".repeat(bytes));
  const abs = store.resolvePointer(ref.path);
  if (ageDays > 0) {
    const t = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000);
    fs.utimesSync(abs, t, t);
  }
  return abs;
}

describe("FoldStore GC (UT-13)", () => {
  it("deletes expired unreferenced files and keeps a referenced one", () => {
    const store = new FoldStore({ workspaceDir: root, retentionDays: 7 });
    const keep = writeFold(store, "s1", "keep", 100, 30);
    writeFold(store, "s1", "old-a", 100, 30);
    writeFold(store, "s1", "old-b", 100, 30);

    const result = store.gc(new Set([path.resolve(keep)]));
    expect(result.deleted).toHaveLength(2);
    expect(fs.existsSync(keep)).toBe(true);
    expect(store.listFiles()).toHaveLength(1);
  });

  it("size cap deletes oldest first until 80% of the cap", () => {
    const cap = 1000;
    const store = new FoldStore({ workspaceDir: root, retentionDays: 365, maxBytes: cap });
    // 10 × 200 bytes = 2000 > 1000; oldest three files must go to reach ≤ 800.
    const files: Array<{ file: string; mtime: number }> = [];
    for (let i = 0; i < 10; i++) {
      const f = writeFold(store, "s2", `f${i}`, 200, 10 - i);
      files.push({ file: f, mtime: fs.statSync(f).mtimeMs });
    }
    const result = store.gc(new Set());
    expect(result.deleted.length).toBeGreaterThanOrEqual(1);
    const total = store.listFiles().reduce((s, f) => s + f.size, 0);
    expect(total).toBeLessThanOrEqual(cap * 0.8);
    // The newest file (f9) must survive; the oldest (f0) must be gone.
    expect(fs.existsSync(files[9].file)).toBe(true);
    expect(fs.existsSync(files[0].file)).toBe(false);
  });

  it("GC failures are swallowed (never throws)", () => {
    const bogus = path.join(root, "not-a-dir");
    fs.writeFileSync(bogus, "x");
    const store = new FoldStore({ workspaceDir: bogus });
    expect(() => store.gc(new Set())).not.toThrow();
  });

  it("collectFoldReferences finds only pointer-carrying transcript entries", () => {
    const lines = [
      JSON.stringify({ type: "message", message: { role: "user", content: "[fold original: .claw-ctx/folds/s/a.txt (10 tokens)]" } }),
      JSON.stringify({ type: "message", message: { role: "user", content: "ordinary" } }),
      "not json",
    ];
    const refs = collectFoldReferences(lines, root);
    expect([...refs]).toEqual([path.resolve(root, ".claw-ctx/folds/s/a.txt")]);
  });
});
