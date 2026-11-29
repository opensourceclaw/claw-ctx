/**
 * claw-ctx — M3.2 fold storage + §5.2.1 lifecycle (GC).
 *
 * Task book: §5.2.1 (fold-directory lifecycle). This file is that section's
 * implementation extracted from engine.ts for testability — not an independent
 * module invented outside the task book.
 *
 * WHEN A FILE IS USED INSTEAD OF THE TRANSCRIPT
 * ---------------------------------------------
 * The default place for a folded original is a derived transcript entry. That is
 * permanent, un-compactable overhead: `isDerivedTranscriptEntry` keeps it out of
 * `sourceEntries` (engine.ts), so it is never re-compacted, while it *is* counted
 * in `derivedTokens` / `newTokens`. Allowing it up to `2 × target` would mean
 * allowing a non-reclaimable charge to exceed the budget by 2× — hence the upper
 * bound is `≤ target` (§5.2, Vision round-2 R3). Above it, the original goes to
 * `.claw-ctx/folds/<sessionId>/<entryId>.txt` and the transcript carries a pointer.
 *
 * GC (task book §5.2.1)
 * ---------------------
 * Nothing used to clean this directory; `maintain()` only ran the memory decay
 * engine. With the tighter `1 ×` threshold the file branch fires more often, so
 * `maintain()` now also GCs:
 *   1. mtime older than `foldRetentionDays` (default 7)  → delete
 *   2. total bytes above `foldMaxBytes` (default 256 MB) → delete oldest until 80%
 *   3. never delete a file still referenced by a `[fold original: <path> …]`
 *      pointer in a live transcript
 * Failures are logged and swallowed: a GC problem must never affect the turn.
 */

import * as fs from "fs";
import * as path from "path";
import { foldTokens, parseFilePointer } from "./fold.js";

export const DEFAULT_FOLD_RETENTION_DAYS = 7;
export const DEFAULT_FOLD_MAX_BYTES = 256 * 1024 * 1024;
/** Trim target: below 80% of the cap after a size-driven sweep. */
export const FOLD_SIZE_TARGET_RATIO = 0.8;

export interface FoldStoreOptions {
  /** Workspace root; the store lives at `<workspaceDir>/.claw-ctx/folds`. */
  workspaceDir: string;
  retentionDays?: number;
  maxBytes?: number;
}

export interface FoldRef {
  entryId: string;
  path: string;
  originalTokens: number;
}

export type FoldLogger = { warn: (...a: any[]) => void; info?: (...a: any[]) => void };

export class FoldStore {
  private readonly workspaceDir: string;
  private readonly root: string;
  private readonly retentionDays: number;
  private readonly maxBytes: number;

  constructor(opts: FoldStoreOptions) {
    this.workspaceDir = path.resolve(opts.workspaceDir || process.cwd());
    this.root = path.join(this.workspaceDir, ".claw-ctx", "folds");
    this.retentionDays = opts.retentionDays ?? DEFAULT_FOLD_RETENTION_DAYS;
    this.maxBytes = opts.maxBytes ?? DEFAULT_FOLD_MAX_BYTES;
  }

  get rootDir(): string {
    return this.root;
  }

  /** Where a workspace's fold store lives (stable identity for caching). */
  static dirFor(workspaceDir: string): string {
    return path.join(workspaceDir || process.cwd(), ".claw-ctx", "folds");
  }

  /** Session directory (created on write). */
  sessionDir(sessionId: string): string {
    return path.join(this.root, sanitizeSegment(sessionId));
  }

  /**
   * Persist one original. Returns the pointer path relative to the workspace
   * (as printed in the transcript) plus what the entry should contain.
   */
  write(sessionId: string, entryId: string, content: string): FoldRef {
    const dir = this.sessionDir(sessionId);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sanitizeSegment(entryId)}.txt`);
    fs.writeFileSync(file, content, "utf-8");
    const rel = path.relative(this.workspaceDir, file).split(path.sep).join("/");
    return {
      entryId,
      // Always workspace-relative (` .claw-ctx/folds/...`) — the transcript stays
      // portable across checkouts and machines.
      path: rel,
      originalTokens: foldTokens(content),
    };
  }

  /** Absolute path for a transcript-carried pointer. */
  resolvePointer(pointerPath: string): string {
    return path.isAbsolute(pointerPath) ? pointerPath : path.resolve(this.workspaceDir, pointerPath);
  }

  /** Read a folded original back (nullable — a GC'd file is an honest absence). */
  read(pointerPath: string): string | null {
    try {
      return fs.readFileSync(this.resolvePointer(pointerPath), "utf-8");
    } catch {
      return null;
    }
  }

  /**
   * §5.2.1 GC. `referenced` is the set of absolute paths still pointed at by a
   * live transcript. Returns bytes freed; never throws.
   */
  gc(referenced: Set<string>, logger?: FoldLogger): { bytesFreed: number; deleted: string[] } {
    const deleted: string[] = [];
    let bytesFreed = 0;
    try {
      if (!fs.existsSync(this.root)) return { bytesFreed: 0, deleted };
      const files = this.listFiles();
      const now = Date.now();
      const maxAgeMs = this.retentionDays * 24 * 60 * 60 * 1000;

      const keep: Array<{ file: string; size: number; mtime: number }> = [];
      for (const f of files) {
        const isRef = referenced.has(path.resolve(f.file));
        // 1) age-based expiry — referenced files are never deleted either way
        if (!isRef && maxAgeMs > 0 && now - f.mtime > maxAgeMs) {
          const freed = this.remove(f.file);
          if (freed > 0) {
            bytesFreed += freed;
            deleted.push(f.file);
          }
          continue;
        }
        keep.push(f);
      }

      // 2) size cap — oldest first, never referenced files, down to 80%
      let total = keep.reduce((s, f) => s + f.size, 0);
      if (total > this.maxBytes) {
        const target = Math.floor(this.maxBytes * FOLD_SIZE_TARGET_RATIO);
        keep.sort((a, b) => a.mtime - b.mtime);
        for (const f of keep) {
          if (total <= target) break;
          if (referenced.has(path.resolve(f.file))) continue;
          const freed = this.remove(f.file);
          if (freed > 0) {
            bytesFreed += freed;
            total -= freed;
            deleted.push(f.file);
          }
        }
      }
    } catch (e: any) {
      logger?.warn(`[claw-ctx] fold GC failed (non-blocking): ${e?.message ?? e}`);
    }
    return { bytesFreed, deleted };
  }

  /** All files under the folds root with size + mtime (empty when absent). */
  listFiles(): Array<{ file: string; size: number; mtime: number }> {
    const out: Array<{ file: string; size: number; mtime: number }> = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          const st = fs.statSync(full);
          out.push({ file: full, size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    if (fs.existsSync(this.root)) walk(this.root);
    return out;
  }

  private remove(file: string): number {
    try {
      const st = fs.statSync(file);
      fs.unlinkSync(file);
      return st.size;
    } catch {
      return 0;
    }
  }
}

function sanitizeSegment(seg: string): string {
  return String(seg).replace(/[^A-Za-z0-9._-]/g, "_");
}

/**
 * Collect the fold pointers a transcript still references.
 * Accepts transcript JSONL lines (parsed JSON already or raw text); entries whose
 * `message.content` starts with the pointer prefix contribute their path.
 */
export function collectFoldReferences(rawLines: string[], workspaceDir = process.cwd()): Set<string> {
  const refs = new Set<string>();
  for (const line of rawLines) {
    let entry: any = null;
    try {
      entry = typeof line === "string" ? JSON.parse(line) : line;
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    const text = Array.isArray(content)
      ? content.find((b: any) => typeof b?.text === "string")?.text ?? ""
      : typeof content === "string"
        ? content
        : "";
    const p = parseFilePointer(text);
    if (p) refs.add(path.resolve(workspaceDir, p));
  }
  return refs;
}
