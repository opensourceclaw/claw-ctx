/**
 * claw-ctx — Optimizer Observer
 *
 * Integrates with claw-obs for observability.
 * Emits events for strategy usage, performance metrics, and cache stats.
 *
 * v5.16.1: Initial implementation
 */

import type { OptimizationStrategy } from "../model-profile.js";
import type { CompactReason } from "../compaction-brief.js";

/**
 * v6.9.0: Compaction event payloads (ADR-4, design §5.1).
 * Event name + payload fields form the contract with claw-obs consumers.
 */
export interface CompactionCompletedEventData {
  timestamp: number;
  sessionId: string;
  triggerReason: "explicit" | "auto" | "force";
  tokensBefore: number;
  /**
   * S2b B-1: optional since v6.20.0 — when the delegate omits it, the key is
   * ABSENT from the event. Consumers must treat missing as "unknown"; it must
   * never be filled from tokensBefore (that substitution was the v6.19.2 lie).
   */
  tokensAfter?: number;
  removedMessages: number;
  keptMessages: number;
  durationMs: number;
  digestRounds?: number;
  digestTokens?: number;
  /** false when the compaction was answered in-memory only (e.g. sqlite-only session). */
  persisted?: boolean;
  /** where the in-memory decision came from (e.g. "sqlite_only"). */
  source?: string;
  /** the effective in-memory budget the decision was made against. */
  effectiveBudget?: number;
  /**
   * v6.20.0 F1: host trigger attribution, runtimeContext.forceReason ?? trigger.
   * S2b B-3 value domain (host-measured, not free text): queued path yields
   * "preflight_required" | "manual" | undefined; the recovery path yields its
   * runtimeContext.trigger value ("budget" | "overflow" | …) instead.
   */
  triggerSource?: string;
  /** v6.25.0 (WI-1): caller-declared reason / optional note (present only when supplied). */
  reason?: CompactReason;
  note?: string;
}

export interface CompactionSkippedEventData {
  timestamp: number;
  sessionId: string;
  triggerReason: "explicit" | "auto" | "force";
  reason: string;
  tokensBefore: number;
  /** v6.25.0 (WI-1): caller-declared reason / optional note (present only when supplied). */
  callerReason?: CompactReason;
  note?: string;
}

/**
 * Event types emitted by OptimizerObserver
 */
export interface OptimizerEvents {
  "ctx.strategy.used": { strategy: OptimizationStrategy; modelId: string; timestamp: number };
  "ctx.optimize.duration": { duration: number; modelId: string; timestamp: number };
  "ctx.cache.result": { hit: boolean; modelId?: string; timestamp: number };
  "ctx.tokens.saved": { tokens: number; modelId?: string; timestamp: number };
  "ctx.budget.allocated": { modelId: string; totalBudget: number; stable: number; dynamic: number; reserve: number; timestamp: number };
  "ctx.compression.triggered": { modelId: string; tokensBefore: number; threshold: number; timestamp: number };
  "ctx.compaction.completed": CompactionCompletedEventData;
  "ctx.compaction.skipped": CompactionSkippedEventData;
}

export type OptimizerEventName = keyof OptimizerEvents;
export type OptimizerEventData<E extends OptimizerEventName> = OptimizerEvents[E];

/**
 * EventBus interface (compatible with claw-obs EventBus)
 */
export interface IEventBus {
  emit(event: string, data: unknown): void;
  on?(event: string, listener: (data: unknown) => void): void;
  off?(event: string, listener: (data: unknown) => void): void;
}

/**
 * No-op event bus for when claw-obs is not available
 */
class NoOpEventBus implements IEventBus {
  emit(_event: string, _data: unknown): void {}
}

/**
 * Optimizer Observer
 */
export class OptimizerObserver {
  private eventBus: IEventBus;
  private enabled: boolean = true;

  constructor(eventBus?: IEventBus) {
    this.eventBus = eventBus ?? this.tryLoadEventBus();
  }

  private tryLoadEventBus(): IEventBus {
    try {
      const clawObs = require("claw-obs");
      if (clawObs.EventBus) {
        return new clawObs.EventBus();
      }
    } catch {
      // claw-obs not available
    }
    return new NoOpEventBus();
  }

  setEventBus(eventBus: IEventBus): void {
    this.eventBus = eventBus;
  }

  getEventBus(): IEventBus {
    return this.eventBus;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  emitStrategyUsed(strategy: OptimizationStrategy, modelId: string): void {
    if (!this.enabled) return;
    this.eventBus.emit("ctx.strategy.used", { strategy, modelId, timestamp: Date.now() });
  }

  emitOptimizeDuration(duration: number, modelId: string): void {
    if (!this.enabled) return;
    this.eventBus.emit("ctx.optimize.duration", { duration, modelId, timestamp: Date.now() });
  }

  emitCacheResult(hit: boolean, modelId?: string): void {
    if (!this.enabled) return;
    this.eventBus.emit("ctx.cache.result", { hit, modelId, timestamp: Date.now() });
  }

  emitTokensSaved(tokens: number, modelId?: string): void {
    if (!this.enabled) return;
    this.eventBus.emit("ctx.tokens.saved", { tokens, modelId, timestamp: Date.now() });
  }

  emitBudgetAllocated(
    modelId: string,
    totalBudget: number,
    stable: number,
    dynamic: number,
    reserve: number
  ): void {
    if (!this.enabled) return;
    this.eventBus.emit("ctx.budget.allocated", {
      modelId, totalBudget, stable, dynamic, reserve, timestamp: Date.now()
    });
  }

  emitCompressionTriggered(modelId: string, tokensBefore: number, threshold: number): void {
    if (!this.enabled) return;
    this.eventBus.emit("ctx.compression.triggered", {
      modelId, tokensBefore, threshold, timestamp: Date.now()
    });
  }

  // v6.9.0: Compaction result events (ADR-4). Failure to emit must never
  // break the compaction flow, hence the try/catch around each emit.
  emitCompactionCompleted(data: Omit<CompactionCompletedEventData, "timestamp">): void {
    if (!this.enabled) return;
    try {
      this.eventBus.emit("ctx.compaction.completed", { ...data, timestamp: Date.now() });
    } catch {
      // observe only — never break compaction
    }
  }

  emitCompactionSkipped(data: Omit<CompactionSkippedEventData, "timestamp">): void {
    if (!this.enabled) return;
    try {
      this.eventBus.emit("ctx.compaction.skipped", { ...data, timestamp: Date.now() });
    } catch {
      // observe only — never break compaction
    }
  }

  emit<E extends OptimizerEventName>(event: E, data: OptimizerEventData<E>): void {
    if (!this.enabled) return;
    this.eventBus.emit(event, data);
  }
}

export const optimizerObserver = new OptimizerObserver();
