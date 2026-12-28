/**
 * claw-ctx v6.25.0 — Pinned task-intent sidecar store (WI-3)
 *
 * Persists the first substantive user message per session so it survives
 * restarts. Kept out of `session-resume/*` (frozen contract, I-6); only the
 * engine touches this module, and only when `contextTool.enabled` is true.
 */

import * as fs from "fs";
import * as path from "path";
import { createHash } from "node:crypto";

function safeSessionId(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\./, "_");
}

/**
 * v6.25.1 (CR-10): collision-free filename — the readable safe prefix plus a
 * hash suffix of the exact sessionId so `a/b` and `a_b` map to distinct files.
 */
export function pinnedIntentPath(workspaceDir: string, sessionId: string): string {
  const suffix = createHash("sha256").update(sessionId, "utf8").digest("hex").slice(0, 16);
  return path.join(workspaceDir, ".claw-ctx", "pinned-intent", `${safeSessionId(sessionId)}-${suffix}.json`);
}

/** Pre-v6.25.1 filename (read-only fallback so an existing sidecar still loads). */
function legacyPinnedIntentPath(workspaceDir: string, sessionId: string): string {
  return path.join(workspaceDir, ".claw-ctx", "pinned-intent", `${safeSessionId(sessionId)}.json`);
}

function readSidecar(file: string, sessionId: string): string | undefined {
  try {
    if (!fs.existsSync(file)) return undefined;
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as unknown;
    if (!parsed || typeof parsed !== "object") return undefined;
    const obj = parsed as { sessionId?: unknown; pinnedIntent?: unknown };
    // V2-4 stored-session guard (kept after CR-10): a mangled/tampered body
    // must match the requested sessionId.
    if (obj.sessionId !== sessionId) return undefined;
    if (typeof obj.pinnedIntent !== "string") return undefined;
    const intent = obj.pinnedIntent.trim();
    return intent ? intent : undefined;
  } catch {
    return undefined;
  }
}

export function loadPinnedIntent(workspaceDir: string, sessionId: string): string | undefined {
  const current = readSidecar(pinnedIntentPath(workspaceDir, sessionId), sessionId);
  if (current !== undefined) return current;
  // Legacy v6.25.0 filename fallback (still guarded by the stored sessionId).
  return readSidecar(legacyPinnedIntentPath(workspaceDir, sessionId), sessionId);
}

export function savePinnedIntent(workspaceDir: string, sessionId: string, intent: string): boolean {
  try {
    const file = pinnedIntentPath(workspaceDir, sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ sessionId, pinnedIntent: intent }),
      "utf-8",
    );
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}
