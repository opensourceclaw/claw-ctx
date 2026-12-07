import { describe, it, expect, vi } from 'vitest';

// Level-1 unit test for the v6.18.0 keep-set floor. It deliberately does not
// construct a ClawContextEngine: compaction on a real engine pulls claw-mem and
// the checkpoint manager, which makes this class of test hang in this workspace.
// Engine-level behavior is covered by tests/engine.test.ts (compact block).
vi.mock('../../../claw-mem/dist/memory_manager', () => ({
  getMemoryManager: () => ({
    sessionId: '',
    store: vi.fn(),
    search: vi.fn().mockReturnValue([]),
    injectConstitution: vi.fn(),
  }),
  MemoryManager: class {},
}));

import { selectNewestWithinBudget, resolveKeepConfig, DEFAULT_KEEP_CONFIG } from '../../src/compaction-config';

describe('selectNewestWithinBudget — v6.18.0 keep-set floor', () => {
  it('keeps the newest message even when it alone exceeds the keep budget', () => {
    const cfg = resolveKeepConfig();
    // budget = 1000 * 0.4 = 400; newest message is 900
    const sel = selectNewestWithinBudget([100, 100, 900], 1000, cfg);
    // floor=2 → the two newest are guaranteed; the 3rd still fits the count
    // cap (the loop stops on budget only when keep.length >= floor).
    expect(sel.indices).toEqual([1, 2]);
    expect(sel.floorOverBudget).toBe(true);
  });

  it('keeps floor messages beyond the budget when they still fit the count cap', () => {
    const cfg = resolveKeepConfig();
    const sel = selectNewestWithinBudget([10, 300, 300, 300], 1000, cfg);
    // budget 400: newest 300 fits; adding another 300 exceeds budget but floor=2
    expect(sel.indices).toEqual([2, 3]);
    expect(sel.floorOverBudget).toBe(true);
  });

  it('is unchanged when the budget can hold the newest messages', () => {
    const cfg = resolveKeepConfig();
    const sel = selectNewestWithinBudget([100, 100, 100], 1000, cfg);
    expect(sel.indices).toEqual([0, 1, 2]);
    expect(sel.floorOverBudget).toBe(false);
    expect(sel.budgetLimited).toBe(false);
  });

  it('never returns an empty keep set for a non-empty transcript', () => {
    const cfg = resolveKeepConfig();
    for (const target of [0, 1, 50, 400]) {
      const sel = selectNewestWithinBudget([10, 10, 10], target, cfg);
      expect(sel.indices.length).toBeGreaterThan(0);
    }
  });
});

describe('DEFAULT_KEEP_CONFIG stays the documented policy', () => {
  it('is the dual constraint from §5.1.0', () => {
    expect(DEFAULT_KEEP_CONFIG).toEqual({ minKeep: 20, keepBudgetRatio: 0.4, minKeepFloor: 2 });
  });
});
