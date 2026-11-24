/**
 * claw-ctx — request-level pressure estimation (M1)
 *
 * HOST ALIGNMENT CHECKLIST ITEM
 * -----------------------------
 * aligned with openclaw@2026.11.5 dist/context-token-pressure-A0x7snrR.mjs
 * (constants mirrored below; `estimateStringChars` mirrors dist/cjk-chars-CgnWl5qA.mjs).
 * When the host version is bumped, re-diff those two dist files and update this
 * header plus the constants. Divergence here is what makes claw-ctx's budget
 * disagree with the host's admission/precheck estimates.
 *
 * WHY A SECOND ESTIMATOR
 * ----------------------
 * `estimateTokens()` in engine.ts counts message *text* with tiktoken (cl100k).
 * It is more precise per string, but its unit of measurement is "message text",
 * not "the request". cl100k also disagrees with the host on CJK (the host weights
 * CJK code points before dividing by 4). Both remain in use, deliberately:
 *
 *   - engine.estimateTokens (tiktoken)  → relative comparisons inside compact()
 *                                        (keep/fold decisions, trim ratios).
 *   - request-budget (host-aligned)     → absolute request-level budget checks
 *                                        (assemble / afterTurn / compact target).
 *
 * Never use this module to decide "which message is bigger than which" — use the
 * tiktoken estimator there. Never use the tiktoken estimator to decide "does the
 * request fit" — use this module there.
 */

// ── Host constants (mirrored) ───────────────────────────────────────────
/** Buffer for token-estimation inaccuracy, shared by admission and compaction. */
export const SAFETY_MARGIN = 1.2;
export const ESTIMATED_CHARS_PER_TOKEN = 4;
export const TOOL_RESULT_CHARS_PER_TOKEN = 2;
export const JSON_PAYLOAD_CHARS_PER_TOKEN = 3;
export const MESSAGE_BOUNDARY_OVERHEAD_TOKENS = 12;
export const CONTENT_BLOCK_OVERHEAD_TOKENS = 6;
/** dist/compaction-cut-point-CLh-p9Ax.mjs: `IMAGE_BLOCK_TOKENS = 2e3` */
export const IMAGE_BLOCK_TOKENS = 2000;

/**
 * Host default when nothing better is known:
 * dist/agent-compaction-constants--sURQdcI.mjs → `MAX_COMPACTION_RESERVE_RATIO = 0.25`.
 */
export const MAX_COMPACTION_RESERVE_RATIO = 0.25;

// ── CJK-aware character counting (mirror of dist/cjk-chars-CgnWl5qA.mjs) ─

/**
 * Weighted CJK ranges, in the host's 5 weight tiers. Index in this array = tier
 * (0-based); host category = tier + 1.
 */
const WEIGHTED_CJK_RANGES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [
    [183, 183],
    [12288, 12703],
    [19968, 40869],
    [44032, 55215],
    [65281, 65376],
  ],
  [
    [4352, 4607],
    [11904, 12287],
    [12704, 19967],
    [40870, 40959],
    [40960, 42239],
    [42752, 42759],
    [43360, 43391],
    [55216, 55295],
    [63744, 64255],
  ],
  [
    [711, 711],
    [713, 715],
    [729, 729],
    [746, 747],
    [773, 773],
    [803, 803],
    [65040, 65103],
    [65377, 65500],
    [65504, 65510],
  ],
  [[119648, 119665]],
  [
    [94176, 94207],
    [110576, 110591],
    [110592, 110959],
    [127488, 127743],
    [131072, 195103],
    [196608, 210047],
  ],
];

const WEIGHTED_CJK_RE = new RegExp(
  `[${WEIGHTED_CJK_RANGES.flatMap((tier) =>
    tier.map(([lo, hi]) => `\\u{${lo.toString(16)}}-\\u{${hi.toString(16)}}`),
  ).join("")}]`,
  "u",
);

/** code point → 1-based category (0 = not a weighted CJK char). */
const CJK_CATEGORY: Uint8Array = (() => {
  const max = Math.max(...WEIGHTED_CJK_RANGES.flatMap((tier) => tier.map(([, hi]) => hi)));
  const table = new Uint8Array(max + 1);
  WEIGHTED_CJK_RANGES.forEach((tier, index) => {
    for (const [lo, hi] of tier) table.fill(index + 1, lo, hi + 1);
  });
  return table;
})();

/**
 * Host `estimateStringChars`: raw length for pure-ASCII strings, weighted length
 * otherwise (CJK-ish code points weigh more, so `chars / 4` yields more tokens).
 */
export function estimateStringChars(text: string): number {
  if (text.search(WEIGHTED_CJK_RE) < 0) return text.length;

  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  let c4 = 0;
  let c5 = 0;
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code < 128) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + (code - 0xd800) * 1024 + low - 0xdc00;
        i += 1;
      }
    }
    switch (CJK_CATEGORY[code] ?? 0) {
      case 1:
        c1 += 1;
        break;
      case 2:
        c2 += 1;
        break;
      case 3:
        c3 += 1;
        break;
      case 4:
        c4 += 1;
        break;
      case 5:
        c5 += 1;
        break;
      default:
        break;
    }
  }
  // host: length*1 + c1*(4-1) + c2*(12-1) + c3*(8-1) + c4*(12-2) + c5*(16-2)
  return text.length + c1 * 3 + c2 * 11 + c3 * 7 + c4 * 10 + c5 * 14;
}

// ── Host-equivalent pressure primitives ─────────────────────────────────

/** Record guard; values are read through narrow type checks below. */
export type PressureMode = "general" | "tool-result";

type AnyRecord = { [key: string]: unknown };

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Host `estimateStringTokenPressure`. */
export function estimateStringTokenPressure(
  text: string,
  charsPerToken = ESTIMATED_CHARS_PER_TOKEN,
  mode: PressureMode = "general",
): number {
  const general = Math.ceil(estimateStringChars(text) / charsPerToken);
  return mode === "tool-result"
    ? Math.max(Math.ceil(text.length / TOOL_RESULT_CHARS_PER_TOKEN), general)
    : general;
}

/** Host `estimateJsonPayloadTokenPressure`. */
export function estimateJsonPayloadTokenPressure(
  value: unknown,
  charsPerToken = JSON_PAYLOAD_CHARS_PER_TOKEN,
  mode: PressureMode = "general",
): number {
  try {
    const json = JSON.stringify(value);
    return typeof json === "string"
      ? estimateStringTokenPressure(json, charsPerToken, mode)
      : 1;
  } catch {
    return 256;
  }
}

/** Host `estimateIdentifierTokenPressure`. */
export function estimateIdentifierTokenPressure(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return estimateStringTokenPressure(String(value), JSON_PAYLOAD_CHARS_PER_TOKEN);
  }
  return estimateJsonPayloadTokenPressure(value);
}

function estimateContentBlockTokenPressure(block: unknown, mode: PressureMode = "general"): number {
  if (typeof block === "string") {
    return estimateStringTokenPressure(block, ESTIMATED_CHARS_PER_TOKEN, mode);
  }
  if (!isRecord(block)) {
    return estimateJsonPayloadTokenPressure(block, ESTIMATED_CHARS_PER_TOKEN, mode);
  }
  const type = block.type;
  const text = type === "text" ? block.text : type === "thinking" ? block.thinking : undefined;
  if (typeof text === "string") {
    return CONTENT_BLOCK_OVERHEAD_TOKENS + estimateStringTokenPressure(text, ESTIMATED_CHARS_PER_TOKEN, mode);
  }
  if (type === "image") return IMAGE_BLOCK_TOKENS;
  return CONTENT_BLOCK_OVERHEAD_TOKENS + estimateJsonPayloadTokenPressure(block, ESTIMATED_CHARS_PER_TOKEN, mode);
}

function estimateAssistantToolCallTokenPressure(call: AnyRecord): number {
  const args = (call.arguments ?? call.input ?? call.args ?? {}) as unknown;
  return (
    CONTENT_BLOCK_OVERHEAD_TOKENS +
    estimateIdentifierTokenPressure(call.name) +
    estimateJsonPayloadTokenPressure(args, JSON_PAYLOAD_CHARS_PER_TOKEN)
  );
}

function estimateContentTokenPressure(content: unknown, mode: PressureMode = "general"): number {
  if (typeof content === "string") {
    return estimateStringTokenPressure(content, ESTIMATED_CHARS_PER_TOKEN, mode);
  }
  if (Array.isArray(content)) {
    return content.reduce<number>((sum, block) => sum + estimateContentBlockTokenPressure(block, mode), 0);
  }
  if (content !== undefined) {
    return estimateJsonPayloadTokenPressure(
      content,
      mode === "tool-result" ? ESTIMATED_CHARS_PER_TOKEN : JSON_PAYLOAD_CHARS_PER_TOKEN,
      mode,
    );
  }
  return 0;
}

// Host messages-MSizso-z.mjs — exact prefixes, not the legacy "[Compacted History]"
// shorthand: the summary envelope is part of the model-facing prompt.
const COMPACTION_SUMMARY_PREFIX =
  "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
const COMPACTION_SUMMARY_SUFFIX = "\n</summary>";
const BRANCH_SUMMARY_PREFIX =
  "The following is a summary of a branch that this conversation came back from:\n\n<summary>\n";
const BRANCH_SUMMARY_SUFFIX = "</summary>";

/** Host `bashExecutionToText`: every field shown to the model is counted. */
function bashExecutionToText(record: Record<string, any>): string {
  let text = `Ran \`${record.command}\`\n`;
  if (record.output) text += "```\n" + record.output + "\n```";
  else text += "(no output)";
  if (record.cancelled) text += "\n\n(command cancelled)";
  else if (record.exitCode !== null && record.exitCode !== undefined && record.exitCode !== 0) {
    text += `\n\nCommand exited with code ${record.exitCode}`;
  }
  if (record.truncated && record.fullOutputPath) {
    text += `\n\n[Output truncated. Full output: ${record.fullOutputPath}]`;
  }
  return text;
}

/**
 * Host-aligned per-message pressure. Handles the shapes the host models:
 * toolResult / tool, bashExecution, compaction & branch summaries, assistant
 * tool calls, and generic user/system content. Unknown shapes fall back to a
 * JSON payload estimate (never zero, so unknown messages cannot hide).
 */
export function estimateMessagePressure(msg: unknown): number {
  if (msg === null || msg === undefined) return 0;
  const record: AnyRecord = isRecord(msg) ? msg : {};
  if (record.excludeFromContext === true) return 0;

  let total = MESSAGE_BOUNDARY_OVERHEAD_TOKENS;

  if (record.role === "toolResult" || record.role === "tool" || record.type === "toolResult") {
    const content = record.content;
    const toolName = record.role === "toolResult" ? record.toolName : record.toolName;
    total += estimateContentTokenPressure(content, "tool-result");
    total += estimateIdentifierTokenPressure(toolName ?? record.tool_name);
    return total;
  }

  if (record.role === "bashExecution") {
    return total + estimateStringTokenPressure(bashExecutionToText(record));
  }

  if (record.role === "branchSummary" || record.role === "compactionSummary") {
    const summary = typeof record.summary === "string" ? record.summary : "";
    const [prefix, suffix] =
      record.role === "branchSummary"
        ? [BRANCH_SUMMARY_PREFIX, BRANCH_SUMMARY_SUFFIX]
        : [COMPACTION_SUMMARY_PREFIX, COMPACTION_SUMMARY_SUFFIX];
    return total + estimateStringTokenPressure(prefix + summary + suffix);
  }

  if (record.role === "assistant") {
    if (Array.isArray(record.content)) {
      for (const block of record.content) {
        if (isRecord(block) && (block.type === "toolCall" || block.type === "tool_use")) {
          total += estimateAssistantToolCallTokenPressure(block);
          continue;
        }
        total += estimateContentBlockTokenPressure(block);
      }
    } else {
      total += estimateContentTokenPressure(record.content);
    }
    const calls = record.toolCalls ?? record.tool_calls;
    if (Array.isArray(calls)) {
      for (const call of calls) {
        total += isRecord(call)
          ? estimateAssistantToolCallTokenPressure(call)
          : estimateJsonPayloadTokenPressure(call);
      }
    }
    return total;
  }

  total += estimateContentTokenPressure(record.content);
  return total;
}

/** Host `estimateToolSchemaTokens`: only name / description / parameters reach the provider. */
export function estimateToolSchemaTokens(
  tools: Array<{ name?: string; description?: string; parameters?: unknown }> | undefined,
): number {
  if (!tools || tools.length === 0) return 0;
  return estimateJsonPayloadTokenPressure(
    tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
  );
}

/**
 * Names-only tool overhead (host `estimateIdentifierTokenPressure` per name plus a
 * JSON envelope). Used when the host hands us `availableTools: Set<string>` and
 * no schemas — flagged as `overheadSource: "names-only"` so callers can see that
 * the estimate is a floor, not the real figure.
 */
export function estimateToolNameTokens(names: Iterable<string>): number {
  const list = Array.from(names);
  if (list.length === 0) return 0;
  return (
    estimateJsonPayloadTokenPressure(list.map((name) => ({ name }))) +
    list.reduce<number>((sum) => sum + MESSAGE_BOUNDARY_OVERHEAD_TOKENS, 0)
  );
}

// ── Request-level pressure ──────────────────────────────────────────────

export interface RequestPressureInput {
  messages: unknown[];
  systemPrompt?: string;
  toolSchemas?: Array<{ name: string; description?: string; parameters?: unknown }>;
  /** Names only (host assemble() gives `availableTools: Set<string>`). */
  toolNames?: Iterable<string>;
  runtimeContext?: unknown;
  /** The current user prompt when the host passes it separately (host `prompt`). */
  prompt?: string;
  /** Images attached to the request outside the message list. */
  imageCount?: number;
}

export type OverheadSource = "schemas" | "names-only" | "none";

export interface RequestPressure {
  /** Text + per-message structural overhead of the transcript. */
  messageTokens: number;
  /** system prompt + tool catalog + runtime context + prompt. */
  overheadTokens: number;
  /** ceil((message + overhead) × SAFETY_MARGIN) — before calibration. */
  estimatedPromptTokens: number;
  /** M4 correction factor applied (defaults to 1). */
  calibration: number;
  /** Where the tool-catalog figure came from. */
  overheadSource: OverheadSource;
  /** Which overhead components were available (absent ones count as 0 — never guessed). */
  overheadParts: {
    systemPrompt: number;
    toolCatalog: number;
    runtimeContext: number;
    prompt: number;
    images: number;
  };
}

/** Host `estimateRenderedPromptTokens`: system prompt + rendered prompt. */
export function estimateRenderedPromptTokens(input: {
  systemPrompt?: string;
  prompt?: string;
}): number {
  const sys = input.systemPrompt?.trim()
    ? MESSAGE_BOUNDARY_OVERHEAD_TOKENS + estimateStringTokenPressure(input.systemPrompt)
    : 0;
  return sys + MESSAGE_BOUNDARY_OVERHEAD_TOKENS + estimateStringTokenPressure(input.prompt ?? "");
}

/**
 * Estimate the whole request. `calibration` is the M4 correction factor
 * (see calibration.ts); pass it so every consumer uses one number.
 */
export function estimateRequestPressure(
  input: RequestPressureInput,
  calibration = 1,
): RequestPressure {
  let messageTokens = 0;
  for (const msg of input.messages ?? []) messageTokens += estimateMessagePressure(msg);

  const hasSchemas = Array.isArray(input.toolSchemas) && input.toolSchemas.length > 0;
  const hasNames = input.toolNames !== undefined && input.toolNames !== null;
  const toolCatalog = hasSchemas
    ? estimateToolSchemaTokens(input.toolSchemas)
    : hasNames
      ? estimateToolNameTokens(input.toolNames as Iterable<string>)
      : 0;
  const overheadSource: OverheadSource = hasSchemas ? "schemas" : hasNames ? "names-only" : "none";

  const systemPromptTokens = input.systemPrompt?.trim()
    ? MESSAGE_BOUNDARY_OVERHEAD_TOKENS + estimateStringTokenPressure(input.systemPrompt)
    : 0;
  const runtimeContextTokens =
    input.runtimeContext === undefined || input.runtimeContext === null
      ? 0
      : MESSAGE_BOUNDARY_OVERHEAD_TOKENS + estimateJsonPayloadTokenPressure(input.runtimeContext);
  const promptTokens = input.prompt?.trim() ? estimateStringTokenPressure(input.prompt) : 0;
  const imageTokens = Math.max(0, input.imageCount ?? 0) * IMAGE_BLOCK_TOKENS;

  const overheadTokens = systemPromptTokens + toolCatalog + runtimeContextTokens + promptTokens + imageTokens;
  const factor = Number.isFinite(calibration) && calibration > 0 ? calibration : 1;
  const estimatedPromptTokens = Math.ceil((messageTokens + overheadTokens) * SAFETY_MARGIN * factor);

  return {
    messageTokens,
    overheadTokens,
    estimatedPromptTokens,
    calibration: factor,
    overheadSource,
    overheadParts: {
      systemPrompt: systemPromptTokens,
      toolCatalog,
      runtimeContext: runtimeContextTokens,
      prompt: promptTokens,
      images: imageTokens,
    },
  };
}

// ── Reserve resolution (M1 §3.2) ────────────────────────────────────────

/** Minimal shape of the host-supplied `runtimeSettings.limits`. */
export interface RuntimeLimitsLike {
  promptTokenBudget?: number | null;
  maxOutputTokens?: number | null;
}

export interface ReserveOptions {
  /** config.reserveRatio — ratio of the window that messages may use (default 0.7). */
  reserveRatio?: number;
  /** Already-known overhead (system prompt + tools); never negative. */
  overheadTokens?: number;
}

/**
 * Tokens to keep out of reach of the transcript, in priority order:
 *   1. host runtimeSettings.limits (promptTokenBudget vs. window; maxOutputTokens)
 *   2. config.reserveRatio (window × (1 − ratio))
 *   3. host default MAX_COMPACTION_RESERVE_RATIO (window × 0.25)
 * Always at least `overheadTokens`, so reserve + overhead can never both be eaten
 * by the same tokens.
 */
export function resolveReserveTokens(
  window: number,
  runtimeSettings?: { limits?: RuntimeLimitsLike } | null,
  opts: ReserveOptions = {},
): number {
  const safeWindow = Math.max(0, Math.floor(window));
  const overhead = Math.max(0, Math.floor(opts.overheadTokens ?? 0));
  const limits = runtimeSettings?.limits;

  let reserve: number | undefined;
  if (limits) {
    const windowBudget = limits.promptTokenBudget;
    const output = limits.maxOutputTokens;
    if (typeof windowBudget === "number" && windowBudget > 0 && windowBudget <= safeWindow) {
      reserve = safeWindow - windowBudget;
    }
    if (typeof output === "number" && output > 0) {
      reserve = Math.max(reserve ?? 0, output);
    }
  }

  if (reserve === undefined && typeof opts.reserveRatio === "number" && opts.reserveRatio > 0 && opts.reserveRatio < 1) {
    reserve = Math.floor(safeWindow * (1 - opts.reserveRatio));
  }

  if (reserve === undefined) {
    reserve = Math.floor(safeWindow * MAX_COMPACTION_RESERVE_RATIO);
  }

  return Math.max(0, Math.min(safeWindow, Math.max(Math.floor(reserve), overhead)));
}

/**
 * Single source of truth for "how many tokens may the compacted transcript use".
 * Returns ≤ 0 when the window cannot host even the fixed overhead.
 */
export function computeTargetTokens(opts: {
  contextWindow: number;
  reserveTokens: number;
  overheadTokens: number;
  targetRatio: number;
}): number {
  const usable = opts.contextWindow - opts.reserveTokens - opts.overheadTokens;
  if (!Number.isFinite(usable) || usable <= 0) return Math.floor(usable) || 0;
  return Math.floor(usable * opts.targetRatio);
}
