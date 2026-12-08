/**
 * claw-ctx — M3.1 (task book §5.1): the single keep-set policy.
 *
 * Before this module the "keep the newest N messages" rule was hard-coded in
 * four places (`importance-scorer.ts`, `semantic-compressor.ts`, and two legacy
 * branches in `engine.ts`). They all used a bare count, so a tool-heavy keep set
 * could exceed the compaction target and the engine still reported
 * `compacted: true` — the "random" overflow defect was deterministic.
 *
 * The policy is a dual constraint:
 *   - at most `minKeep` messages (default 20, unchanged), and
 *   - at most `keepBudgetRatio × targetTokens` (default 0.4 — measured at the p90
 *     of "newest 20 messages" over 4,508 real messages, task book §5.1.0),
 * while never dropping below `minKeepFloor` newest messages (default 2) so the
 * transcript never collapses to a summary-only context.
 */

export interface KeepSetConfig {
  /** Maximum number of newest messages kept (count cap). Default 20. */
  minKeep: number;
  /** Maximum share of targetTokens the keep set may use. Default 0.4. */
  keepBudgetRatio: number;
  /** Hard bottom: never fewer newest messages than this. Default 2. */
  minKeepFloor: number;
}

export const DEFAULT_KEEP_CONFIG: KeepSetConfig = {
  minKeep: 20,
  keepBudgetRatio: 0.4,
  minKeepFloor: 2,
};

export function resolveKeepConfig(partial?: Partial<KeepSetConfig>): KeepSetConfig {
  return {
    minKeep: Math.max(1, partial?.minKeep ?? DEFAULT_KEEP_CONFIG.minKeep),
    keepBudgetRatio:
      typeof partial?.keepBudgetRatio === "number" && partial.keepBudgetRatio > 0 && partial.keepBudgetRatio <= 1
        ? partial.keepBudgetRatio
        : DEFAULT_KEEP_CONFIG.keepBudgetRatio,
    minKeepFloor: Math.max(1, partial?.minKeepFloor ?? DEFAULT_KEEP_CONFIG.minKeepFloor),
  };
}

export interface KeepSelection {
  /** Indices (plus `offset`) of the messages to keep, oldest → newest. */
  indices: number[];
  /** Tokens charged by the kept messages. */
  tokens: number;
  /** True when the budget (not the count cap) stopped the walk. */
  budgetLimited: boolean;
  /** True when the hard floor was reached with the budget already exhausted. */
  floorLimited: boolean;
  /**
   * v6.18.0: true when the newest message alone exceeds the keep-set budget.
   * `keepBudgetRatio × targetTokens` is a *preference*, not a hard cap; when it
   * cannot hold even one message, dropping every message is worse than keeping
   * the newest one over budget, so the walk adds it anyway.
   */
  floorOverBudget: boolean;
}

/**
 * Walk newest → oldest adding messages while the count cap and budget allow.
 * The keep set is always a contiguous newest suffix.
 *
 * `offset` lets chunked compressors add their chunk's base index without
 * translating the result back.
 */
export function selectNewestWithinBudget(
  msgTokens: readonly number[],
  targetTokens: number,
  config: KeepSetConfig,
  offset = 0,
): KeepSelection {
  const total = msgTokens.length;
  const maxKeep = Math.min(config.minKeep, total);
  const budget = Math.max(0, Math.floor(targetTokens * config.keepBudgetRatio));
  const floor = Math.min(config.minKeepFloor, total);
  const keep: number[] = [];
  let tokens = 0;
  let budgetLimited = false;
  let floorLimited = false;
  let floorOverBudget = false;

  for (let i = total - 1; i >= 0 && keep.length < maxKeep; i--) {
    const t = Math.max(0, msgTokens[i] ?? 0);
    if (tokens + t > budget && keep.length >= floor) {
      budgetLimited = true;
      break;
    }
    // v6.18.0: the hard floor wins over the budget preference. Before this,
    // a newest message larger than the budget left the keep set EMPTY while
    // still reporting a successful compaction — the transcript then held only
    // a summary, the model lost the conversation it was answering, and the
    // next request was re-estimated from an empty window (observed live:
    // mid-turn valve firing 50× and then a genuine context overflow).
    if (tokens + t > budget) floorOverBudget = true;
    keep.push(i + offset);
    tokens += t;
    if (tokens > budget && keep.length >= floor) floorLimited = true;
  }

  keep.reverse();
  return { indices: keep, tokens, budgetLimited, floorLimited, floorOverBudget };
}
