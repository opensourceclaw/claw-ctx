/** claw-ctx v6.0.0 — ContextCapability Implementation */

import { ClawContextEngine } from "../engine.js";
import type {
  IContextCapability, BootstrapParams, BootstrapResult,
  IngestParams, AssembleParams, AssembleResult,
  CompactParams, CompactResult, InjectParams, InjectResult,
} from "./types.js";

const noopLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
};

export class ContextCapability implements IContextCapability {
  readonly name = "context" as const;
  readonly version = "6.0.0";

  private engine: ClawContextEngine;
  private engineProvider?: () => ClawContextEngine | null;
  private disposed = false;

  constructor(
    config?: Record<string, unknown>,
    opts?: { engineProvider?: () => ClawContextEngine | null },
  ) {
    this.engine = new ClawContextEngine(
      (config ?? {}) as any,
      noopLogger as any,
    );
    this.engineProvider = opts?.engineProvider;
  }

  async bootstrap(params: BootstrapParams): Promise<BootstrapResult> {
    this.checkDisposed();
    return this.engine.bootstrap(params);
  }

  async ingest(params: IngestParams): Promise<{ ingested: boolean }> {
    this.checkDisposed();
    return this.engine.ingest(params as any);
  }

  async assemble(params: AssembleParams): Promise<AssembleResult> {
    this.checkDisposed();
    return this.engine.assemble({
      ...params,
      messages: params.messages ?? [],
    } as any) as Promise<AssembleResult>;
  }

  async compact(params: CompactParams): Promise<CompactResult> {
    this.checkDisposed();
    const startTime = Date.now();
    const engine = this.engineProvider?.() ?? this.engine;
    const result = await engine.compact({
      sessionId: params.sessionId,
      sessionFile: "",
      tokenBudget: params.targetBudget ?? params.targetTokens,
      force: params.force,
      compactionTarget: params.strategy === "aggressive" ? "aggressive"
        : params.strategy === "conservative" ? "conservative"
        : "balanced",
      triggerReason: params.force ? "force" : "explicit",
      ...(params.reason !== undefined ? { reason: params.reason } : {}),
      ...(params.note !== undefined ? { note: params.note } : {}),
    } as any);
    const resultDetails = result.result?.details as { removedCount?: number } | undefined;
    return {
      ok: result.ok,
      compacted: result.compacted,
      reason: result.reason,
      originalTokens: result.result?.tokensBefore,
      compressedTokens: result.result?.tokensAfter,
      ...(resultDetails?.removedCount !== undefined ? { removedMessages: resultDetails.removedCount } : {}),
      duration: Date.now() - startTime,
      ...(result.result?.summaryPreview !== undefined ? { summaryPreview: result.result.summaryPreview } : {}),
    };
  }

  async closeSession(sessionId: string): Promise<void> {
    this.checkDisposed();
    await this.engine.closeSession(sessionId);
  }

  // v6.4.0: Inject content into a target session via ingest path
  async inject(params: InjectParams): Promise<InjectResult> {
    this.checkDisposed();
    if (params.position === "replace") {
      await this.engine.ingest({
        sessionId: params.targetSessionId,
        message: { role: "user", content: params.content },
      } as any);
      return { injected: true, reason: "replace degraded to append (no replace semantics)" };
    }
    await this.engine.ingest({
      sessionId: params.targetSessionId,
      message: { role: "user", content: params.content },
    } as any);
    return { injected: true };
  }

  async healthCheck(): Promise<{ status: string; score: number }> {
    this.checkDisposed();
    const hc = this.engine.healthCheck();
    return { status: hc.status, score: hc.score };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    await this.engine.dispose();
    this.disposed = true;
  }

  private checkDisposed(): void {
    if (this.disposed) throw new Error("ContextCapability disposed");
  }
}
