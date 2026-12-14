// Copyright 2026 Peter Cheng
// Licensed under the Apache License, Version 2.0

import type { SessionSnapshot, CheckpointConfig } from "./types.js";
import { makeDerivedMeta } from "../derived-meta.js";
import type { SessionState } from "../session-state-extractor.js";

interface MinimalMemoryManager {
  sessionSnapshot?(params: { snapshot: unknown }): unknown;
  sessionGetLatest?(params?: { sessionId?: string }): unknown;
  sessionClose?(params: { sessionId: string }): unknown;
  sessionGetUnclosed?(params?: Record<string, never>): unknown;
}

/**
 * v5.9.0: Logger interface for detailed checkpoint logging
 */
interface CheckpointLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

/**
 * Default console logger implementation
 */
const defaultLogger: CheckpointLogger = {
  info: (msg, data) => console.log(`[CheckpointManager] INFO: ${msg}`, data || ""),
  warn: (msg, data) => console.warn(`[CheckpointManager] WARN: ${msg}`, data || ""),
  error: (msg, data) => console.error(`[CheckpointManager] ERROR: ${msg}`, data || ""),
};

// ── v6.23.0 recovery injection bounds (A-1/A-4, R-9) ────────────────────────
// Quota lives at the PRODUCTION point (this file): both injection paths in
// engine.ts only carry the string. Defaults per iteration-planning; invalid
// values (<=0 / NaN / non-number) resolve to defaults, never to "unlimited".
export const DEFAULT_RECOVERY_LIMITS = {
  maxSessions: 3,
  maxItemChars: 600,
  maxTotalChars: 2000,
} as const;

/** Design §Q1: single marker, appended at every field/block truncation. */
export const TRUNCATION_MARKER = "… (truncated)";
/** Multi-block separator (unchanged since v5.x — the injection format contract). */
const RECOVERY_BLOCK_SEP = "\n\n---\n\n";
/** Room reserved for the omission note inside the total-char cap. */
const OMISSION_NOTE_RESERVE = 64;

function resolveLimit(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * v6.23.0 A-4: the shared injection-time defense line. NOT the quota (A-1
 * already capped production) — it is the alarm for any future producer that
 * builds a recovery string without going through getRecoveryContext.
 * Pure function so unit tests can pin it without a manager.
 */
export function assertRecoveryWithinBounds(
  text: string | null | undefined,
  maxTotalChars: number,
): { ok: boolean; length: number } {
  const length = typeof text === "string" ? text.length : 0;
  if (length === 0) return { ok: true, length: 0 };
  return { ok: length <= resolveLimit(maxTotalChars, DEFAULT_RECOVERY_LIMITS.maxTotalChars), length };
}

/**
 * v6.23.0: truncate to `limit` INCLUDING the marker, cutting on a
 * whitespace boundary (never mid-word). Only when the window holds no
 * whitespace at all (one giant token) is a hard cut allowed.
 */
function truncateAtBoundary(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const budget = Math.max(1, limit - TRUNCATION_MARKER.length);
  let cut = text.lastIndexOf("\n", budget);
  if (cut <= 0) cut = text.lastIndexOf(" ", budget);
  if (cut <= 0) cut = budget;
  return text.slice(0, cut).replace(/\s+$/, "") + TRUNCATION_MARKER;
}

export class CheckpointManager {
  private _config: CheckpointConfig;
  private _turnCounter = 0;
  private _pendingRecovery: string | null = null;
  private _logger: CheckpointLogger;
  private _lastCheckpointTime: number = 0;
  private _checkpointCount: number = 0;

  constructor(
    private _manager: MinimalMemoryManager,
    config?: Partial<CheckpointConfig>,
    private _getSessionState?: () => SessionState | null,
    logger?: CheckpointLogger,
  ) {
    this._config = {
      mode: "every_turn",
      interval: 1,
      maxRecoveryAgeHours: 48,
      ...config,
      // v6.23.0: resolve every quota field to a positive number NOW so the
      // read path never does `undefined` arithmetic (T-7b/T-7c contract).
      recoveryLimits: {
        maxSessions: resolveLimit(config?.recoveryLimits?.maxSessions, DEFAULT_RECOVERY_LIMITS.maxSessions),
        maxItemChars: resolveLimit(config?.recoveryLimits?.maxItemChars, DEFAULT_RECOVERY_LIMITS.maxItemChars),
        maxTotalChars: resolveLimit(config?.recoveryLimits?.maxTotalChars, DEFAULT_RECOVERY_LIMITS.maxTotalChars),
      },
    };
    this._logger = logger ?? defaultLogger;
  }

  /** Feature detection: is claw-mem >= v6.27.0 available? */
  get supported(): boolean {
    const hasSessionSnapshot = typeof this._manager.sessionSnapshot === "function";
    const hasSessionGetUnclosed = typeof this._manager.sessionGetUnclosed === "function";
    return hasSessionSnapshot && hasSessionGetUnclosed;
  }

  /** v5.9.0: Get checkpoint statistics */
  get stats(): { checkpointCount: number; lastCheckpointTime: number; mode: string } {
    return {
      checkpointCount: this._checkpointCount,
      lastCheckpointTime: this._lastCheckpointTime,
      mode: this._config.mode,
    };
  }

  /** Create snapshot from current SessionState. No-op if unsupported or disabled. */
  checkpoint(sessionState?: SessionState | null): boolean {
    if (!this.supported) {
      this._logger.info("checkpoint skipped - not supported");
      return false;
    }

    if (this._config.mode === "disabled") {
      this._logger.info("checkpoint skipped - mode is disabled");
      return false;
    }

    const state = sessionState ?? this._getSessionState?.();
    if (!state) {
      this._logger.warn("checkpoint skipped - no session state available");
      return false;
    }

    if (this._config.mode === "every_n_turns") {
      this._turnCounter++;
      if (this._turnCounter < this._config.interval) {
        return false;
      }
      this._turnCounter = 0;
    }

    try {
      const snapshot: SessionSnapshot = this.buildSnapshot(state);

      // v5.9.0: Detailed logging before snapshot
      this._logger.info("saving session snapshot", {
        sessionId: snapshot.sessionId,
        turnCount: snapshot.turnCount,
        currentTopic: snapshot.currentTopic,
      });

      this._manager.sessionSnapshot!({ snapshot });

      this._checkpointCount++;
      this._lastCheckpointTime = Date.now();

      this._logger.info("snapshot stored", {
        checkpointCount: this._checkpointCount,
      });

      return true;
    } catch (error) {
      // v5.9.0: Detailed error logging instead of silent catch
      const errorMsg = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;

      this._logger.error("snapshot storage failed", {
        error: errorMsg,
        stack: errorStack,
        sessionId: state.sessionId,
      });
      return false;
    }
  }

  /** Fetch unclosed sessions and format recovery context. No-op if unsupported.
   * v5.11.3: Accept optional currentSessionId to filter out the session that was
   * just opened (so it is not treated as an interrupted session to recover from).
   */
  async getRecoveryContext(currentSessionId?: string): Promise<string | null> {
    if (!this.supported) {
      this._logger.warn("getRecoveryContext skipped - not supported");
      return null;
    }

    try {
      this._logger.info("fetching unclosed sessions for recovery", { currentSessionId });

      const result = (await this._manager.sessionGetUnclosed!()) as { sessions?: SessionSnapshot[] } | undefined;
      const allUnclosed = result?.sessions ?? [];

      // v5.11.3: Filter out the current session so it is not injected as its own recovery context.
      const notCurrent = currentSessionId
        ? allUnclosed.filter((s) => s.sessionId !== currentSessionId)
        : allUnclosed;

      // v6.23.0 R-10 (dead-config resurrection, ruling R1: default 48h):
      // a snapshot whose lastActiveAt is older than the TTL is treated as a
      // leaked entry and dropped. Missing lastActiveAt => oldest => dropped.
      const maxAgeMs = resolveLimit(this._config.maxRecoveryAgeHours, 48) * 3600_000;
      const ttlCutoff = Date.now() - maxAgeMs;
      let droppedByTtl = 0;
      const inWindow: SessionSnapshot[] = [];
      for (const s of notCurrent) {
        if ((s.lastActiveAt ?? 0) < ttlCutoff) droppedByTtl++;
        else inWindow.push(s);
      }

      // v6.23.0 A-1: newest-first, then take at most maxSessions. Sorting by
      // the numeric lastActiveAt (live-verified number) — NOT the recap
      // timestamp string bug (that is the separate claw-ctx-recap-timestamp ticket).
      // re-resolve defensively (constructor already does; this keeps the read
      // path total even if a caller mutated the config object)
      const rawLimits = this._config.recoveryLimits;
      const limits = {
        maxSessions: resolveLimit(rawLimits?.maxSessions, DEFAULT_RECOVERY_LIMITS.maxSessions),
        maxItemChars: resolveLimit(rawLimits?.maxItemChars, DEFAULT_RECOVERY_LIMITS.maxItemChars),
        maxTotalChars: resolveLimit(rawLimits?.maxTotalChars, DEFAULT_RECOVERY_LIMITS.maxTotalChars),
      };
      const sorted = inWindow.slice().sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
      const picked = sorted.slice(0, limits.maxSessions);
      const droppedByQuota = Math.max(0, sorted.length - picked.length);

      this._logger.info("unclosed sessions found", {
        count: inWindow.length,
        totalBeforeFilter: allUnclosed.length,
        filteredOut: allUnclosed.length - inWindow.length,
        droppedByTtl,          // V-3 counter 1
        droppedByQuota,        // V-3 counter 2
      });

      if (picked.length === 0) {
        this._logger.info("no unclosed sessions to recover", { droppedByTtl, droppedByQuota });
        return null;
      }

      // per-block cap happens in formatRecovery; join, then a total-length cap
      // that drops whole blocks at the "---" boundary so a session is never
      // half-shown (整块进出).
      let ctx = picked
        .map((s) => this.formatRecovery(s))
        .join(RECOVERY_BLOCK_SEP);

      let shownBlocks = picked.length;
      if (ctx.length > limits.maxTotalChars) {
        const budget = Math.max(0, limits.maxTotalChars - OMISSION_NOTE_RESERVE);
        const cut = ctx.lastIndexOf(RECOVERY_BLOCK_SEP, budget);
        const head = cut > 0 ? ctx.slice(0, cut) : ctx.slice(0, budget);
        shownBlocks = cut > 0 ? head.split(RECOVERY_BLOCK_SEP).length : 1;
        const omitted = picked.length - shownBlocks;
        ctx = head + RECOVERY_BLOCK_SEP + `…(另有 ${omitted} 个未关闭会话未展示，配额 recoveryMaxTotalChars)`;
      }
      this._pendingRecovery = ctx;

      this._logger.info("recovery context prepared", {
        length: ctx.length,
        sessionCount: shownBlocks,
        pickedCount: picked.length,
        droppedByTtl,
        droppedByQuota,
        quotaTruncatedByTotal: ctx.length <= limits.maxTotalChars ? 0 : 1,
      });

      return ctx;
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      this._logger.error("getRecoveryContext failed", {
        error: errorMsg,
      });
      return null;
    }
  }

  /** Bootstrap pre-fetch: load recovery context and cache for synchronous injection.
   * v5.11.3: Pass sessionId to filter out the current session from recovery candidates.
   */
  async bootstrap(sessionId: string): Promise<void> {
    this._logger.info("bootstrap started", { sessionId });
    this._pendingRecovery = await this.getRecoveryContext(sessionId);
    this._logger.info("bootstrap completed", {
      hasRecoveryContext: this._pendingRecovery !== null,
    });
  }

  /** Synchronously get cached recovery context. Returns null if nothing cached. */
  consumeRecovery(): string | null {
    const ctx = this._pendingRecovery;
    this._pendingRecovery = null;

    if (ctx) {
      this._logger.info("recovery context consumed", { length: ctx.length });
    } else {
      this._logger.info("no recovery context to consume");
    }

    return ctx;
  }

  /** Mark session as closed. No-op if unsupported. */
  async closeSession(sessionId: string): Promise<boolean> {
    if (!this.supported) {
      this._logger.warn("closeSession skipped - not supported");
      return false;
    }

    try {
      this._logger.info("closing session", { sessionId });

      const result = await this._manager.sessionClose!({ sessionId }) as { closed?: boolean } | undefined;
      const closed = result?.closed === true;

      if (closed) {
        this._logger.info("session closed successfully", { sessionId });
      } else {
        this._logger.warn("session close returned unexpected result", {
          sessionId,
          result: JSON.stringify(result),
        });
      }

      return closed;
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      this._logger.error("closeSession failed", {
        sessionId,
        error: errorMsg,
      });
      return false;
    }
  }

  // ——— private ———

  private buildSnapshot(state: SessionState): SessionSnapshot {
    const topTopics = [...state.topics]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 3);
    const topDecisions = state.decisions.slice(-3);
    const topEntities = state.entities
      .slice(0, 5)
      .map((e) => e.name);

    // v5.11.4: Extract pending items from decisions (user/team actor, high confidence)
    // Matches SummaryGenerator logic for pendingTasks extraction
    const pendingItems = state.decisions
      .filter((d) => (d.actor === "user" || d.actor === "team") && d.confidence >= 0.6)
      .slice(0, 5)
      .map((d) => d.description.length > 100 ? d.description.slice(0, 97) + "..." : d.description);

    return {
      sessionId: state.sessionId,
      startedAt: (state as any).startedAt ?? state.lastUpdated,
      lastActiveAt: Date.now(),
      turnCount: state.messageCount,
      currentTopic: topTopics.map((t) => t.label).join(", ") || "unknown",
      recentDecisions: topDecisions.map((d) => d.description),
      pendingItems,
      keyEntities: topEntities,
      isClosed: false,
      // v6.14.1 channel separation: lineage face (derived snapshot).
      derived: makeDerivedMeta({
        derivedBy: "checkpoint",
        sourceSessionId: state.sessionId,
      }),
    };
  }

  private formatRecovery(s: SessionSnapshot): string {
    // v6.23.0 R-9: field-level pre-caps keep any single decision/task from
    // eating the whole block; the block-level cap then guarantees the limit.
    const itemMax = resolveLimit(this._config.recoveryLimits?.maxItemChars, DEFAULT_RECOVERY_LIMITS.maxItemChars);
    const fieldMax = Math.min(200, Math.max(40, itemMax));
    const cap = (v: string): string => truncateAtBoundary(v, fieldMax);
    const lines: string[] = ["[Session Recovery]"];
    lines.push(`⚠️ Your previous session was interrupted unexpectedly.`);
    lines.push(`Here's where you left off:`);
    lines.push("");
    lines.push(`**Topic**: ${cap(s.currentTopic ?? "")}`);
    if (s.activeTask) {
      lines.push(`**Active Task**: ${cap(s.activeTask.description ?? "")}`);
      lines.push(`**Progress**: ${cap(s.activeTask.progress ?? "")}`);
    }
    if (s.recentDecisions.length) {
      lines.push("**Key Decisions**:");
      s.recentDecisions.slice(0, 3).forEach((d) => lines.push(`- ${cap(d)}`));
    }
    if (s.pendingItems.length) {
      lines.push("**Pending Items**:");
      s.pendingItems.slice(0, 5).forEach((p) => lines.push(`- ${cap(p)}`));
    }
    lines.push(`**Last Active**: ${new Date(s.lastActiveAt).toISOString()}`);
    return truncateAtBoundary(lines.join("\n"), itemMax);
  }
}
