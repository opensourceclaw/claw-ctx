/**
 * claw-ctx v6.25.0 — Compaction trajectory log (WI-5)
 *
 * Append-only JSONL under `<workspaceDir>/.claw-ctx/trajectory/compactions.jsonl`,
 * rotated by size. Opt-in (`contextTool.enabled && contextTool.trajectoryLog`).
 * One `writeSync()` per line so concurrent sessions cannot interleave records.
 * Append failures never throw — the engine warns and continues (Vision V-6).
 */

import * as fs from "fs";
import * as path from "path";
import { createHash } from "node:crypto";
import type { CompactReason } from "../compaction-brief.js";

export const TRAJECTORY_DIR = ".claw-ctx/trajectory";
export const TRAJECTORY_FILE = "compactions.jsonl";
/** Initial estimate — 待校准. Per active file; rotation bounds total size. */
export const TRAJECTORY_MAX_BYTES = 10_485_760; // 10 MiB
export const TRAJECTORY_MAX_ROTATIONS = 3;

export interface CompactionTrajectoryRecord {
  ts: string;
  sessionId: string;
  triggerReason: "explicit" | "auto" | "force";
  reason: CompactReason;
  tokensBefore: number;
  tokensAfter: number;
  keptCount: number;
  removedCount: number;
  briefTokens: number;
  briefHash: string;
  brief: string;
  digestRounds: number | null;
}

export function trajectoryPath(workspaceDir: string): string {
  return path.join(workspaceDir, TRAJECTORY_DIR, TRAJECTORY_FILE);
}

/** sha256 hex (lowercase) of the UTF-8 brief text. */
export function briefHash(brief: string): string {
  return createHash("sha256").update(brief, "utf8").digest("hex");
}

function rotate(dir: string, file: string, maxRotations: number): void {
  const oldest = `${file}.${maxRotations}`;
  if (fs.existsSync(oldest)) fs.unlinkSync(oldest);
  for (let i = maxRotations - 1; i >= 1; i--) {
    const from = `${file}.${i}`;
    const to = `${file}.${i + 1}`;
    if (fs.existsSync(from)) fs.renameSync(from, to);
  }
  if (fs.existsSync(file)) fs.renameSync(file, `${file}.1`);
  void dir;
}

/**
 * Append one record. Never throws. Returns `{ ok: false, error }` on any
 * filesystem failure so the engine can warn and continue (V-6).
 */
export function appendCompactionRecord(
  workspaceDir: string,
  record: CompactionTrajectoryRecord,
  opts?: { maxBytes?: number; maxRotations?: number },
): { ok: boolean; rotated?: boolean; error?: string } {
  const maxBytes = typeof opts?.maxBytes === "number" && opts.maxBytes > 0
    ? opts.maxBytes
    : TRAJECTORY_MAX_BYTES;
  const maxRotations = typeof opts?.maxRotations === "number" && opts.maxRotations >= 0
    ? Math.floor(opts.maxRotations)
    : TRAJECTORY_MAX_ROTATIONS;
  try {
    const dir = path.join(workspaceDir, TRAJECTORY_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, TRAJECTORY_FILE);
    const line = `${JSON.stringify(record)}\n`;
    const lineBytes = Buffer.byteLength(line, "utf8");
    let rotated = false;
    if (maxRotations > 0 && fs.existsSync(file)) {
      const size = fs.statSync(file).size;
      if (size + lineBytes > maxBytes) {
        rotate(dir, file, maxRotations);
        rotated = true;
      }
    }
    const fd = fs.openSync(file, "a");
    try {
      // One write per JSONL line (V-6). v6.25.1 (CR-9): verify the byte count;
      // a short write leaves a partial JSONL line, so treat it as failure and
      // restore a record boundary (newline) before any further append.
      const written = fs.writeSync(fd, line);
      if (written < lineBytes) {
        try { fs.writeSync(fd, "\n"); } catch { /* best effort boundary repair */ }
        return { ok: false, error: `short write (${written}/${lineBytes} bytes)` };
      }
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true, rotated };
  } catch (e: any) {
    return { ok: false, error: e?.message ? String(e.message) : String(e) };
  }
}
