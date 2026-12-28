/**
 * claw-ctx — OpenClaw plugin entry (definePluginEntry).
 *
 * The plugin definition lives here; the package entry (`src/index.ts`) re-exports
 * it as the default export so `import plugin from "@opensourceclaw/claw-ctx"`
 * keeps working.
 */
import { VERSION } from "../src/version.js";
import { createClawContextEngine } from "../src/engine.js";
import { resolveHostContextWindow } from "../src/host-window.js";
import { ContextCapability } from "../src/capability/index.js";
import { Type } from "@sinclair/typebox";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import type {
  OpenClawPluginToolContext,
  OpenClawPluginToolFactory,
} from "openclaw/plugin-sdk/plugin-entry";
import { NOTE_MAX_CHARS, type CompactReason } from "../src/compaction-brief.js";

type CompactToolAudience = NonNullable<OpenClawPluginToolContext["memoryAudience"]>;

interface CompactSessionHostCtx {
  sessionId?: string;
  memoryAudience?: CompactToolAudience;
}

export type ResolveCompactSessionResult =
  | { ok: true; sessionId: string; source: "host" }
  | { ok: true; sessionId: string; source: "param" }
  | { ok: false; code: "host_conflict" | "param_conflict" | "missing"; reason: string };

const COMPACT_REASONS: readonly CompactReason[] = [
  "subtask_complete",
  "strategy_switch",
  "error_recovery",
  "context_pressure",
  "manual",
];

function normalizeSessionId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * v6.25.0 (WI-1 / Vision V-1): pure fail-closed session resolver for
 * ctx_compact. Host-supplied values win; two disagreeing host values are
 * refused (no silent precedence); a conflicting param is refused; a param is
 * accepted only when the host supplies no session id (trusted back-compat).
 */
export function resolveCompactSession(
  ctx: CompactSessionHostCtx | null | undefined,
  params: { sessionId?: unknown } | null | undefined,
): ResolveCompactSessionResult {
  const audience = ctx?.memoryAudience;
  const hostA = audience?.kind === "conversation"
    ? normalizeSessionId(audience.sessionId)
    : undefined;
  const hostB = normalizeSessionId(ctx?.sessionId);
  if (hostA && hostB && hostA !== hostB) {
    return {
      ok: false,
      code: "host_conflict",
      reason: "host session ids disagree (memoryAudience.sessionId vs ctx.sessionId)",
    };
  }
  const host = hostA ?? hostB;
  const param = normalizeSessionId(params?.sessionId);
  if (host && param && param !== host) {
    return {
      ok: false,
      code: "param_conflict",
      reason: "sessionId conflicts with the calling session",
    };
  }
  if (host) return { ok: true, sessionId: host, source: "host" };
  if (param) return { ok: true, sessionId: param, source: "param" };
  return {
    ok: false,
    code: "missing",
    reason: "no session id: call from a conversation session or pass sessionId",
  };
}

function isCompactReason(value: unknown): value is CompactReason {
  return typeof value === "string" && (COMPACT_REASONS as readonly string[]).includes(value);
}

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
    const contextToolConfig = pluginConfig.contextTool && typeof pluginConfig.contextTool === "object"
      ? pluginConfig.contextTool as Record<string, unknown>
      : undefined;
    const contextToolEnabled = contextToolConfig?.enabled === true;
    const config: { workspaceDir?: string; topK: number; debug: boolean; modelContextWindow?: number; hostConfig?: unknown; stageTrigger?: Record<string, unknown>; continuationGuard?: Record<string, unknown>; memoryExcludeTags?: string[]; memoryMaxItemChars?: number; memoryExcludeSessionPrefixes?: string[]; recoveryMaxSessions?: number; recoveryMaxItemChars?: number; recoveryMaxTotalChars?: number; contextTool?: Record<string, unknown>; compactionBrief?: Record<string, unknown> } = {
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
      // v6.25.0 CAT scaffolding gates (absent ⇒ default off)
      contextTool: contextToolConfig,
      compactionBrief: pluginConfig.compactionBrief && typeof pluginConfig.compactionBrief === "object"
        ? pluginConfig.compactionBrief as Record<string, unknown> : undefined,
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
      const capability = contextToolEnabled
        ? new ContextCapability(config as Record<string, unknown>, { engineProvider: () => shared.engine })
        : new ContextCapability();

      if (contextToolEnabled) {
        // v6.25.0 (WI-1): factory-shaped tool — the host supplies the calling
        // session context; the model needs no sessionId in a conversation.
        const ctxCompactFactory: OpenClawPluginToolFactory = (ctx) => ({
          name: "ctx_compact",
          description:
            "Compact this conversation's context at a milestone — after finishing a sub-task, " +
            "before switching approach, after repeated failures, or when the context has grown large. " +
            "Compacts the calling session by default; no sessionId is needed in a conversation session.",
          parameters: Type.Object({
            sessionId: Type.Optional(Type.String({ description: "Target session ID (optional; defaults to the calling session)" })),
            strategy: Type.Optional(Type.Union([Type.Literal("aggressive"), Type.Literal("balanced"), Type.Literal("conservative")], { description: "Compaction strategy" })),
            threshold: Type.Optional(Type.Number({ description: "Target token budget (context window size in tokens)" })),
            force: Type.Optional(Type.Boolean({ description: "Force compaction" })),
            reason: Type.Optional(Type.Union([
              Type.Literal("subtask_complete"),
              Type.Literal("strategy_switch"),
              Type.Literal("error_recovery"),
              Type.Literal("context_pressure"),
              Type.Literal("manual"),
            ], { description: "Why compaction is requested (default: manual)" })),
            note: Type.Optional(Type.String({ maxLength: NOTE_MAX_CHARS, description: "Optional note (≤200 chars) recorded in the compaction brief when compactionBrief.enabled is true" })),
          }),
          async execute(_toolCallId: string, params: { sessionId?: string; strategy?: "aggressive" | "balanced" | "conservative"; threshold?: number; force?: boolean; reason?: CompactReason; note?: string }) {
            const resolved = resolveCompactSession(ctx, params);
            if (!resolved.ok) {
              api.logger.warn(`[claw-ctx] ctx_compact refused (${resolved.code}): ${resolved.reason}`);
              return toToolResult({ ok: false, compacted: false, error: resolved.reason, errorCode: resolved.code });
            }
            const callerReason: CompactReason = isCompactReason(params.reason) ? params.reason : "manual";
            const note = typeof params.note === "string"
              ? params.note.trim().slice(0, NOTE_MAX_CHARS) || undefined
              : undefined;
            const result = await capability.compact({
              sessionId: resolved.sessionId,
              strategy: params.strategy ?? "balanced",
              targetBudget: params.threshold,
              force: params.force ?? false,
              reason: callerReason,
              ...(note !== undefined ? { note } : {}),
            });
            return toToolResult({
              // v6.25.0 receipt (FR-2)
              compacted: result.compacted ?? false,
              tokensBefore: result.originalTokens ?? 0,
              tokensAfter: result.compressedTokens ?? result.originalTokens ?? 0,
              reason: callerReason,
              summaryPreview: result.summaryPreview ?? "",
              // backwards-compatible fields retained
              ok: result.ok,
              originalTokens: result.originalTokens,
              compressedTokens: result.compressedTokens,
              removedMessages: result.removedMessages,
              duration: result.duration,
              ...(result.reason !== undefined ? { skipReason: result.reason } : {}),
            });
          },
        }) as any;
        (api as any).registerTool(ctxCompactFactory);
      } else {
        // Gate off: registration/schema/execute stay byte-identical to 6.24.1.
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
      }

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

export default plugin;
