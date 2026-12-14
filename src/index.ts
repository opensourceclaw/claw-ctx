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
 * claw-ctx v5.9.2 Plugin for OpenClaw
 * Standalone Context Engine with claw-mem integration,
 * C2 confidence gating, RL experience injection, governance signal pass-through,
 * and cross-domain signal injection.
 */
import { VERSION } from "./version.js";
import { createClawContextEngine } from "./engine.js";
import { resolveHostContextWindow } from "./host-window.js";
import { modelProfileRegistry } from "./model-profile.js";
import { ContextCapability } from "./capability/index.js";
import { Type } from "@sinclair/typebox";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

// v5.17.0 Context Budget API
export { ContextBudgetManager, ContextTaskType } from "./context/ContextBudgetManager.js";
export type { ContextBudget, BudgetStatus } from "./context/ContextBudgetManager.js";
export { ContextTaskDetector } from "./detection/TaskTypeDetector.js";
export { loadContextBudgetConfig, DEFAULT_CONTEXT_BUDGET_CONFIG } from "./config/ContextBudgetConfig.js";
export type { ContextBudgetConfig } from "./config/ContextBudgetConfig.js";

export { ConfidenceGate, type ConfidenceMode, type ConfidenceReport } from "./confidence_gate.js";
export { RLInjector, MockRLProvider, type RLExperience, type RLProvider } from "./rl_injector.js";
export { GovernanceInjector, MockGovernanceProvider, type GovernanceSignal, type GovernanceProvider, type GovernanceLayer } from "./governance_injector.js";
export { CrossDomainInjector, MockCrossDomainProvider, type InjectedSignal, type CrossDomainProvider } from "./cross_domain_injector.js";
export { CIInjector, MockCIProvider, type CISignal, type CIProvider } from "./ci_injector.js";
export { TokenBudgetManager, type BudgetAllocation, type BudgetConfig, type BudgetResult } from "./token_budget_manager.js";
export { TiktokenCounter, FallbackCounter, createTokenCounter, type TiktokenEncodingName, type TokenCounterResult, type BatchTokenResult, type TokenStats, type TokenBudget } from "./token-counter.js";
export { DriftDetector, TopicModel, DEFAULT_DRIFT_CONFIG, type Topic, type DriftAlert, type Action, type DriftConfig, type DriftReport } from "./drift-detector.js";
export { SmartBudgetAllocator, TaskTypeDetector, QualityBasedAdjuster, DEFAULT_BUDGET_CONFIG, TASK_BUDGET_PROFILES, type TaskType, type BudgetConfig as SmartBudgetAllocatorConfig, type BudgetAllocation as SmartBudgetAllocation, type AllocationHistory, type TaskBudgetProfile } from "./smart-budget-allocator.js";
export { SessionStateExtractor, type SessionState, type Entity, type Decision, type TopicTag } from "./session-state-extractor.js";
export { LongTermDependencyTracker, type EntityMention, type DependencyChain, type GraphNode, type GraphEdge, type Graph } from "./long-term-dependency-tracker.js";
export { SelfRefiner, type SelfRefinerConfig, type EvaluationResult, type SelfRefinementResult, DEFAULT_SELF_REFINER_CONFIG } from "./self_refiner.js";
export { PromptStrategyController, type ReasoningStrategy, type PromptStrategyConfig, DEFAULT_STRATEGY_CONFIG } from "./prompt_strategy_controller.js";
export { PositionOptimizer, type PositionOptimizerConfig, type KeyInfo, DEFAULT_POSITION_CONFIG } from "./position_optimizer.js";
export { StructuredContextHandler, type StructuredDataType, type StructuredDataConfig, type QueryResult, type Relation, DEFAULT_STRUCTURED_CONFIG } from "./structured_context_handler.js";
export { MultimodalContextHandler, type MultimodalContent, type MultimodalConfig, type ModalType, DEFAULT_MULTIMODAL_CONFIG } from "./multimodal_context_handler.js";
export { AutoCompactController, DEFAULT_AUTO_COMPACT_CONFIG, type AutoCompactConfig } from "./auto-compact.js";
export { AutoSessionController, DEFAULT_AUTO_SESSION_CONFIG, type AutoSessionConfig } from "./auto-session.js";
export {
  SemanticCompressor,
  type MessageImportance,
  type CompressionResult,
  // v6.11.0 P2: three-section summary schema
  type SummarySchema,
  type SummarySections,
  type SummaryOutput,
  type ConsistencyVerdict,
} from "./semantic-compressor.js";
// v5.10.0 Performance Optimization
export {
  TokenCountCache,
  BatchTokenCounter,
  getTokenCountCache,
  resetTokenCountCache,
  createBatchTokenCounter,
  type CacheEntry,
  type CacheStats,
  type BatchTokenResult as CachedBatchTokenResult,
} from "./token-count-cache.js";
export {
  ImportanceScorer,
  IncrementalCompressor,
  StreamingCompressor,
  getImportanceScorer,
  getIncrementalCompressor,
  resetScorerInstances,
  DEFAULT_SCORER_CONFIG,
  DEFAULT_INCREMENTAL_CONFIG,
  type ScorerConfig,
  type IncrementalConfig,
  type CompressionChunk,
} from "./importance-scorer.js";
export { SessionResumeManager, SummaryGenerator, HistoryLoader, DEFAULT_SESSION_RESUME_CONFIG, type SessionSummary, type SessionResumeConfig, type HistoryLoadResult } from "./session-resume/mod.js";
export { QualityEvaluator, type QualityEvaluationResult, type QualityDimensionResult, type QualityEvaluatorConfig, DEFAULT_QUALITY_EVALUATOR_CONFIG } from "./self-refinement/mod.js";
export type { ReasoningStrategy as ReasoningStrategyInterface } from "./self-refinement/reasoning-strategies/base.js";
export { ChainOfThoughtStrategy } from "./self-refinement/reasoning-strategies/chain-of-thought.js";
export { TreeOfThoughtsStrategy } from "./self-refinement/reasoning-strategies/tree-of-thoughts.js";
export { GraphOfThoughtsStrategy } from "./self-refinement/reasoning-strategies/graph-of-thoughts.js";
export { PromptStyleEngine, type PromptStyle, type StyleConfig, type StyleApplication, DEFAULT_STYLE_TEMPLATES, TASK_STYLE_MAP, resolveStyle } from "./prompt-style/index.js";
export { ContextPredictor, PredictionEngine, PreloadManager, type PredictedItem, type PredictionResult, type ContextHistory } from "./predictive/index.js";
export { VersionHistory, ChangePatternAnalyzer, type ContextItem, type ContextStrategy, type ContextSnapshot, type ModifiedItem, type ChangeReport } from "./evolution/index.js";

// v5.16.0 Model-aware context optimization
export {
  ModelProfileRegistry,
  BUILTIN_MODEL_PROFILES,
  modelProfileRegistry,
  validateWindowStartup,
  type ModelProfile,
  type OptimizationStrategy,
} from "./model-profile.js";

// v6.10.1 Usage ledger (merged input + cacheRead + cacheCreation caliber)
export {
  UsageLedger,
  usageLedger,
  createUsageWriteback,
  type UsageInput,
  type MergedUsage,
  type UsageRecord,
  type TriggerEvaluation,
  type UsageLedgerOptions,
  type UsageWriteback,
  type UsageWritebackOptions,
} from "./usage/usage-ledger.js";
export {
  ModelAwareOptimizer,
  modelAwareOptimizer,
  DEFAULT_STRATEGY_CONFIGS,
  type OptimizationHint,
  type StrategyConfig,
} from "./model-aware-optimizer.js";

// v5.16.1 Metrics collection
export {
  OptimizerMetricsCollector,
  optimizerMetricsCollector,
  type OptimizerMetrics,
  type StrategyUsageStat,
  type ModelCallStat,
  type PerformanceStat,
  // v6.11.0 P4: compaction quality
  CRITICAL_STATE_KEYWORDS,
  NEXT_ACTION_KEYWORDS,
  type CompactionQualityRecord,
  type CompactionQualityReport,
} from "./metrics/optimizer-metrics.js";

// v5.16.1 Observability (claw-obs integration)
export {
  OptimizerObserver,
  optimizerObserver,
  type IEventBus,
  type OptimizerEvents,
  type OptimizerEventName,
  type OptimizerEventData,
} from "./obs/optimizer-observer.js";

// v5.16.0 Proactive compaction controller
export {
  ProactiveCompactionController,
  proactiveCompactionController,
  DEFAULT_COMPACTION_TRIGGER_CONFIG,
  type CompactionTriggerConfig,
  type CompactionRecommendation,
} from "./proactive-compaction-controller.js";

// v6.13.0 P1/P3: stage-progress trigger + continuation guard (both default off)
export {
  StageProgressTrigger,
  DEFAULT_STAGE_TRIGGER_CONFIG,
  type StageTriggerConfig,
} from "./stage-progress-trigger.js";
export {
  ContinuationGuard,
  DEFAULT_CONTINUATION_GUARD_CONFIG,
  type ContinuationGuardConfig,
  type ContinuationSignal,
  type ContinuationSignalKind,
  type ContinuationDetector,
  type ContinuationContext,
} from "./continuation-guard.js";

// v5.16.0 CLI entry point (run via: claw-ctx <command>)
// CLI is available via bin entry in package.json

// v6.15.1: engineRef must survive duplicate plugin registrations. OpenClaw can
// instantiate the same plugin twice (metadata + runtime load paths), and a
// register()-closure ref leaves the hook instance holding its own null ref
// while another instance owns the engine ("split brain"). Use a process-global
// singleton keyed by Symbol.for so even separately-evaluated module copies
// converge on one engine reference.
type ClawCtxEngine = ReturnType<typeof createClawContextEngine>;
interface SharedEngineState {
  engine: ClawCtxEngine | null;
  ownerInstanceId: string | null;
}
const SHARED_ENGINE_STATE_KEY = Symbol.for("claw-ctx.shared-engine-state.v1");

function sharedEngineState(): SharedEngineState {
  const global = globalThis as Record<symbol, unknown>;
  if (global[SHARED_ENGINE_STATE_KEY] === undefined) {
    global[SHARED_ENGINE_STATE_KEY] = { engine: null, ownerInstanceId: null };
  }
  return global[SHARED_ENGINE_STATE_KEY] as SharedEngineState;
}

/**
 * OpenClaw 2026.11.5 validates every plugin tool result as MCP content blocks:
 * `result.content` MUST be an array. `definePluginEntry` does not wrap raw
 * values, so an execute() that returns a bare object is dropped by the
 * marshaller and the session sees `content: undefined`. Every execute() path
 * must return this envelope (same contract as claw-mem's `toToolResult()`).
 */
export function toToolResult(payload: unknown): {
  content: Array<{ type: "text"; text: string }>;
} {
  return {
    content: [{ type: "text", text: JSON.stringify(payload ?? {}) }],
  };
}

const plugin: ReturnType<typeof definePluginEntry> = definePluginEntry({
  id: "claw-ctx",
  name: "Claw Context Engine",
  description: "Context Engine with C2 gating, RL injection, governance signals, cross-domain injection, CI/CD signals, and self-refinement for OpenClaw agents",

  register(api: any) {
    const pluginConfig = (api as { pluginConfig?: Record<string, unknown> }).pluginConfig ?? {};
    // #33: resolve the model window from an explicit plugin value or the host
    // config. Unknown stays undefined — never substitute compactThreshold.
    const explicitWindow =
      typeof pluginConfig.modelContextWindow === "number" &&
      Number.isFinite(pluginConfig.modelContextWindow) &&
      pluginConfig.modelContextWindow > 0
        ? (pluginConfig.modelContextWindow as number)
        : undefined;
    const hostWindow = explicitWindow === undefined
      ? resolveHostContextWindow((api as { config?: unknown }).config)
      : undefined;
    const modelContextWindow = explicitWindow ?? hostWindow?.contextWindow;
    if (modelContextWindow !== undefined) {
      api.logger.info(
        `[claw-ctx] context window: ${modelContextWindow} tokens ` +
          `(source=${explicitWindow !== undefined ? "plugin-config" : hostWindow?.source}, model=${hostWindow?.modelRef ?? "plugin-config"})`,
      );
    } else {
      api.logger.debug?.("[claw-ctx] context window unknown: host config has no model window; window/threshold checks stay off");
    }
    const config: { workspaceDir?: string; topK: number; debug: boolean; modelContextWindow?: number; hostConfig?: unknown; stageTrigger?: Record<string, unknown>; continuationGuard?: Record<string, unknown>; memoryExcludeTags?: string[]; memoryMaxItemChars?: number; memoryExcludeSessionPrefixes?: string[]; recoveryMaxSessions?: number; recoveryMaxItemChars?: number; recoveryMaxTotalChars?: number } = {
      workspaceDir: typeof pluginConfig.workspaceDir === "string" ? pluginConfig.workspaceDir : undefined,
      topK: typeof pluginConfig.topK === "number" ? (pluginConfig.topK as number) : 10,
      debug: pluginConfig.debug === true,
      modelContextWindow,
      hostConfig: (api as { config?: unknown }).config,
      // v6.13.0 P1/P3: opt-in passthrough (absent ⇒ default off = v6.11.x equivalent)
      stageTrigger: pluginConfig.stageTrigger && typeof pluginConfig.stageTrigger === "object"
        ? pluginConfig.stageTrigger as Record<string, unknown> : undefined,
      continuationGuard: pluginConfig.continuationGuard && typeof pluginConfig.continuationGuard === "object"
        ? pluginConfig.continuationGuard as Record<string, unknown> : undefined,
      // v6.21.0: generic memory recall hygiene (absent ⇒ engine defaults)
      memoryExcludeTags: Array.isArray(pluginConfig.memoryExcludeTags)
        ? (pluginConfig.memoryExcludeTags as unknown[]).filter((t): t is string => typeof t === "string") : undefined,
      memoryMaxItemChars: typeof pluginConfig.memoryMaxItemChars === "number"
        ? (pluginConfig.memoryMaxItemChars as number) : undefined,
      // v6.22.0 DV-3: internal-session quarantine key (absent ⇒ engine defaults)
      memoryExcludeSessionPrefixes: Array.isArray(pluginConfig.memoryExcludeSessionPrefixes)
        ? (pluginConfig.memoryExcludeSessionPrefixes as unknown[]).filter((t): t is string => typeof t === "string") : undefined,
      // v6.23.0 R-9: recovery injection quotas (absent/invalid ⇒ checkpoint defaults).
      // Full-chain by construction — the DV-3 lesson (schema key without this
      // passthrough = silently ignored) is asserted by T-7 in recovery-bounds.
      recoveryMaxSessions: typeof pluginConfig.recoveryMaxSessions === "number"
        ? (pluginConfig.recoveryMaxSessions as number) : undefined,
      recoveryMaxItemChars: typeof pluginConfig.recoveryMaxItemChars === "number"
        ? (pluginConfig.recoveryMaxItemChars as number) : undefined,
      recoveryMaxTotalChars: typeof pluginConfig.recoveryMaxTotalChars === "number"
        ? (pluginConfig.recoveryMaxTotalChars as number) : undefined,
    };

    const instanceId = `ctx-${Math.random().toString(36).slice(2, 8)}`;
    const shared = sharedEngineState();
    try {
      (api as any).registerContextEngine("claw-ctx", (_ctx: any) => {
        const engine = createClawContextEngine(config as any, api.logger);
        shared.engine = engine;
        shared.ownerInstanceId = instanceId;
        api.logger.info(
          `[claw-ctx] engine instantiated (instance=${instanceId}, owner=${instanceId})`,
        );
        return engine;
      });
      api.logger.info(`[claw-ctx] v${VERSION} registered (instance=${instanceId})`);
    } catch (e) {
      api.logger.warn("[claw-ctx] registration failed:", e);
    }

    // v6.14.0: continuity handoff across host reset boundaries (daily/idle/
    // manual reset). OpenClaw drops the live window at a reset boundary; the
    // handoff summary is re-injected by cold-start assemble().
    if (typeof (api as any).on === "function") {
      (api as any).on("before_reset", async (event: any, ctx: any) => {
        try {
          const engine = shared.engine;
          if (!engine) {
            api.logger.info(
              `[claw-ctx] reset handoff skipped: no engine instance for this session ` +
                `(hook=${instanceId}, owner=${shared.ownerInstanceId ?? "none"})`,
            );
            return;
          }
          const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
          if (sessionId === "") return;
          const result = await engine.captureResetHandoff({
            sessionId,
            sessionKey: typeof ctx?.sessionKey === "string" ? ctx.sessionKey : undefined,
            reason: typeof event?.reason === "string" ? event.reason : undefined,
            messages: Array.isArray(event?.messages) ? event.messages : [],
          });
          if (result.stored) {
            api.logger.info(
              `[claw-ctx] reset handoff stored for session ${sessionId} ` +
                `(hook=${instanceId}, owner=${shared.ownerInstanceId ?? "none"})`,
            );
          } else {
            api.logger.info(
              `[claw-ctx] reset handoff skipped: ${result.reason ?? "unknown"} ` +
                `(hook=${instanceId}, owner=${shared.ownerInstanceId ?? "none"})`,
            );
          }
        } catch (e) {
          api.logger.warn("[claw-ctx] before_reset handoff failed (non-blocking):", e);
        }
      });
    }

    // v6.23.0 R-10: bounded unclosed-set via the host's metadata-only
    // session_end hook (openclaw docs/plugins/hooks.md:133, reference.md:211:
    // reason ∈ new|reset|idle|daily|compaction|deleted|shutdown|restart|unknown;
    // shutdown/restart come from the Gateway finalizer). closeSession is
    // store-level idempotent; the read-side TTL in getRecoveryContext stays as
    // the mandatory backstop because the shutdown drain budget is 2s shared
    // (reference.md:244) and can expire before every handler settles.
    if (typeof (api as any).on === "function") {
      (api as any).on("session_end", async (event: any, ctx: any) => {
        try {
          const reason = typeof event?.reason === "string" ? event.reason : "unknown";
          // Compaction rotates the live window; the engine re-snapshots right
          // after it (post-compact checkpoint), so closing here would race a
          // session that is very much alive. Everything else terminates.
          if (reason === "compaction") return;
          const sid = typeof event?.sessionId === "string" ? event.sessionId
            : typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
          if (!sid) return; // never guess a session identity
          const engine = shared.engine;
          if (!engine) {
            api.logger.info(
              `[claw-ctx] session_end skipped: no engine instance (reason=${reason}, hook=${instanceId})`,
            );
            return;
          }
          await engine.closeSession(sid);
          api.logger.info(
            `[claw-ctx] session_end closed recovery entry ${sid} (reason=${reason}, hook=${instanceId})`,
          );
        } catch (e) {
          // must never throw into the host's bounded drain — the TTL backstop
          // filters whatever this missed.
          api.logger.warn("[claw-ctx] session_end close failed (non-blocking, TTL backstop applies):", e);
        }
      });
    }

    // v6.5.1: register contract tools — names must match openclaw.plugin.json
    // contracts.tools exactly. Implements the real ContextCapability API.
    if (typeof (api as any).registerTool === "function") {
      const capability = new ContextCapability();

      (api as any).registerTool({
        name: "ctx_compact",
        description: "Manually trigger context compaction for a session",
        parameters: Type.Object({
          sessionId: Type.String({ description: "Target session ID" }),
          strategy: Type.Optional(Type.Union([Type.Literal("aggressive"), Type.Literal("balanced"), Type.Literal("conservative")], { description: "Compaction strategy" })),
          threshold: Type.Optional(Type.Number({ description: "Target token budget (context window size in tokens)" })),
          force: Type.Optional(Type.Boolean({ description: "Force compaction" })),
        }),
        async execute(_toolCallId: string, params: { sessionId: string; strategy?: "aggressive" | "balanced" | "conservative"; threshold?: number; force?: boolean }) {
          const result = await capability.compact({
            sessionId: params.sessionId,
            strategy: params.strategy ?? "balanced",
            targetBudget: params.threshold,
            force: params.force ?? false,
          });
          return toToolResult(result);
        },
      });

      (api as any).registerTool({
        name: "ctx_build",
        description: "Assemble context according to configuration",
        parameters: Type.Object({
          sessionId: Type.String({ description: "Target session ID" }),
          budget: Type.Optional(Type.Number({ description: "Token budget" })),
          model: Type.Optional(Type.String({ description: "Target model" })),
        }),
        async execute(_toolCallId: string, params: { sessionId: string; budget?: number; model?: string }) {
          const result = await capability.assemble({
            sessionId: params.sessionId,
            tokenBudget: params.budget,
            model: params.model,
          });
          return toToolResult({
            estimatedTokens: result.estimatedTokens,
            messageCount: result.messages.length,
            confidenceReport: result.confidenceReport,
            autoCompact: result.autoCompact,
            // #33: host-resolved model window (omitted when unknown).
            ...(shared.engine?.getModelContextWindow?.() !== undefined
              ? { contextWindow: shared.engine.getModelContextWindow() }
              : {}),
            // v6.8.0: Role-aware injection reports (new fields, non-breaking)
            ...(result.roleConflicts !== undefined ? { roleConflicts: result.roleConflicts } : {}),
            ...(result.roleBreakdown !== undefined ? { roleBreakdown: result.roleBreakdown } : {}),
          });
        },
      });

      (api as any).registerTool({
        name: "ctx_inject",
        description: "Inject content into a target session context",
        parameters: Type.Object({
          targetSessionId: Type.String({ description: "Target session ID" }),
          content: Type.String({ description: "Content to inject" }),
          position: Type.Optional(Type.Union([Type.Literal("prepend"), Type.Literal("append"), Type.Literal("replace")], { description: "Injection position" })),
        }),
        async execute(_toolCallId: string, params: { targetSessionId: string; content: string; position?: "prepend" | "append" | "replace" }) {
          const result = await capability.inject({
            targetSessionId: params.targetSessionId,
            content: params.content,
            position: params.position ?? "append",
          });
          return toToolResult(result);
        },
      });
    }
  },
});

// v5.16.5 Model Config Sync API
export interface ModelConfig {
  contextWindow: number;
  compressionThreshold: number;
  effectiveWindowRatio: number;
  proactiveThreshold: number;
}

export function getModelConfigs(): Record<string, ModelConfig> {
  const configs: Record<string, ModelConfig> = {};
  for (const id of modelProfileRegistry.getAllIds()) {
    const profile = modelProfileRegistry.get(id);
    if (!profile) continue;
    configs[profile.id] = {
      contextWindow: profile.context.maxTokens,
      compressionThreshold: profile.optimization.compressionThreshold,
      effectiveWindowRatio: profile.context.effectiveWindowRatio,
      proactiveThreshold: Math.floor(profile.context.maxTokens * 0.75),
    };
  }
  return configs;
}

// v6.0.0: Capability Layer
export { ContextCapability } from "./capability/index.js";
export type {
  IContextCapability,
  BootstrapParams, BootstrapResult,
  IngestParams,
  AssembleParams, AssembleResult,
  CompactParams, CompactResult,
  InjectParams, InjectResult,
} from "./capability/index.js";

// v6.5.0: MECW
export { MecwEstimator, DEFAULT_COMPLEXITY_FACTORS } from "./mecw/index.js";
export type { MecwEstimate } from "./mecw/index.js";

// v6.6.0: Context Efficiency Metrics (pure observability)
export { ContextEfficiencyMetrics, contextEfficiencyMetrics } from "./efficiency/index.js";
export type { EfficiencyMetric, WasteMetric, EfficiencyReport } from "./efficiency/index.js";

export default plugin;

// v6.20.0 S3: host-contract diagnostic surface — the delegate probe is exported as a
// diagnostic entry (acceptance + ops triage for "host has no delegate"),
// NOT as a business API. No host-storage-backend symbol is re-exported.
export { loadDelegate } from "./host-contract.js";
export type {
  ContextEngineSessionTarget, CompactionDelegateParams, CompactionDelegateResult,
} from "./host-contract.js";
