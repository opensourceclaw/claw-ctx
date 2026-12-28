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
 * claw-ctx v5.1.0 — Context Engine
 *
 * Standalone Context Engine plugin. Uses claw-mem MemoryManager for storage/retrieval.
 * v2.0.0 adds: C2 confidence gating, RL experience injection, governance signal pass-through.
 * v3.0.0 adds: cross-domain signal injection, token budget management.
 */
import * as fs from "fs";
import * as path from "path";
import { createHash } from "node:crypto";
import { createRequire } from "module";
import { ConfidenceGate, type ConfidenceMode, type ConfidenceReport } from "./confidence_gate.js";
import { loadDelegate, type CompactionDelegateResult, type ContextEngineSessionTarget } from "./host-contract.js";

// Graceful claw-mem import — works locally (sibling dir) and in CI (npm package)
const _require = createRequire(import.meta.url);
let _clawMem: any = null;
let getMemoryManager: any;
type MemoryManager = any;
try {
  _clawMem = _require("claw-mem");
  getMemoryManager = _clawMem.getMemoryManager;
} catch {
  try {
    // Sibling-checkout fallback. `src/engine.ts` (ts) and `dist/src/engine.js`
    // sit at different depths (the 2026-12-27 openclaw_plugin layout moved the
    // output one level down), so try the shallow path then the deep one.
    let sibling: any = null;
    for (const rel of ["../../claw-mem/dist/src/memory_manager.js", "../../../claw-mem/dist/src/memory_manager.js"]) {
      try {
        sibling = _require(rel);
        break;
      } catch { /* try next depth */ }
    }
    if (!sibling) throw new Error("claw-mem sibling checkout not found");
    _clawMem = sibling;
    getMemoryManager = _clawMem.getMemoryManager;
  } catch {
    // claw-mem unavailable — use mock for CI/testing
    // v5.9.2: Added sessionSnapshot for CheckpointManager support
    getMemoryManager = (opts: any) => {
      return {
        sessionId: "",
        store: () => {},
        retrieve: () => [],
        search: () => [],
        injectConstitution: () => {},
        sessionSnapshot: () => ({ stored: false }),
        sessionGetUnclosed: () => ({ sessions: [] }),
        sessionClose: () => ({ closed: false }),
      };
    };
  }
}
import { RLInjector, type RLExperience, type RLProvider } from "./rl_injector.js";
import { GovernanceInjector, type GovernanceSignal, type GovernanceProvider, type GovernanceLayer } from "./governance_injector.js";
import { TurnCommitLedger } from "./turn-commit.js";
import { CrossDomainInjector, type InjectedSignal, type CrossDomainProvider } from "./cross_domain_injector.js";
import { TokenBudgetManager, type BudgetResult } from "./token_budget_manager.js";
import { TiktokenCounter, FallbackCounter, createTokenCounter, type TokenCounterResult } from "./token-counter.js";
import { DriftDetector, type DriftAlert, type DriftReport, type DriftConfig } from "./drift-detector.js";
import { SmartBudgetAllocator, type TaskType, type BudgetAllocation as SmartBudgetAllocation, type AllocationHistory } from "./smart-budget-allocator.js";
import {
  SessionStateExtractor,
  type SessionState,
  type Entity,
  pickPinnedIntent,
} from "./session-state-extractor.js";
// v6.9.0: Structural digest protected zone (ADR-1/ADR-2/ADR-3)
import { runStructuralDigest, type DigestSourceMessage } from "./structural-digest/extract.js";
import { parseDigest, serializeDigest } from "./structural-digest/serialize.js";
import { ERROR_CARD_BLOCK_MAX_TOKENS } from "./structural-digest/constants.js";
import { isDigestText, STRUCTURAL_DIGEST_ENABLED, DIGEST_MAX_TOKENS } from "./structural-digest/constants.js";
// v6.14.1 (channel separation 1/2): derived artifacts are read-only lineage faces
import { isDerivedTranscriptEntry, makeDerivedMeta } from "./derived-meta.js";
import {
  classifyInternalRecord,
  hasSummaryTag,
  hasSessionSummaryDerivedMarker,
  internalSessionKey,
  internalRecordTimestamp,
} from "./internal-record.js";
import { optimizerObserver } from "./obs/optimizer-observer.js";
import { CIInjector, type CISignal, type CIProvider } from "./ci_injector.js";
import { LongTermDependencyTracker } from "./long-term-dependency-tracker.js";
import { SelfRefiner } from "./self_refiner.js";
import { PromptStrategyController } from "./prompt_strategy_controller.js";
import { PositionOptimizer } from "./position_optimizer.js";
import { StructuredContextHandler } from "./structured_context_handler.js";
import { MultimodalContextHandler } from "./multimodal_context_handler.js";
import { AutoCompactController, type AutoCompactConfig } from "./auto-compact.js";
import { AutoSessionController, type AutoSessionConfig } from "./auto-session.js";
import { SemanticCompressor, type CompressionResult, SUMMARY_RESERVE_RATIO, UNRESOLVED_WORDS } from "./semantic-compressor.js";
import {
  renderCompactionBrief,
  BRIEF_MAX_TOKENS,
  SUMMARY_PREVIEW_MAX_CHARS,
  type BriefInput,
  type CompactReason,
} from "./compaction-brief.js";
import {
  loadPinnedIntent,
  savePinnedIntent,
} from "./pinned-intent-store.js";
import {
  appendCompactionRecord,
  briefHash,
} from "./obs/compaction-trajectory.js";
import { LRUCache } from "./lru-cache.js";
import { SessionResumeManager, type SessionResumeConfig, DEFAULT_SESSION_RESUME_CONFIG } from "./session-resume/mod.js";
import { CheckpointManager, assertRecoveryWithinBounds, DEFAULT_RECOVERY_LIMITS } from "./session-resume/checkpoint.js";
import { ContextAssembler, type AssemblyResult } from "./session-resume/context-assembler.js";
import { HistoryLoader } from "./session-resume/history-loader.js";
import { TaskTypeDetector } from "./adaptive/task-type-detector.js";
import { ResetHandoff, type ResetHandoffParams, type ResetHandoffResult } from "./reset-handoff.js";
// v5.16.0: Model-aware context optimization
import { ModelAwareOptimizer, modelAwareOptimizer, type OptimizationHint } from "./model-aware-optimizer.js";
// v6.10.1: window/reserve startup validation (warn-only)
import { validateWindowStartup } from "./model-profile.js";
import { resolveHostContextWindow } from "./host-window.js";
// v6.11.0 P4: compaction quality metrics (proactive rate / missing %)
import { optimizerMetricsCollector } from "./metrics/optimizer-metrics.js";
import { appendCostAnnotation, costLedgerPath } from "./obs/cost-legibility.js";
import { UsageLedger, usageLedger } from "./usage/usage-ledger.js";
import { VERSION } from "./version.js";

/**
 * F7-a: read-only fallback for hosts that persist usage through their own
 * ledger instance. Reuses UsageLedger's loader; any failure means "no usage"
 * (fail-open — observability must never break compaction).
 */
function readPersistedUsage(cacheDir: string, sessionId: string): ReturnType<UsageLedger["getLastMerged"]> {
  try {
    const file = path.join(cacheDir, "usage-ledger.jsonl");
    if (!fs.existsSync(file)) return undefined;
    return new UsageLedger({ persistPath: file }).getLastMerged(sessionId);
  } catch {
    return undefined;
  }
}

// v4.11.0: RL-driven memory strategy selection
import {
  MemoryStrategySelector,
  type MemoryStrategy,
  type StrategyContext,
  type StrategyResult,
} from "./memory_strategy_selector.js";
// v5.0.0-rc.1: Multi-style prompt engine
import { PromptStyleEngine } from "./prompt-style/engine.js";
import { resolveStyle } from "./prompt-style/config.js";
import type { PromptStyle } from "./prompt-style/types.js";
// v6.8.0: Role-aware injection (ADR: role-aware-injection)
import {
  toRoleHint,
  joinRoleHints,
  resolveRoleAssembly,
  type RoleHint,
  type RoleConflictRecord,
  type RoleBreakdown,
} from "./context-role.js";
// v5.0.0-rc.2: Predictive context
import { ContextPredictor } from "./predictive/context-predictor.js";
import { PreloadManager } from "./predictive/preload-manager.js";
// v6.13.0 P1/P3: stage-progress trigger + continuation guard (both default off)
import {
  StageProgressTrigger,
  type StageTriggerConfig,
  type MilestoneKind,
  DEFAULT_STAGE_TRIGGER_CONFIG,
} from "./stage-progress-trigger.js";
import { ContinuationGuard, type ContinuationGuardConfig } from "./continuation-guard.js";
// M1 (task book §3): request-level, host-aligned pressure (see request-budget.ts header
// for the deliberate coexistence with estimateTokens()).
import {
  computeTargetTokens,
  estimateMessagePressure,
  estimateRequestPressure,
  resolveReserveTokens,
  SAFETY_MARGIN,
  type RequestPressure,
} from "./request-budget.js";
import { ProactiveCompactionController } from "./proactive-compaction-controller.js";
// M3.2 (task book §5.2): fold oversized kept messages; §5.2.1: their storage + GC
import { foldMessage, buildFilePointer } from "./fold.js";
import { FoldStore, collectFoldReferences } from "./fold-store.js";
// M4 (task book §6): provider-truth calibration
import { EstimateCalibration, readReportedPromptTokens } from "./calibration.js";
// M3.1 (task book §5.1): the single keep-set policy shared with the compressors
import { resolveKeepConfig, selectNewestWithinBudget } from "./compaction-config.js";

// v4.3.0: Global token counter instance for precise counting
const globalTokenCounter = createTokenCounter("cl100k_base");

interface ClawCtxConfig { workspaceDir?: string; topK?: number; debug?: boolean; compactThreshold?: number; reserveRatio?: number;
  /** #33: host-configured model window (see src/host-window.ts); never inferred from tokenBudget/compactThreshold. */ modelContextWindow?: number; compressionStrategy?: "semantic" | "legacy"; /** v6.11.0 P2: default "legacy" = v6.10.4 byte-equal */ summarySchema?: "legacy" | "three-section";
  /** #33: full host config, used by assemble() only when no per-turn window was injected. */ hostConfig?: unknown;
  /** T3: persist P4 compaction quality to <workspace>/.claw-ctx/*.jsonl (default true) */ persistCompactionQuality?: boolean; sessionResume?: Partial<SessionResumeConfig> | false; roleAwareInjection?: boolean; roleOverrides?: import("./context-role.js").RoleOverrides;
  /** v6.13.0 P1: stage-progress trigger (default off = v6.11.x equivalent) */ stageTrigger?: Partial<StageTriggerConfig>;
  /** v6.13.0 P3: continuation guard (default off = v6.11.x equivalent) */ continuationGuard?: Partial<ContinuationGuardConfig>;
  /** R-4: share of the usable window the transcript may keep (default 0.7). */
  targetRatio?: number;
  /** M3.1 (task book §5.1.0): newest-message count cap for the keep set (default 20) */ minKeep?: number;
  /** M3.1: keep set may use at most this share of targetTokens (default 0.4) */ keepBudgetRatio?: number;
  /** M3.1: hard bottom of the keep set — never fewer than this (default 2) */ minKeepFloor?: number;
  /** M3.2: disable folding oversized kept messages (default on) */ foldEnabled?: boolean;
  /** M3.2/§5.2.1: fold-file retention in days (default 7) */ foldRetentionDays?: number;
  /** M3.2/§5.2.1: fold directory cap in bytes (default 256 MB) */ foldMaxBytes?: number;
  /** v6.21.0: tags dropped from generic memory recall (default ["session_summary"]); the recap path is unaffected. */
  memoryExcludeTags?: string[];
  /** v6.21.0: per-item char cap for injected memory recall (default 0 = uncapped). */
  memoryMaxItemChars?: number;
  /**
   * v6.22.0: sessionId prefixes quarantined from long-term memory. A matching
   * session writes nothing (all three record classes) and its stock records
   * never rank in generic recall. `[]` opts every prefix back in.
   */
  memoryExcludeSessionPrefixes?: string[];
  /** v6.23.0 R-9 (A-1): max unclosed sessions injected as [Session Recovery] (default 3). */
  recoveryMaxSessions?: number;
  /** v6.23.0 R-9: per-session recovery block char cap, word-boundary truncated (default 600). */
  recoveryMaxItemChars?: number;
  /** v6.23.0 R-9: total [Session Recovery] injection char cap; overflow drops whole blocks (default 2000). */
  recoveryMaxTotalChars?: number;
  /** v6.25.0 (WI-1/3/4/5): CAT context-tool bundle gate (default off). */
  contextTool?: { enabled?: boolean; cue?: boolean; trajectoryLog?: boolean };
  /** v6.25.0 (WI-2): structured compaction brief gate (default off; independent of contextTool). */
  compactionBrief?: { enabled?: boolean } }

// v6.21.0 — generic memory recall hygiene.
//
// session-resume stores each turn's continuity snapshot as a serialized JSON blob
// (session-resume/bootstrap.ts → manager.store(JSON.stringify(summary), "episodic",
// ["session_summary","continuity"])). Two readers exist:
//   • the recap/history path searches the `session_summary` type on purpose and
//     formats Pending Tasks / Key Points — that is the intended output;
//   • generic recall (assemble() below) searches with no type filter, so the same
//     blobs came back verbatim through the prompt-style template and printed
//     multi-KB JSON into the transcript.
// Filtering here touches only the generic path.
// v6.21.1: raw-evidence joins the default drop list — it is tool-call JSON that
// claw-ctx itself stores (:707/:744); zero consumers read it back through generic
// recall (grep-verified at 0fb8e42), facts back-references resolve by integer
// index and never pass through this layer. memoryExcludeTags: [] opts back in.
const DEFAULT_MEMORY_EXCLUDE_TAGS = ["session_summary", "raw-evidence"];
// v6.22.0 — internal-session quarantine. The host runs effect work under
// sessionIds prefixed "internal-session-" (derived deterministically from the
// run id: internal-session-effects-<sanitized runId>-<hash>). Those records
// have no readers, and the host removes the session with the run lifecycle, so
// every write is pure pool pollution. One prefix list gates all three record
// classes on the write side and filters stock records on the read side.
const DEFAULT_MEMORY_EXCLUDE_SESSION_PREFIXES = ["internal-session-"];
// Heuristic family for the lazy self-check (host-rename guard): ids that LOOK
// machine-internal but are not in the configured list. Checked on the write
// path only — never a startup scan (zero extra IO), warned once per family.
const SUSPECT_SESSION_PREFIX_RE = /^(internal|system|service)[-_]/;

/** Prefix predicate shared by every write and read gate — single source. */
function matchesSessionPrefix(sessionId: string, prefixes: string[]): boolean {
  for (const p of prefixes) {
    if (typeof p === "string" && p !== "" && sessionId.startsWith(p)) return true;
  }
  return false;
}

/** Session id carried by a stored record, host and engine spellings alike. */
function recordSessionId(m: any): string {
  const meta = m?.metadata;
  if (typeof meta?.session_id === "string") return meta.session_id;
  if (typeof meta?.sessionId === "string") return meta.sessionId;
  return typeof m?.sessionId === "string" ? m.sessionId : "";
}
// Off by default: UT-2 (context-overflow-m1m3) pins full-counting of oversized
// memory items into estimatedTokens — any non-zero default truncates that item
// and breaks the contract. The knob exists for callers wanting a hard ceiling.
const DEFAULT_MEMORY_MAX_ITEM_CHARS = 0;

function isExcludedMemoryRecord(m: any, excludeTags: string[]): boolean {
  const tags = Array.isArray(m?.tags) ? m.tags : [];
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const lower = tag.toLowerCase();
    if (excludeTags.some((x) => x.toLowerCase() === lower)) return true;
  }
  // v6.24.0: the session-summary shape fallback moved to the internal-record
  // screen below (tag-governed summary eligibility + newest-only collapse).
  return false;
}

/** Cap one memory item so a single record cannot dominate the prompt. */
function capMemoryItem(content: string, maxChars: number): string {
  if (!Number.isFinite(maxChars) || maxChars <= 0 || content.length <= maxChars) return content;
  return `${content.slice(0, maxChars)}…[truncated ${content.length - maxChars} chars]`;
}

/**
 * M1 (task book §3, R-4) — single source of truth for the compaction target.
 * `targetRatio` replaces the hardcoded 0.75 in compact(); `reserveRatio` keeps
 * its openclaw.plugin.json meaning ("safe target ratio": the share of the window
 * that messages may use). Both are ratios, one place: here.
 *
 * Why targetRatio is 0.7 and not the old 0.75: before M1 the reserve was never
 * subtracted from the target, so `window × 0.75` was really "75% of the whole
 * window for messages". Now the target is a *share of what is usable after
 * reserve + overhead*, and keeping that share at 0.75 while also subtracting
 * reserve double-counts the safety margin — on small windows it pushes the
 * target to ~0 and compaction cannot run at all. One ratio, applied to the
 * usable remainder, is the R-4 requirement.
 */
const BUDGET_RATIOS = {
  /** Share of the usable window (window − reserve − overhead) the transcript may keep. */
  targetRatio: 0.7,
  /** Share of the window messages may use when the host supplies no limits (R-4). */
  reserveRatio: 0.7,
} as const;

/**
 * M3.3 (task book §5.3) — the exact lowercase phrase the host's
 * `classifyCompactionReason` matches to route the failure to `unshrinkable_request`
 * (suggestedAction=reduce_context). Any other wording becomes `compaction_failure`
 * and blames auto-compaction for a request claw-ctx genuinely cannot shrink.
 */
export const UNSHRINKABLE_REASON_PHRASE = "estimated foreground request budget still exceeds";

/** Render the §5.3 reason with the two numbers the operator needs. */
function renderUnshrinkableReason(p: {
  newTokens: number;
  targetTokens: number;
  window?: number;
  reserveTokens?: number;
  overheadTokens?: number;
  keptCount: number;
  foldedCount: number;
}): string {
  const numbers = p.window !== undefined
    ? `(${p.newTokens} > ${p.targetTokens} message budget after keeping ${p.keptCount} and folding ${p.foldedCount}; window ${p.window} reserve ${p.reserveTokens} overhead ${p.overheadTokens})`
    : `(${p.newTokens} > ${p.targetTokens} message budget after keeping ${p.keptCount} and folding ${p.foldedCount})`;
  return `${UNSHRINKABLE_REASON_PHRASE} the model window after compaction ${numbers}`;
}
interface ClawCtxLogger { info: (...a: any[]) => void; error: (...a: any[]) => void; warn: (...a: any[]) => void; debug?: (...a: any[]) => void }

function extractText(msg: any): string {
  if (!msg) return "";
  const c = msg.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b: any) => typeof b === "string" ? b : b?.text ?? b?.thinking ?? "").join(" ");
  return String(c ?? "");
}

/**
 * Estimate tokens using tiktoken (v4.3.0) or fallback.
 * Replaces the old char/3.5 heuristic with precise token counting.
 */

// v5.0.0-rc.2: Map PromptStrategyController task types → adaptive TaskType
function mapTaskType(strategyType: string): import("./adaptive/task-type-detector.js").TaskType {
  const map: Record<string, import("./adaptive/task-type-detector.js").TaskType> = {
    "code-generation": "coding",
    "code-debugging": "debugging",
    "code-review": "review",
    "architecture-design": "planning",
    "refactoring": "coding",
    testing: "coding",
    deployment: "coding",
    "security-audit": "review",
    "data-analysis": "planning",
    documentation: "planning",
    "quick-answer": "question",
    "creative-writing": "conversation",
  };
  return map[strategyType] ?? "unknown";
}

// v5.0.0-rc.2: Extract context keywords from text
function extractKeywords(text: string): string[] {
  const keywords = new Set<string>();
  const lower = text.toLowerCase();
  for (const kw of [
    "typescript", "compile", "build", "deploy", "test", "refactor",
    "error", "bug", "fix", "security", "performance", "api", "database",
    "memory", "session", "token", "context", "config",
  ]) {
    if (lower.includes(kw)) keywords.add(kw);
  }
  return [...keywords];
}

// v4.10.0: Token count cache to avoid repeated tiktoken lookups
const tokenCache = new Map<string, number>();
const MAX_TOKEN_CACHE = 5000;

function estimateTokens(text: string): number {
  // Use compound cache key: length is the primary differentiator
  const cacheKey = text.length < 500
    ? text
    : `L${text.length}|${text.slice(0, 30)}|${text.slice(-30)}|${text.length}`;
  const cached = tokenCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let result: number;
  if (globalTokenCounter.isPrecise()) {
    try {
      result = globalTokenCounter.count(text).tokens;
    } catch {
      result = FallbackCounter.estimate(text);
    }
  } else {
    result = FallbackCounter.estimate(text);
  }
  // Cache eviction: batch-clean expired entries when full
  if (tokenCache.size >= MAX_TOKEN_CACHE) {
    const toDelete = Math.ceil(MAX_TOKEN_CACHE * 0.1);
    for (let i = 0; i < toDelete; i++) {
      const firstKey = tokenCache.keys().next().value;
      if (firstKey !== undefined) tokenCache.delete(firstKey);
      else break;
    }
  }
  tokenCache.set(cacheKey, result);
  return result;
}

interface ScoredItem { content: string; score: number }

/**
 * Relevance contract bridge for claw-mem search hits: v7.8.x carries the score
 * inside `metadata.retention` (JSON string); a future version may expose a
 * top-level `score`. Missing/malformed values fall back to the neutral 0.5 and
 * are counted by assemble() so contract drift stays visible.
 */
function readHitScore(m: any): { score: number; missing: boolean } {
  if (typeof m?.score === "number") return { score: m.score, missing: false };
  try {
    const rt = JSON.parse(m?.metadata?.retention ?? "{}");
    if (typeof rt?.score === "number") return { score: rt.score, missing: false };
  } catch { /* malformed retention — fall through to the neutral default */ }
  return { score: 0.5, missing: true };
}

export const scoreOf = (m: any): number => readHitScore(m).score;

/**
 * v6.10.0 — task status signal for error-card retrieval (joint design §3.1).
 * All fields optional: a missing dimension simply does not participate in the
 * retrieval key (never guessed). ctx never interprets error semantics —
 * recentErrorIds are opaque strings passed through to claw-mem.
 */
export interface TaskStatusSignal {
  /** Task type; falls back to the existing _taskTypeDetector detection when absent. */
  taskType?: string;
  /** Task stage label (host-supplied, pass-through). */
  stage?: string;
  /** Recent error event identifiers (opaque, ≤5 kept). */
  recentErrorIds?: string[];
}

/** Deterministic retrieval key from a status signal (same input → same key → cacheable). */
export function statusSignalKey(signal: TaskStatusSignal | undefined, fallbackTaskType?: string): string {
  const parts = [
    signal?.taskType || fallbackTaskType || "",
    signal?.stage || "",
    ...(signal?.recentErrorIds ?? []).slice(0, 5),
  ].filter(Boolean);
  return parts.join(" ");
}

function selectByBudget(items: ScoredItem[], budget: number): ScoredItem[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => b.score - a.score);
  const counts = sorted.map((m) => estimateTokens(m.content));
  // Use prefix sums for O(n) budget selection
  const prefix = [0];
  for (let i = 0; i < counts.length; i++) prefix.push(prefix[i] + counts[i]);
  let lo = 0, hi = counts.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (prefix[mid] <= budget) lo = mid;
    else hi = mid - 1;
  }
  return sorted.slice(0, lo);
}

// R-2: version is the generated package version (scripts/gen-version.mjs), not a
// four-major-versions-stale literal. It surfaces in explain views and host logs.
const INFO = { id: "claw-ctx", name: "Claw Context Engine", version: VERSION, ownsCompaction: true, turnMaintenanceMode: "foreground" as const, hostRequirements: {}, transcriptSemantics: { currentTurnFence: "before-current-turn-entry-v1", turnAdvancementIdempotency: "atomic-idempotent-v1" } } as const;

class SearchCache<T> {
  private store = new Map<string, { data: T; ts: number }>();
  private ttl: number;
  constructor(ttl = 30000) { this.ttl = ttl; }
  get(k: string): T | undefined { const e = this.store.get(k); if (e && Date.now() - e.ts < this.ttl) return e.data; this.store.delete(k); return undefined; }
  set(k: string, d: T): void { this.store.set(k, { data: d, ts: Date.now() }); if (this.store.size > 50) { const firstKey = this.store.keys().next().value; if (firstKey !== undefined) this.store.delete(firstKey); } }
}

interface DigestComputation {
  digest: ReturnType<typeof runStructuralDigest>;
  entryLine: string | null;
  info: { rounds: number; tokens: number } | null;
  round: number | null;
}

const CONSTRAINT_EN_RE = /\b(?:do not|don't|must not|never|must)\b/i;
const CONSTRAINT_CJK_RE = /不要|必须|禁止|不得/;

export class ClawContextEngine {
  readonly info = INFO;
  private manager: MemoryManager;
  private config: ClawCtxConfig;
  private logger: ClawCtxLogger;
  private sid: string | null = null;
  private cache = new SearchCache<any[]>(30000);
  private confidenceGate: ConfidenceGate | null = null;
  private rlInjector: RLInjector | null = null;
  private governanceInjector: GovernanceInjector | null = null;
  private crossDomainInjector: CrossDomainInjector | null = null;
  private ciInjector: CIInjector | null = null;
  private budgetManager: TokenBudgetManager;
  private _tokenCounter = globalTokenCounter;
  private driftDetector: DriftDetector;
  private driftAlerts: DriftAlert[] = [];
  private _smartBudgetAllocator: SmartBudgetAllocator;
  private _sessionState: SessionState | null = null;
  private _depTracker: LongTermDependencyTracker | null = null;
  // v4.11.0: RL memory strategy selector
  private _strategySelector: MemoryStrategySelector;
  // v4.16.0: Self-refiner and prompt strategy controller
  private _refiner: SelfRefiner;
  private _promptStrategy: PromptStrategyController;
  // v5.0.0-rc.1: Multi-style prompt engine
  private _promptStyleEngine: PromptStyleEngine;
  // v5.0.0-rc.2: Predictive context
  private _contextPredictor: ContextPredictor;
  private _preloadManager: PreloadManager;
  // v4.17.0: Position optimizer and structured context handler
  private _positionOptimizer: PositionOptimizer;
  private _structuredHandler: StructuredContextHandler;
  private _multimodalHandler: MultimodalContextHandler;
  // v4.20.0: Auto-compact, auto-session
  private _autoCompact: AutoCompactController;
  private _autoSession: AutoSessionController;
  private _semanticCompressor: SemanticCompressor;
  // v5.0.0: Session resume manager
  private _sessionResume: SessionResumeManager | null = null;
  // v5.0.0: Checkpoint manager
  private _checkpointManager: CheckpointManager | null = null;
  // v5.1.1: Drift batching + token warning dedup
  private _pendingDriftAlerts: DriftAlert[] = [];
  private _lastDriftScore: number = 0;
  private _tokenWarningEmitted: boolean = false;
  // v5.2.0: Memory search cache for stable prefix
  // v5.11.0: Replaced unbounded Map with LRUCache (maxSize=32, ttl=30s)
  private _memorySearchCache: LRUCache<string, { query: string; block: string; ts: number }> = new LRUCache({ maxSize: 32, ttlMs: 30_000 });
  // v6.10.0: error-card reminder cache (same layout/TTL discipline as memory search;
  // cache key folds the deterministic status-signal retrieval key)
  private _errorCardCache: LRUCache<string, { key: string; block: string; ts: number }> = new LRUCache({ maxSize: 32, ttlMs: 30_000 });
  // v6.10.0: last detected task type (from _taskTypeDetector) — fallback dimension
  // for the error-card retrieval key when the host provides no statusSignal
  private _lastDetectedTaskType: string | undefined;
  // v5.2.1: RL/Governance session-level cache
  // v5.11.0: Replaced manual LRU logic with LRUCache (maxSize=10)
  // v6.8.0: Cache key/value layout unchanged; result elements may be RoleHint
  // (string kept for hot-cache compatibility with pre-v6.8.0 sessions)
  private _rlGovernanceCache: LRUCache<string, { result: Array<string | RoleHint>; ts: number }> = new LRUCache({ maxSize: 10 });
  // v5.2.1: Cross-domain context with pillar/intent change detection
  // v5.11.0: Replaced manual LRU logic with LRUCache (maxSize=10)
  private _crossDomainCache: LRUCache<string, {
    block: string;
    report: { signalsInjected: number; totalTokens: number; correlations: InjectedSignal[] };
    ts: number;
    pillar: string;
    intent: string;
  }> = new LRUCache({ maxSize: 10 });
  // v5.2.1: Auto-session suggestion flag (once per session)
  private _autoSessionSuggested: boolean = false;
  // v5.6.0: Context assembler and task type detector
  private _contextAssembler: ContextAssembler | null = null;
  private _taskTypeDetector: TaskTypeDetector | null = null;
  private _lastAssemblyResult: AssemblyResult | null = null;
  /** #33: window injected through assemble() or the plugin config, when known. */
  private _hostContextWindow?: number;
  // Exo C1: append-only cost/cache annotation ledger (separate from session files)
  private _costLedgerPath: string = "";
  private _turnCommits: TurnCommitLedger;
  // v5.16.0: Model-aware context optimizer
  private _modelOptimizer: ModelAwareOptimizer;
  private _lastOptimizationHint: OptimizationHint | null = null;
  // v6.10.1: pre-trim evaluation invariant
  private _lastEvaluationView: { sessionId: string; preTrimTokens: number } | null = null;
  // v6.13.0 P1/P3: stage-progress trigger + continuation guard (default off)
  private _stageTrigger: StageProgressTrigger;
  private _continuationGuard: ContinuationGuard;
  // P3: last summary text per session (refetch/plan-restatement input) + pending re-fetch hints
  private _lastSummaryBySession = new Map<string, string>();
  // v6.14.0: sessions whose resume history was lazily loaded (cold-start after
  // a host reset / restart) — avoids repeated claw-mem searches per turn.
  private _resumeBootstrapped = new Set<string>();
  private _pendingGuardHints = new Map<string, RoleHint[]>();
  // R-3: the proactive controller was written but never wired (grep: only its
  // own test). It is now the single decision point for "should this turn compact",
  // fed with M1 request-level pressure instead of a raw message-text sum.
  private _proactiveCompaction = new ProactiveCompactionController(undefined, {
    useModelThresholds: false,
    minTokens: 0,
  });
  // M1: last request-level pressure computed for a session (diagnostics + R-3 caliber)
  private _lastRequestPressure = new Map<string, RequestPressure>();
  // M4: per-session EMA of actual/estimated (calibration.ts)
  private _calibration = new EstimateCalibration();
  // M3.2: fold originals on disk (lazily built from workspaceDir)
  private _foldStoreCache: FoldStore | null = null;
  // M1: session prompt tokens per provider request within the current turn — the
  // mid-turn valve re-checks the request budget after every completed provider call.
  private _turnRequestTokens = new Map<string, number[]>();
  // v6.25.0 CAT scaffolding gates (normalised once in the constructor)
  private readonly _contextToolEnabled: boolean;
  private readonly _compactionBriefEnabled: boolean;
  private readonly _contextCueEnabled: boolean;
  private readonly _trajectoryEnabled: boolean;
  // v6.25.0 (WI-1): last-seen sessionFile per session (bounded LRU; evicted on closeSession)
  private _knownSessionFiles = new LRUCache<string, string>({ maxSize: 256 });
  // v6.25.0 (WI-3): pinned task-intent in-memory cache (bounded LRU)
  private _pinnedIntents = new LRUCache<string, string>({ maxSize: 256 });
  // v6.25.1 (CR-6): sessions whose sidecar persistence failed and should retry
  private _pinnedIntentDirty = new Set<string>();
  // v4.3.0: tiktoken | v4.4.0: drift | v4.5.0: smart budget | v4.7.0: state extractor | v4.9.0: dependency tracker

  constructor(config: ClawCtxConfig, logger: ClawCtxLogger, manager?: MemoryManager) {
    this.config = config; this.logger = logger;
    this._contextToolEnabled = config.contextTool?.enabled === true;
    this._compactionBriefEnabled = config.compactionBrief?.enabled === true;
    this._contextCueEnabled = this._contextToolEnabled && config.contextTool?.cue === true;
    this._trajectoryEnabled = this._contextToolEnabled && config.contextTool?.trajectoryLog === true;
    this.manager = manager ?? getMemoryManager({ workspace: config.workspaceDir || process.cwd(), autoDetect: false });
    this._costLedgerPath = costLedgerPath(config.workspaceDir || process.cwd());
    this._turnCommits = new TurnCommitLedger(config.workspaceDir || process.cwd());
    this.budgetManager = new TokenBudgetManager();
    this.driftDetector = new DriftDetector();
    this._smartBudgetAllocator = new SmartBudgetAllocator();
    this._smartBudgetAllocator.setDriftDetector(this.driftDetector);
    // v4.11.0: RL strategy selector
    this._strategySelector = new MemoryStrategySelector();
      // v4.16.0: Self-refinement and prompt strategy
    this._refiner = new SelfRefiner();
    this._promptStrategy = new PromptStrategyController();
    // v5.0.0-rc.1: Multi-style prompt engine
    this._promptStyleEngine = new PromptStyleEngine();
    // v5.0.0-rc.2: Predictive context
    this._contextPredictor = new ContextPredictor();
    this._preloadManager = new PreloadManager();
    // v4.17.0: Position optimization and structured context
    this._positionOptimizer = new PositionOptimizer();
    this._structuredHandler = new StructuredContextHandler();
    this._multimodalHandler = new MultimodalContextHandler();
    // v4.20.0
    this._autoCompact = new AutoCompactController();
    this._autoSession = new AutoSessionController();
    this._semanticCompressor = new SemanticCompressor({
      summarySchema: config.summarySchema,
      minKeep: config.minKeep,
      keepBudgetRatio: config.keepBudgetRatio,
      minKeepFloor: config.minKeepFloor,
    });
    // v5.0.0: Session resume
    if (config.sessionResume !== false) {
      this._sessionResume = new SessionResumeManager(
        this.manager,
        config.sessionResume !== undefined
          ? { ...DEFAULT_SESSION_RESUME_CONFIG, ...config.sessionResume }
          : DEFAULT_SESSION_RESUME_CONFIG
      );
      // v5.6.0: Initialize context assembler
      this._taskTypeDetector = new TaskTypeDetector();
      const historyLoader = new HistoryLoader(
        this._sessionResume.getManager(),
        this._sessionResume.getConfig()
      );
      this._contextAssembler = new ContextAssembler(historyLoader, {
        debug: config.debug,
      });
    }
    // v5.1.0: Checkpoint manager (feature detection — no-op if claw-mem < v6.27.0)
    this._checkpointManager = new CheckpointManager(
      this.manager as any,
      { mode: "every_turn", maxRecoveryAgeHours: 48,
        // v6.23.0 R-9: quotas travel to the production point; the checkpoint
        // constructor resolves absent/invalid values to its own defaults.
        recoveryLimits: {
          maxSessions: config.recoveryMaxSessions,
          maxItemChars: config.recoveryMaxItemChars,
          maxTotalChars: config.recoveryMaxTotalChars,
        } },
      () => this._sessionState,
    );
    // v5.16.0: Model-aware context optimizer
    this._modelOptimizer = modelAwareOptimizer;
    // v6.13.0 P1/P3: stage-progress trigger + continuation guard (config absent ⇒ default off)
    this._stageTrigger = new StageProgressTrigger(config.stageTrigger, { milestoneEnabled: this._contextToolEnabled });
    this._continuationGuard = new ContinuationGuard(config.continuationGuard);

    // v6.10.1: startup reserve validation (warn-only, no hard failure).
    //
    // v6.17.2: this deliberately validates ONLY `reserve`. An earlier attempt
    // also compared a "configured window" against each model profile's
    // maxTokens, but no such value exists in this component: the host passes
    // the turn's REMAINING budget (`contextTokens - reserve - input`), and the
    // only window-shaped config here is `compactThreshold`, which is a
    // compaction trigger (default 100000), not a context window. Every
    // candidate value therefore produced false mismatches — first 473124
    // (from assemble's budget), then 37 warnings at 100000 (from the trigger
    // threshold). Window/profile validation is dropped rather than guessed.
    for (const w of validateWindowStartup({ reserve: config.reserveRatio })) {
      console.warn(`[claw-ctx] ${w}`);
    }

    // T3 (v6.12.0 checkpoint prerequisite): persist P4 records unless disabled
    if (config.persistCompactionQuality !== false) {
      const wd = config.workspaceDir || process.cwd();
      optimizerMetricsCollector.setPersistPath(
        path.join(wd, ".claw-ctx", "compaction-quality.jsonl"),
      );
    } else {
      // explicit off must CLEAR a previous engine's path (collector is a
      // process-wide singleton — otherwise records leak into the old workspace)
      optimizerMetricsCollector.setPersistPath(undefined);
    }
  }

  /** v6.10.1: pre-trim view the trigger evaluation saw (for invariant tests). */
  get lastEvaluationView(): { sessionId: string; preTrimTokens: number } | null {
    return this._lastEvaluationView;
  }

  /**
   * #33: the model context window the host actually reported (assemble-turn
   * injection first, then plugin config). `undefined` means "unknown" — never
   * substitute tokenBudget or compactThreshold for it.
   */
  getModelContextWindow(): number | undefined {
    return this._hostContextWindow ?? this.config.modelContextWindow;
  }

  private _session(id: string): void { if (this.sid !== id) { this.sid = id; this.manager.sessionId = id; } }

  /** v6.14.0: no assistant turn yet in the live window ⇒ likely a reset/restart. */
  private _isColdStartMessages(messages: any[] | undefined): boolean {
    if (!Array.isArray(messages) || messages.length === 0) return true;
    return !messages.some((message) => message?.role === "assistant");
  }

  /**
   * v6.14.0: persist a continuity summary before the host resets the session
   * (OpenClaw `before_reset` hook). Stored as a normal session_summary so the
   * next cold-start assemble() re-injects it through [Session History].
   */
  async captureResetHandoff(params: ResetHandoffParams): Promise<ResetHandoffResult> {
    return new ResetHandoff(this.manager as any, this.logger).capture(params);
  }

  /** v6.13.0 P3: drain pending continuation-guard re-fetch hints for this session. */
  private _drainGuardHints(sessionId: string): RoleHint[] {
    const hints = this._pendingGuardHints.get(sessionId);
    if (!hints || hints.length === 0) return [];
    this._pendingGuardHints.delete(sessionId);
    return hints;
  }

  async bootstrap(p: { sessionId: string; sessionKey?: string; sessionFile: string; memoryReady?: boolean }): Promise<{ bootstrapped: boolean; importedMessages?: number; reason?: string; memoryOk?: boolean; contextOk?: boolean }> {
    this._session(p.sessionId);
    if (p.sessionFile) this._knownSessionFiles.set(p.sessionId, p.sessionFile);
    let memoryOk = false;
    let contextOk = true;
    try { this.manager.injectConstitution?.(); } catch { this.logger.warn("[claw-ctx] constitution skip"); }

    // v6.2.0: Serial recovery — memory first, then context
    if (p.memoryReady) {
      try {
        if (this._checkpointManager) {
          await this._checkpointManager.bootstrap(p.sessionId).catch(() => {});
        }
        memoryOk = true;
      } catch { /* graceful degradation */ }
    } else {
      this.logger.info("[claw-ctx] Memory not ready, skipping memory-dependent recovery");
    }

    let importedMessages = 0;
    if (this._sessionResume) {
      try {
        this._sessionResume.reset();
        const resumeResult = await this._sessionResume.bootstrap(p.sessionId);
        if (resumeResult.historyLoaded) {
          importedMessages = resumeResult.sessionCount;
          this.logger.info(`[claw-ctx] Loaded ${resumeResult.sessionCount} previous session(s)`);
        }
      } catch (e) {
        contextOk = false;
        this.logger.warn(`[claw-ctx] session resume bootstrap failed: ${e}`);
      }
    }

    return { bootstrapped: true, importedMessages, memoryOk, contextOk, reason: "Claw Context bootstrapped" };
  }

  /** Configured quarantine prefixes ([] = opt-back-in honored, never defaulted). */
  private _excludeSessionPrefixes(): string[] {
    const cfg = this.config.memoryExcludeSessionPrefixes;
    return Array.isArray(cfg) ? cfg : DEFAULT_MEMORY_EXCLUDE_SESSION_PREFIXES;
  }

  /** Prefixes already warned about by the lazy self-check (one warn per family). */
  private _suspectWarned = new Set<string>();

  /**
   * v6.22.0: single quarantine predicate used by every write gate and the read
   * filter. Trips the lazy self-check on first sight of an unlisted
   * internal/system/service-looking session id (string check only, zero IO).
   */
  isExcludedSession(sessionId: string): boolean {
    const prefixes = this._excludeSessionPrefixes();
    if (typeof sessionId === "string" && sessionId !== "" && SUSPECT_SESSION_PREFIX_RE.test(sessionId)
      && !matchesSessionPrefix(sessionId, prefixes)) {
      const family = sessionId.match(SUSPECT_SESSION_PREFIX_RE)?.[0] ?? sessionId;
      if (!this._suspectWarned.has(family)) {
        this._suspectWarned.add(family);
        this.logger.warn(`[claw-ctx] suspected internal-prefix session "${family}…" not in memoryExcludeSessionPrefixes — its records will enter long-term memory`);
      }
    }
    return typeof sessionId === "string" && sessionId !== "" && matchesSessionPrefix(sessionId, prefixes);
  }

  async ingest(p: { sessionId: string; sessionKey?: string; message: any; isHeartbeat?: boolean }): Promise<{ ingested: boolean }> {
    if (this.config.debug) this.logger.info(`[claw-ctx] ingest() called, sessionId=${p.sessionId}, role=${p.message?.role}`);
    if (p.isHeartbeat) return { ingested: false };
    // v6.22.0: quarantined session — no raw-evidence, no state, no dep-tracker feed.
    if (this.isExcludedSession(p.sessionId)) return { ingested: false };
    this._session(p.sessionId);
    const c = extractText(p.message);
    if (!c || c.length < 20) return { ingested: false };
    try {
      // v6.14.1 channel separation: raw evidence keeps its source pointer.
      this.manager.store(c, "episodic", ["raw-evidence"], {
        sessionId: p.sessionId,
        role: typeof p.message?.role === "string" ? p.message.role : "unknown",
        ...(typeof p.message?.id === "string" && p.message.id !== ""
          ? { sourceEntryId: p.message.id }
          : {}),
        kind: "raw-evidence",
      });

      // v4.7.0: Extract and merge session state
      const newState = SessionStateExtractor.extract([{ content: c, role: p.message.role }], p.sessionId);
      this._sessionState = this._sessionState
        ? SessionStateExtractor.merge(this._sessionState, newState)
        : newState;
      if (this._contextToolEnabled) {
        this._ensurePinnedIntent(p.sessionId, [{ role: p.message?.role, content: p.message?.content }]);
      }
      this.logger.info(`[claw-ctx] ingest: _sessionState set, entities=${this._sessionState.entities?.length ?? 0}`);

      // v4.9.0: Feed dependency tracker
      if (this._depTracker) {
        this._depTracker.ingestFromSessionState({
          sessionId: p.sessionId,
          entities: newState.entities,
        });
      }

      return { ingested: true };
    } catch { return { ingested: false }; }
  }

  async ingestBatch(p: { sessionId: string; sessionKey?: string; messages: any[]; isHeartbeat?: boolean }): Promise<{ ingestedCount: number }> {
    if (this.config.debug) this.logger.info(`[claw-ctx] ingestBatch() called, sessionId=${p.sessionId}, messages=${p.messages?.length ?? 0}`);
    if (p.isHeartbeat) return { ingestedCount: 0 };
    // v6.22.0: same gate as ingest — the batch path stores raw-evidence too.
    if (this.isExcludedSession(p.sessionId)) return { ingestedCount: 0 };
    this._session(p.sessionId);
    let n = 0;
    for (const m of p.messages) {
      const c = extractText(m);
      if (!c || c.length < 20) continue;
      try {
        this.manager.store(c, "episodic", ["raw-evidence"], {
          sessionId: p.sessionId,
          role: typeof m?.role === "string" ? m.role : "unknown",
          ...(typeof m?.id === "string" && m.id !== "" ? { sourceEntryId: m.id } : {}),
          kind: "raw-evidence",
        });
        n++;
      } catch { /* skip */ }
    }
    return { ingestedCount: n };
  }

  async assemble(p: { sessionId: string; sessionKey?: string; messages: any[]; tokenBudget?: number; availableTools?: Set<string>; citationsMode?: string; model?: string; modelContextWindow?: number; prompt?: string; confidenceThreshold?: number; confidenceMode?: ConfidenceMode; statusSignal?: TaskStatusSignal; crossDomain?: { enabled: boolean; currentPillar?: string; currentIntent?: string; timeRange?: string; maxSignals?: number }; ci?: { enabled: boolean; project?: string; includeBuildStatus?: boolean; includeTestResults?: boolean; includeDeployStatus?: boolean; maxSignals?: number } }): Promise<{ messages: any[]; estimatedTokens: number; /** M1: memory-selection figure (legacy meaning of estimatedTokens before M1). */ memorySelectionTokens?: number; /** M1: fixed request overhead included in estimatedTokens. */ requestOverheadTokens?: number; /** M1: "schemas" | "names-only" | "none". */ overheadSource?: string; systemPromptAddition?: string; promptAuthority?: string; confidenceReport?: ConfidenceReport; crossDomainReport?: { signalsInjected: number; totalTokens: number; correlations: InjectedSignal[] }; ciReport?: { signalsInjected: number; totalTokens: number; signals: CISignal[] }; driftScore?: number; autoCompact?: boolean; newSessionSuggestion?: string; roleConflicts?: RoleConflictRecord[]; roleBreakdown?: RoleBreakdown }> {
    if (this.config.debug) this.logger.info(`[claw-ctx] assemble() called, sessionId=${p.sessionId}, messages=${p.messages?.length ?? 0}, tokenBudget=${p.tokenBudget ?? 0}`);
    // #33: the host may inject the model's true window per turn; prefer it over
    // the startup config value. Never derive it from tokenBudget.
    if (typeof p.modelContextWindow === "number" && Number.isFinite(p.modelContextWindow) && p.modelContextWindow > 0) {
      this._hostContextWindow = p.modelContextWindow;
    }
    this._session(p.sessionId);
    // v6.25.0 (WI-3): capture the pinned task intent (gate-on only; no-op gate-off).
    if (this._contextToolEnabled) this._ensurePinnedIntent(p.sessionId, p.messages ?? []);
    // v6.13.0 P1: record host-supplied stage (no-op when the trigger is disabled)
    this._stageTrigger.noteStage(p.sessionId, p.statusSignal?.stage);

    // v6.14.0: cold start after a host reset boundary or process restart —
    // load session-summary history once so the existing [Session History]
    // block below is not empty. Warm turns already carry the live messages.
    if (
      this._sessionResume &&
      this._isColdStartMessages(p.messages) &&
      !this._resumeBootstrapped.has(p.sessionId)
    ) {
      this._resumeBootstrapped.add(p.sessionId);
      try {
        await this._sessionResume.bootstrap(p.sessionId);
      } catch (error) {
        this.logger.warn(
          `[claw-ctx] cold-start resume bootstrap failed (non-blocking): ${String(error)}`,
        );
      }
    }

    // v5.16.0: Get model-aware optimization hint
    if (p.model) {
      this._lastOptimizationHint = this._modelOptimizer.getOptimizationHint(p.model);
      if (this.config.debug) {
        this.logger.info(`[claw-ctx] Model-aware optimization: model=${p.model}, strategy=${this._lastOptimizationHint.strategy}, cacheStaticPrefix=${this._lastOptimizationHint.cacheStaticPrefix}`);
      }
    } else {
      this._lastOptimizationHint = null;
    }

    // Apply confidence mode if specified
    if (p.confidenceMode && p.confidenceMode !== "disabled") {
      const gate = new ConfidenceGate({
        threshold: p.confidenceThreshold,
        mode: p.confidenceMode,
      });
      this.confidenceGate = gate;
    }

    // v5.0.0: Feed messages to drift detector
    // v5.1.1: Batch drift alerts for cache stability
    const recentMsgs = p.messages.slice(-2).map((m: any) => ({
      content: extractText(m),
      role: m.role,
    }));
    const newDriftAlerts = this.driftDetector.feedTurn(recentMsgs);
    if (newDriftAlerts.length > 0) {
      this._pendingDriftAlerts.push(...newDriftAlerts);
    }

    // v5.1.1: Check for sudden drift change (immediate injection)
    const currentDriftScore = this.driftDetector.getDriftScore();
    const scoreGap = Math.abs(currentDriftScore - this._lastDriftScore);
    const suddenChange = scoreGap > 0.3;

    // v5.2.1: Only inject on sudden change (score gap > 0.3)
    // Alerts persist for entire session (sticky)
    if (suddenChange) {
      this.driftAlerts = [...this._pendingDriftAlerts];
      this._pendingDriftAlerts = [];
      this.logger.debug?.(`[claw-ctx] Drift sudden change detected (gap=${scoreGap.toFixed(2)}), injecting ${this.driftAlerts.length} alerts`);
    }
    // ELSE: Keep existing driftAlerts (sticky for session)
    this._lastDriftScore = currentDriftScore;

    const q = p.prompt || extractText(p.messages[p.messages.length - 1]) || "";
    const budget = p.tokenBudget ?? 4000;
    let mems: any[] = this.cache.get(q) ?? [];
    if (!mems.length) { try { const r = await this.manager.search(q, undefined, this.config.topK ?? 10); mems = (r as any)?.memories ?? r ?? []; if (Array.isArray(mems)) this.cache.set(q, mems); } catch (e) { this.logger.warn("[claw-ctx] search fail:", e); } }
    // v6.21.0: generic recall drops continuity snapshots — the recap/history path
    // formats them deliberately, and a raw JSON blob here is prompt noise only.
    if (Array.isArray(mems) && mems.length > 0) {
      const excludeTags = this.config.memoryExcludeTags ?? DEFAULT_MEMORY_EXCLUDE_TAGS;
      const before = mems.length;
      mems = mems.filter((m: any) => !isExcludedMemoryRecord(m, excludeTags));
      if (mems.length !== before && this.config.debug) {
        this.logger.info(`[claw-ctx] memory recall dropped ${before - mems.length} excluded record(s)`);
      }
    }
    // v6.22.0: stock defense — records written before the write-side gates may
    // still sit in the store; quarantined sessions have no readers and their
    // ids are rebuilt per run (host remove lifecycle), so they must never rank.
    {
      const exPrefixes = this._excludeSessionPrefixes();
      if (Array.isArray(mems) && mems.length > 0 && exPrefixes.length > 0) {
        const before = mems.length;
        mems = mems.filter((m: any) => !matchesSessionPrefix(recordSessionId(m), exPrefixes));
        if (mems.length !== before && this.config.debug) {
          this.logger.info(`[claw-ctx] memory recall dropped ${before - mems.length} quarantined-session record(s)`);
        }
      }
    }
    // v6.24.0: internal-record screen for the relevant-information path
    // (design docs/design/claw-ctx-relevant-internal-filter.md). Snapshot /
    // pre-compact / subagent / other derived records are never relevant
    // information → dropped unconditionally (parseRecap A-3 precedent; not
    // overridable via memoryExcludeTags). JSON-shape session_summary records
    // collapse to the NEWEST per session (tag-governed eligibility; legacy
    // textual summaries stay outside the collapse — review ruling 2).
    if (Array.isArray(mems) && mems.length > 0) {
      const before = mems.length;
      const drop = new Set<number>();
      const newestSummary = new Map<string, { idx: number; ts: number }>();
      mems.forEach((m: any, idx: number) => {
        const kind = classifyInternalRecord(m);
        if (kind === "snapshot" || kind === "pre-compact" || kind === "subagent" || kind === "derived") {
          drop.add(idx);
          return;
        }
        // CR-1: moved BEFORE the kind !== "summary" early return — malformed
        // untagged {"derivedBy":"session-summary"… payloads classify as null
        // (JSON parse fails) but must still be refused by the v6.21.0 pinned
        // contract, which used a regex and never required valid JSON.
        // v6.21.0 pinned contract: an untagged session-summary-shaped record
        // carrying the derived marker is still refused; tags are the
        // operator's opt-in surface (reviewer ruling 1: tag-governed).
        // Tagged records keep the shape-authoritative classification (V-1):
        // a summary body under a non-summary tag stays a summary candidate.
        const rawTags = Array.isArray(m?.tags) ? m.tags : [];
        if (rawTags.length === 0 && !hasSummaryTag(m) && hasSessionSummaryDerivedMarker(m)) {
          drop.add(idx);
          return;
        }
        if (kind !== "summary") return; // ordinary memory (legacy text summary stays here)
        const key = internalSessionKey(m);
        if (key === null) return; // no session key → singleton, never cross-collapsed
        const ts = internalRecordTimestamp(m);
        const cur = newestSummary.get(key);
        if (!cur) {
          newestSummary.set(key, { idx, ts });
          return;
        }
        if (ts > cur.ts) {
          drop.add(cur.idx);
          newestSummary.set(key, { idx, ts });
        } else {
          // tie → earlier candidate order wins (reviewer ruling 3: deterministic)
          drop.add(idx);
        }
      });
      if (drop.size > 0) {
        mems = mems.filter((_: any, idx: number) => !drop.has(idx));
        if (this.config.debug) {
          this.logger.info(`[claw-ctx] memory recall dropped ${before - mems.length} internal record(s)`);
        }
      }
    }
    // v6.21.1 B1: content-hash dedup. Real hosts duplicate as SAME CONTENT under
    // DIFFERENT ids (storeOnEveryTurn mints a fresh id per turn), so the dedup key
    // is sha1(content), never the record id (measured: same-id repeats 0,
    // same-content repeats 20 / 50). Highest-scoring copy wins; contentless or
    // unhashable records pass through untouched (6.21.0 fail-open style).
    if (Array.isArray(mems) && mems.length > 1) {
      const best = new Map<string, { rec: any; score: number; idx: number }>();
      const unhashable: Array<{ rec: any; idx: number }> = [];
      mems.forEach((m: any, idx: number) => {
        const content = typeof m?.content === "string" ? m.content : "";
        if (!content.trim()) { unhashable.push({ rec: m, idx }); return; }
        const key = createHash("sha1").update(content).digest("hex");
        const score = readHitScore(m).score;
        const cur = best.get(key);
        if (!cur || score > cur.score) best.set(key, { rec: m, score, idx });
      });
      const kept = [...best.values(), ...unhashable]
        .sort((a, b) => a.idx - b.idx)
        .map((entry) => entry.rec);
      if (kept.length !== mems.length && this.config.debug) {
        this.logger.info(`[claw-ctx] memory recall dedup dropped ${mems.length - kept.length} duplicate-content record(s)`);
      }
      mems = kept;
    }
    if (!Array.isArray(mems) || mems.length === 0) {
      // v5.2.1: Still inject RL/governance/cross-domain/CI even without memories (cached)
      // v6.8.0: role-aware ordering + conflict arbitration at the assembly layer
      // v6.10.0: error-card reminder rides the no-memory path too — prevention
      // reminders are independent of generic recall (joint design §3.2)
      const additions = await this._cachedExternalContext(p.sessionId);
      additions.push(...this._drainGuardHints(p.sessionId));
      const errorCardEarly = this._cachedErrorCardSearch(q, p.statusSignal);
      if (errorCardEarly) additions.unshift(toRoleHint("error-card", errorCardEarly));
      const crossDomainResult = await this._cachedCrossDomain(p);
      if (crossDomainResult) additions.push(crossDomainResult.hint);
      const ciResult = await this.injectCIContext(p);
      if (ciResult) additions.push(ciResult.hint);
      const assembled = this._assembleRoleAware(additions);
      let sys = assembled.text;
      sys = this._injectSessionResume(sys);
      // v6.25.0 (WI-4): context cue on the no-memory path too.
      const cuedEarlySys = this._maybeAppendContextCue({
        sessionId: p.sessionId,
        messages: p.messages,
        tokenBudget: p.tokenBudget,
        availableTools: p.availableTools,
        prompt: p.prompt,
        runtimeContext: (p as any).runtimeContext,
        runtimeSettings: (p as any).runtimeSettings,
      }, sys || undefined);
      if (cuedEarlySys !== undefined) sys = cuedEarlySys;
      const earlyParts = this._runtimeRequestParts((p as any).runtimeContext);
      const budgeted = this._enforceAssembleBudget({
        sessionId: p.sessionId,
        messages: p.messages,
        systemPrompt: sys || earlyParts.systemPrompt,
        toolSchemas: earlyParts.toolSchemas,
        availableTools: p.availableTools,
        prompt: p.prompt === undefined ? extractText(p.messages[p.messages.length - 1]) : p.prompt,
        runtimeContext: (p as any).runtimeContext,
        runtimeSettings: (p as any).runtimeSettings,
        model: p.model,
        tokenBudget: p.tokenBudget,
        modelContextWindow: p.modelContextWindow,
      });
      return {
        messages: budgeted.messages,
        estimatedTokens: budgeted.estimatedTokens,
        systemPromptAddition: sys,
        requestOverheadTokens: budgeted.pressure.overheadTokens,
        overheadSource: budgeted.pressure.overheadSource,
        confidenceReport: this.confidenceGate
          ? { totalItems: 0, passedItems: 0, avgConfidence: 0, threshold: this.confidenceGate.getConfig().threshold, mode: this.confidenceGate.getConfig().mode }
          : undefined,
        crossDomainReport: crossDomainResult?.report,
        ciReport: ciResult?.report,
        roleConflicts: assembled.roleConflicts,
        roleBreakdown: assembled.roleBreakdown,
      };
    }

    // Convert to scored items
    const maxItemChars = this.config.memoryMaxItemChars ?? DEFAULT_MEMORY_MAX_ITEM_CHARS;
    let scoreFieldMissing = 0;
    let items: ScoredItem[] = mems.map((m: any) => {
      const hit = readHitScore(m);
      if (hit.missing) scoreFieldMissing++;
      return { content: capMemoryItem(m.content ?? "", maxItemChars), score: hit.score };
    });

    // Apply C2 confidence gating
    let confidenceReport: ConfidenceReport | undefined;
    if (this.confidenceGate) {
      const gated = this.confidenceGate.gate(items);
      items = gated.passed;
      confidenceReport = {
        ...gated.report,
        scoreFieldMissing,
        memoryDroppedByGate: gated.report.totalItems - gated.report.passedItems,
      };
    } else {
      // Legacy: simple score >= 0.3 filter
      items = items.filter((m) => m.score >= 0.3);
    }

    const sel = selectByBudget(items, budget);
    const tokens = sel.reduce((s, m) => s + estimateTokens(m.content), 0);

    // v5.2.0: Separate stable prefix from dynamic suffix for cache optimization
    const stableAdditions: string[] = [];
    // v6.8.0: Dynamic suffix segments carry role hints for conflict arbitration
    const dynamicAdditions: RoleHint[] = [];

    // === STABLE PREFIX (cached by DeepSeek) ===

    // v5.6.0: Preload context using ContextAssembler
    // v5.8.0: Skip ContextAssembler when injectMode="recap" — use SessionResumeManager instead
    const resumeConfig = this._sessionResume?.getConfig();
    const isRecapMode = resumeConfig?.injectMode === "recap";

    if (this._contextAssembler && this._taskTypeDetector && !isRecapMode) {
      try {
        const messages = p.messages ?? [];
        const lastMessage = messages[messages.length - 1];
        const query = this._extractTextFromMessage(lastMessage);
        const taskSignature = this._taskTypeDetector.detect(query ?? "");
        this._lastDetectedTaskType = taskSignature.type; // v6.10.0: error-card retrieval fallback dimension

        this._lastAssemblyResult = await this._contextAssembler.assemble(
          p.sessionId,
          taskSignature.type,
          query
        );

        // Log quality if available
        if (this._lastAssemblyResult.quality && this.config.debug) {
          this.logger.info(`[claw-ctx] Context quality: ${this._lastAssemblyResult.quality.overall.toFixed(2)} (${this._lastAssemblyResult.quality.assessment})`);
        }
      } catch (error) {
        // Non-blocking: fallback to cached result or null
        if (this.config.debug) {
          this.logger.warn("[claw-ctx] ContextAssembler preload failed:", error);
        }
        this._lastAssemblyResult = null;
      }
    }

    // v5.2.0: Session resume first (fixed format)
    const sessionResumeBlock = this._buildStableSessionResume(p.sessionId);
    if (sessionResumeBlock) {
      stableAdditions.push(sessionResumeBlock);
    }

    // v6.10.0: error-pattern-card reminder block (status-driven retrieval, joint
    // design §3). Pushed BEFORE the memory block (ruling: prevention reminders
    // outrank generic recall). mem missing/erroring → block absent, main flow
    // untouched (graceful discipline shared with the claw-mem import seam).
    const errorCardBlock = this._cachedErrorCardSearch(q, p.statusSignal);
    if (errorCardBlock) {
      stableAdditions.push(errorCardBlock);
    }

    // v5.2.0: Memory search (cached)
    const memoryBlock = this._cachedMemorySearch(q, budget, sel);
    if (memoryBlock) {
      stableAdditions.push(memoryBlock);
    }

    // === DYNAMIC SUFFIX (changes each turn) ===

    // v5.2.1: RL experience + governance signal injection (session-cached)
    const externalAdditions = await this._cachedExternalContext(p.sessionId);
    dynamicAdditions.push(...externalAdditions);

    // v5.2.1: Cross-domain signal injection with pillar/intent change detection
    const crossDomainResult = await this._cachedCrossDomain(p);
    if (crossDomainResult) dynamicAdditions.push(crossDomainResult.hint);

    // CI/CD signal injection (v4.0.0)
    const ciResult = await this.injectCIContext(p);
    if (ciResult) dynamicAdditions.push(ciResult.hint);

    // Build stable prefix
    const stablePrefix = stableAdditions.length ? stableAdditions.join("\n\n") : undefined;

    // Build dynamic suffix with drift, strategy, warnings (v6.8.0: role hints)
    let dynamicSuffix: string | undefined;
    let roleConflicts: RoleConflictRecord[] | undefined;
    let roleBreakdown: RoleBreakdown | undefined;

    // v5.0.0: Include drift alerts in system prompt (rubric role, P4)
    if (this.driftAlerts.length > 0) {
      const recent = this.driftAlerts.slice(-2);
      const driftBlock = recent
        .map((a) => `[Drift ${a.level.toUpperCase()}] Score: ${a.driftScore.toFixed(2)} — ${a.suggestedActions.map((act) => act.description).join("; ")}`)
        .join("\n");
      dynamicAdditions.push(toRoleHint("drift", `[Drift Monitor]\n${driftBlock}`, this.config.roleOverrides));
    }

    // v4.16.0: Prompt strategy injection (metadata role, P5)
    try {
      const lastUserMsg = [...p.messages].reverse().find((m: any) => m.role === "user");
      const taskContent = extractText(lastUserMsg || p.messages[p.messages.length - 1] || "");
      const taskType = this._promptStrategy.detectTaskType(taskContent);
      const strategy = this._promptStrategy.selectStrategy({ taskType, content: taskContent });
      const strategyAddition = this._promptStrategy.getSystemPromptAddition(strategy);
      if (strategyAddition) {
        dynamicAdditions.push(toRoleHint("prompt-strategy", strategyAddition, this.config.roleOverrides));
      }
    } catch {
      // prompt strategy failure is non-blocking
    }

    // v4.18.0: Multimodal content detection (metadata role, P5)
    try {
      const multimodalItems = this._multimodalHandler.prioritize(p.messages);
      for (const item of multimodalItems.slice(0, 5)) {
        const text = this._multimodalHandler.modalityToText(item);
        if (text) {
          // v4.18.0 joined with single "\n"; preserved via separator for v6.7.3 equivalence
          dynamicAdditions.push(toRoleHint("multimodal", text, this.config.roleOverrides, "\n"));
        }
      }
    } catch {
      // multimodal failure is non-blocking
    }

    // v4.17.0: Structured context detection and position optimization (metadata role, P5)
    try {
      // Detect and verbalize structured data in recent messages
      const recentUserMsgs = p.messages.filter((m: any) => m.role === "user").slice(-2);
      for (const msg of recentUserMsgs) {
        const text = extractText(msg);
        const dataType = this._structuredHandler.detect(text);
        if (dataType && dataType !== "sql-result") {
          const verbalized = this._structuredHandler.verbalize(text, dataType);
          if (verbalized !== text) {
            dynamicAdditions.push(toRoleHint("structured", verbalized, this.config.roleOverrides));
          }
        }
      }
    } catch {
      // structured context failure is non-blocking
    }

    // v6.13.0 P3: continuation-guard re-fetch hints ride the dynamic suffix
    dynamicAdditions.push(...this._drainGuardHints(p.sessionId));

    // v6.8.0: Assemble dynamic suffix — priority ordering + conflict arbitration
    // when roleAwareInjection is enabled; otherwise byte-identical to v6.7.3.
    {
      const assembled = this._assembleRoleAware(dynamicAdditions);
      dynamicSuffix = assembled.text;
      roleConflicts = assembled.roleConflicts;
      roleBreakdown = assembled.roleBreakdown;
    }

    // v6.17.4: assemble returns the exact request context. Budget enforcement
    // below may remove whole old turns and insert one marker, but it must never
    // reorder messages or rewrite their content (position optimization used to
    // reorder here, which would make the budget result non-deterministic).
    const resultMessages = p.messages;

    // v4.19.0: Overflow detection — warn if approaching budget limit
    // v5.1.1: Deduplicate token warning (emit only once until compact)
    // M1 (task book §3.2-A): the request — not the memory-selection `tokens` —
    // decides this. `availableTools` is finally consumed here (and only as a
    // names-only floor; the host never hands down schemas).
    const budgetLimit = p.tokenBudget ?? 8000;
    const requestParts = this._runtimeRequestParts((p as any).runtimeContext);
    const requestPressure = this._measureRequest(p.sessionId, resultMessages, {
      availableTools: p.availableTools,
      systemPrompt: requestParts.systemPrompt,
      toolSchemas: requestParts.toolSchemas,
      prompt: p.prompt === undefined ? extractText(p.messages[p.messages.length - 1]) : p.prompt,
      runtimeContext: (p as any).runtimeContext,
    });
    const estimatedPromptTokens = requestPressure.estimatedPromptTokens;
    const { targetTokens: assembleTarget } = this._resolveTargetBudget(budgetLimit, (p as any).runtimeSettings, requestPressure.overheadTokens);
    const warningThreshold =
      assembleTarget > 0 ? assembleTarget : Math.floor(budgetLimit * (this.config.targetRatio ?? BUDGET_RATIOS.targetRatio));
    if (estimatedPromptTokens > warningThreshold && !this._tokenWarningEmitted) {
      const overflowWarn = `[Token Budget Warning: request ≈${estimatedPromptTokens}/${budgetLimit} tokens (overhead ${requestPressure.overheadTokens}, source ${requestPressure.overheadSource}; threshold ${warningThreshold}) — consider compaction]`;
      dynamicAdditions.push(toRoleHint("token-warning", overflowWarn, this.config.roleOverrides));
      this._tokenWarningEmitted = true;
    }

    // v4.20.0: Drift auto-response signals
    const driftScore = this.driftDetector.getDriftScore();
    const autoCompact = this._autoCompact.shouldCompact(driftScore);
    let newSessionSuggestion: string | undefined;
    // v5.2.1: Auto-session suggestion only once per session
    if (!this._autoSessionSuggested && this._autoSession.shouldSuggestNewSession(driftScore)) {
      this._autoSessionSuggested = true;
      newSessionSuggestion = this._autoSession.generateSuggestion();
      // Append suggestion to system prompt as well
      dynamicAdditions.push(toRoleHint("auto-session", `[Auto-Session] ${newSessionSuggestion}`, this.config.roleOverrides));
      this.logger.debug?.(`[claw-ctx] Auto-session suggestion triggered: ${newSessionSuggestion}`);
    }

    // v5.2.0: Combine stable prefix + dynamic suffix
    // DeepSeek will cache the stable prefix portion
    let finalSys: string | undefined;
    if (stablePrefix && dynamicSuffix) {
      finalSys = `${stablePrefix}\n\n${dynamicSuffix}`;
    } else {
      finalSys = stablePrefix ?? dynamicSuffix;
    }
    // v6.25.0 (WI-4 / C-1): cue measured against the final system prompt (same
    // caliber as the returned estimatedTokens) and appended once before budget enforcement.
    const cuedFinalSys = this._maybeAppendContextCue({
      sessionId: p.sessionId,
      messages: resultMessages,
      tokenBudget: p.tokenBudget,
      availableTools: p.availableTools,
      prompt: p.prompt,
      runtimeContext: (p as any).runtimeContext,
      runtimeSettings: (p as any).runtimeSettings,
    }, finalSys);
    if (cuedFinalSys !== undefined) finalSys = cuedFinalSys;

    // M1 (task book §3.2-A, §4.2-2): the reported figure is the request-level
    // estimate (messages + system prompt + tool catalog + runtime context), so a
    // host that reads `estimatedTokens` sees the same caliber claw-ctx budgets on.
    // The memory-selection figure stays available as `memorySelectionTokens`.
    const finalSysPrompt = finalSys ?? undefined;
    const budgeted = this._enforceAssembleBudget({
      sessionId: p.sessionId,
      messages: resultMessages,
      systemPrompt: finalSysPrompt ?? requestParts.systemPrompt,
      toolSchemas: requestParts.toolSchemas,
      availableTools: p.availableTools,
      prompt: p.prompt === undefined ? extractText(p.messages[p.messages.length - 1]) : p.prompt,
      runtimeContext: (p as any).runtimeContext,
      runtimeSettings: (p as any).runtimeSettings,
      model: p.model,
      tokenBudget: p.tokenBudget,
      modelContextWindow: p.modelContextWindow,
    });
    const finalPressure = budgeted.pressure;

    return {
      messages: budgeted.messages,
      // Task book §3.2-A says "estimatedTokens = estimatedPromptTokens", but the
      // estimate is not yet calibrated (only afterTurn sees the provider truth),
      // and score-contract tests pin the uncalibrated request figure instead.
      estimatedTokens: finalPressure.estimatedPromptTokens,
      memorySelectionTokens: tokens,
      requestOverheadTokens: finalPressure.overheadTokens,
      overheadSource: finalPressure.overheadSource,
      systemPromptAddition: finalSys,
      confidenceReport,
      crossDomainReport: crossDomainResult?.report,
      ciReport: ciResult?.report,
      driftScore,
      autoCompact,
      newSessionSuggestion,
      roleConflicts,
      roleBreakdown,
    };
  }

  /** v6.17.4: every compaction decline emits both the observer event and one structured warning. */
  private _recordCompactionSkipped(p: {
    sessionId: string;
    triggerReason: "explicit" | "auto" | "force";
    reason: string;
    estimatedTokens: number;
    targetTokens?: number;
    callerReason?: CompactReason;
    note?: string;
  }): void {
    optimizerObserver.emitCompactionSkipped({
      sessionId: p.sessionId,
      triggerReason: p.triggerReason,
      reason: p.reason,
      tokensBefore: p.estimatedTokens,
      ...(p.callerReason !== undefined ? { callerReason: p.callerReason } : {}),
      ...(p.note !== undefined ? { note: p.note } : {}),
    });
    this.logger.warn(
      `[claw-ctx] compaction skipped: ${JSON.stringify({
        sessionId: p.sessionId,
        triggerReason: p.triggerReason,
        target: p.targetTokens ?? null,
        estimated: p.estimatedTokens,
        reason: p.reason,
        ...(p.callerReason !== undefined ? { callerReason: p.callerReason } : {}),
        ...(p.note !== undefined ? { note: p.note } : {}),
      })}`,
    );
  }

  // S2b B-2: sessionFile is a legacy locator only; host compaction call sites
  // never send it at top level (measured E2: embedded-agent `const m={…}` and
  // compact.queued payload both omit it — it only feeds the sessionTarget builder).
  async compact(p: { sessionId: string; sessionKey?: string; sessionFile?: string; tokenBudget?: number; force?: boolean; currentTokenCount?: number; compactionTarget?: string; customInstructions?: string; abortSignal?: AbortSignal; reserveForCrossDomain?: number; reserveForCI?: number; runtimeContext?: any; runtimeSettings?: { limits?: { promptTokenBudget?: number | null; maxOutputTokens?: number | null } } | null; triggerReason?: "explicit" | "auto" | "force"; sessionTarget?: ContextEngineSessionTarget; agentId?: string; reason?: CompactReason; note?: string }): Promise<{ ok: boolean; compacted: boolean; reason?: string; result?: { summary?: string; tokensBefore: number; tokensAfter?: number; details?: unknown; summaryPreview?: string } }> {
    if (p.abortSignal?.aborted) return { ok: false, compacted: false, reason: "aborted" };
    this._session(p.sessionId);

    // v6.9.0 (ADR-4 §5.2): explicit ctx_compact defaults to "force" when forcing,
    // afterTurn self-trigger passes "auto" explicitly.
    const triggerReason = p.triggerReason ?? (p.force ? "force" : "explicit");

    // v6.25.0 (V2-1): the locator fallback is gated — gate-off resolution stays
    // identical to 6.24.1 (no map lookup, no behaviour change on the tool path).
    const sessionFile = p.sessionFile || (this._contextToolEnabled ? this._knownSessionFiles.get(p.sessionId) : undefined);
    // v6.20.0 storage-neutral compaction (design r2c2 §三). Both host compaction
    // call sites — embedded-agent (recovery) and compact.queued (preflight, the
    // v6.19.x defect path) — always pass a top-level sessionTarget and never a
    // top-level sessionFile (measured E2); when a runtime session target is
    // present, the runtime store is the source of truth and compaction is
    // delegated instead of decided from the legacy jsonl locator.
    // F1 key distribution: queued carries runtimeContext.forceReason and NO
    // trigger; recovery is the reverse. Read both for audit, forceReason first.
    const triggerSource =
      (p.runtimeContext as { forceReason?: unknown } | undefined)?.forceReason ??
      (p.runtimeContext as { trigger?: unknown } | undefined)?.trigger;
    if (p.sessionTarget?.sessionId || p.sessionTarget?.storePath) {
      const delegate = await loadDelegate();
      const curT = p.currentTokenCount ?? 0;
      const targetT = p.tokenBudget ?? curT;
      if (!delegate) {
        // §〇 probe-observability: loadDelegate() caches silently, so warn here
        // once per attempt when delegation is unavailable for a target-backed session.
        this.logger.warn(`[claw-ctx] compaction skipped: host delegate unavailable (sessionId=${p.sessionId}; probe found no delegateCompactionToRuntime export)`);
        const reason = "compaction runtime unavailable";
        this._recordCompactionSkipped({
          sessionId: p.sessionId,
          triggerReason,
          callerReason: p.reason,
          note: p.note,
          reason,
          estimatedTokens: curT,
          targetTokens: targetT,
        });
        return { ok: false, compacted: false, reason };
      }
      // NOTE: runtimeContext 原引用透传，见 Vision r2 F2 — 勿改为 spread
      // (host indexes its compaction recorder in WeakMap<runtimeContext, recorder>;
      // a copy silently loses bookkeeping). Explicit fields below only exclude
      // legacy p members (sessionFile/triggerReason/reserveFor*) — NOT a copy of runtimeContext.
      let d: CompactionDelegateResult;
      try {
        d = await delegate({
          sessionId: p.sessionId,
          sessionKey: p.sessionKey,
          agentId: p.agentId ?? p.sessionTarget?.agentId,
          sessionTarget: p.sessionTarget,
          tokenBudget: p.tokenBudget,
          currentTokenCount: p.currentTokenCount,
          force: p.force,
          customInstructions: p.customInstructions,
          abortSignal: p.abortSignal,
          runtimeContext: p.runtimeContext,
        });
      } catch (e) {
        this.logger.warn(`[claw-ctx] compaction delegate threw (sessionId=${p.sessionId}): ${e}`);
        const reason = "runtime compaction error";
        this._recordCompactionSkipped({
          sessionId: p.sessionId,
          triggerReason,
          callerReason: p.reason,
          note: p.note,
          reason,
          estimatedTokens: curT,
          targetTokens: targetT,
        });
        return { ok: false, compacted: false, reason };
      }
      if (d.ok && d.compacted) {
        // Q4/C1: no assemble() re-check (compact() has no messages, engine.ts:715);
        // insufficiency = tokensAfter > budget, strict greater-than, host semantics.
        const rtBudget = (p.runtimeContext as { tokenBudget?: unknown } | undefined)?.tokenBudget;
        const budget = p.tokenBudget ?? (typeof rtBudget === "number" ? rtBudget : undefined);
        const ta = d.result?.tokensAfter;
        let insufficient = false;
        if (typeof ta !== "number") {
          // F5: missing tokensAfter — do NOT guess; log both budgets; no downgrade flag.
          this.logger.warn(`[claw-ctx] delegate result missing tokensAfter (sessionId=${p.sessionId}; p.tokenBudget=${String(p.tokenBudget)}; runtimeContext.tokenBudget=${String(rtBudget)}); insufficiency not judged`);
        } else if (typeof budget === "number") {
          insufficient = ta > budget;
        } else {
          this.logger.warn(`[claw-ctx] no numeric budget for insufficiency check (sessionId=${p.sessionId}; p.tokenBudget=${String(p.tokenBudget)}; runtimeContext.tokenBudget=${String(rtBudget)})`);
        }
        let result = d.result;
        if (insufficient) {
          // F5: record both budget figures on the downgrade decision.
          this.logger.warn(`[claw-ctx] compaction insufficient after runtime delegate (sessionId=${p.sessionId}; tokensAfter=${ta} > budget=${budget}; p.tokenBudget=${String(p.tokenBudget)}; runtimeContext.tokenBudget=${String(rtBudget)})`);
          const base = result ?? { tokensBefore: curT };
          const prev = base.details && typeof base.details === "object"
            ? (base.details as Record<string, unknown>)
            : {};
          result = { ...base, details: { ...prev, compactionInsufficient: true } };
        }
        // Peter ruling (a) / design §三.2 B2: a persisted delegate result is
        // reported verbatim — compacted stays true even when insufficient.
        // Q3: new audit source "runtime_delegate"; persisted:true is the truth bit.
        optimizerObserver.emitCompactionCompleted({
          sessionId: p.sessionId,
          triggerReason,
          tokensBefore: d.result?.tokensBefore ?? curT,
          // S2b B-1 red line: tokensAfter is REAL or ABSENT — never guessed from
          // tokensBefore/curT (that was the exact shape of the retired v6.19.2 lie).
          ...(typeof ta === "number" ? { tokensAfter: ta } : {}),
          removedMessages: 0,
          keptMessages: 0,
          durationMs: 0,
          persisted: true,
          source: "runtime_delegate",
          effectiveBudget: typeof budget === "number" ? budget : undefined,
          triggerSource: typeof triggerSource === "string" ? triggerSource : undefined,
          ...(p.reason !== undefined ? { reason: p.reason } : {}),
          ...(p.note !== undefined ? { note: p.note } : {}),
        });
        // v6.20.1: positive-path observability. Success used to be silent, turning
        // every verification into archaeology-by-absence-of-failures. The single
        // INFO template below is the one grep anchor proving a delegation really
        // happened. tokensAfter/budget are REAL or absent/unknown — never
        // substituted (S2b B-1 red line applies to logs too).
        this.logger.info(
          `[claw-ctx] compact delegated: sessionId=${p.sessionId} tokensBefore=${String(d.result?.tokensBefore ?? curT)} tokensAfter=${typeof ta === "number" ? String(ta) : "absent"} budget=${typeof budget === "number" ? String(budget) : "unknown"} insufficient=${String(insufficient)} triggerReason=${triggerReason} triggerSource=${typeof triggerSource === "string" ? triggerSource : "none"} source=runtime_delegate`,
        );
        return { ok: true, compacted: true, reason: d.reason, result };
      }
      if (d.ok) {
        const reason = d.reason ?? "no compaction needed";
        this._recordCompactionSkipped({
          sessionId: p.sessionId,
          triggerReason,
          callerReason: p.reason,
          note: p.note,
          reason,
          estimatedTokens: curT,
          targetTokens: targetT,
        });
        return { ok: true, compacted: false, reason, result: d.result };
      }
      const reason = `runtime compaction failed: ${d.reason ?? "unknown"}`;
      this._recordCompactionSkipped({
        sessionId: p.sessionId,
        triggerReason,
        callerReason: p.reason,
        note: p.note,
        reason,
        estimatedTokens: curT,
        targetTokens: targetT,
      });
      return { ok: false, compacted: false, reason };
    }
    if (!sessionFile || !fs.existsSync(sessionFile)) {
      const cur = p.currentTokenCount ?? 50000;
      const baseThreshold = this.config.compactThreshold ?? 100000;
      const crossDomainReserve = p.reserveForCrossDomain ?? 0;
      const ciReserve = p.reserveForCI ?? 0;
      const effectiveThreshold = baseThreshold - crossDomainReserve - ciReserve;
      if (!p.force && cur < effectiveThreshold) {
        const reason = `below threshold (${cur} < ${effectiveThreshold})`;
        this._recordCompactionSkipped({
          sessionId: p.sessionId,
          triggerReason,
          callerReason: p.reason,
          note: p.note,
          reason,
          estimatedTokens: cur,
          targetTokens: effectiveThreshold,
        });
        return { ok: true, compacted: false, reason, result: { tokensBefore: cur, tokensAfter: cur } };
      }
      if (triggerReason === "auto") {
        const reason = "session file absent — budget enforced at assemble()";
        this._recordCompactionSkipped({
          sessionId: p.sessionId,
          triggerReason,
          callerReason: p.reason,
          note: p.note,
          reason,
          estimatedTokens: cur,
          targetTokens: effectiveThreshold,
        });
        return { ok: true, compacted: false, reason, result: { tokensBefore: cur, tokensAfter: cur } };
      }
      // v6.20.0: the v6.19.2 stop-loss branch (force + preflight_required answered
      // as a completed, non-persisted compaction) is retired here — runtime-store
      // sessions are delegated above; reaching this point means there is neither
      // a session target nor a live jsonl, which stays an honest failure.
      const reason = "cannot persist compaction: no session target and no session file";
      this._recordCompactionSkipped({
        sessionId: p.sessionId,
        triggerReason,
        callerReason: p.reason,
        note: p.note,
        reason,
        estimatedTokens: cur,
        targetTokens: effectiveThreshold,
      });
      return { ok: false, compacted: false, reason, result: { tokensBefore: cur, tokensAfter: cur } };
    }

    // tokenBudget from gateway = context window size (e.g. 204800)
    // M1 (task book §3.2-C): the target is the *message* budget, so the fixed
    // request overhead (system prompt + tool catalog + runtime context) is
    // subtracted first, and the reserve comes from the host limits when present.
    // R-4: no more bare `window × 0.75`; ratios live in BUDGET_RATIOS.
    const contextWindow = p.tokenBudget ?? this.config.compactThreshold ?? 200000;
    const compactParts = this._runtimeRequestParts(p.runtimeContext);
    const compactionOverhead = estimateRequestPressure({
      messages: [],
      systemPrompt: compactParts.systemPrompt,
      toolSchemas: compactParts.toolSchemas,
      runtimeContext: p.runtimeContext,
    }).overheadTokens;
    const reserveForTarget =
      (p.reserveForCrossDomain ?? 0) + (p.reserveForCI ?? 0);
    const { targetTokens, reserveTokens } = this._resolveTargetBudget(
      contextWindow,
      p.runtimeSettings,
      compactionOverhead + reserveForTarget,
    );
    if (targetTokens <= 0) {
      const reason = `negative target budget: window=${contextWindow} reserve=${reserveTokens} overhead=${compactionOverhead + reserveForTarget}`;
      this._recordCompactionSkipped({
        sessionId: p.sessionId,
        triggerReason,
        callerReason: p.reason,
        note: p.note,
        reason,
        estimatedTokens: p.currentTokenCount ?? 0,
        targetTokens,
      });
      return { ok: false, compacted: false, reason, result: { tokensBefore: p.currentTokenCount ?? 0, tokensAfter: p.currentTokenCount ?? 0 } };
    }
    this.logger.info(
      `[claw-ctx] compact target: window=${contextWindow} reserve=${reserveTokens} overhead=${compactionOverhead + reserveForTarget} → targetTokens=${targetTokens} (ratio ${BUDGET_RATIOS.targetRatio})`,
    );

    try {
      // v6.5.0: pre-compaction memory flush — preserve important memories before
      // context is compacted away. Graceful degradation when claw-mem unavailable.
      try {
        const preCompactMems = await this.manager.search("important", undefined, 10);
        const items = Array.isArray(preCompactMems) ? preCompactMems : (preCompactMems as any)?.memories ?? [];
        for (const m of items.slice(0, 10)) {
          const text = typeof m === "string" ? m : (m as any)?.content ?? "";
          if (text) this.manager.store(`[pre-compact] ${text.slice(0, 300)}`, "episodic", ["pre-compaction"]);
        }
      } catch {
        this.logger.warn("[claw-ctx] pre-compaction memory flush skipped (claw-mem unavailable)");
      }

      const compactStart = Date.now();
      const result = await this._executeCompaction(sessionFile, targetTokens, p.sessionId, {
        overheadTokens: compactionOverhead + reserveForTarget,
        reserveTokens,
        reason: p.reason,
        note: p.note,
        environment: this._compactionBriefEnabled ? this._collectBriefEnvironment(p) : undefined,
      });
      if (!result.compacted) {
        // M3.3 (§5.3): non-convergence must be visible in the log with both numbers.
        if (result.converged === false) {
          const afterReq = (result.details as any)?.tokensAfterRequest ?? result.tokensAfter;
          this.logger.warn(
            `[claw-ctx] compact NOT converged: tokensAfter=${afterReq} > targetTokens=${targetTokens} (window=${contextWindow} reserve=${reserveTokens} overhead=${compactionOverhead + reserveForTarget}); returning compacted=false`,
          );
        }
        this._recordCompactionSkipped({
          sessionId: p.sessionId,
          triggerReason,
          callerReason: p.reason,
          note: p.note,
          reason: result.reason ?? "unknown",
          estimatedTokens: result.tokensBefore ?? 0,
          targetTokens,
        });
        return {
          ok: true,
          compacted: false,
          reason: result.reason,
          result: {
            tokensBefore: result.tokensBefore ?? 0,
            tokensAfter: result.tokensAfter ?? result.tokensBefore ?? 0,
            details: result.details,
          },
        };
      }
      // v5.1.1: Reset token warning flag after successful compaction
      this._tokenWarningEmitted = false;

      // Exo C1: append-only cost/cache annotation (separate ledger; fail-open,
      // never touches session history or compaction output).
      // F1: cache share comes from the latest host-reported usage of this
      // session — in-process ledger first, then the workspace-persisted ledger
      // fallback (F7-a). No usage anywhere → null (unknown), never a fake 0.
      const lastUsage =
        usageLedger.getLastMerged(p.sessionId)
        ?? readPersistedUsage(path.dirname(this._costLedgerPath), p.sessionId);
      const cachedTokenShare =
        lastUsage && lastUsage.mergedTotal > 0
          ? lastUsage.cacheReadTokens / lastUsage.mergedTotal
          : null;
      appendCostAnnotation(this._costLedgerPath, {
        at: Date.now(),
        event: "compaction",
        sessionId: p.sessionId,
        strategyVersion: `claw-ctx@${VERSION}`,
        triggerReason,
        inputTokens: result.tokensBefore ?? 0,
        outputTokens: result.tokensAfter ?? result.tokensBefore ?? 0,
        cachedTokenShare,
      });

      // v6.13.0 P3: arm the continuation guard + remember the summary (all
      // initiators: explicit / auto / force). No-op when the guard is disabled.
      this._lastSummaryBySession.set(p.sessionId, result.summaryBlock ?? "");
      this._continuationGuard.arm(p.sessionId);

      // v5.11.3: Sync in-memory and persisted state after compaction.
      // Why: _executeCompaction only rewrites the session file; _sessionState,
      // _checkpointManager, _sessionResume, and manager.store all still reflect
      // pre-compaction content. Without this sync, /new or restart after overflow
      // would inject stale (pre-compaction) context as recovery.
      try {
        const keptMsgs = (result as any).keptMsgs as Array<{ message?: any }> | undefined;
        const summaryBlock = (result as any).summaryBlock as string | undefined;

        // 1. Rebuild _sessionState from kept messages (drops entities from removed msgs)
        if (keptMsgs && keptMsgs.length > 0) {
          try {
            const extracted = SessionStateExtractor.extract(
              keptMsgs.map(m => m.message).filter(Boolean).map((m: any) => ({
                content: typeof m.content === "string" ? m.content : extractText(m),
                role: m.role || "user",
              })),
              p.sessionId,
            );
            this._sessionState = extracted;
            // v6.25.0 (WI-3): re-attach the pinned intent after the rebuild.
            const pinned = this._contextToolEnabled ? this._pinnedIntents.get(p.sessionId) : undefined;
            if (pinned !== undefined) this._sessionState.pinnedIntent = pinned;
            this.logger.info(`[claw-ctx] post-compact state rebuilt: entities=${extracted.entities?.length ?? 0}`);
          } catch (e: any) {
            this.logger.warn(`[claw-ctx] post-compact state rebuild failed: ${e?.message ?? e}`);
          }
        }

        // 2. Persist updated snapshot to claw-mem so restart sees post-compaction state
        // v6.22.0: skip when the session is quarantined (checkpoint writes a
        // session_snapshot; the judgment lives here, on the caller side).
        if (this._checkpointManager && !this.isExcludedSession(p.sessionTarget?.sessionId || p.sessionId)) {
          try {
            await this._checkpointManager.checkpoint(this._sessionState ?? undefined);
          } catch (e: any) {
            this.logger.warn(`[claw-ctx] post-compact checkpoint failed: ${e?.message ?? e}`);
          }
        }

        // 3. Persist compaction summary as episodic memory
        if (summaryBlock) {
          try {
            this.manager.store(summaryBlock, "episodic", ["compaction", "post-compact", "derived"], {
              sessionId: p.sessionId,
              kind: "derived",
              derivedBy: "compaction-summary",
            });
          } catch (e: any) {
            this.logger.warn(`[claw-ctx] post-compact episodic store failed: ${e?.message ?? e}`);
          }
        }
      } catch (e: any) {
        this.logger.warn(`[claw-ctx] post-compact state sync failed (non-blocking): ${e?.message ?? e}`);
      }
      // v6.25.0 (WI-1): a successful tool-originated compaction feeds the
      // proactive controller so the cue's cap/cooldown check stays truthful
      // (V-7). Auto paths pass no p.reason and keep using _recordProactiveCompaction.
      if (this._contextToolEnabled && p.reason !== undefined) {
        this._proactiveCompaction.recordCompaction(
          p.sessionId,
          result.tokensBefore ?? 0,
          result.tokensAfter ?? result.tokensBefore ?? 0,
          targetTokens,
          targetTokens,
        );
      }
      // v6.9.0 (ADR-4 §5.2): successful compaction outcome event
      const details = (result.details ?? {}) as { removedCount?: number; keptCount?: number };
      optimizerObserver.emitCompactionCompleted({
        sessionId: p.sessionId,
        triggerReason,
        tokensBefore: result.tokensBefore ?? 0,
        tokensAfter: result.tokensAfter ?? 0,
        removedMessages: details.removedCount ?? 0,
        keptMessages: result.keptMsgs?.length ?? 0,
        durationMs: Date.now() - compactStart,
        ...(result.digest ? { digestRounds: result.digest.rounds, digestTokens: result.digest.tokens } : {}),
        ...(p.reason !== undefined ? { reason: p.reason } : {}),
        ...(p.note !== undefined ? { note: p.note } : {}),
      });
      // v6.11.0 P4: record compaction quality (proactive rate / missing %)
      optimizerMetricsCollector.recordCompactionQuality({
        sessionId: p.sessionId,
        triggerReason,
        proactive: triggerReason === "auto",
        summaryText: result.summaryBlock ?? "", // CX-11: actual persisted summary, not the report line
        removedCount: details.removedCount ?? 0,
        consistency: result.consistency ?? "notMeasured", // CX-12: unmeasured ≠ measured-pass
      });
      // v6.25.0 (WI-5): opt-in trajectory record (one per successful local
      // compaction; never on skip/delegate). Append failure is warn-only (V-6).
      if (this._trajectoryEnabled) {
        try {
          const briefText = result.summaryBlock ?? "";
          const write = appendCompactionRecord(this._workspaceDir(), {
            ts: new Date().toISOString(),
            sessionId: p.sessionId,
            triggerReason,
            reason: p.reason ?? (triggerReason === "auto" ? "context_pressure" : "manual"),
            tokensBefore: result.tokensBefore ?? 0,
            tokensAfter: result.tokensAfter ?? result.tokensBefore ?? 0,
            keptCount: details.keptCount ?? result.keptMsgs?.length ?? 0,
            removedCount: details.removedCount ?? 0,
            briefTokens: estimateTokens(briefText),
            briefHash: briefHash(briefText),
            brief: briefText,
            digestRounds: result.digest?.rounds ?? null,
          });
          if (!write.ok) {
            this.logger.warn(`[claw-ctx] trajectory append failed (non-blocking): ${write.error ?? "unknown"}`);
          }
        } catch (e: any) {
          this.logger.warn(`[claw-ctx] trajectory append failed (non-blocking): ${e?.message ?? e}`);
        }
      }
      // v6.25.1 (CR-4): summaryPreview is a CAT-gated additive field. With all
      // CAT gates off the compact() success result object is byte-identical to
      // 6.24.1 again (no extra key).
      const catGateOn = this._contextToolEnabled || this._compactionBriefEnabled;
      return {
        ok: true,
        compacted: true,
        result: {
          summary: result.summary,
          tokensBefore: result.tokensBefore,
          tokensAfter: result.tokensAfter,
          details: result.details,
          ...(catGateOn
            ? { summaryPreview: (result.summaryBlock ?? "").slice(0, SUMMARY_PREVIEW_MAX_CHARS) }
            : {}),
        },
      };
    } catch (e: any) {
      this.logger.error("[claw-ctx] compaction failed:", e?.message ?? e);
      return { ok: false, compacted: false, reason: `compaction error: ${e?.message ?? e}` };
    }
  }

  /**
   * Real session compaction: read session file, keep recent messages,
   * summarize old ones, rewrite file. Returns the reduced file.
   */
  private async _executeCompaction(
    sessionFile: string,
    targetTokens: number,
    sessionId: string,
    opts: { overheadTokens?: number; reserveTokens?: number; reason?: CompactReason; note?: string; environment?: string[] } = {}
  ): Promise<{ compacted: boolean; reason?: string; summary: string; tokensBefore: number; tokensAfter?: number; details?: unknown; keptMsgs?: Array<{ line: string; type: string; message?: any }>; summaryBlock?: string; digest?: { rounds: number; tokens: number }; consistency?: "pass" | "rejected" | "degraded"; converged?: boolean }> {
    const lines = fs.readFileSync(sessionFile, "utf-8").split("\n").filter(l => l.trim());
    const entries: Array<{ line: string; type: string; message?: any; derived?: unknown }> = [];

    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        entries.push({ line, type: obj.type ?? "unknown", message: obj.message, derived: obj.derived });
      } catch {
        entries.push({ line, type: "unparseable" });
      }
    }

    // Separate header entries from message entries
    const headerTypes = new Set(["session", "model_change", "thinking_level_change", "custom", "custom_message"]);
    const headers = entries.filter(e => headerTypes.has(e.type));
    const msgEntries = entries.filter(e => e.type === "message");

    // v6.9.0: Pull persisted structural-digest entries out of consumption —
    // they are quasi-headers (rewritten every round, never kept/counted/tokenized).
    // Content is a string starting with the digest prefix (see _executeCompaction writer).
    let oldDigestText: string | null = null;
    let oldDigestRound: number | null = null;
    // v6.18.0: lineage of the digest that compaction may have to supersede.
    let oldDigestSupersededSourceIds: string[] | null = null;
    if (STRUCTURAL_DIGEST_ENABLED) {
      for (let i = msgEntries.length - 1; i >= 0; i--) {
        const c = msgEntries[i].message?.content;
        if (isDigestText(c)) {
          const line = msgEntries[i];
          msgEntries.splice(i, 1);
          if (oldDigestText === null) {
            oldDigestText = c;
            // Engine-private round counter lives on the JSON line (digestRound),
            // not in the text form (v1 is intentionally round-less; parseDigest
            // rebuilds rounds at 0). Absent counter → restart count at 1.
            try {
              const parsedLine = JSON.parse(line.line);
              oldDigestRound = (parsedLine.digestRound as number) ?? null;
              const lineage = parsedLine?.derived?.sourceEntryIds;
              if (oldDigestSupersededSourceIds === null && Array.isArray(lineage)) {
                oldDigestSupersededSourceIds = lineage.filter((id: unknown): id is string => typeof id === "string");
              }
            } catch {
              oldDigestRound = null;
            }
          }
        }
      }
    }

    // v6.14.1 (channel separation 1/2): derived entries (compaction summaries,
    // reset handoffs, …) stay in the transcript as read-only context, but they
    // are never a compaction source — this is the hard guard against
    // summary-of-summary drift.
    const derivedEntries = msgEntries.filter((e) => isDerivedTranscriptEntry(e));
    const sourceEntries = msgEntries.filter((e) => !isDerivedTranscriptEntry(e));
    const derivedTokens = derivedEntries.reduce((sum, e) => sum + this._estimateMessageTokens(e.message), 0);
    // CODE-REVIEW B-2: a fold original (`derivedBy: "fold"` / `"fold-file"`,
    // persisted by an earlier round) is reclaimable — `fold-store.gc()` removes
    // the file and the pointer entry is obsolete once the source is gone. It is
    // still charged to `newTokens` (it physically occupies the transcript), but
    // it must NOT count as un-compactable fixed overhead when deciding the
    // `digestCapped` exception, or a fold-heavy session would report
    // `compacted: true` forever while never converging.
    const foldOnlyTokens = derivedEntries.reduce((sum, e) => {
      const by = (e.derived as { derivedBy?: unknown } | undefined)?.derivedBy;
      return by === "fold" || by === "fold-file" ? sum + this._estimateMessageTokens(e.message) : sum;
    }, 0);
    const fixedDerivedTokens = derivedTokens - foldOnlyTokens; // B-2: floor-grade only

    if (sourceEntries.length === 0) {
      return { compacted: false, reason: "no messages to compact", summary: "", tokensBefore: 0 };
    }

    // Estimate tokens per message
    const msgTokens: number[] = [];
    let totalMsgTokens = 0;
    for (const e of sourceEntries) {
      const t = this._estimateMessageTokens(e.message);
      msgTokens.push(t);
      totalMsgTokens += t;
    }

    // v6.10.1: record the pre-trim view the evaluation saw — must happen
    // before any mutation so the trigger never observes a trimmed volume.
    this._lastEvaluationView = { sessionId, preTrimTokens: totalMsgTokens };

    if (totalMsgTokens <= targetTokens) {
      return { compacted: false, reason: `already under target (${totalMsgTokens} <= ${targetTokens})`, summary: "", tokensBefore: totalMsgTokens };
    }

    const useSemantic = this.config.compressionStrategy === "semantic";

    // v6.25.0 (WI-2): brief ceiling inside the M3.3 summary reserve.
    const briefMaxTokens = this._compactionBriefEnabled
      ? Math.min(BRIEF_MAX_TOKENS, Math.floor(targetTokens * SUMMARY_RESERVE_RATIO))
      : 0;
    const lastHeader = headers.length > 0 ? headers[headers.length - 1] : entries[0];
    let lastHeaderId = "root";
    try { lastHeaderId = JSON.parse(lastHeader.line).id ?? "root"; } catch { /* ok */ }

    let keptMsgs: Array<{ line: string; type: string; message?: any }>;
    let summaryBlock: string;
    // v6.11.0 P2: three-section self-consistency verdict (semantic branch only)
    let consistencyVerdict: "pass" | "rejected" | "degraded" | undefined;
    let removedCount: number;
    let removedMsgs: Array<{ line: string; type: string; message?: any }> = [];
    // v6.25.0 (WI-2): digest computed before the brief (gate-on only).
    let briefDigest: DigestComputation | null = null;

    if (useSemantic) {
      // v4.22.0: Semantic compression — preserve important messages
      const briefOverride = this._compactionBriefEnabled
        ? (ctx: { removedMsgs: Array<{ message?: any }>; removedCount: number; decisions: string[]; entities: string[]; topics: string[] }) => {
            const computed = this._computeStructuralDigest(
              ctx.removedMsgs as Array<{ line: string; type: string; message?: any }>,
              oldDigestText, oldDigestRound, sessionId, lastHeaderId,
            );
            briefDigest = computed;
            return renderCompactionBrief(this._buildBriefInput({
              sessionId,
              removedMsgs: ctx.removedMsgs as Array<{ line: string; type: string; message?: any }>,
              removedCount: ctx.removedCount,
              digest: computed?.digest ?? null,
              note: opts.note,
              environment: opts.environment,
              maxTokens: briefMaxTokens,
            }));
          }
        : undefined;
      const result: CompressionResult = briefOverride
        ? this._semanticCompressor.compress(sourceEntries, msgTokens, targetTokens, briefOverride)
        : this._semanticCompressor.compress(sourceEntries, msgTokens, targetTokens);
      // v6.11.0 P2: surface self-consistency verdict for P4 accounting
      consistencyVerdict = result.consistency?.status;
      keptMsgs = result.keptIndices.map(i => sourceEntries[i]);
      removedCount = result.removedIndices.length;
      // The "too few messages" guard runs AFTER the fold pass: a transcript whose
      // only problem is one oversized kept message can still be compacted by
      // folding, even when nothing is removable.
      summaryBlock = result.summary;
      const keptSet = new Set(result.keptIndices);
      removedMsgs = sourceEntries.filter((_, i) => !keptSet.has(i));
    } else {
      // Legacy: walk from newest to oldest.
      // M3.1 (task book §5.1): dual constraint — at most `maxKeepCount` entries
      // AND at most `keepBudgetRatio × targetTokens`. The old `Math.max(20, …)`
      // floor had no volume cap, which is precisely what made compaction
      // non-convergent on tool-heavy history. `minKeepFloor` (default 2) is the
      // hard bottom that keeps more than just the summary.
      const keepConfig = resolveKeepConfig({
        minKeep: this.config.minKeep,
        keepBudgetRatio: this.config.keepBudgetRatio,
        minKeepFloor: this.config.minKeepFloor,
      });
      // v6.25.0 (WI-2): when the brief is on, reserve its slice of the target so
      // kept + brief fits (semantic branch already reserves SUMMARY_RESERVE_RATIO).
      const selectionTarget = this._compactionBriefEnabled
        ? Math.max(0, targetTokens - briefMaxTokens)
        : targetTokens;
      const selection = selectNewestWithinBudget(msgTokens, selectionTarget, keepConfig);
      let keepFrom = selection.indices.length > 0 ? selection.indices[0] : sourceEntries.length;
      // v6.18.0: an empty keep set is never acceptable. If the dual constraint
      // still selected nothing (defensive: floor guard in the policy), keep the
      // newest message so the model keeps the turn it is answering.
      if (selection.indices.length === 0 && sourceEntries.length > 0) {
        this.logger.warn(
          "[claw-ctx] keep set empty after selection — falling back to newest message",
        );
        keepFrom = sourceEntries.length - 1;
      } else if (selection.floorOverBudget) {
        this.logger.info(
          `[claw-ctx] keep set: newest message ${selection.tokens}t exceeds keep budget ` +
            `${Math.floor(targetTokens * keepConfig.keepBudgetRatio)}t — kept over budget (floor wins)`,
        );
      }

      removedCount = keepFrom;

      const oldMsgs = sourceEntries.slice(0, removedCount);
      let briefInput: BriefInput | undefined;
      if (this._compactionBriefEnabled) {
        briefDigest = this._computeStructuralDigest(oldMsgs, oldDigestText, oldDigestRound, sessionId, lastHeaderId);
        briefInput = this._buildBriefInput({
          sessionId,
          removedMsgs: oldMsgs,
          removedCount,
          digest: briefDigest?.digest ?? null,
          note: opts.note,
          environment: opts.environment,
          maxTokens: briefMaxTokens,
        });
      }
      summaryBlock = this._buildSummary(oldMsgs, removedCount, briefInput);
      removedMsgs = oldMsgs;
      keptMsgs = sourceEntries.slice(removedCount);
    }

    // ── M3.2 (task book §5.2.0): fold oversized KEPT messages ────────────────
    // Placement is a hard rule: after keptMsgs is chosen, BEFORE the digest pass.
    //  (1) digest reads removedMsgs, which fold never touches;
    //  (2) after the digest, a folded kept message would have to be written into
    //      both derivedEntries and keptMsgs, breaking the "derived before summary"
    //      assumption of isDerivedTranscriptEntry;
    //  (3) fold output belongs in the derived group so the NEXT compaction excludes
    //      it from sourceEntries (ADR D-1).
    let foldedEntries: Array<{ line: string; type: string; message?: any; derived?: unknown }> = [];
    let foldedTokens = 0;
    if (this.config.foldEnabled !== false) {
      const foldPass = this._foldOversizedKept({
        keptMsgs,
        msgTokens,
        removedCount,
        targetTokens,
        sessionId,
        lastHeaderId,
        summaryTokens: estimateTokens(summaryBlock),
        derivedTokens,
        // Structural digest is un-compactable derived content and has a hard
        // capacity (DIGEST_MAX_TOKENS); reserve what it can actually reach.
        digestReserveTokens: STRUCTURAL_DIGEST_ENABLED
          ? Math.min(DIGEST_MAX_TOKENS, Math.max(64, Math.ceil(targetTokens * 0.05)))
          : 0,
        overheadTokens: opts.overheadTokens ?? 0,
      });
      foldedEntries = foldPass.entries;
      keptMsgs = foldPass.keptMsgs;
      foldedTokens = foldPass.foldedTokens;
      if (foldedEntries.length > 0) {
        this.logger.info(
          `[claw-ctx] M3.2 folded ${foldedEntries.length} oversized kept message(s): ${foldPass.summaryText}`,
        );
      }
    }

    // Historical guard, now fold- and pressure-aware: a near-target transcript
    // with almost nothing removable is not worth rewriting. A transcript that is
    // far over target is NOT benign — let the M3.3 convergence gate report the
    // honest `unshrinkable_request` reason instead of "too few messages".
    if (removedCount <= 10 && foldedEntries.length === 0 && totalMsgTokens <= Math.floor(targetTokens * 1.2)) {
      return { compacted: false, reason: `too few messages to remove (${removedCount})`, summary: "", tokensBefore: totalMsgTokens };
    }

    // v6.9.0: structural digest — extract structure from removed messages, merge
    // with the persisted digest (spliced out above), write back as a protected
    // quasi-header entry before the summary. Any failure reverts to the
    // pre-v6.9.0 output (pure-incremental contract).
    let digestEntryLine: string | null = null;
    let digestInfo: { rounds: number; tokens: number } | null = null;
    let digestRound: number | null = null;
    {
      // v6.25.0 (WI-2): when the brief is on, the digest was already computed
      // before the brief render (digest-first ordering). Otherwise compute here
      // exactly as before (gate-off order unchanged).
      const computed = briefDigest ?? this._computeStructuralDigest(removedMsgs, oldDigestText, oldDigestRound, sessionId, lastHeaderId);
      if (computed) {
        digestEntryLine = computed.entryLine;
        digestInfo = computed.info;
        digestRound = computed.round;
      }
    }

    // v6.18.0 (§5.3 small-window budget): the digest is an *additive* derived
    // artifact, and on a small window one carried over from a larger one can be
    // larger than the whole message target.
    //
    // v6.18.0-r1 (rebase onto v6.17.4): the first cut superseded on
    // `kept + summary + derived + digest > target` with a 5% digest share, which
    // fires on essentially every small window (the digest has a hard
    // DIGEST_MAX_TOKENS capacity of 4096, so it dwarfs a small target by itself).
    // That was too blunt and is now narrowed to the single case it is actually
    // for: the digest alone does not fit the *message budget* — i.e. it is larger
    // than the target with the summary and fixed derived content already charged.
    // Keeping it there cannot converge without evicting the live turn, so it is
    // superseded. A digest that is merely large but still fits the budget stays,
    // and the `digest-capped` path keeps covering the window-vs-target gap.
    //
    // A dropped digest is *superseded*, never silently lost: the removed ids are
    // appended to this round's summary source ids below.
    let digestSuperseded = false;
    if (digestEntryLine !== null && digestInfo !== null) {
      const messageBudget = targetTokens - estimateTokens(summaryBlock) - fixedDerivedTokens;
      if (digestInfo.tokens > Math.max(64, messageBudget)) {
        const keptTokensAfterFold = keptMsgs.reduce((sum, m) => sum + this._estimateMessageTokens(m.message), 0);
        digestSuperseded = true;
        this.logger.warn(
          `[claw-ctx] structural digest superseded: ${digestInfo.tokens}t exceeds the ${messageBudget}t message budget ` +
            `(target ${targetTokens}t, summary ${estimateTokens(summaryBlock)}t, derived ${fixedDerivedTokens}t, kept ${keptTokensAfterFold}t) ` +
            `— keeping it cannot converge without evicting the live turn; dropping the carried digest`,
        );
        digestEntryLine = null;
        oldDigestText = null;
        digestInfo = null;
      }
    }

    const removedIds = removedMsgs
      .map((e) => {
        try { return JSON.parse(e.line).id; } catch { return undefined; }
      })
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    // v6.18.0: when the carried digest was dropped, its source ids ride along on
    // this round's summary so the chain back to the originals stays complete.
    let supersededSourceIds: string[] = [];
    if (digestSuperseded && oldDigestSupersededSourceIds !== null) {
      supersededSourceIds = oldDigestSupersededSourceIds;
    }
    const summaryEntryLine = JSON.stringify({
      type: "message",
      id: this._makeId(),
      parentId: lastHeaderId,
      timestamp: new Date().toISOString(),
      derived: makeDerivedMeta({
        derivedBy: "compaction-summary",
        sourceSessionId: sessionId,
        sourceEntryIds: supersededSourceIds.length > 0 ? [...removedIds, ...supersededSourceIds] : removedIds,
        round: digestRound ?? undefined,
      }),
      message: { role: "user", content: summaryBlock },
    });

    const newLines: string[] = [...headers.map(h => h.line)];
    if (digestEntryLine) newLines.push(digestEntryLine);
    // Derived entries are preserved verbatim as read-only context, never merged
    // into the new summary (they are excluded from source selection above).
    newLines.push(...derivedEntries.map(e => e.line));
    // §5.2.0 (3): this round's folded originals join the derived group — read-only
    // next round, never a compaction source.
    newLines.push(...foldedEntries.map(e => e.line));
    newLines.push(summaryEntryLine, ...keptMsgs.map(m => m.line));

    // v6.10.1: invariant — trigger evaluation must see the pre-trim volume;
    // a mismatch means the evaluate step was reordered after mutation.
    if (
      !this._lastEvaluationView ||
      this._lastEvaluationView.sessionId !== sessionId ||
      this._lastEvaluationView.preTrimTokens !== totalMsgTokens
    ) {
      throw new Error("[claw-ctx] compaction invariant violated: evaluate must run before trim (pre-trim view)");
    }

    // M3.3 (task book §5.3): two honest figures.
    //   `newTokens`  — the transcript the compaction writes back (kept + summary +
    //                  digest + derived + folded). This is `tokensAfter` and what
    //                  structural-digest / P4 consumers already measure.
    //   `newRequestTokens` — the same plus the fixed request overhead (system
    //                  prompt, tools, runtime). This is what the model is charged,
    //                  and therefore the figure that decides convergence.
    // Folded originals are counted in both: inline derived entries are permanent,
    // un-compactable charge, exactly why the 1× target threshold exists.
    const keptFinalTokens = keptMsgs.reduce((sum, m) => sum + this._estimateMessageTokens(m.message), 0);
    const newTokens = keptFinalTokens + estimateTokens(summaryBlock) + (digestInfo?.tokens ?? 0) + derivedTokens + foldedTokens;
    const overhead = opts.overheadTokens ?? 0;
    // Diagnostics only: the request figure is what the model is charged, but the
    // §5.3 convergence contract compares the transcript against the *message*
    // budget (`targetTokens` already had reserve + overhead subtracted in
    // `_resolveTargetBudget`; adding overhead here would charge it twice).
    const newRequestTokens = newTokens + overhead;

    // M3.3: convergence gate. Two failures are distinguished:
    //   - unshrinkable: the request is still over budget and no claw-ctx mechanism
    //     can change that → `compacted: false` with the host-matching reason.
    //   - below target in transcript terms, but a *fixed* derived artifact exceeds
    //     the target by itself (the structural digest has a hard DIGEST_MAX_TOKENS
    //     capacity, larger than small windows). Then folding and trimming have
    //     done everything they can; the digest is additive, not slack, so the
    //     real shrink still happened. That case proceeds (converged: "digest-capped").
    // B-2: `digestFloor` is what claw-ctx *cannot* shed. Fold originals can be
    // shed (fold-store.gc), so they are excluded: only the structural digest and
    // the non-fold derived artifacts (summaries, reset-handoff, checkpoints) are
    // genuinely fixed.
    const digestFloor = (digestInfo?.tokens ?? 0) + fixedDerivedTokens;
    const overTarget = newTokens > targetTokens;
    const digestCapped = overTarget && digestFloor >= targetTokens;
    if (overTarget && !digestCapped) {
      const reason = renderUnshrinkableReason({
        newTokens,
        targetTokens,
        window: opts.reserveTokens !== undefined ? targetTokens + opts.reserveTokens + overhead : undefined,
        reserveTokens: opts.reserveTokens,
        overheadTokens: opts.overheadTokens,
        keptCount: keptMsgs.length,
        foldedCount: foldedEntries.length,
      });
      this.logger.warn(`[claw-ctx] compact did not converge — ${reason}`);
      return {
        compacted: false,
        reason,
        summary: "",
        tokensBefore: totalMsgTokens,
        tokensAfter: newTokens,
        converged: false,
        details: {
          converged: false,
          messagesBefore: msgEntries.length,
          messagesAfter: keptMsgs.length + 1 + derivedEntries.length + foldedEntries.length,
          removedCount,
          keptCount: keptMsgs.length,
          foldedCount: foldedEntries.length,
          derivedPreserved: derivedEntries.length,
          tokensBefore: totalMsgTokens,
          tokensAfter: newTokens,
          tokensAfterRequest: newRequestTokens,
          targetTokens,
          digest: digestInfo,
        },
      };
    }
    if (overTarget && digestCapped) {
      // Honest, not silent: the transcript carries a fixed derived artifact larger
      // than the target. Visible in the log, typed in details.
      this.logger.warn(
        `[claw-ctx] compact is digest-capped: transcript ${newTokens} > target ${targetTokens} but fixed derived content alone is ${digestFloor} tokens (digest=${digestInfo?.tokens ?? 0} derived=${fixedDerivedTokens} fold-derived-excluded=${foldOnlyTokens}); request=${newRequestTokens} overhead=${overhead}; ${totalMsgTokens} → ${newTokens}`,
      );
    }

    // Atomic write
    const tmpFile = sessionFile + ".compact.tmp";
    fs.writeFileSync(tmpFile, newLines.join("\n") + "\n", "utf-8");
    fs.renameSync(tmpFile, sessionFile);

    this.logger.info(`[claw-ctx] COMPACT: ${msgEntries.length} msgs → ${keptMsgs.length + 1 + derivedEntries.length + foldedEntries.length} msgs, ${totalMsgTokens} → ≈${newTokens} tokens (target ${targetTokens})${digestInfo ? ` (digest r${digestInfo.rounds}, ${digestInfo.tokens}t)` : ""}${derivedEntries.length > 0 ? ` (${derivedEntries.length} derived kept)` : ""}${foldedEntries.length > 0 ? ` (${foldedEntries.length} folded)` : ""}`);

    return {
      compacted: true,
      converged: true,
      summary: `Removed ${removedCount} old messages (kept ${keptMsgs.length} recent + 1 summary). Tokens: ${totalMsgTokens} → ≈${newTokens}`,
      tokensBefore: totalMsgTokens,
      tokensAfter: newTokens,
      details: { messagesBefore: msgEntries.length, messagesAfter: keptMsgs.length + 1 + derivedEntries.length + foldedEntries.length, removedCount, keptCount: keptMsgs.length, foldedCount: foldedEntries.length, derivedPreserved: derivedEntries.length, tokensBefore: totalMsgTokens, tokensAfter: newTokens, tokensAfterRequest: newRequestTokens, targetTokens, digest: digestInfo, converged: true, convergence: digestCapped ? "digest-capped" : "converged" },
      keptMsgs,
      summaryBlock,
      digest: digestInfo ?? undefined,
      consistency: consistencyVerdict,
    };
  }

  /**
   * M3.2 (task book §5.2): fold kept messages that cannot fit the remaining
   * budget by themselves.
   *
   * Contract:
   *   - inspects keptMsgs only (never removedMsgs — the digest input stays intact);
   *   - folds when `tokens > remainingBudget`, where remainingBudget subtracts the
   *     rest of the keep set, the summary and the digest reserve from targetTokens;
   *   - keeps the folded message in place (as the short form) and emits the
   *     original as a derived entry — in-transcript up to `1 × targetTokens`,
   *     otherwise a file pointer under `.claw-ctx/folds/<sessionId>/`;
   *   - only shrinks: a message that already fits is never touched (UT-8).
   */
  private _foldOversizedKept(p: {
    keptMsgs: Array<{ line: string; type: string; message?: any }>;
    msgTokens: number[];
    removedCount: number;
    targetTokens: number;
    sessionId: string;
    lastHeaderId: string;
    summaryTokens: number;
    derivedTokens: number;
    digestReserveTokens: number;
    overheadTokens: number;
  }): {
    keptMsgs: Array<{ line: string; type: string; message?: any }>;
    entries: Array<{ line: string; type: string; message?: any; derived?: unknown }>;
    foldedTokens: number;
    summaryText: string;
  } {
    const { targetTokens, sessionId, lastHeaderId } = p;
    const keptMsgs = [...p.keptMsgs];
    const entries: Array<{ line: string; type: string; message?: any; derived?: unknown }> = [];
    let foldedTokens = 0;
    const notes: string[] = [];

    const keptTokens = () =>
      keptMsgs.reduce((sum, m) => sum + this._estimateMessageTokens(m.message), 0);

    // Budget left for other kept messages once everything that is not a kept
    // message has been charged.
    const fixedCharge = p.summaryTokens + p.digestReserveTokens + p.derivedTokens + p.overheadTokens;

    // Largest first: folding the biggest offender is what breaks the stuck state.
    const order = keptMsgs
      .map((m, i) => ({ m, i, tokens: this._estimateMessageTokens(m.message) }))
      .sort((a, b) => b.tokens - a.tokens);

    for (const { m, tokens } of order) {
      if (tokens <= 0) continue;
      // Re-evaluate each iteration: earlier folds in this pass shrink the keep set.
      const currentTokens = this._estimateMessageTokens(m.message);
      const others = keptTokens() - currentTokens;
      const remainingBudget = Math.max(0, targetTokens - others - fixedCharge);
      if (currentTokens <= remainingBudget) continue;

      const content = extractText(m.message);
      if (content.length === 0) continue;

      // The slot this message may occupy — the budget it is folded INTO. Using a
      // fraction of the target here was the bug that made folds a no-op
      // (a 200-token message "folded" into a 196-token slot).
      let foldBudget = remainingBudget;
      if (foldBudget <= 12) continue;

      let originalId = "unknown";
      try { originalId = JSON.parse(m.line).id ?? "unknown"; } catch { /* keep unknown */ }

      // Marker must name the pointer up front; the derived entry id is created now
      // so the folded text can point at it deterministically.
      const derivedId = this._makeId();
      const headRatio = foldBudget < 400 ? 0.6 : 0.5;
      let fold = foldMessage(content, foldBudget, { headRatio, entryId: derivedId });
      // null = foldMessage declined (cannot save tokens) → leave the message alone.
      if (!fold) continue;
      // fold.ts sizes in chars/4; the engine measures with its own counter. Re-measure
      // and shrink again until the folded text really fits the slot (units differ).
      for (let attempt = 0; attempt < 6 && fold; attempt++) {
        const measured = this._estimateMessageTokens({ content: fold.folded });
        if (measured <= foldBudget) break;
        const nextBudget = Math.max(1, Math.floor((foldBudget * foldBudget) / measured));
        if (nextBudget >= foldBudget) break;
        foldBudget = nextBudget;
        const next = foldMessage(content, foldBudget, { headRatio, entryId: derivedId });
        if (!next) {
          fold = null;
          break;
        }
        fold = next;
      }
      if (!fold) continue;
      const inflightText = fold.folded;

      // File spill is decided by the ORIGINAL size (the permanent derived charge),
      // not by the folded text: an inline 200k-token original would blow the very
      // budget folding is supposed to protect.
      const inlineLimit = targetTokens;
      const originalTokens = this._estimateMessageTokens({ content });
      const useFile = originalTokens > inlineLimit;

      let entryText: string;
      let derivedBy: "fold" | "fold-file";
      if (useFile) {
        const ref = this._foldStore().write(sessionId, originalId === "unknown" ? derivedId : `${originalId}-${derivedId}`, content);
        entryText = buildFilePointer(ref.path, Math.max(1, this._estimateMessageTokens({ content })));
        derivedBy = "fold-file";
        notes.push(`${originalId || derivedId}→file(${ref.path})`);
      } else {
        entryText = content;
        derivedBy = "fold";
        notes.push(`${originalId || derivedId}→inline`);
      }

      const derived = makeDerivedMeta({
        derivedBy,
        sourceSessionId: sessionId,
        sourceEntryIds: originalId === "unknown" ? [] : [originalId],
      });

      // Replace the kept message's content in place (line is re-serialized).
      const idx = keptMsgs.findIndex((k) => k === m);
      if (idx < 0) continue;
      let originalLine: any;
      try { originalLine = JSON.parse(m.line); } catch { originalLine = { type: "message", message: m.message }; }
      originalLine.message = { ...(originalLine.message ?? {}), content: inflightText };
      // Keep the in-memory message in sync with the rewritten line: the
      // convergence check re-measures `message`, not `line`.
      keptMsgs[idx] = { ...m, line: JSON.stringify(originalLine), message: originalLine.message };

      const derivedEntry = {
        type: "message",
        id: derivedId,
        parentId: lastHeaderId,
        timestamp: new Date().toISOString(),
        derived,
        message: { role: "user", content: entryText },
      };
      const line = JSON.stringify(derivedEntry);
      entries.push({ line, type: "message", message: derivedEntry.message, derived });
      foldedTokens += this._estimateMessageTokens(derivedEntry.message);
    }

    return { keptMsgs, entries, foldedTokens, summaryText: notes.join(", ") };
  }

  /** Fold originals on disk live under `<workspace>/.claw-ctx/folds`. */
  private _foldStore(): FoldStore {
    const wd = this.config.workspaceDir || process.cwd();
    if (!this._foldStoreCache || this._foldStoreCache.rootDir !== FoldStore.dirFor(wd)) {
      this._foldStoreCache = new FoldStore({
        workspaceDir: wd,
        retentionDays: this.config.foldRetentionDays,
        maxBytes: this.config.foldMaxBytes,
      });
    }
    return this._foldStoreCache;
  }

  /** Estimate tokens in a message, handling string and array content */
  private _estimateMessageTokens(msg: any): number {
    if (!msg) return 0;
    const content = msg.content;
    if (typeof content === "string") return estimateTokens(content);
    if (Array.isArray(content)) {
      let total = 0;
      for (const block of content) {
        if (typeof block === "string") { total += estimateTokens(block); }
        else if (block?.text) { total += estimateTokens(block.text); }
        else if (block?.input) { total += estimateTokens(JSON.stringify(block.input)); }
      }
      return total || 10; // minimum token cost for structured messages
    }
    return estimateTokens(String(content ?? ""));
  }

  /** M4: provider-reported prompt tokens from the host runtime context (0 = unknown). */
  private _hostReportedTokens(runtimeContext: any): number {
    const raw = runtimeContext?.currentTokenCount;
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
  }

  /**
   * #33: the host's real model window, never the turn's remaining budget, when
   * the host exposes one. Fallbacks are explicit so callers can log them.
   */
  private _resolveAssembleContextWindow(p: {
    model?: string;
    tokenBudget?: number;
    modelContextWindow?: number;
    runtimeContext?: any;
  }): { contextWindow: number; source: string; usedFallback: boolean } {
    const positive = (value: unknown): value is number =>
      typeof value === "number" && Number.isFinite(value) && value > 0;

    if (positive(p.modelContextWindow)) {
      return { contextWindow: p.modelContextWindow, source: "assemble.modelContextWindow", usedFallback: false };
    }
    const runtimeWindow = p.runtimeContext?.modelContextWindow;
    if (positive(runtimeWindow)) {
      return { contextWindow: runtimeWindow, source: "runtimeContext.modelContextWindow", usedFallback: false };
    }

    const hostConfig = p.runtimeContext?.config ?? this.config.hostConfig;
    if (hostConfig !== undefined) {
      try {
        const modelRef = typeof p.model === "string" && p.model.includes("/") ? p.model : undefined;
        const resolved = resolveHostContextWindow(hostConfig, modelRef);
        if (positive(resolved.contextWindow)) {
          return {
            contextWindow: resolved.contextWindow,
            source: `resolveHostContextWindow:${resolved.source ?? "unknown"}`,
            usedFallback: false,
          };
        }
      } catch {
        // Unknown host config shape: continue to the explicit fallbacks below.
      }
    }
    if (positive(this.config.modelContextWindow)) {
      return { contextWindow: this.config.modelContextWindow, source: "config.modelContextWindow", usedFallback: false };
    }

    // #33 warns that tokenBudget is normally the turn's remaining budget, not a
    // window. It is used here only as the dispatch-required last host-provided
    // fallback, and the fallback is logged so operators can see the difference.
    if (positive(p.tokenBudget)) {
      return { contextWindow: p.tokenBudget, source: "tokenBudget", usedFallback: true };
    }
    return {
      contextWindow: positive(this.config.compactThreshold) ? this.config.compactThreshold : 100000,
      source: "compactThreshold",
      usedFallback: true,
    };
  }

  /** Conversation blocks for budget trimming: one user turn plus its assistant/tool tail. */
  private _buildAssembleTrimBlocks(messages: any[]): Array<{ indices: number[] }> {
    const blocks: Array<{ indices: number[] }> = [];
    let current: { indices: number[] } | undefined;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i]?.role === "system") continue;
      if (messages[i]?.role === "user" || !current) {
        current = { indices: [i] };
        blocks.push(current);
      } else {
        current.indices.push(i);
      }
    }
    return blocks;
  }

  /**
   * v6.17.4: assemble() is the request the host will send, so it must enforce
   * the same target budget as compact() even when no session file exists.
   * Trimming is oldest-block-first and order-stable: system messages, the final
   * user prompt, and the last two user/assistant rounds are never removed.
   */
  private _enforceAssembleBudget(p: {
    sessionId: string;
    messages: any[];
    systemPrompt?: string;
    toolSchemas?: Array<{ name: string; description?: string; parameters?: unknown }>;
    availableTools?: Set<string>;
    prompt?: string;
    runtimeContext?: any;
    runtimeSettings?: { limits?: { promptTokenBudget?: number | null; maxOutputTokens?: number | null } } | null;
    model?: string;
    tokenBudget?: number;
    modelContextWindow?: number;
  }): {
    messages: any[];
    estimatedTokens: number;
    pressure: RequestPressure;
    targetTokens: number;
    contextWindow: number;
    windowSource: string;
    trimmed: boolean;
    trimmedMessages: number;
    tokensBefore: number;
  } {
    const window = this._resolveAssembleContextWindow(p);
    if (window.usedFallback) {
      this.logger.info(
        `[claw-ctx] assemble budget window fallback: ${JSON.stringify({
          sessionId: p.sessionId,
          source: window.source,
          contextWindow: window.contextWindow,
        })}`,
      );
    }

    const pressureOf = (messages: any[]): RequestPressure =>
      this._measureRequest(p.sessionId, messages, {
        availableTools: p.availableTools,
        systemPrompt: p.systemPrompt,
        toolSchemas: p.toolSchemas,
        prompt: p.prompt,
        runtimeContext: p.runtimeContext,
      });
    const initial = pressureOf(p.messages);
    const { targetTokens } = this._resolveTargetBudget(
      window.contextWindow,
      p.runtimeSettings,
      initial.overheadTokens,
    );
    const unchanged = {
      messages: p.messages,
      estimatedTokens: initial.estimatedPromptTokens,
      pressure: initial,
      targetTokens,
      contextWindow: window.contextWindow,
      windowSource: window.source,
      trimmed: false,
      trimmedMessages: 0,
      tokensBefore: initial.estimatedPromptTokens,
    };
    if (targetTokens <= 0 || initial.estimatedPromptTokens <= targetTokens) return unchanged;

    const blocks = this._buildAssembleTrimBlocks(p.messages);
    if (blocks.length === 0) return unchanged;
    const userBlocks = blocks
      .map((block, blockIndex) => ({ block, blockIndex }))
      .filter(({ block }) => block.indices.some((i) => p.messages[i]?.role === "user"))
      .map(({ blockIndex }) => blockIndex);
    const protectedBlocks = new Set<number>(userBlocks.slice(-2));
    if (userBlocks.length === 0) protectedBlocks.add(blocks.length - 1);

    const markerText = (count: number) =>
      `[context compacted: ${count} earlier messages elided — budget enforcement]`;
    const markerTokens = estimateMessagePressure({ role: "system", content: markerText(0) });
    const messageTokens = p.messages.map((message) => estimateMessagePressure(message));
    let remainingMessageTokens = messageTokens.reduce((sum, tokens) => sum + tokens, 0);
    const factor = initial.calibration > 0 ? initial.calibration : 1;
    const messageAllowance = Math.floor(targetTokens / (SAFETY_MARGIN * factor)) - initial.overheadTokens;
    const removedIndices = new Set<number>();
    const removableBlocks = blocks
      .map((block, blockIndex) => ({ block, blockIndex }))
      .filter(({ blockIndex }) => !protectedBlocks.has(blockIndex));

    for (const { block } of removableBlocks) {
      if (remainingMessageTokens + markerTokens <= messageAllowance) break;
      for (const index of block.indices) {
        if (removedIndices.has(index)) continue;
        removedIndices.add(index);
        remainingMessageTokens -= messageTokens[index] ?? 0;
      }
    }

    const buildTrimmed = (): any[] => {
      const markerIndex = removedIndices.size > 0 ? Math.min(...removedIndices) : -1;
      const out: any[] = [];
      for (let i = 0; i < p.messages.length; i++) {
        if (i === markerIndex) out.push({ role: "system", content: markerText(removedIndices.size) });
        if (!removedIndices.has(i)) out.push(p.messages[i]);
      }
      return out;
    };

    let trimmedMessages = buildTrimmed();
    let final = pressureOf(trimmedMessages);
    // Correct any rounding/calibration drift without touching protected blocks.
    for (const { block } of removableBlocks) {
      if (final.estimatedPromptTokens <= targetTokens) break;
      let changed = false;
      for (const index of block.indices) {
        if (removedIndices.has(index)) continue;
        removedIndices.add(index);
        changed = true;
      }
      if (!changed) continue;
      trimmedMessages = buildTrimmed();
      final = pressureOf(trimmedMessages);
    }

    if (removedIndices.size === 0) return unchanged;
    this.logger.info(
      `[claw-ctx] assemble budget trim: ${JSON.stringify({
        sessionId: p.sessionId,
        trimmedMessages: removedIndices.size,
        tokensBefore: initial.estimatedPromptTokens,
        tokensAfterTarget: final.estimatedPromptTokens,
        target: targetTokens,
        contextWindow: window.contextWindow,
        windowSource: window.source,
      })}`,
    );
    if (final.estimatedPromptTokens > targetTokens) {
      this.logger.warn(
        `[claw-ctx] assemble budget trim could not reach target while preserving system/last-user/recent turns: ${JSON.stringify({
          sessionId: p.sessionId,
          estimated: final.estimatedPromptTokens,
          target: targetTokens,
        })}`,
      );
    }
    return {
      messages: trimmedMessages,
      estimatedTokens: final.estimatedPromptTokens,
      pressure: final,
      targetTokens,
      contextWindow: window.contextWindow,
      windowSource: window.source,
      trimmed: true,
      trimmedMessages: removedIndices.size,
      tokensBefore: initial.estimatedPromptTokens,
    };
  }

  /**
   * M1: window budget = context window − reserve − fixed overhead, × targetRatio.
   * The reserve comes from the host's runtimeSettings.limits when present (R-4:
   * the config ratio is only the fallback, and both live in BUDGET_RATIOS).
   */
  private _resolveTargetBudget(
    contextWindow: number,
    runtimeSettings: any,
    overheadTokens: number,
  ): { targetTokens: number; reserveTokens: number } {
    const reserveTokens = resolveReserveTokens(contextWindow, runtimeSettings, {
      reserveRatio: this.config.reserveRatio ?? BUDGET_RATIOS.reserveRatio,
      overheadTokens,
    });
    return {
      targetTokens: computeTargetTokens({
        contextWindow,
        reserveTokens,
        overheadTokens,
        targetRatio: this.config.targetRatio ?? BUDGET_RATIOS.targetRatio,
      }),
      reserveTokens,
    };
  }

  /**
   * M1: request-level pressure for a transcript. The host hands us message text
   * plus `availableTools` (names only) — schemas are never passed down, so the
   * tool figure is a floor and is flagged as such by the estimator.
   */
  /**
   * Host-supplied request parts that ride `runtimeContext` when available.
   * Missing parts stay undefined → counted as 0 and logged as a floor, never guessed.
   */
  private _runtimeRequestParts(runtimeContext: any): {
    systemPrompt?: string;
    toolSchemas?: Array<{ name: string; description?: string; parameters?: unknown }>;
  } {
    const systemPrompt = typeof runtimeContext?.systemPrompt === "string" ? runtimeContext.systemPrompt : undefined;
    const toolSchemas = Array.isArray(runtimeContext?.toolSchemas)
      ? (runtimeContext.toolSchemas as Array<{ name: string; description?: string; parameters?: unknown }>)
      : undefined;
    return { systemPrompt, toolSchemas };
  }

  private _measureRequest(
    sessionId: string,
    messages: any[],
    opts: {
      availableTools?: Set<string> | string[];
      systemPrompt?: string;
      toolSchemas?: Array<{ name: string; description?: string; parameters?: unknown }>;
      prompt?: string;
      runtimeContext?: unknown;
      /** Apply the M4 factor (default true). False only when no observation can exist. */
      calibrate?: boolean;
    } = {},
  ): RequestPressure {
    // M4 (§6.3): every request-level consumer (assemble / afterTurn / compact /
    // mid-turn valve) applies the calibrated factor.
    const pressure = estimateRequestPressure(
      {
        messages: messages ?? [],
        systemPrompt: opts.systemPrompt,
        toolSchemas: opts.toolSchemas,
        toolNames: opts.availableTools,
        prompt: opts.prompt,
        runtimeContext: opts.runtimeContext,
      },
      opts.calibrate === false ? 1 : this._calibration.factor(sessionId),
    );
    this._lastRequestPressure.set(sessionId, pressure);
    return pressure;
  }

  /** Last request-level pressure seen for a session (diagnostics). */
  getLastRequestPressure(sessionId: string): RequestPressure | undefined {
    return this._lastRequestPressure.get(sessionId);
  }

  /** M4: current calibration factor for a session (default 1 = uncalibrated). */
  getCalibrationFactor(sessionId: string): number {
    return this._calibration.factor(sessionId);
  }

  /**
   * R-3: fold a compaction result back into the proactive controller — cooldown
   * and the per-session cap only mean something if successful compactions are
   * recorded here (this is exactly the wiring that was missing).
   */
  private async _recordProactiveCompaction(
    sessionId: string,
    result: { compacted: boolean; result?: { tokensBefore: number; tokensAfter?: number } },
    threshold: number,
  ): Promise<void> {
    if (!result.compacted) return;
    const before = result.result?.tokensBefore ?? 0;
    const after = result.result?.tokensAfter ?? before;
    this._proactiveCompaction.recordCompaction(sessionId, before, after, threshold, threshold);
  }

  /**
   * M2 (task book §4): mid-turn pressure valve.
   *
   * The host calls `checkMidTurnPrecheck` before every in-turn request, but it
   * estimates from its own view — which does not know claw-ctx's compaction
   * shape. claw-ctx therefore honours the `ownsCompaction` contract itself:
   * once a provider call inside the turn has consumed most of the history
   * budget, the next turn boundary compacts. Checked after every completed
   * provider call inside a turn (the host calls `afterTurn` per step).
   *
   * Returns true when a compaction ran, so callers can log/observe it.
   */
  private async _enforceMidTurnBudget(p: {
    sessionId: string;
    sessionKey?: string;
    sessionFile: string;
    tokenBudget?: number;
    availableTools?: Set<string> | string[];
    messages?: any[];
    runtimeContext?: any;
    runtimeSettings?: { limits?: { promptTokenBudget?: number | null; maxOutputTokens?: number | null } } | null;
    model?: string;
  }): Promise<{ attempted: boolean; compacted: boolean }> {
    if (!p.tokenBudget || !p.sessionFile) return { attempted: false, compacted: false };
    const reported = this._hostReportedTokens(p.runtimeContext);
    const estimates = this._turnRequestTokens.get(p.sessionId) ?? [];

    // Overhead first — the transcript side is measured separately below.
    const valveParts = this._runtimeRequestParts(p.runtimeContext);
    const overhead = this._measureRequest(p.sessionId, [], {
      availableTools: p.availableTools,
      systemPrompt: valveParts.systemPrompt,
      toolSchemas: valveParts.toolSchemas,
      runtimeContext: p.runtimeContext,
    }).overheadTokens;
    const { targetTokens, reserveTokens } = this._resolveTargetBudget(p.tokenBudget, p.runtimeSettings, overhead);
    if (targetTokens <= 0) {
      this.logger.warn(`[claw-ctx] mid-turn valve: non-positive target (window=${p.tokenBudget} reserve=${reserveTokens} overhead=${overhead})`);
      return { attempted: false, compacted: false };
    }

    // Prefer the provider truth of this call; fall back to our own request
    // estimate when the host reported nothing (unknown ≠ zero).
    const measured = p.messages && p.messages.length > 0
      ? this._measureRequest(p.sessionId, p.messages, {
          availableTools: p.availableTools,
          systemPrompt: valveParts.systemPrompt,
          toolSchemas: valveParts.toolSchemas,
          runtimeContext: p.runtimeContext,
        }).estimatedPromptTokens
      : 0;
    const pressure = Math.max(reported, measured, ...estimates);
    if (pressure <= targetTokens) return { attempted: false, compacted: false };

    // R-3: same single decision point as the afterTurn self-trigger, with the
    // M1 target injected as the threshold override.
    const recommendation = this._proactiveCompaction.shouldCompact(
      p.sessionId,
      p.model ?? "",
      pressure,
      undefined,
      undefined,
      { thresholdOverride: targetTokens },
    );
    if (!recommendation.shouldCompact) {
      this.logger.info(`[claw-ctx] mid-turn valve: proactive controller veto: ${recommendation.reason}`);
      return { attempted: false, compacted: false };
    }

    this.logger.warn(
      `[claw-ctx] mid-turn valve: request ≈${pressure} tokens > target ${targetTokens} (reserve=${reserveTokens} overhead=${overhead} reported=${reported || "n/a"}) within the turn — compacting before the next request`,
    );
    const result = await this.compact({
      sessionId: p.sessionId,
      sessionKey: p.sessionKey,
      sessionFile: p.sessionFile,
      tokenBudget: p.tokenBudget,
      currentTokenCount: pressure,
      runtimeContext: p.runtimeContext,
      runtimeSettings: p.runtimeSettings,
      triggerReason: "auto",
    });
    await this._recordProactiveCompaction(p.sessionId, result, targetTokens);
    return { attempted: true, compacted: result.compacted };
  }

  // ── v6.25.0: CAT scaffolding helpers ─────────────────────────────

  private _workspaceDir(): string {
    return this.config.workspaceDir || process.cwd();
  }

  /**
   * v6.25.0 (WI-2): extract the structural digest (merged + truncated) and
   * its transcript entry line. Same logic the inline block used before; any
   * failure falls back to plain compaction (returns null).
   */
  private _computeStructuralDigest(
    removedMsgs: Array<{ line: string; type: string; message?: any }>,
    oldDigestText: string | null,
    oldDigestRound: number | null,
    sessionId: string,
    lastHeaderId: string,
  ): DigestComputation | null {
    if (!STRUCTURAL_DIGEST_ENABLED) return null;
    try {
      const sources: DigestSourceMessage[] = removedMsgs.map((e) => {
        let id = "unknown";
        try { id = JSON.parse(e.line).id ?? "unknown"; } catch { /* keep unknown */ }
        const msg = e.message ?? {};
        return { id, role: msg.role, content: msg.content };
      });
      const oldDigest = oldDigestText ? parseDigest(oldDigestText) : null;
      const round = (oldDigestRound ?? oldDigest?.rounds ?? 0) + 1;
      const digest = runStructuralDigest(sources, oldDigest, sessionId, round);
      if (!digest) return null;
      const text = serializeDigest(digest);
      if (!text) return { digest, entryLine: null, info: null, round };
      const derived = makeDerivedMeta({
        derivedBy: "structural-digest",
        sourceSessionId: sessionId,
        sourceEntryIds: sources.map((s) => s.id).filter((id) => id !== "unknown"),
        round,
      });
      const entryLine = JSON.stringify({
        type: "message",
        id: this._makeId(),
        parentId: lastHeaderId,
        timestamp: new Date().toISOString(),
        digestRound: round,
        derived,
        message: { role: "user", content: text },
      });
      return { digest, entryLine, info: { rounds: digest.rounds, tokens: estimateTokens(text) }, round };
    } catch (e: any) {
      this.logger.warn(`[claw-ctx] structural digest extraction skipped (fallback to plain compaction): ${e?.message ?? e}`);
      return null;
    }
  }

  private _collectSentenceMatches(texts: string[], predicate: (sentence: string) => boolean, max = 20): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of texts) {
      if (!raw) continue;
      const sentences = raw.split(/[\n]+|[.!?。！？]+/);
      for (const part of sentences) {
        const s = part.trim().replace(/\s+/g, " ");
        if (!s || s.length > 400) continue;
        if (!predicate(s)) continue;
        const key = s.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(s);
        if (out.length >= max) return out;
      }
    }
    return out;
  }

  private _collectBriefEnvironment(p: { runtimeContext?: any }): string[] | undefined {
    const runtimeCwd = p?.runtimeContext && typeof p.runtimeContext.cwd === "string"
      ? p.runtimeContext.cwd.trim()
      : "";
    const configured = typeof this.config.workspaceDir === "string" ? this.config.workspaceDir.trim() : "";
    const cwd = runtimeCwd || configured;
    return cwd ? [`cwd: ${cwd}`] : undefined;
  }

  private _buildBriefInput(p: {
    sessionId: string;
    removedMsgs: Array<{ line: string; type: string; message?: any }>;
    removedCount: number;
    digest: ReturnType<typeof runStructuralDigest>;
    note?: string;
    environment?: string[];
    maxTokens: number;
  }): BriefInput {
    const msgs = p.removedMsgs.map((e) => ({
      role: typeof e.message?.role === "string" ? e.message.role : "user",
      content: extractText(e.message),
    }));
    const texts = msgs.map((m) => m.content);

    const done = SessionStateExtractor.extractActionDescriptions(msgs);

    let decisions: string[] = [];
    if (p.digest) {
      decisions = [
        ...p.digest.confirmed.map((f) => f.claim),
        ...(p.digest.claims ?? [])
          .filter((c) => c.kind === "fact" || c.kind === "decision")
          .map((c) => c.claim),
      ];
    }
    if (decisions.length === 0) {
      try {
        decisions = SessionStateExtractor.extract(msgs, p.sessionId).decisions.map((d) => d.description);
      } catch { decisions = []; }
    }

    const rejectedConstraints: string[] = [];
    if (p.digest) {
      for (const r of p.digest.rejected) {
        rejectedConstraints.push(r.reason ? `${r.approach} — ${r.reason}` : r.approach);
      }
      for (const pf of p.digest.pitfalls) {
        rejectedConstraints.push(`${pf.api}: ${pf.pitfall}${pf.workaround ? ` (${pf.workaround})` : ""}`);
      }
      for (const c of p.digest.claims ?? []) {
        if (c.kind === "rejected" || c.kind === "pitfall") rejectedConstraints.push(c.claim);
      }
    }
    rejectedConstraints.push(...this._collectSentenceMatches(
      texts,
      (s) => CONSTRAINT_EN_RE.test(s) || CONSTRAINT_CJK_RE.test(s),
    ));

    const open = this._collectSentenceMatches(
      texts,
      (s) => {
        const lower = s.toLowerCase();
        return UNRESOLVED_WORDS.some((w) => lower.includes(w.toLowerCase()));
      },
      10,
    );

    return {
      removedCount: p.removedCount,
      ...(this.getPinnedIntent(p.sessionId) !== undefined ? { pinnedIntent: this.getPinnedIntent(p.sessionId) } : {}),
      done,
      decisions,
      rejectedConstraints,
      open,
      ...(p.environment && p.environment.length > 0 ? { environment: p.environment } : {}),
      ...(p.note !== undefined ? { note: p.note } : {}),
      maxTokens: p.maxTokens,
    };
  }

  private _attachPinnedIntent(sessionId: string, value: string): void {
    if (this._sessionState && this._sessionState.sessionId === sessionId) {
      this._sessionState.pinnedIntent = value;
    }
  }

  /** v6.25.1 (CR-6): persist and remember failures for retry on a later call. */
  private _persistPinnedIntent(sessionId: string, value: string): void {
    if (savePinnedIntent(this._workspaceDir(), sessionId, value)) {
      this._pinnedIntentDirty.delete(sessionId);
    } else {
      this._pinnedIntentDirty.add(sessionId);
    }
  }

  private _ensurePinnedIntent(
    sessionId: string,
    messages: Array<{ role?: string; content?: unknown }>,
  ): void {
    if (!this._contextToolEnabled) return;
    // v6.25.1 (AR-1): quarantined sessions write nothing — no sidecar capture
    // or persistence for memoryExcludeSessionPrefixes matches.
    if (this.isExcludedSession(sessionId)) return;
    // v6.25.1 (CR-5): a cache miss reloads from the sidecar (covers LRU
    // eviction; no sticky "loaded" marker can mask a persisted intent).
    let existing = this._pinnedIntents.get(sessionId);
    if (!existing) {
      existing = loadPinnedIntent(this._workspaceDir(), sessionId);
      if (existing) this._pinnedIntents.set(sessionId, existing);
    }
    if (existing) {
      this._attachPinnedIntent(sessionId, existing);
      if (this._pinnedIntentDirty.has(sessionId)) this._persistPinnedIntent(sessionId, existing);
      return;
    }
    const candidate = pickPinnedIntent(messages);
    if (!candidate) return;
    this._pinnedIntents.set(sessionId, candidate);
    this._attachPinnedIntent(sessionId, candidate);
    this._persistPinnedIntent(sessionId, candidate);
  }

  /**
   * v6.25.0 (WI-4): note a semantic milestone for a session. This explicit API
   * is the only milestone entry point in 6.25.0; it is a no-op when
   * contextTool.enabled is false.
   */
  noteMilestone(sessionId: string, kind: MilestoneKind): void {
    this._stageTrigger.noteMilestone(sessionId, kind);
  }

  /** v6.25.0 (WI-3): pinned first substantive user message, when captured. */
  getPinnedIntent(sessionId?: string): string | undefined {
    if (!this._contextToolEnabled) return undefined;
    const sid = sessionId ?? this.sid;
    if (!sid) return undefined;
    // v6.25.1 (AR-1): quarantined sessions are not read from the sidecar.
    if (this.isExcludedSession(sid)) return undefined;
    let value = this._pinnedIntents.get(sid);
    if (!value) {
      // v6.25.1 (CR-5): reload after LRU eviction.
      value = loadPinnedIntent(this._workspaceDir(), sid);
      if (value) this._pinnedIntents.set(sid, value);
    }
    if (value) {
      this._attachPinnedIntent(sid, value);
      if (this._pinnedIntentDirty.has(sid)) this._persistPinnedIntent(sid, value);
    }
    return value;
  }

  /**
   * v6.25.0 (WI-4 / C-1): append the one-line context cue when eligible. The
   * pre-cue pressure is measured with the final system prompt (same caliber as
   * the returned estimatedTokens), and the cue is appended once so the budget
   * enforcement counts it exactly once.
   */
  private _maybeAppendContextCue(
    p: {
      sessionId: string;
      messages: any[];
      tokenBudget?: number;
      availableTools?: Set<string>;
      prompt?: string;
      runtimeContext?: any;
      runtimeSettings?: { limits?: { promptTokenBudget?: number | null; maxOutputTokens?: number | null } } | null;
    },
    systemPrompt: string | undefined,
  ): string | undefined {
    if (!this._contextCueEnabled) return systemPrompt;
    const budgetLimit = p.tokenBudget ?? 8000;
    const promptForMeasure = p.prompt === undefined
      ? extractText(p.messages[p.messages.length - 1])
      : p.prompt;
    // C-1: same caliber as the returned estimatedTokens — include the host
    // runtime parts exactly as _enforceAssembleBudget does.
    const runtimeParts = this._runtimeRequestParts(p.runtimeContext);
    const preCue = this._measureRequest(p.sessionId, p.messages, {
      availableTools: p.availableTools,
      systemPrompt: systemPrompt || runtimeParts.systemPrompt,
      toolSchemas: runtimeParts.toolSchemas,
      prompt: promptForMeasure,
      runtimeContext: p.runtimeContext,
    });
    const n = preCue.estimatedPromptTokens;
    let kind: string | undefined;
    const milestone = this._stageTrigger.peekMilestone(p.sessionId);
    if (milestone) {
      kind = milestone;
    } else {
      const { targetTokens } = this._resolveTargetBudget(
        budgetLimit,
        p.runtimeSettings,
        preCue.overheadTokens,
      );
      if (
        targetTokens > 0 &&
        n >= Math.floor(targetTokens * (1 - DEFAULT_STAGE_TRIGGER_CONFIG.boundaryBonus))
      ) {
        kind = "context_pressure";
      }
    }
    if (!kind) return systemPrompt;
    if (n < DEFAULT_STAGE_TRIGGER_CONFIG.minTokens) return systemPrompt;
    if (!this._proactiveCompaction.getAvailability(p.sessionId).allowed) return systemPrompt;
    const cueLine = `[context] ${n} tokens used; ctx_compact is available (reason: ${kind})`;
    const cueTokens = FallbackCounter.estimate(cueLine);
    if (n + cueTokens > budgetLimit) return systemPrompt;
    return systemPrompt ? `${systemPrompt}\n\n${cueLine}` : cueLine;
  }

  /** Build a concise summary from old messages */
  // v6.11.0 note: THIRD summary format variant — unification deferred to v6.12
  // (see inbox/inbox-plan/v6110-detailed-design-jarvis.md §7-A; do not add a
  // fourth shape here).
  private _buildSummary(oldMsgs: Array<{ message?: any }>, count: number, briefInput?: BriefInput): string {
    // v6.25.0 (WI-2): brief renderer replaces the legacy block when supplied
    // (gate-on only); undefined ⇒ byte-identical legacy body.
    if (briefInput) return renderCompactionBrief(briefInput);
    const topics = new Set<string>();
    const keywordSet = new Set([
      "code", "bug", "fix", "deploy", "test", "refactor", "build",
      "config", "error", "performance", "api", "database", "task",
      "version", "release", "review", "compile", "compact", "compaction",
      "context", "token", "memory", "session", "plugin", "gateway",
      "TypeScript", "openclaw", "claw-ctx", "claw-mem", "devclaw"
    ]);

    // Extract key topics from removed messages
    const lastUserMsgs: string[] = [];
    for (const entry of oldMsgs) {
      const msg = entry.message;
      if (!msg) continue;
      const role = msg.role;
      let text = "";
      const content = msg.content;
      if (typeof content === "string") { text = content; }
      else if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.text) text += block.text + " ";
        }
      }
      if (!text) continue;

      // Collect keywords
      for (const kw of keywordSet) {
        if (text.toLowerCase().includes(kw.toLowerCase())) {
          topics.add(kw);
        }
      }
      // Collect last few user messages for context
      if (role === "user" && lastUserMsgs.length < 5) {
        lastUserMsgs.push(text.slice(0, 200));
      }
    }

    const topicStr = topics.size > 0 ? [...topics].slice(0, 15).join(", ") : "general discussion";
    const userSummary = lastUserMsgs.length > 0
      ? `\nKey requests: ${lastUserMsgs.map(t => `"${t.slice(0, 100)}"`).join("; ")}`
      : "";

    return `[Compacted History — ${count} earlier messages summarized]\nTopics: ${topicStr}${userSummary}\n\nContinue with the current task using the remaining recent context below.`;
  }

  private _makeId(): string {
    return "ctxc-" + Math.random().toString(36).slice(2, 10);
  }

  async maintain(p: { sessionId: string; sessionKey?: string; sessionFile: string; runtimeContext?: Record<string, unknown> }): Promise<{ changed: boolean; bytesFreed: number; rewrittenEntries: number }> {
    this._session(p.sessionId);
    if (p.sessionFile) this._knownSessionFiles.set(p.sessionId, p.sessionFile);

    // M3.2 / §5.2.1: fold-directory GC rides along with memory decay. `maintain`
    // is the only stable periodic entry point (post-turn and post-compaction), so
    // the fold originals written under `.claw-ctx/folds/` are reaped here.
    let changed = false;
    let bytesFreed = 0;
    try {
      const referenced = this._collectFoldReferences(p.sessionFile);
      const gc = this._foldStore().gc(referenced, this.logger);
      if (gc.deleted.length > 0) {
        changed = true;
        bytesFreed += gc.bytesFreed;
        this.logger.info(`[claw-ctx] fold GC removed ${gc.deleted.length} file(s), ${gc.bytesFreed} bytes`);
      }
    } catch (e: any) {
      // GC must never affect the turn: warn and carry on.
      this.logger.warn(`[claw-ctx] fold GC skipped: ${e?.message ?? e}`);
    }

    try {
      const mem = this.manager as any;
      if (mem.decayEngine) {
        const r = mem.decayEngine.runCycle();
        return {
          changed: changed || (r.evicted ?? 0) > 0,
          bytesFreed: bytesFreed + (r.evicted ?? 0) * 500,
          rewrittenEntries: 0,
        };
      }
    } catch { /* ok */ }
    return { changed, bytesFreed, rewrittenEntries: 0 };
  }

  /** Absolute paths of fold originals still pointed at by the live transcript. */
  private _collectFoldReferences(sessionFile?: string): Set<string> {
    if (!sessionFile || !fs.existsSync(sessionFile)) return new Set();
    try {
      const lines = fs.readFileSync(sessionFile, "utf-8").split("\n").filter((l) => l.trim());
      return collectFoldReferences(lines, this.config.workspaceDir || process.cwd());
    } catch {
      return new Set();
    }
  }

  /**
   * v4.3.0: Get the token counter instance for external use.
   */
  getTokenCounter(): typeof globalTokenCounter {
    return this._tokenCounter;
  }

  /**
   * v4.3.0: Count tokens in text with precise tiktoken or fallback.
   */
  countTokens(text: string): TokenCounterResult {
    return this._tokenCounter.count(text);
  }

  /**
   * Context-engine host contract (transcriptSemantics = atomic-idempotent-v1):
   * durably record that the admitted user entry through the accepted terminal
   * entry has been applied. Idempotent per `advancementKey` — hosts may retry
   * the same key after a process or plugin failure and receive "duplicate".
   */
  async commitTurn(p: {
    advancementKey: string;
    sessionId: string;
    // The host also supplies the accepted range (admission/terminal/messages)
    // and runtime context; the ledger only needs the idempotency key + session.
    [key: string]: unknown;
  }): Promise<{ status: "committed" | "duplicate" }> {
    return { status: this._turnCommits.commit({ advancementKey: p.advancementKey, sessionId: p.sessionId }) };
  }

  async afterTurn(p: { sessionId: string; sessionKey?: string; sessionFile: string; messages: any[]; prePromptMessageCount: number; autoCompactionSummary?: string; isHeartbeat?: boolean; tokenBudget?: number; availableTools?: Set<string> | string[]; runtimeContext?: any; runtimeSettings?: { limits?: { promptTokenBudget?: number | null; maxOutputTokens?: number | null } } | null; model?: string }): Promise<void> {
    if (this.config.debug) this.logger.info(`[claw-ctx] afterTurn() called, sessionId=${p.sessionId}, messages=${p.messages?.length ?? 0}`);
    if (p.isHeartbeat) return;
    // v6.22.0: quarantined session — skips ingest forwarding, summary store,
    // compaction-derived store and the checkpoint(snapshot) call below.
    if (this.isExcludedSession(p.sessionId)) return;
    this._session(p.sessionId);
    if (p.sessionFile) this._knownSessionFiles.set(p.sessionId, p.sessionFile);

    // v5.9.3: Ingest new messages when afterTurn is called directly (without prior ingest)
    if (p.messages && p.messages.length > 0) {
      const newMessages = p.messages.slice(p.prePromptMessageCount ?? 0);
      if (newMessages.length > 0) {
        try {
          for (const m of newMessages) {
            await this.ingest({ sessionId: p.sessionId, sessionKey: p.sessionKey, message: m, isHeartbeat: false });
          }
        } catch { /* non-blocking */ }
      }
    }
    if (p.autoCompactionSummary) {
      try {
        this.manager.store(p.autoCompactionSummary, "episodic", ["compaction", "derived"], {
          sessionId: p.sessionId,
          kind: "derived",
          derivedBy: "compaction-summary",
        });
      } catch { /* ok */ }
    }

    // v4.16.0: Self-refinement evaluation of last assistant message
    try {
      const msgs = p.messages || [];
      const lastAssistant = [...msgs].reverse().find((m: any) => m.role === "assistant");
      if (lastAssistant) {
        const content = extractText(lastAssistant);
        if (content && content.length > 20) {
          const result = this._refiner.run(content, msgs.map((m: any) => ({
            role: m.role || "unknown",
            content: extractText(m),
          })));
          if (!result.accepted && result.loops > 0) {
            this.logger.warn(`[claw-ctx] Self-refinement: output not accepted after ${result.loops} loops (score: ${result.evaluationScore})`);
          }
        }
      }
    } catch {
      // self-refinement failure is non-blocking
    }

    // v5.0.0-rc.2: Feed predictive context model
    try {
      const recentMsgs = (p.messages || []).slice(-5);
      const userTexts = recentMsgs
        .filter((m: any) => m.role === "user")
        .map((m: any) => extractText(m));
      if (userTexts.length > 0) {
        // ponytail: detect task type from last user message, extract keywords as context
        const taskTypeStr = this._promptStrategy.detectTaskType(userTexts[userTexts.length - 1] || "");
        const adaptiveTaskType = mapTaskType(taskTypeStr);
        const keywords = extractKeywords(userTexts.join(" "));
        this._contextPredictor.update([{
          taskType: adaptiveTaskType,
          contextUsed: keywords,
          timestamp: Date.now(),
        }]);
      }
    } catch {
      // predictive context training is non-blocking
    }

    // v4.1.0: Store session summary for continuity
    // v5.0.0: Replaced by SessionResumeManager
    if (this._sessionResume) {
      try {
        await this._sessionResume.afterTurn(p.sessionId, p.messages, this._sessionState);
      } catch { /* best effort */ }
    }

    // v5.1.0: Checkpoint session state for recovery
    if (this._checkpointManager) {
      try {
        this.logger.info(`[claw-ctx] afterTurn checkpoint: _sessionState=${this._sessionState ? "present" : "null"}, entities=${this._sessionState?.entities?.length ?? 0}`);
        this._checkpointManager.checkpoint(this._sessionState ?? undefined);
      } catch { /* best effort */ }
    }

    // ── M4 (task book §6.3): calibrate BEFORE deciding ────────────────────────
    // The host reports what the provider actually billed for the last request.
    // Observed against our own estimate it yields `factor = actual/estimated`,
    // which every consumer below (and assemble) then applies. Missing or ≤ 0 →
    // the factor is untouched (never invented).
    {
      const reported = readReportedPromptTokens(p.runtimeContext);
      if (reported > 0 && p.messages && p.messages.length > 0) {
        const parts = this._runtimeRequestParts(p.runtimeContext);
        const raw = estimateRequestPressure(
          {
            messages: p.messages,
            systemPrompt: parts.systemPrompt,
            toolSchemas: parts.toolSchemas,
            toolNames: p.availableTools,
            runtimeContext: p.runtimeContext,
          },
          1,
        ).estimatedPromptTokens;
        const factor = this._calibration.observe(p.sessionId, reported, raw);
        this.logger.info(
          `[claw-ctx] M4 calibration: reported=${reported} estimated=${raw} → factor=${factor.toFixed(3)}`,
        );
      }
    }

    // M2: record what this provider call actually consumed inside the turn, then
    // run the mid-turn valve. The host invokes afterTurn after every step, so the
    // request that would overflow is caught at the previous step's boundary.
    let midTurnValve: { attempted: boolean; compacted: boolean } = { attempted: false, compacted: false };
    {
      const reported = this._hostReportedTokens(p.runtimeContext);
      if (reported > 0) {
        const history = this._turnRequestTokens.get(p.sessionId) ?? [];
        history.push(reported);
        if (history.length > 8) history.shift();
        this._turnRequestTokens.set(p.sessionId, history);
      }
      try {
        midTurnValve = await this._enforceMidTurnBudget({ ...p, messages: p.messages });
      } catch (e: any) {
        this.logger.warn(`[claw-ctx] mid-turn valve failed: ${e?.message ?? e}`);
      }
    }

    // v5.11.1: Self-triggered compaction for ownsCompaction contract.
    // Why: OpenClaw 2026.7.x skips [context-overflow-precheck] when ownsCompaction=true
    // and never reads assembled.autoCompact, so claw-ctx must self-trigger in afterTurn
    // to prevent token growth until timeout/overflow error.
    // v5.11.2: Threshold 85% -> 75% (industry-standard proactive compaction)
    // One attempt per afterTurn: the mid-turn valve above already compacted (or
    // tried to) when the request was over target. Running the self-trigger again
    // in the same turn only duplicates the work and re-triggers host metrics.
    if (!midTurnValve.attempted && p.tokenBudget && p.sessionFile && p.messages && p.messages.length > 0) {
      try {
        // M1 (task book §3.2-B): the trigger measures the whole request, not the
        // message-text sum. `estTokens` (tiktoken) is kept only as the diagnostic
        // text figure — it no longer decides anything.
        const triggerParts = this._runtimeRequestParts(p.runtimeContext);
        const pressure = this._measureRequest(p.sessionId, p.messages, {
          availableTools: p.availableTools,
          systemPrompt: triggerParts.systemPrompt,
          toolSchemas: triggerParts.toolSchemas,
          runtimeContext: p.runtimeContext,
        });
        const estTokens = pressure.messageTokens;
        const systemPromptSeen = pressure.overheadParts.systemPrompt > 0;
        const toolsSeen = pressure.overheadSource !== "none";
        if (!systemPromptSeen || !toolsSeen) {
          this.logger.info(
            `[claw-ctx] afterTurn pressure is a floor: systemPrompt=${systemPromptSeen ? "seen" : "unavailable→0"} toolCatalog=${pressure.overheadSource}`,
          );
        }
        const { targetTokens: budgetThreshold, reserveTokens } = this._resolveTargetBudget(
          p.tokenBudget,
          p.runtimeSettings,
          pressure.overheadTokens,
        );
        const baseThreshold =
          budgetThreshold > 0
            ? budgetThreshold
            : Math.floor(p.tokenBudget * (this.config.targetRatio ?? BUDGET_RATIOS.targetRatio));
        // v6.13.0 P1: lower the threshold at a stage boundary (disabled ⇒ base,
        // byte-equal to v6.11.x)
        const triggerThreshold = this._stageTrigger.adjustThreshold(p.sessionId, baseThreshold, pressure.estimatedPromptTokens);
        // R-3: the proactive controller's session bookkeeping (cooldown / cap) is
        // recorded here, but it must NOT veto a threshold breach: task book §3.2-B
        // makes "request pressure > triggerThreshold" the whole criterion, and the
        // controller's own minTokens (50k) / 5-minute cooldown were never part of
        // that contract. It stays wired for accounting + ranking hint only.
        // R-3: the controller is the single decision point for the self-trigger.
        // M1's request-level threshold is injected as the override; the
        // controller's cooldown / per-session cap still apply.
        const recommendation = this._proactiveCompaction.shouldCompact(
          p.sessionId,
          p.model ?? "",
          pressure.estimatedPromptTokens,
          undefined,
          undefined,
          { thresholdOverride: triggerThreshold },
        );
        if (pressure.estimatedPromptTokens > triggerThreshold && !recommendation.shouldCompact) {
          this.logger.info(`[claw-ctx] afterTurn: proactive controller veto: ${recommendation.reason}`);
        }
        if (pressure.estimatedPromptTokens > triggerThreshold && recommendation.shouldCompact) {
          const boundaryNote = triggerThreshold < baseThreshold ? " stage-boundary" : "";
          this.logger.info(`[claw-ctx] afterTurn: request ≈${pressure.estimatedPromptTokens} tokens > ${triggerThreshold} threshold (messages=${estTokens} overhead=${pressure.overheadTokens}/${pressure.overheadSource} reserve=${reserveTokens} budget=${p.tokenBudget}${boundaryNote}), triggering self-compaction`);
          const result = await this.compact({
            sessionId: p.sessionId,
            sessionKey: p.sessionKey,
            sessionFile: p.sessionFile,
            tokenBudget: p.tokenBudget,
            currentTokenCount: pressure.estimatedPromptTokens,
            runtimeContext: p.runtimeContext,
            runtimeSettings: p.runtimeSettings,
            // v6.9.0 (ADR-4): self-triggered — compaction result events carry "auto"
            triggerReason: "auto",
          });
          await this._recordProactiveCompaction(p.sessionId, result, triggerThreshold);
          if (result.compacted) {
            this.logger.info(`[claw-ctx] afterTurn self-compaction: ${result.result?.tokensBefore} -> ${result.result?.tokensAfter} tokens`);
          } else if (result.reason) {
            this.logger.debug?.(`[claw-ctx] afterTurn self-compaction skipped: ${result.reason}`);
          }
        }
      } catch (e: any) {
        this.logger.warn(`[claw-ctx] afterTurn self-compaction check failed: ${e?.message ?? e}`);
      }
    }

    // v6.13.0 P3: continuation guard — inspect for redundant recovery within the
    // post-compaction window (no-op when disabled or outside the window).
    try {
      const hits = this._continuationGuard.inspect(
        p.sessionId,
        p.messages ?? [],
        this._lastSummaryBySession.get(p.sessionId) ?? "",
      );
      if (hits.length > 0) {
        for (const h of hits) {
          this.logger.warn(`[claw-ctx] continuation-guard: ${h.kind} — ${h.detail} (turn ${h.turn})`);
        }
        if (this.config.continuationGuard?.refetchHint !== false) {
          const list = this._pendingGuardHints.get(p.sessionId) ?? [];
          for (const h of hits) {
            list.push(toRoleHint(
              "continuation-guard",
              `[Continuation Guard] ${h.detail} — content already folded into the compaction summary; re-fetch from source rather than reconstruct.`,
              this.config.roleOverrides,
            ));
          }
          this._pendingGuardHints.set(p.sessionId, list);
        }
      }
    } catch (e: any) {
      this.logger.warn(`[claw-ctx] continuation-guard inspect failed: ${e?.message ?? e}`);
    }
    // v6.25.1 (CR-7): expire a pending milestone at the end of the turn it was
    // evaluated in (same-turn expiry like pendingTransition), even when the
    // threshold evaluation above was skipped by the trigger guard.
    this._stageTrigger.expireMilestone(p.sessionId);
  }

  async prepareSubagentSpawn(p: { parentSessionKey: string; childSessionKey: string; contextMode?: "isolated" | "fork"; parentSessionId?: string; parentSessionFile?: string; childSessionId?: string; childSessionFile?: string; ttlMs?: number }): Promise<{ rollback: () => void } | undefined> {
    const cid = p.childSessionId ?? p.childSessionKey;
    let prev: string | null = null;
    if (p.contextMode === "fork" && p.parentSessionId) { prev = this.sid; this.manager.sessionId = cid; } else { this.manager.sessionId = cid; }
    return { rollback: () => { if (prev) this.manager.sessionId = prev; } };
  }

  async onSubagentEnded(p: { childSessionKey: string; reason: "deleted" | "completed" | "swept" | "released" }): Promise<void> {
    if (p.reason === "completed") { try { const r = await this.manager.search("important", undefined, 5); if (Array.isArray(r)) for (const m of r) this.manager.store(`[subagent] ${(m.content as any)?.slice?.(0,200) ?? ""}`, "episodic", ["subagent"]); } catch { /* ok */ } }
  }

  /**
   * Inject RL experiences into context assembly.
   * Called externally by devclaw or internally by assemble().
   */
  async injectRLExperience(p: {
    sessionId: string;
    taskType?: string;
    topK?: number;
  }): Promise<{ experiences: RLExperience[]; injectedTokens: number }> {
    if (!this.rlInjector) {
      this.rlInjector = new RLInjector();
    }
    return this.rlInjector.inject(p);
  }

  /**
   * Inject governance signals into context assembly.
   * Called externally by devclaw or internally by assemble().
   */
  async injectGovernanceSignals(p: {
    sessionId: string;
    governanceLayers?: GovernanceLayer[];
  }): Promise<{ signals: GovernanceSignal[]; injectedTokens: number }> {
    if (!this.governanceInjector) {
      this.governanceInjector = new GovernanceInjector();
    }
    return this.governanceInjector.inject(p);
  }

  /** Set a custom RL provider (e.g., bridge to claw-rl) */
  setRLProvider(provider: RLProvider): void {
    if (!this.rlInjector) {
      this.rlInjector = new RLInjector(provider);
    } else {
      this.rlInjector.setProvider(provider);
    }
  }

  /** Set a custom governance provider (e.g., a host-supplied bridge) */
  setGovernanceProvider(provider: GovernanceProvider): void {
    if (!this.governanceInjector) {
      this.governanceInjector = new GovernanceInjector(provider);
    } else {
      this.governanceInjector.setProvider(provider);
    }
  }

  /** Get current confidence gate for inspection */
  getConfidenceGate(): ConfidenceGate | null {
    return this.confidenceGate;
  }

  /** Set a custom cross-domain provider (e.g., bridge to claw-mem v5.4.0 detect_cross_domain_correlation) */
  setCrossDomainProvider(provider: CrossDomainProvider): void {
    if (!this.crossDomainInjector) {
      this.crossDomainInjector = new CrossDomainInjector(provider);
    } else {
      this.crossDomainInjector.setProvider(provider);
    }
  }

  /** v4.9.0: Get or create the long-term dependency tracker */
  getDependencyTracker(): LongTermDependencyTracker {
    if (!this._depTracker) this._depTracker = new LongTermDependencyTracker();
    return this._depTracker;
  }

  /** v5.0.0: Get session resume manager */
  getSessionResumeManager(): SessionResumeManager | null {
    return this._sessionResume;
  }

  /** v4.9.0: Set a custom dependency tracker */
  setDependencyTracker(tracker: LongTermDependencyTracker): void {
    this._depTracker = tracker;
  }

  /** v5.0.0-rc.1: Set the prompt style for context formatting. */
  setPromptStyle(style: PromptStyle): void {
    this._promptStyleEngine.setStyle(style);
  }

  /** v5.0.0-rc.1: Get the prompt style engine. */
  getPromptStyleEngine(): PromptStyleEngine {
    return this._promptStyleEngine;
  }

  /** v5.0.0-rc.2: Get the context predictor. */
  getContextPredictor(): ContextPredictor {
    return this._contextPredictor;
  }

  /** v5.0.0-rc.2: Get the preload manager. */
  getPreloadManager(): PreloadManager {
    return this._preloadManager;
  }

  /** v5.16.0: Get the model-aware optimizer. */
  getModelOptimizer(): ModelAwareOptimizer {
    return this._modelOptimizer;
  }

  /** v5.16.0: Get the last optimization hint (from last assemble call). */
  getLastOptimizationHint(): OptimizationHint | null {
    return this._lastOptimizationHint;
  }

  /**
   * v5.16.0: Get model-aware budget allocation.
   * Returns optimized budget split for stable/dynamic/reserve/preload.
   */
  getModelBudgetAllocation(modelId: string, totalBudget: number): {
    stable: number;
    dynamic: number;
    reserve: number;
    preload: number;
  } {
    return this._modelOptimizer.calculateBudgetAllocation(modelId, totalBudget);
  }

  /**
   * v5.11.0: Release session-scoped cache entries.
   *
   * Called when OpenClaw closes a session. Removes the session's entries
   * from `_memorySearchCache` and `_rlGovernanceCache`, and prunes expired
   * entries from `_crossDomainCache` (whose key is composite, not sessionId).
   *
   * Idempotent: safe to call multiple times or with unknown sessionId.
   */
  async closeSession(sessionId: string): Promise<void> {
    this._memorySearchCache.delete(sessionId);
    this._rlGovernanceCache.delete(sessionId);
    this._crossDomainCache.prune();
    // M1/M2/M4/R-3 per-session state
    this._lastRequestPressure.delete(sessionId);
    this._turnRequestTokens.delete(sessionId);
    this._proactiveCompaction.resetSession(sessionId);
    this._calibration.reset(sessionId);
    // v6.25.0 (C-3 / V2-2): evict the CAT per-session caches too. The pinned-intent
    // sidecar file stays on disk — restart survival reads it on next bootstrap.
    this._knownSessionFiles.delete(sessionId);
    this._pinnedIntents.delete(sessionId);
    this._pinnedIntentDirty.delete(sessionId);
    // v6.25.1 (CR-8): clear the stage-trigger milestone/stage state too.
    this._stageTrigger.resetSession(sessionId);
    this.logger.debug?.(`[claw-ctx] session ${sessionId} cache released`);

    // v5.11.3: Close checkpoint so this session is not returned by sessionGetUnclosed
    // on future bootstrap() calls. Without this, /new after /new would inject the
    // previous session as recovery context (false "interrupted session" detection).
    if (this._checkpointManager) {
      try {
        await this._checkpointManager.closeSession(sessionId);
      } catch (e: any) {
        this.logger.warn(`[claw-ctx] checkpoint closeSession failed: ${e?.message ?? e}`);
      }
    }
  }

  // ── v4.11.0: RL Memory Strategy Selection ──────────────────────────

  /** Select best memory recall strategy based on current context. */
  selectMemoryStrategy(context: {
    tokenBudget?: number;
    taskComplexity?: "simple" | "medium" | "complex";
  }): StrategyResult {
    const driftScore = this.getDriftScore();
    const budget = context.tokenBudget ?? 8000;

    return this._strategySelector.select({
      tokenBudget: budget,
      currentDrift: driftScore,
      taskComplexity: context.taskComplexity ?? "medium",
      sessionLength: 50, // default estimate
    });
  }

  /** Recall memories using the specified strategy. */
  recallWithStrategy(
    strategy: MemoryStrategy,
    query: string,
  ): Promise<any[]> {
    switch (strategy) {
      case "aggressive_recall":
        return this._recallAggressive(query);
      case "selective_recall":
        return this._recallSelective(query);
      case "minimal_context":
        return this._recallMinimal(query);
      case "drift_adaptive":
        return this._recallAdaptive(query);
    }
  }

  /** Record feedback for RL learning after strategy execution. */
  recordStrategyFeedback(strategy: MemoryStrategy, reward: number): void {
    this._strategySelector.recordFeedback(strategy, reward);
  }

  /** Get strategy selector stats. */
  getStrategyStats() {
    return this._strategySelector.getStats();
  }

  /** Reset strategy selector state. */
  resetStrategySelector(): void {
    this._strategySelector.reset();
  }

  private _recallAggressive(query: string): Promise<any[]> {
    return Promise.resolve(this.manager.search(query, undefined, 20) as any[] ?? []);
  }

  private _recallSelective(query: string): Promise<any[]> {
    const all = this.manager.search(query, undefined, 50) as any[];
    if (!Array.isArray(all)) return Promise.resolve([]);
    return Promise.resolve(all.filter((r: any) => (r.score ?? 0) >= 0.5));
  }

  private _recallMinimal(query: string): Promise<any[]> {
    return Promise.resolve(this.manager.search(query, undefined, 3) as any[] ?? []);
  }

  private _recallAdaptive(query: string): Promise<any[]> {
    const driftScore = this.getDriftScore();
    const topK = driftScore > 0.5 ? 12 : 6;
    return Promise.resolve(this.manager.search(query, undefined, topK) as any[] ?? []);
  }

  /** Set a custom CI provider (e.g., bridge to GitHub Actions API) */
  setCIProvider(provider: CIProvider): void {
    if (!this.ciInjector) {
      this.ciInjector = new CIInjector(provider);
    } else {
      this.ciInjector.setProvider(provider);
    }
  }

  /** Get or configure the token budget manager */
  getBudgetManager(): TokenBudgetManager {
    return this.budgetManager;
  }

  /** Inject RL, governance, and cross-domain context additions (v6.8.0: RoleHint-wrapped) */
  private async injectExternalContext(sessionId: string): Promise<RoleHint[]> {
    const additions: RoleHint[] = [];

    if (this.rlInjector) {
      const rlResult = await this.rlInjector.inject({
        sessionId,
        topK: 5,
      });
      if (rlResult.experiences.length > 0) {
        const rlBlock = this.rlInjector.formatForContext(rlResult.experiences);
        if (rlBlock) additions.push(toRoleHint("rl", rlBlock, this.config.roleOverrides));
      }
    }

    if (this.governanceInjector) {
      const govResult = await this.governanceInjector.inject({
        sessionId,
      });
      if (govResult.signals.length > 0) {
        const govBlock = this.governanceInjector.formatForContext(govResult.signals);
        if (govBlock) additions.push(toRoleHint("governance", govBlock, this.config.roleOverrides));
      }
    }

    return additions;
  }

  /** Inject cross-domain signals (v3.0.0; v6.8.0: RoleHint-wrapped) */
  private async injectCrossDomainContext(p: {
    sessionId: string;
    crossDomain?: { enabled: boolean; currentPillar?: string; currentIntent?: string; timeRange?: string; maxSignals?: number };
  }): Promise<{ hint: RoleHint; report: { signalsInjected: number; totalTokens: number; correlations: InjectedSignal[] } } | null> {
    if (!p.crossDomain?.enabled || !p.crossDomain.currentPillar) return null;

    if (!this.crossDomainInjector) {
      this.crossDomainInjector = new CrossDomainInjector();
    }

    const result = await this.crossDomainInjector.inject({
      sessionId: p.sessionId,
      currentPillar: p.crossDomain.currentPillar,
      currentIntent: p.crossDomain.currentIntent ?? "",
      timeRange: p.crossDomain.timeRange,
      maxSignals: p.crossDomain.maxSignals,
    });

    if (result.signals.length === 0) return null;

    const block = this.crossDomainInjector.formatForContext(result.signals);

    return {
      hint: toRoleHint("crossdomain", block, this.config.roleOverrides),
      report: {
        signalsInjected: result.signals.length,
        totalTokens: result.totalTokens,
        correlations: result.signals,
      },
    };
  }

  /** Inject CI/CD signals (v4.0.0; v6.8.0: RoleHint-wrapped) */
  private async injectCIContext(p: {
    sessionId: string;
    ci?: { enabled: boolean; project?: string; includeBuildStatus?: boolean; includeTestResults?: boolean; includeDeployStatus?: boolean; maxSignals?: number };
  }): Promise<{ hint: RoleHint; report: { signalsInjected: number; totalTokens: number; signals: CISignal[] } } | null> {
    if (!p.ci?.enabled) return null;

    if (!this.ciInjector) {
      this.ciInjector = new CIInjector();
    }

    const result = await this.ciInjector.inject({
      sessionId: p.sessionId,
      project: p.ci.project,
      includeBuildStatus: p.ci.includeBuildStatus,
      includeTestResults: p.ci.includeTestResults,
      includeDeployStatus: p.ci.includeDeployStatus,
      maxSignals: p.ci.maxSignals,
    });

    if (result.signals.length === 0) return null;

    const block = this.ciInjector.formatForContext(result.signals);

    return {
      hint: toRoleHint("ci", block, this.config.roleOverrides),
      report: {
        signalsInjected: result.signals.length,
        totalTokens: result.totalTokens,
        signals: result.signals,
      },
    };
  }

  /**
   * v6.23.0 A-4: the shared defense line. Quotas are enforced at production
   * (checkpoint.getRecoveryContext); this only catches a recovery string that
   * bypassed them. Returns the text to inject, or null to drop it — with an
   * error log that always carries the MEASURED length (design §Q4).
   */
  private _recoveryOrDrop(recovery: string): string | null {
    const totalLimit = typeof this.config.recoveryMaxTotalChars === "number" && this.config.recoveryMaxTotalChars > 0
      ? this.config.recoveryMaxTotalChars
      : DEFAULT_RECOVERY_LIMITS.maxTotalChars;
    const bounds = assertRecoveryWithinBounds(recovery, totalLimit);
    if (!bounds.ok) {
      this.logger.error(`[claw-ctx] recovery injection dropped: length=${bounds.length} > recoveryMaxTotalChars=${totalLimit} — producer bypassed A-1 quotas`);
      return null;
    }
    return recovery;
  }

  /** v5.0.0: Inject session resume history into system prompt. */
  private _injectSessionResume(sys: string | undefined): string | undefined {
    // v5.1.0: Inject recovery context before session history
    if (this._checkpointManager) {
      const recovery = this._checkpointManager.consumeRecovery();
      if (recovery) {
        const safe = this._recoveryOrDrop(recovery);
        if (safe) sys = sys ? `${sys}\n\n${safe}` : safe;
      }
    }

    // v5.6.0: Use cached ContextAssembler result if available
    if (this._lastAssemblyResult?.formatted) {
      const historySection = [
        "[Session History]",
        "The following summarizes recent sessions for continuity:",
        "",
        this._lastAssemblyResult.formatted,
        "",
        "Use this context to maintain continuity across sessions.",
      ].join("\n");
      return sys ? `${sys}\n\n${historySection}` : historySection;
    }

    // Fallback: use SessionResumeManager directly
    if (!this._sessionResume) return sys;
    try {
      const historySection = this._sessionResume.assemble();
      if (historySection) {
        return sys ? `${sys}\n\n${historySection}` : historySection;
      }
    } catch {
      // session resume assembly is non-blocking
    }
    return sys;
  }

  // ── v5.2.0: Stable Prefix Methods ───────────────────────────────────────

  /**
   * v5.2.0: Build stable session resume with deterministic format.
   * Uses session hash to create cacheable prefix.
   * v5.6.0: Uses cached ContextAssembler result if available.
   * v5.8.0: When injectMode="recap", uses SessionResumeManager directly.
   * v6.17.3: recap mode emits the compact section as-is — one line, no
   * `[Session Recap — hash:...]` header (that header used to add a newline
   * and break the single-line contract on every memory-hit turn).
   */
  private _buildStableSessionResume(sessionId: string): string | undefined {
    const sessionHash = this._computeSessionHash(sessionId);
    const parts: string[] = [];

    // Recovery context (checkpoint)
    if (this._checkpointManager) {
      const recovery = this._checkpointManager.consumeRecovery();
      if (recovery) {
        // v6.23.0 A-4: same defense line as the other injection path.
        const safe = this._recoveryOrDrop(recovery);
        if (safe) parts.push(`[Recovery Context]\n${this._sanitizeDynamicContent(safe)}`);
      }
    }

    // v5.8.0: Check injectMode — if "recap", use SessionResumeManager directly
    const resumeConfig = this._sessionResume?.getConfig();
    if (resumeConfig?.injectMode === "recap" && this._sessionResume) {
      try {
        const recapSection = this._sessionResume.assemble();
        if (recapSection) {
          // v6.17.3: assemble() already returns exactly one compact line
          // (`[Session Recap] Last: ... | Next: ...`). Keep the sanitizer,
          // but do not prepend a hash header — it would inject a second line.
          parts.push(this._sanitizeDynamicContent(recapSection));
        }
      } catch {
        // session resume assembly is non-blocking
      }
      return parts.length > 0 ? parts.join("\n\n") : undefined;
    }

    // v5.6.0: Use cached ContextAssembler result if available
    if (this._lastAssemblyResult?.formatted) {
      parts.push(`[Session History — hash:${sessionHash}]\n${this._sanitizeDynamicContent(this._lastAssemblyResult.formatted)}`);
    } else if (this._sessionResume) {
      // Fallback: use SessionResumeManager directly
      try {
        const historySection = this._sessionResume.assemble();
        if (historySection) {
          parts.push(`[Session History — hash:${sessionHash}]\n${this._sanitizeDynamicContent(historySection)}`);
        }
      } catch {
        // session resume assembly is non-blocking
      }
    }

    return parts.length > 0 ? parts.join("\n\n") : undefined;
  }

  /**
   * v5.2.0: Cached memory search for stable prefix.
   * Same session + same query returns cached result (30s TTL).
   */
  private _cachedMemorySearch(
    query: string,
    budget: number,
    items: ScoredItem[],
  ): string | undefined {
    const cacheKey = this.sid ?? "default";
    const cached = this._memorySearchCache.get(cacheKey);

    // Return cached result if query unchanged and TTL valid
    if (cached && cached.query === query && Date.now() - cached.ts < 30000) {
      return cached.block;
    }

    // Build new memory block
    const sel = selectByBudget(items, budget);
    let block: string | undefined;
    if (sel.length > 0) {
      const styleResult = this._promptStyleEngine.applyStyle(sel.map((m) => ({ content: m.content, score: 0 })));
      block = styleResult.block;
    }

    // Cache result
    if (block) {
      this._memorySearchCache.set(cacheKey, { query, block, ts: Date.now() });
    }

    return block;
  }

  /**
   * v6.10.0: Cached error-card reminder search for the stable prefix (joint
   * design §3.2). Retrieval key = deterministic statusSignalKey; block is
   * produced by claw-mem (findCardsForInjection + formatCardsAsReminder) and
   * capped at ERROR_CARD_BLOCK_MAX_TOKENS (chars/4 token estimate, whole-card
   * drop + suppressed trailer inside mem's formatter). Any failure — claw-mem
   * absent (CI/mock path), older mem without the v7.7.0 methods, query throw —
   * yields NO block; the main flow is never blocked (graceful discipline).
   */
  private _cachedErrorCardSearch(
    query: string,
    signal?: TaskStatusSignal,
  ): string | undefined {
    const cacheKey = this.sid ?? "default";
    const fallbackTaskType = this._lastDetectedTaskType ?? undefined;
    const key = statusSignalKey(signal, fallbackTaskType);
    // Neither a status signal nor a detectable task type → nothing to retrieve with.
    if (!key) return undefined;
    const cached = this._errorCardCache.get(cacheKey);
    if (cached && cached.key === key && Date.now() - cached.ts < 30000) {
      return cached.block;
    }
    let block: string | undefined;
    try {
      // this.manager is the constructor-injected claw-mem handle (graceful mock
      // fallback in CI). Probe the v7.7.0 methods: an older mem / mock yields
      // no block instead of a crash.
      const manager = this.manager as any;
      if (manager && typeof manager.findCardsForInjection === "function" && typeof manager.formatCardsAsReminder === "function") {
        const cards = manager.findCardsForInjection({
          triggerQuery: [key, query].filter(Boolean).join(" "),
        });
        if (Array.isArray(cards) && cards.length > 0) {
          block = manager.formatCardsAsReminder(cards, {
            maxChars: ERROR_CARD_BLOCK_MAX_TOKENS * 4, // chars/4 token estimate, repo convention
          });
        }
      }
    } catch (error) {
      if (this.config.debug) this.logger.warn("[claw-ctx] error-card search failed (block skipped):", error);
      block = undefined;
    }
    if (block) {
      this._errorCardCache.set(cacheKey, { key, block, ts: Date.now() });
    }
    return block;
  }

  /**
   * v5.2.1: RL/Governance context with session-level caching.
   * Returns cached result if available for this session.
   *
   * @param sessionId - Current session identifier
   * @returns Array of external context blocks (cached or freshly injected)
   */
  private async _cachedExternalContext(sessionId: string): Promise<RoleHint[]> {
    // Check cache first
    const cached = this._rlGovernanceCache.get(sessionId);
    if (cached) {
      this.logger.debug?.(`[claw-ctx] RL/Governance cache hit for session ${sessionId}`);
      // v6.8.0: Hot-cache compatibility — pre-v6.8.0 entries hold raw strings;
      // classify them as metadata (P5) so content is never dropped.
      return cached.result.map((r) => typeof r === "string" ? toRoleHint("unknown", r) : r);
    }

    // Cache miss: inject and cache result
    this.logger.debug?.(`[claw-ctx] RL/Governance cache miss for session ${sessionId}`);
    const result = await this.injectExternalContext(sessionId);

    // v5.11.0: LRU handled by LRUCache.set() internally
    this._rlGovernanceCache.set(sessionId, { result, ts: Date.now() });

    return result;
  }

  /**
   * v5.2.1: Cross-domain context with pillar/intent change detection.
   * Only re-injects when pillar or intent changes.
   *
   * @param p - Full assemble params (sessionId + crossDomain config)
   * @returns Cross-domain injection result or null
   */
  private async _cachedCrossDomain(
    p: { sessionId: string; crossDomain?: { currentPillar?: string; currentIntent?: string; [key: string]: any } }
  ): Promise<{ hint: RoleHint; report: any } | null> {
    const pillar = p.crossDomain?.currentPillar ?? "";
    const intent = p.crossDomain?.currentIntent ?? "";
    const cacheKey = `${p.sessionId}:cd:${pillar}:${intent}`;

    // Check cache for same pillar + intent
    const cached = this._crossDomainCache.get(cacheKey);
    if (cached) {
      this.logger.debug?.(`[claw-ctx] Cross-domain cache hit for session ${p.sessionId} (pillar=${pillar}, intent=${intent})`);
      // v6.8.0: cache stores raw block; role wrapping happens at the assembly layer
      return { hint: toRoleHint("crossdomain", cached.block, this.config.roleOverrides), report: cached.report };
    }

    // Cache miss or pillar/intent changed
    this.logger.debug?.(`[claw-ctx] Cross-domain cache miss for session ${p.sessionId} (pillar=${pillar}, intent=${intent})`);

    const result = await this.injectCrossDomainContext(p as any);

    // v5.11.0: LRU eviction handled by LRUCache.set() internally
    // Cache result (even if null, to avoid repeated calls)
    if (result) {
      this._crossDomainCache.set(cacheKey, {
        block: result.hint.block,
        report: result.report,
        ts: Date.now(),
        pillar,
        intent,
      });
    }

    return result;
  }

  /**
   * v6.8.0: Assemble role hints into the dynamic suffix.
   * roleAwareInjection=true: order by priority (P1 first), detect same-topic
   * conflicts, report breakdown. false: byte-identical to v6.7.3 (injection
   * order preserved, per-segment separator semantics kept).
   */
  private _assembleRoleAware(hints: RoleHint[]): {
    text: string | undefined;
    roleConflicts?: RoleConflictRecord[];
    roleBreakdown?: RoleBreakdown;
  } {
    if (this.config.roleAwareInjection === false) {
      return { text: joinRoleHints(hints) || undefined };
    }
    const { ordered, conflicts, breakdown } = resolveRoleAssembly(hints);
    return {
      text: joinRoleHints(ordered) || undefined,
      roleConflicts: conflicts,
      roleBreakdown: breakdown,
    };
  }

  /**
   * v5.2.0: Compute stable hash from session ID.
   */
  private _computeSessionHash(sessionId: string): string {
    // Simple hash: first 8 chars of sessionId
    return sessionId.length >= 8 ? sessionId.slice(0, 8) : sessionId.padEnd(8, "0");
  }

  /**
   * v5.2.0: Sanitize dynamic content to create stable output.
   * Removes timestamps, counters, and random IDs.
   */
  private _sanitizeDynamicContent(content: string): string {
    return content
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "[timestamp]")
      .replace(/msg-\d+/g, "[msg-id]")
      .replace(/turn \d+/gi, "[turn]")
      .replace(/\d{13,}/g, "[ts]");  // Unix timestamps
  }

  /**
   * v5.6.0: Extract text from a message (handles various message formats).
   */
  private _extractTextFromMessage(message: unknown): string | undefined {
    if (!message) return undefined;
    if (typeof message === "string") return message;
    if (typeof message === "object" && message !== null) {
      const msg = message as Record<string, unknown>;
      if (typeof msg.content === "string") return msg.content;
      if (Array.isArray(msg.content)) {
        return msg.content
          .filter((part: unknown): part is { type: string; text: string } =>
            typeof part === "object" && part !== null && (part as { type?: string }).type === "text"
          )
          .map((part) => part.text)
          .join(" ");
      }
    }
    return undefined;
  }

  async dispose(): Promise<void> {
    if (this.sid && this._checkpointManager) {
      await this._checkpointManager.closeSession(this.sid);
    }
    this.sid = null;
    this.cache = new SearchCache(30000);
  }

  // ── v5.0.0: Drift Detection API ──────────────────────────────────

  /** Feed messages to drift detector (call after each turn) */
  feedDriftDetector(messages: Array<{ content: string; role?: string }>): DriftAlert[] {
    return this.driftDetector.feedTurn(messages);
  }

  /** Get current drift score (0.0–1.0, higher = more drift) */
  getDriftScore(): number {
    return this.driftDetector.getDriftScore();
  }

  /** Get comprehensive drift report for message history */
  getDriftReport(history: Array<Array<{ role?: string; content: string }>>): DriftReport {
    return this.driftDetector.detectDrift(history);
  }

  /** Get all accumulated drift alerts */
  getDriftAlerts(): DriftAlert[] {
    return [...this.driftAlerts];
  }

  /** Reset drift detector state */
  resetDriftDetector(): void {
    this.driftDetector.reset();
    this.driftAlerts = [];
  }

  /** Update drift detection config */
  updateDriftConfig(config: Partial<DriftConfig>): void {
    this.driftDetector.updateConfig(config);
  }

  // ── v4.5.0: Smart Budget Allocation ──────────────────────────────

  /**
   * Calculate smart budget using SmartBudgetAllocator.
   * Based on drift state and task type (auto-detected from recent messages).
   */
  calculateSmartBudget(
    totalBudget: number,
    taskType: string = "unknown",
    messages?: Array<{ role?: string; content: string }>
  ): {
    allocation: SmartBudgetAllocation;
    driftScore: number;
    driftLevel: "stable" | "low" | "medium" | "high";
  } {
    const sessionId = this.sid || "default";
    const allocation = this._smartBudgetAllocator.allocate(sessionId, totalBudget, messages);

    let driftLevel: "stable" | "low" | "medium" | "high" = "stable";
    if (allocation.driftScore >= 0.7) driftLevel = "high";
    else if (allocation.driftScore >= 0.5) driftLevel = "medium";
    else if (allocation.driftScore >= 0.3) driftLevel = "low";

    return { allocation, driftScore: allocation.driftScore, driftLevel };
  }

  /** Get the smart budget allocator for external use */
  getSmartBudgetAllocator(): SmartBudgetAllocator {
    return this._smartBudgetAllocator;
  }

  /** Get budget allocation history */
  getBudgetHistory(): AllocationHistory[] {
    return this._smartBudgetAllocator.getHistory();
  }

  // ── v4.7.0: Session State ────────────────────────────────────────

  /** Get current session state */
  getSessionState(): SessionState | null {
    return this._sessionState;
  }

  /** Get key entities from session state */
  getKeyEntities(): Record<string, Entity[]> {
    if (!this._sessionState) return { person: [], tool: [], concept: [], file: [], project: [], other: [] };
    return SessionStateExtractor.getKeyEntities(this._sessionState) as Record<string, Entity[]>;
  }

  // ── v4.10.0: Health Check ──────────────────────────────────────

  /** Health check: returns status and metrics for monitoring. */
  healthCheck(): { status: "healthy" | "degraded" | "unhealthy"; score: number; checks: Record<string, boolean>; metrics: Record<string, number> } {
    const checks: Record<string, boolean> = {};
    const metrics: Record<string, number> = {};

    // Token counter health
    try {
      const testResult = this._tokenCounter.count("health check test");
      checks.tokenCounter = testResult.tokens > 0;
      metrics.tokenCountLatency = testResult.tokens;
    } catch {
      checks.tokenCounter = false;
    }

    // Memory manager health
    try {
      const mem = this.manager as any;
      checks.memoryManager = !!mem;
      metrics.hasSession = this.sid ? 1 : 0;
    } catch {
      checks.memoryManager = false;
    }

    // Drift detector health
    checks.driftDetector = this.driftDetector !== null;
    metrics.driftScore = this.getDriftScore();

    // Dependency tracker health
    if (this._depTracker) {
      const stats = this._depTracker.getStats();
      checks.dependencyTracker = true;
      metrics.trackedEntities = stats.entitiesTracked;
      metrics.trackedSessions = stats.sessions;
    } else {
      checks.dependencyTracker = false;
    }

    // Token cache health
    metrics.tokenCacheSize = tokenCache.size;
    checks.tokenCache = true;

    // Compute overall health score
    const passedChecks = Object.values(checks).filter(Boolean).length;
    const totalChecks = Object.keys(checks).length;
    const score = totalChecks > 0 ? passedChecks / totalChecks : 0;

    let status: "healthy" | "degraded" | "unhealthy";
    if (score >= 0.8) status = "healthy";
    else if (score >= 0.5) status = "degraded";
    else status = "unhealthy";

    return { status, score, checks, metrics };
  }
}

export function createClawContextEngine(config: ClawCtxConfig, logger: ClawCtxLogger, manager?: MemoryManager): ClawContextEngine {
  return new ClawContextEngine(config, logger, manager);
}

export type { StrategyStats } from './memory_strategy_selector.js';

