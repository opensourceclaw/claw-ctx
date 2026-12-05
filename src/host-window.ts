/**
 * Host context-window resolution (issue #33).
 *
 * claw-ctx cannot infer the model's real context window from `tokenBudget`
 * (the turn's remaining budget) or `compactThreshold` (a compaction trigger);
 * both substitutes produced false warnings and were removed in #32. The
 * authoritative value lives in the host model config.
 *
 * This module reads the window the host actually configured, without guessing:
 *   1. `agents.defaults.models[<modelRef>].contextWindow` / `.contextTokens`
 *   2. `models.providers[<provider>].models[].contextWindow` / `.contextTokens`
 *   3. a provider-level `contextWindow` / `contextTokens` for single-model setups
 *
 * A host that passes `modelContextWindow` through the context-engine turn
 * runtime context can inject it directly into `assemble()` as well — see the
 * interface proposal in the README/PR for #33. When neither source is present
 * the resolver returns `undefined`; callers must not guess.
 */

export interface HostContextWindow {
  /** Positive token count when the host exposed one. */
  contextWindow?: number;
  /** Where the value came from, for logs and receipts. */
  source?: "agents.defaults.models" | "provider-catalog" | "provider-window";
  /** The model reference the host resolved (e.g. `zai/glm-5.3-flash@...`). */
  modelRef?: string;
}

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function windowFromEntry(entry: unknown): number | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  const record = entry as Record<string, unknown>;
  if (positiveNumber(record.contextWindow)) return record.contextWindow;
  if (positiveNumber(record.contextTokens)) return record.contextTokens;
  return undefined;
}

/** `glm-5.3-flash@zai:setup-…` → `glm-5.3-flash` */
function stripModelSuffix(modelId: string): string {
  const at = modelId.indexOf("@");
  return at === -1 ? modelId : modelId.slice(0, at);
}

function sameModel(a: unknown, b: string): boolean {
  return typeof a === "string" && stripModelSuffix(a) === b;
}

/**
 * Resolve the model context window from an OpenClaw config object.
 * `modelRef` defaults to `agents.defaults.model.primary`.
 */
export function resolveHostContextWindow(config: unknown, modelRef?: string): HostContextWindow {
  const cfg = config as Record<string, any> | undefined;
  const primary =
    typeof modelRef === "string" && modelRef.trim().length > 0
      ? modelRef.trim()
      : typeof cfg?.agents?.defaults?.model?.primary === "string"
        ? cfg.agents.defaults.model.primary
        : undefined;
  if (!primary) return {};

  const slash = primary.indexOf("/");
  if (slash <= 0 || slash === primary.length - 1) return { modelRef: primary };
  const provider = primary.slice(0, slash);
  const rawModel = primary.slice(slash + 1);
  const modelId = stripModelSuffix(rawModel);

  // 1. Per-model override in agents.defaults.models (same shape as modelRef).
  const defaults = cfg?.agents?.defaults?.models;
  if (defaults && typeof defaults === "object") {
    for (const key of [primary, `${provider}/${modelId}`, modelId]) {
      const window = windowFromEntry((defaults as Record<string, unknown>)[key]);
      if (window !== undefined) {
        return { contextWindow: window, source: "agents.defaults.models", modelRef: primary };
      }
    }
  }

  // 2. Provider catalog entry for this model.
  const providerEntry = cfg?.models?.providers?.[provider];
  if (providerEntry && typeof providerEntry === "object") {
    const models = Array.isArray((providerEntry as Record<string, unknown>).models)
      ? ((providerEntry as Record<string, unknown>).models as unknown[])
      : [];
    const hit = models.find((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const id = (entry as Record<string, unknown>).id;
      return sameModel(id, modelId) || id === rawModel;
    });
    const window = windowFromEntry(hit);
    if (window !== undefined) {
      return { contextWindow: window, source: "provider-catalog", modelRef: primary };
    }

    // 3. Provider-level window (single-model provider configuration).
    const providerWindow = windowFromEntry(providerEntry);
    if (providerWindow !== undefined) {
      return { contextWindow: providerWindow, source: "provider-window", modelRef: primary };
    }
  }

  return { modelRef: primary };
}
