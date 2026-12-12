/**
 * claw-ctx — Context Engine for OpenClaw
 *
 * Copyright 2026 Peter Cheng
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * claw-ctx session-resume module — SessionResumeManager
 *
 * Three-phase orchestrator for session continuity:
 *   bootstrap → load history
 *   assemble  → inject history context
 *   afterTurn → generate and store session summary
 *
 * v1.0.0: Initial implementation
 */

import type { SessionResumeConfig, HistoryLoadResult, SessionSummary, RecapLoadResult } from "./types.js";
import { DEFAULT_SESSION_RESUME_CONFIG } from "./types.js";
import { SummaryGenerator } from "./summary-generator.js";
import { HistoryLoader } from "./history-loader.js";
import { RecapLoader } from "./recap-loader.js";
import { makeDerivedMeta } from "../derived-meta.js";

// Minimal MemoryManager interface (duck-typed to match claw-mem)
interface MemoryManager {
  search(query: string, opts?: any, topK?: number): Promise<Array<{ content: string; score: number; tags?: string[]; id?: string; timestamp?: number }>>;
  store(content: string, type: string, tags?: string[], metadata?: Record<string, any>): Promise<any>;
  // v5.1.0: Checkpoint/snapshot methods (claw-mem >= v6.27.0)
  sessionSnapshot?(params: { snapshot: unknown }): Promise<{ stored: boolean; id: string }>;
  sessionGetLatest?(params?: { sessionId?: string }): Promise<unknown>;
  sessionClose?(params: { sessionId: string }): Promise<{ closed: boolean }>;
  sessionGetUnclosed?(params?: Record<string, never>): Promise<{ sessions: unknown[] }>;
}

/** v6.20.3: LRU bound for the per-session recap-shown map (Vision §二.2, cap fixed at 512). */
const RECAP_SHOWN_LRU_CAP = 512;

export class SessionResumeManager {
  private _manager: MemoryManager;
  private _config: SessionResumeConfig;
  private _history: HistoryLoadResult | null = null;
  private _recap: RecapLoadResult | null = null;
  // v6.20.2 (recap-once): one-shot consumption flag, mirroring the checkpoint
  // path's consumeRecovery() semantics. The recap describes the PREVIOUS
  // session; re-showing it on every turn was Peter's reported defect.
  private _recapEmitted = false;
  // v6.20.3 (recap-shown-map): the host calls engine.bootstrap() EVERY turn
  // (receipt E-1/E-2), which re-arms _recapEmitted each turn — so one-shot per
  // lifecycle was not enough. This process-level map remembers which sessions
  // have already seen their recap. It must survive reset()/bootstrap():
  // that survival IS the 6.20.3 vs 6.20.2 boundary.
  // Bounded LRU, cap 512 (Vision P1): the host never calls context-engine
  // closeSession (receipt E-3), so there is no cleanup hook — eviction is the
  // only bound, and it fails OPEN (an evicted session may see its recap once
  // more) because permanent amnesia for long-lived sessions would be worse.
  // Lesson referenced: engine.ts:474 `_resumeBootstrapped` is the same shape
  // as an UNBOUNDED Set — out of this ticket's scope, fixed-by-construction here.
  // Q4 fact-of-record: recap continuity is once-per-session within the process;
  // the cross-session continuity surface belongs to storeOnEveryTurn, whose
  // bounding is handed to the 6.21.x design ticket (orthogonal to injection).
  private _recapShown = new Map<string, true>();
  private _recapSessionId: string | null = null;
  private _generator: SummaryGenerator;

  constructor(manager: MemoryManager, config?: Partial<SessionResumeConfig>) {
    this._manager = manager;
    this._config = { ...DEFAULT_SESSION_RESUME_CONFIG, ...config };
    this._generator = new SummaryGenerator();
  }

  /**
   * Phase 1: bootstrap — load history from claw-mem.
   * v5.7.0: Also loads recap when injectMode="recap".
   */
  async bootstrap(sessionId: string): Promise<{ historyLoaded: boolean; sessionCount: number }> {
    try {
      // v5.7.0: Load recap if injectMode is "recap"
      if (this._config.injectMode === "recap") {
        const recapLoader = new RecapLoader(this._manager);
        this._recap = await recapLoader.load(sessionId);
        // v6.20.2: a fresh load re-arms exactly one injection (covers manager
        // reuse across sessionIds, where reset() is not explicitly called).
        this._recapEmitted = false;
        // v6.20.3: which session the currently-loaded recap belongs to —
        // NEVER reset here: _recapShown is process-level on purpose.
        this._recapSessionId = sessionId;
        return {
          historyLoaded: this._recap?.recap !== null,
          sessionCount: this._recap?.recap ? 1 : 0,
        };
      }

      // Original history loading for other modes
      const loader = new HistoryLoader(this._manager, this._config);
      this._history = await loader.load(sessionId);
      return {
        historyLoaded: this._history.entries.length > 0,
        sessionCount: this._history.entries.length,
      };
    } catch (e) {
      this._history = null;
      this._recap = null;
      return { historyLoaded: false, sessionCount: 0 };
    }
  }

  /**
   * Phase 2: assemble — format history as systemPromptAddition section.
   * Returns null if no history or injectMode is disabled.
   * v5.7.0: Returns recap if injectMode="recap".
   */
  assemble(): string | null {
    if (this._config.injectMode === "disabled") return null;

    // v5.7.0: Return recap for recap mode
    // v6.17.3: Single-line section — no prose wrapper, no newlines.
    if (this._config.injectMode === "recap") {
      if (!this._recap || !this._recap.formatted) return null;
      if (this._recapEmitted) return null; // v6.20.2 same-lifecycle one-shot (checked first, Vision Q5)
      // v6.20.3: process-level once-per-session (checked second).
      if (this._recapSessionId !== null && this._recapShown.has(this._recapSessionId)) return null;
      this._recapEmitted = true;
      if (this._recapSessionId !== null) this._markRecapShown(this._recapSessionId);
      return `[Session Recap] ${this._recap.formatted}`;
    }

    // Original assembly for full/compact modes
    if (!this._history || this._history.entries.length === 0) return null;
    if (!this._history.formatted) return null;

    return [
      "[Session History]",
      "The following summarizes recent sessions for continuity:",
      "",
      this._history.formatted,
      "",
      "Use this context to maintain continuity across sessions.",
    ].join("\n");
  }

  /**
   * Phase 3: afterTurn — generate and store session summary.
   */
  async afterTurn(
    sessionId: string,
    messages: Array<{ role?: string; content: string; id?: string }>,
    sessionState?: { entities: Array<{ name: string; type: string; mentions: number; firstSeen: string }>; decisions: Array<{ description: string; actor: string; confidence: number; context: string }>; topics: Array<{ label: string; weight: number; firstMentioned: number }> } | null,
  ): Promise<{ stored: boolean; summary: SessionSummary | null }> {
    if (!this._config.storeOnEveryTurn) {
      return { stored: false, summary: null };
    }
    if (messages.length < 3) {
      return { stored: false, summary: null };
    }

    try {
      const summary = this._generator.generate(messages, sessionId, sessionState as any);
      // v6.14.1 channel separation: lineage face (derived, read-only).
      summary.derived = makeDerivedMeta({
        derivedBy: "session-summary",
        sourceSessionId: sessionId,
        sourceEntryIds: messages.map((message) => message.id),
      });
      await this._manager.store(
        JSON.stringify(summary),
        "episodic",
        ["session_summary", "continuity"],
        { sessionId, timestamp: summary.timestamp, messageCount: summary.messageCount },
      );
      return { stored: true, summary };
    } catch {
      return { stored: false, summary: null };
    }
  }

  /** Get loaded history, if any. */
  getHistory(): HistoryLoadResult | null {
    return this._history;
  }

  /** Get current config. */
  getConfig(): Readonly<SessionResumeConfig> {
    return { ...this._config };
  }

  /** Update config. */
  updateConfig(config: Partial<SessionResumeConfig>): void {
    this._config = { ...this._config, ...config };
  }

  /** Reset state. */
  reset(): void {
    this._history = null;
    this._recap = null;
    this._recapEmitted = false; // v6.20.2: re-arm on explicit reset
    // v6.20.3: _recapShown deliberately NOT cleared — process-level survival
    // across reset/bootstrap is the whole point of this ticket.
  }

  /** Map insertion order IS the LRU order; touch on re-show, evict oldest past cap. */
  private _markRecapShown(sessionId: string): void {
    this._recapShown.delete(sessionId); // refresh position (re-show after eviction)
    this._recapShown.set(sessionId, true);
    while (this._recapShown.size > RECAP_SHOWN_LRU_CAP) {
      const oldest = this._recapShown.keys().next().value;
      if (oldest === undefined) break;
      this._recapShown.delete(oldest); // fail-open: evicted sessions may show once again
    }
  }

  /**
   * v5.6.0: Get the MemoryManager instance.
   * Used by engine.ts to create HistoryLoader + ContextAssembler.
   */
  getManager(): MemoryManager {
    return this._manager;
  }
}
