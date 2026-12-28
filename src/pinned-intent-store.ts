/**
 * claw-ctx v6.25.0 — Pinned task-intent sidecar store (WI-3)
 *
 * Persists the first substantive user message per session so it survives
 * restarts. Kept out of `session-resume/*` (frozen contract, I-6); only the
 * engine touches this module, and only when `contextTool.enabled` is true.
 */

import * as fs from "fs";
import * as path from "path";

function safeSessionId(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\./, "_");
}

export function pinnedIntentPath(workspaceDir: string, sessionId: string): string {
  return path.join(workspaceDir, ".claw-ctx", "pinned-intent", `${safeSessionId(sessionId)}.json`);
}

export function loadPinnedIntent(workspaceDir: string, sessionId: string): string | undefined {
  try {
    const file = pinnedIntentPath(workspaceDir, sessionId);
    if (!fs.existsSync(file)) return undefined;
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as unknown;
    if (!parsed || typeof parsed !== "object") return undefined;
    const obj = parsed as { sessionId?: unknown; pinnedIntent?: unknown };
    // V2-4 collision guard: distinct ids can map to the same safe filename.
    if (obj.sessionId !== sessionId) return undefined;
    if (typeof obj.pinnedIntent !== "string") return undefined;
    const intent = obj.pinnedIntent.trim();
    return intent ? intent : undefined;
  } catch {
    return undefined;
  }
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
