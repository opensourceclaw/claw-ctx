/**
 * claw-ctx v5.9.0 — Recap Loader
 *
 * Loads session recaps from claw-mem for session continuity.
 * Used when injectMode="recap" for lightweight session recovery.
 *
 * v5.9.0 Changes:
 * - Added fallback logic for loading recent memories
 * - Improved time sorting with better null handling
 * - Added detailed logging for debugging
 *
 * v6.17.3 Changes:
 * - Injected recap text is a single-line compact string
 *   (`Last: ... | Next: ...`) produced by RecapFormatter.
 *   The fallback chain and memory search signature are unchanged.
 *
 * Copyright 2026 Peter Cheng
 * Licensed under the Apache License, Version 2.0
 */

import type { Recap, RecapLoadResult } from "./types.js";
import { RecapFormatter } from "./recap-formatter.js";
import {
  classifyInternalRecord,
  hasResetHandoffTag,
  isResetHandoffSummaryContent,
} from "../internal-record.js";

// Minimal MemoryManager interface for recap loading
// v5.8.1: Uses bridge-compatible search signature: (query, memoryType, limit)
interface MemoryManager {
  search(query: string, memoryType?: string, limit?: number): Promise<Array<{
    content: string;
    score: number;
    tags?: string[];
    id?: string;
    timestamp?: number;
    metadata?: Record<string, unknown>;
  }>>;
}

/**
 * v5.9.0: Logger interface for recap loading
 */
interface RecapLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

const defaultLogger: RecapLogger = {
  info: (msg, data) => console.log(`[RecapLoader] INFO: ${msg}`, data || ""),
  warn: (msg, data) => console.warn(`[RecapLoader] WARN: ${msg}`, data || ""),
  error: (msg, data) => console.error(`[RecapLoader] ERROR: ${msg}`, data || ""),
};

// ── v6.23.0 recap provenance (R-1/R-2/R-3/R-8, design §Q2/§Q3) ──────────────
//
// BM25 indexes ONLY content (live-measured: search("continuity") → 0), so a
// tag word is not a retrievable term. "theme" is the schema-level key every
// SummaryGenerator record contains while session_snapshot never does
// (design receipt §Q2: theme@50 → 50/50 summary-tagged, 17 for the target
// session). Leg ORDER keeps the v5.9.0 contract pinned by
// tests/session-resume/recap-loader.test.ts (session_summary first, then the
// broad "session" fallback); "theme" is the third leg that fixes the live
// store. A leg that yields candidates short-circuits the rest.
const QUERY_CHAIN: Array<[string, number]> = [["session_summary", 10], ["session", 5], ["theme", 50]];
const SUMMARY_TAGS = ["session_summary", "continuity"];

/** Three-spelling session match — live store carries all of them (verdict §一). */
function sameSessionRecord(r: any, sessionId: string): boolean {
  return r?.session_id === sessionId
    || r?.metadata?.sessionId === sessionId
    || r?.metadata?.session_id === sessionId;
}

/**
 * Summary-candidate screen, applied BEFORE parseRecap on both the primary and
 * the fallback pool. Rules (design §Q2): record with summary tags passes;
 * record with other tags (snapshot/raw) is rejected outright; untagged records
 * (legacy hosts, test fixtures) pass only when their content is summary-shaped
 * JSON — object, has a summary key, and is NOT snapshot-shaped.
 *
 * v6.24.0: internal-record classification is delegated to the shared
 * `internal-record.ts` classifier (single source with the relevant-injection
 * screen); the ordered reserved-token list is authoritative for the recap path.
 *
 * CR-1: reset-handoff summaries (tagged + summary keys + derivedBy
 * "reset-handoff") stay readable here even though the shared classifier
 * returns "derived" for them and the generic recall screen keeps refusing them.
 * CR-4: when the bounded head probe in the classifier misses (keys past
 * padding), the untagged branch does a full JSON parse to accept valid recaps;
 * the hot recall path keeps the bounded probe.
 */
function isSummaryCandidate(r: any): boolean {
  const content = typeof r?.content === "string" ? r.content : "";
  if (!content) return false;
  // CR-1: readable handoff summary — tag + summary keys + reset-handoff marker.
  if (content.includes('"reset-handoff"') && isResetHandoffSummaryContent(content) && hasResetHandoffTag(r)) {
    return true;
  }
  const kind = classifyInternalRecord(r);
  if (kind !== null && kind !== "summary") return false; // snapshot / pre-compact / subagent / derived
  const tags = Array.isArray(r?.tags) ? r.tags : null;
  if (tags) return tags.some((t: unknown) => t === "session_summary" || t === "continuity");
  // untagged: the pre-v5.11 textual summary format is readable when it carries
  // its own marker (back-compat contract pinned by recap-loader.test v5.11.4).
  if (!content.trimStart().startsWith("{")) return /Session Recap:\s*\S/i.test(content);
  if (kind === "summary") return true;
  // CR-4: bounded head probe missed (keys past padding) — full-parse fallback
  // for the recap reader only.
  return isJsonSummaryContent(content);
}

/** Full JSON parse fallback for the recap reader (CR-4; untagged branch only). */
function isJsonSummaryContent(content: string): boolean {
  try {
    const obj = JSON.parse(content) as Record<string, unknown>;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
    if (typeof (obj as any).turnCount === "number" && !("theme" in obj)) return false; // snapshot shape
    return "theme" in obj || "pendingTasks" in obj || "keyPoints" in obj;
  } catch {
    return false;
  }
}

/**
 * RecapLoader - Loads session recaps from claw-mem
 *
 * v5.9.0: Enhanced with fallback logic and better error handling
 *
 * Usage:
 *   const loader = new RecapLoader(manager);
 *   const result = await loader.load(sessionId);
 *   console.log(result.formatted); // User-friendly recap text
 */
export class RecapLoader {
  private _manager: MemoryManager;
  private _logger: RecapLogger;
  private _formatter: RecapFormatter;

  constructor(manager: MemoryManager, logger?: RecapLogger) {
    this._manager = manager;
    this._logger = logger ?? defaultLogger;
    // v6.17.3: Injected recaps use the compact single-line style.
    this._formatter = new RecapFormatter({ style: "compact" });
  }

  /**
   * Load the most recent recap for a session.
   *
   * v5.9.0: Enhanced with fallback logic
   *   1. First try loading session_summary
   *   2. If not found, fallback to loading any session-related memories
   *   3. Improved timestamp sorting with null handling
   *
   * @param sessionId - Target session ID (optional, loads latest if not provided)
   * @returns RecapLoadResult with recap data and formatted text
   */
  async load(sessionId?: string): Promise<RecapLoadResult> {
    try {
      this._logger.info("loading recap", { sessionId });

      // v6.23.0 R-8 (A-2 option ③): one ordered query chain, newest-first
      // candidates from the FIRST leg that yields any. Leg 1 keeps the v5.x
      // primary; leg 2 is the legacy broad "session" fallback — but now
      // summary-filtered, so the snapshot blobs that used to ride it into
      // parseRecap are screened out (design D-2); leg 3 is the fix for the
      // live store, where legs 1-2 measure 0/readable-nothing because BM25
      // indexes content only and "theme" is the one token every summary
      // contains and no snapshot does. 宁无不可脏: if all legs are empty,
      // report (V-1) and return null — never fake a recap.
      const candidates: any[] = [];
      const seen = new Set<string>();
      for (const [query, limit] of QUERY_CHAIN) {
        let pool: any[];
        try {
          pool = await this._manager.search(query, undefined, limit) ?? [];
        } catch {
          pool = [];
        }
        if (!Array.isArray(pool)) pool = (pool as any)?.memories ?? [];
        for (const r of pool) {
          if (!isSummaryCandidate(r)) continue;
          if (sessionId && !sameSessionRecord(r, sessionId)) continue;
          const key = r?.id || (typeof r.content === "string" ? r.content.slice(0, 64) : "");
          if (seen.has(key)) continue;
          seen.add(key);
          candidates.push(r);
        }
        if (candidates.length > 0) break; // a leg that hit needs no further query
      }

      if (candidates.length === 0) {
        // V-1 (mandatory): zero-hit must be observable — otherwise a D-1
        // class regression recurs silently.
        this._logger.warn(
          "recap: 0 summary candidates across all queries; in-store summary count unknown — possible BM25 index limitation (latestByTag pending)",
          { sessionId, queries: QUERY_CHAIN.map((q) => q[0]) },
        );
        return { recap: null, formatted: null, sessionId: sessionId || "" };
      }

      const emptyResult: RecapLoadResult = {
        recap: null,
        formatted: null,
        sessionId: sessionId || "",
      };

      // Newest first, then the first candidate whose content genuinely parses
      // to a recap wins (a guard-refused head no longer poisons the result).
      const sorted = this.sortByTimestamp(candidates);
      for (const memory of sorted) {
        const { recap, extra } = this.parseRecap(memory.content, memory.metadata);
        if (!recap) continue; // A-3: guard/parse refused this record
        const formatted = this.formatRecap(recap, extra);
        this._logger.info("recap loaded successfully", {
          sessionId: recap.sessionId,
          timestamp: recap.timestamp,
        });
        return { recap, formatted, sessionId: recap.sessionId };
      }

      // Every candidate was refused by the provenance guard -> no injection.
      return emptyResult;
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      this._logger.error("load failed", {
        error: errorMsg,
        sessionId,
      });

      return {
        recap: null,
        formatted: null,
        sessionId: sessionId || "",
      };
    }
  }

  /**
   * v5.9.0: Sort results by timestamp with improved null handling
   */
  private sortByTimestamp(results: any[]): any[] {
    return results.sort((a: any, b: any) => {
      const tsA = this.extractTimestamp(a);
      const tsB = this.extractTimestamp(b);
      return tsB - tsA; // Most recent first
    });
  }

  /**
   * v5.9.0: Extract timestamp from memory record with fallbacks
   */
  private extractTimestamp(record: any): number {
    // Try direct timestamp
    if (typeof record.timestamp === "number") {
      return record.timestamp;
    }

    // Try metadata timestamp
    if (record.metadata && typeof record.metadata.timestamp === "number") {
      return record.metadata.timestamp;
    }

    // Try metadata created_at
    if (record.metadata && typeof record.metadata.created_at === "number") {
      return record.metadata.created_at;
    }

    // Try parsing date string
    if (record.metadata && typeof record.metadata.created_at === "string") {
      const parsed = Date.parse(record.metadata.created_at);
      if (!isNaN(parsed)) {
        return parsed;
      }
    }

    // Default to 0 (oldest)
    return 0;
  }

  /**
   * Parse recap from memory content.
   *
   * v5.11.4: Primary path is JSON.parse since SummaryGenerator stores
   * `JSON.stringify(SessionSummary)`. The legacy regex path is retained
   * for back-compat with any older records that used the "Session Recap:" /
   * "Next:" textual format.
   */
  private parseRecap(content: string, metadata?: Record<string, unknown>): { recap: Recap | null; extra?: { pendingTasks?: string[]; keyPoints?: string[] } } {
    // v6.23.0 A-3 guards (R-1/R-3): internal serialized bodies are NEVER a
    // recap, regardless of what the caller's tags claim. Exception is not an
    // interface — the prefix is checked before any parsing, and a
    // snapshot-shaped JSON body is refused even when it parses fine.
    if (typeof content !== "string" || !content.trim()) return { recap: null };
    // v6.24.0: shared classifier refuses snapshot / pre-compact / subagent /
    // derived bodies (and still lets JSON + legacy textual summaries through).
    // CR-1: reset-handoff summaries stay readable on the recap path.
    const kind = classifyInternalRecord({ content });
    const resetHandoff = kind !== null && kind !== "summary" && isResetHandoffSummaryContent(content);
    if (kind !== null && kind !== "summary" && !resetHandoff) return { recap: null };

    // v5.11.4: Try JSON first (current SummaryGenerator format)
    try {
      const obj = JSON.parse(content) as Partial<{
        theme: string;
        pendingTasks: string[];
        keyPoints: string[];
        timestamp: number;
        sessionId: string;
        messageCount: number;
        turnCount: number;
      }>;

      if (obj && typeof obj === "object") {
        if (typeof obj.turnCount === "number" && !("theme" in obj)) return { recap: null }; // snapshot shape
        const whatWereWeDoing = obj.theme
          ?? (obj.keyPoints && obj.keyPoints.length > 0 ? obj.keyPoints[0] : "")
          ?? "Previous session";

        const whatIsNext = obj.pendingTasks && obj.pendingTasks.length > 0
          ? obj.pendingTasks[0]
          : (obj.keyPoints && obj.keyPoints.length > 1 ? obj.keyPoints[1] : "Continue with current task");

        // v6.23.0: a JSON object that yields no readable "what were we doing"
        // text (empty after all fallbacks) is not a recap — refuse instead of
        // injecting `Last: | Next: …`.
        if (typeof whatWereWeDoing !== "string" || whatWereWeDoing.trim() === "") return { recap: null };

        const recap: Recap = {
          whatWereWeDoing,
          whatIsNext,
          timestamp: typeof obj.timestamp === "number" ? obj.timestamp : this.extractTimestamp({ metadata }),
          sessionId: (metadata?.session_id as string) || obj.sessionId || "",
        };

        const extra = {
          pendingTasks: obj.pendingTasks,
          keyPoints: obj.keyPoints,
        };

        return { recap, extra };
      }
    } catch {
      // Not JSON, fall through to legacy regex path
    }

    // Legacy regex path (pre-v5.7.0 textual format)
    const whatDoingMatch = content.match(/Session Recap:\s*(.+?)(?:\n|$)/i);
    const nextMatch = content.match(/Next:\s*(.+?)(?:\n|$)/i);

    // v6.23.0 A-3 (R-3): substring(0,100) DELETED. Without a real
    // "Session Recap:" marker there is no readable summary — return null and
    // let the caller drop the line (R-2), instead of dressing arbitrary bytes
    // up as one. The pre-v5.11 textual format still matches above.
    if (!whatDoingMatch) return { recap: null };

    const recap: Recap = {
      whatWereWeDoing: whatDoingMatch[1].trim(),
      whatIsNext: nextMatch ? nextMatch[1].trim() : "Continue with current task",
      timestamp: this.extractTimestamp({ metadata }),
      sessionId: (metadata?.session_id as string) || "",
    };

    return { recap };
  }

  /**
   * Format recap for compact single-line injection.
   *
   * v6.17.3: The output is always one line, e.g.
   * `Last: <truncated to 200 chars> | Next: <whatIsNext>`.
   * `extra` is accepted for interface stability but no longer rendered —
   * pendingTasks/keyPoints would break the single-line contract and add
   * the visual noise the owner asked us to remove.
   */
  private formatRecap(recap: Recap, _extra?: { pendingTasks?: string[]; keyPoints?: string[] }): string {
    return this._formatter.format(recap);
  }
}
