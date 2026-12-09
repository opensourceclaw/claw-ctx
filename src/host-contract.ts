/**
 * host-contract — storage-neutral compaction host contract subset (v6.20.0 S1).
 *
 * Declares ONLY the shapes this engine consumes from the OpenClaw host
 * (mirrors the host's measured d.ts — channel-core-CA8KOW9v.d.ts:4184-4205,
 * :4232-4285 — without importing the host's type package), and provides the
 * lazy feature probe `loadDelegate()` for `delegateCompactionToRuntime`.
 *
 * Rules (design §三.3, ticket task-friday-clawctx-v6.20.0-s1-20261209):
 * - The probe uses a DYNAMIC import only. A top-level static import of
 *   `openclaw/plugin-sdk/core` would crash plugin load on older hosts that
 *   predate that subpath; this module must never throw at load or probe time.
 * - `loadDelegate()` is idempotent: the first call probes, later calls return
 *   the cached value (function or undefined) without re-importing.
 * - Missing module / missing export / non-function export all collapse to
 *   `undefined` — callers treat undefined as "delegation unavailable".
 * - This module reads no host-runtime storage-backend key; the engine's
 *   branch signal is `sessionTarget` only (design E1/E3 measured the
 *   after-turn backend key absent on both compaction call paths).
 *
 * Copyright 2026 Peter Cheng — Licensed under Apache-2.0
 */

// ── Contract types (host-measured shapes, parameter semantics only) ──

/**
 * Storage-neutral runtime session target. Both host compaction call sites
 * (embedded-agent builder with its 3-level storePath fallback, and
 * compact.queued via projectQueuedCompactionSessionTarget) always carry it,
 * and storePath is always present on the current host.
 */
export interface ContextEngineSessionTarget {
  agentId?: string;
  sessionId?: string;
  sessionKey?: string;
  storePath?: string;
  threadId?: string | number;
}

/**
 * One branch-and-reappend replacement (host d.ts:4184). `message` is the
 * host's AgentMessage; kept opaque here — this engine only forwards requests.
 */
export interface TranscriptRewriteReplacement {
  /** Existing transcript entry id to replace on the active branch. */
  entryId: string;
  /** Replacement message content for that entry. */
  message: unknown;
}

/**
 * Transcript rewrite request handed to the runtime (host d.ts:4190; the
 * maintain-path capability — declared for contract completeness, NOT used by
 * the compaction path, which delegates instead).
 */
export interface TranscriptRewriteRequest {
  /** Message entry replacements to apply in one branch-and-reappend pass. */
  replacements: TranscriptRewriteReplacement[];
  /** Optional entry-id set that must cover every active-branch entry from the first replacement onward. */
  allowedRewriteSuffixEntryIds?: string[];
}

/** Result of a transcript rewrite request (host d.ts:4196). */
export interface TranscriptRewriteResult {
  /** Whether the active branch changed. */
  changed: boolean;
  /** Estimated bytes removed from the active branch message payloads. */
  bytesFreed: number;
  /** Number of transcript message entries rewritten. */
  rewrittenEntries: number;
  /** Optional reason when no rewrite occurred. */
  reason?: string;
}

/**
 * Input to the host's `delegateCompactionToRuntime` (delegate-BjR2TPyi.mjs,
 * destructured verbatim from that call site).
 *
 * ★ `runtimeContext` MUST be the SAME OBJECT REFERENCE the engine received:
 * the host indexes its compaction accounting recorder in a
 * WeakMap<runtimeContext, recorder> (compaction-accounting-bridge), so any
 * copy/spread silently loses the bookkeeping (Vision r2c2 F2).
 */
export interface CompactionDelegateParams {
  runtimeContext?: Record<string, unknown>;
  sessionTarget?: ContextEngineSessionTarget;
  agentId?: string;
  sessionKey?: string;
  sessionId: string;
  tokenBudget?: number;
  currentTokenCount?: number;
  force?: boolean;
  customInstructions?: string;
  abortSignal?: AbortSignal;
}

/**
 * Output of `delegateCompactionToRuntime`. ok × compacted separates the
 * three host outcomes: success-with-persistence (true/true), no-op
 * (true/false), failure (false/*).
 */
export interface CompactionDelegateResult {
  ok: boolean;
  compacted: boolean;
  reason?: string;
  result?: {
    summary?: string;
    firstKeptEntryId?: string;
    tokensBefore: number;
    tokensAfter?: number;
    details?: unknown;
    sessionId?: string;
    sessionTarget?: ContextEngineSessionTarget;
  };
}

/** Runtime-resolved signature of the host compaction delegate. */
export type CompactionDelegate = (params: CompactionDelegateParams) => Promise<CompactionDelegateResult>;

// ── Lazy feature probe ──

let _probed = false;
let _delegate: CompactionDelegate | undefined;

/**
 * Probe `openclaw/plugin-sdk/core` for `delegateCompactionToRuntime`.
 * Resolves to the function on hosts that export it, `undefined` otherwise.
 * Never throws; caches the first probe result (idempotent).
 */
export async function loadDelegate(): Promise<CompactionDelegate | undefined> {
  if (_probed) return _delegate;
  _probed = true;
  try {
    // Dynamic import ONLY: a static top-level import would break plugin load
    // on hosts predating this subpath (hard constraint, design §三.3).
    const mod = (await import("openclaw/plugin-sdk/core")) as {
      delegateCompactionToRuntime?: unknown;
    };
    const fn = mod.delegateCompactionToRuntime;
    _delegate = typeof fn === "function" ? (fn as CompactionDelegate) : undefined;
  } catch {
    _delegate = undefined;
  }
  return _delegate;
}

/**
 * Test-only seam (S4 ticket §四, pre-approved): force the probe outcome without
 * module mocking. Sets `_probed=true` so no real import happens afterwards;
 * tests reset by passing `undefined` in `afterEach`. Never call from production.
 */
export function __setDelegateForTest(d: CompactionDelegate | undefined): void {
  _probed = true;
  _delegate = d;
}
