/**
 * claw-ctx — M4 (task book §6): estimate calibration against the provider truth.
 *
 * THE ONLY CORRECTION LOOP
 * ------------------------
 * §3.1.0 keeps exactly one absolute estimator (`request-budget.ts`, host-aligned)
 * and one relative estimator (`engine.estimateTokens`, tiktoken). The correction
 * between "what we estimated" and "what the provider actually billed" is applied
 * here — a single multiplicative factor on the request-level estimate. No third
 * estimator, no per-category factors: behaviour has to stay predictable.
 *
 * TERMS (task book §3.1.0, uniform across the codebase)
 * ----------------------------------------------------
 *   factor = actual / estimated
 *
 *   factor < 1  ⇒ the estimator over-estimates (host caliber does: mean 1.265,
 *                 toolResult-dense 1.881) ⇒ we compact earlier than necessary.
 *   factor > 1  ⇒ the estimator under-estimates ⇒ compaction must fire EARLIER.
 *
 * "hostRatio" is deliberately not a thing; do not reintroduce it.
 *
 * DATA SOURCE
 * -----------
 * The host passes the provider-reported prompt tokens for the last call as
 * `runtimeContext.currentTokenCount` (dist/context-engine-lifecycle-*.mjs →
 * `deriveContextPromptTokens({ lastCallUsage })`). Read it only when it is a
 * finite number > 0; anything else means "unknown", and unknown never moves the
 * factor (we do not invent observations).
 */

/**
 * Clamped, EMA-smoothed correction factor, tracked per session.
 *
 * Values are the task book §6.2.0 finals (4,571-message measurement, Vision
 * round-3 confirmed; ADR-002 D-4): α = 0.5, MIN = 0.5 (toolResult-dense
 * sessions sit at ≈0.53), MAX = 1.5.
 *
 * Corpus aggregates land in factor ∈ [0.53, 0.79]; individual CJK-mixed
 * samples reach ~1.15, still far below MAX. The upper bound is a guard
 * against a host that starts under-estimating, not a calibration target.
 */
export class EstimateCalibration {
  /** EMA weight for the newest observation. */
  static readonly ALPHA = 0.5;
  /** Lowest factor we will ever apply. */
  static readonly MIN = 0.5;
  /** Highest factor we will ever apply. */
  static readonly MAX = 1.5;
  /** Factor used before any observation (and the fallback for unknown sessions). */
  static readonly NEUTRAL = 1;

  private bySession = new Map<string, number>();

  /**
   * Feed one (actual, estimated) pair. Returns the new factor.
   * Invalid inputs (non-finite, ≤ 0, missing session) are ignored — an
   * observation we cannot trust must not be invented.
   */
  observe(sessionId: string, actual: number, estimated: number): number {
    const prev = this.factor(sessionId);
    if (typeof sessionId !== "string" || sessionId === "") return prev;
    if (!Number.isFinite(actual) || actual <= 0) return prev;
    if (!Number.isFinite(estimated) || estimated <= 0) return prev;

    const ratio = actual / estimated;
    if (!Number.isFinite(ratio) || ratio <= 0) return prev;

    const next = EstimateCalibration.ALPHA * ratio + (1 - EstimateCalibration.ALPHA) * prev;
    const clamped = EstimateCalibration.clamp(next);
    this.bySession.set(sessionId, clamped);
    return clamped;
  }

  /** Current factor for a session (1 = uncalibrated). */
  factor(sessionId: string): number {
    const value = this.bySession.get(sessionId);
    return value === undefined ? EstimateCalibration.NEUTRAL : value;
  }

  /** Has this session been calibrated at least once? */
  has(sessionId: string): boolean {
    return this.bySession.has(sessionId);
  }

  /** Forget a session (host reset / new session). */
  reset(sessionId: string): void {
    this.bySession.delete(sessionId);
  }

  /** Clamp into [MIN, MAX]; non-finite collapses to NEUTRAL. */
  static clamp(value: number): number {
    if (!Number.isFinite(value)) return EstimateCalibration.NEUTRAL;
    return Math.min(EstimateCalibration.MAX, Math.max(EstimateCalibration.MIN, value));
  }
}

/**
 * Read the provider-reported prompt tokens out of the host runtime context.
 * Returns 0 for "unknown" — never a guess.
 */
export function readReportedPromptTokens(runtimeContext: unknown): number {
  if (typeof runtimeContext !== "object" || runtimeContext === null) return 0;
  const raw = (runtimeContext as { currentTokenCount?: unknown }).currentTokenCount;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
}
