/**
 * claw-ctx v6.25.0 — Structured compaction brief (WI-2)
 *
 * One deterministic, rule-based renderer used by both summary producers
 * (engine `_buildSummary` legacy path and `semantic-compressor.ts`).
 *
 * Purity contract (Vision V-2): this module reads only `BriefInput`. No fs,
 * no `process.cwd()`, no `child_process`, no clock, no network.
 */

import { FallbackCounter } from "./token-counter.js";

export type CompactReason =
  | "subtask_complete"
  | "strategy_switch"
  | "error_recovery"
  | "context_pressure"
  | "manual";

export interface BriefInput {
  /** Number of messages summarized (header only). */
  removedCount: number;
  /** v6.25.0 WI-3 pinned first substantive user message; omit when absent. */
  pinnedIntent?: string;
  /** Completed sub-tasks / concrete outcomes, in order. */
  done?: string[];
  /** Decisions (digest confirmed facts + decisions, else session-state decisions). */
  decisions?: string[];
  /** Rejected approaches + persistent constraints. */
  rejectedConstraints?: string[];
  /** Open / pending items. */
  open?: string[];
  /** Caller-collected environment facts (Vision V-2); omit when unknown. */
  environment?: string[];
  /** WI-1 agent note (≤ 200 chars). */
  note?: string;
  /** Token ceiling override; default BRIEF_MAX_TOKENS. */
  maxTokens?: number;
}

export const BRIEF_VERSION = 1;
/**
 * Initial token target — calibrate after backfill (待校准).
 * v6.25.1 (CR-3): this is a soft target. Optional sections are dropped
 * deterministically to meet it; the minimal render (header + mandatory
 * `Task intent` + closing line) intentionally keeps `Task intent` even when
 * that alone exceeds a very small `maxTokens` — `Task intent` is never dropped.
 */
export const BRIEF_MAX_TOKENS = 1200;
/** Per list item cap (after whitespace normalization). */
export const BRIEF_ITEM_MAX_CHARS = 200;
/** Capture-time cap on pinnedIntent (single-line, whitespace-collapsed). */
export const BRIEF_INTENT_MAX_CHARS = 800;
/** WI-1 agent note cap. */
export const NOTE_MAX_CHARS = 200;
/** Receipt summaryPreview cap (engine compact return). */
export const SUMMARY_PREVIEW_MAX_CHARS = 240;

export const BRIEF_SECTION_MAX_ITEMS = {
  done: 5,
  decisions: 8,
  rejectedConstraints: 8,
  open: 5,
  environment: 4,
} as const;

type ListKey = keyof typeof BRIEF_SECTION_MAX_ITEMS;

const LIST_ORDER: ListKey[] = [
  "done",
  "decisions",
  "rejectedConstraints",
  "open",
  "environment",
];

const SECTION_HEADINGS: Record<ListKey, string> = {
  done: "Done",
  decisions: "Decisions",
  rejectedConstraints: "Rejected / constraints",
  open: "Open",
  environment: "Environment",
};

/** Deterministic drop order under token pressure (first dropped first). */
const DROP_ORDER: Array<ListKey | "note"> = [
  "environment",
  "done",
  "open",
  "decisions",
  "rejectedConstraints",
  "note",
];

const CLOSING_LINE =
  "Continue with the current task using the remaining recent context below.";

/** Pure, deterministic token estimate (same caliber as the brief cap). */
export function briefTokenEstimate(text: string): number {
  return FallbackCounter.estimate(text);
}

function normalizeItem(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().replace(/\s+/g, " ");
  if (!s) return undefined;
  if (s.length <= BRIEF_ITEM_MAX_CHARS) return s;
  return `${s.slice(0, BRIEF_ITEM_MAX_CHARS - 1)}…`;
}

function normalizeList(items: unknown, cap: number): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const item = normalizeItem(raw);
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= cap) break;
  }
  return out;
}

function normalizeNote(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().replace(/\s+/g, " ");
  if (!s) return undefined;
  if (s.length <= NOTE_MAX_CHARS) return s;
  return `${s.slice(0, NOTE_MAX_CHARS - 1)}…`;
}

function normalizeIntent(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  return s ? s : undefined;
}

interface BriefState {
  removedCount: number;
  pinnedIntent?: string;
  lists: Record<ListKey, string[]>;
  note?: string;
}

function renderState(state: BriefState): string {
  const lines: string[] = [
    `[Compaction Brief v${BRIEF_VERSION} — ${state.removedCount} earlier messages summarized]`,
  ];
  if (state.pinnedIntent) lines.push(`Task intent: ${state.pinnedIntent}`);
  for (const key of LIST_ORDER) {
    const items = state.lists[key];
    if (!items || items.length === 0) continue;
    lines.push(`${SECTION_HEADINGS[key]}:`);
    for (const item of items) lines.push(`- ${item}`);
  }
  if (state.note) lines.push(`Agent note: ${state.note}`);
  return `${lines.join("\n")}\n\n${CLOSING_LINE}`;
}

/**
 * Render the compaction brief. Same `BriefInput` → identical bytes.
 * Empty sections omitted; token-capped deterministically (§3.3 drop order).
 */
export function renderCompactionBrief(input: BriefInput): string {
  const state: BriefState = {
    removedCount: Number.isFinite(input.removedCount) ? Math.max(0, Math.floor(input.removedCount)) : 0,
    pinnedIntent: normalizeIntent(input.pinnedIntent),
    lists: {
      done: normalizeList(input.done, BRIEF_SECTION_MAX_ITEMS.done),
      decisions: normalizeList(input.decisions, BRIEF_SECTION_MAX_ITEMS.decisions),
      rejectedConstraints: normalizeList(input.rejectedConstraints, BRIEF_SECTION_MAX_ITEMS.rejectedConstraints),
      open: normalizeList(input.open, BRIEF_SECTION_MAX_ITEMS.open),
      environment: normalizeList(input.environment, BRIEF_SECTION_MAX_ITEMS.environment),
    },
    note: normalizeNote(input.note),
  };

  const cap = typeof input.maxTokens === "number" && Number.isFinite(input.maxTokens)
    ? Math.max(1, Math.floor(input.maxTokens))
    : BRIEF_MAX_TOKENS;

  let rendered = renderState(state);
  while (briefTokenEstimate(rendered) > cap) {
    let dropped = false;
    for (const key of DROP_ORDER) {
      if (key === "note") {
        if (state.note !== undefined) {
          state.note = undefined;
          dropped = true;
          break;
        }
      } else {
        const list = state.lists[key];
        if (list.length > 0) {
          list.pop();
          dropped = true;
          break;
        }
      }
    }
    if (!dropped) break;
    rendered = renderState(state);
  }

  // Minimal rendering when even the dropped-down brief exceeds a tiny cap:
  // header + Task intent (never dropped) + closing line. The cap is a target,
  // not a hard limit, for this mandatory-intent case (v6.25.1 CR-3).
  if (briefTokenEstimate(rendered) > cap) {
    const minimal: string[] = [
      `[Compaction Brief v${BRIEF_VERSION} — ${state.removedCount} earlier messages summarized]`,
    ];
    if (state.pinnedIntent) minimal.push(`Task intent: ${state.pinnedIntent}`);
    return `${minimal.join("\n")}\n\n${CLOSING_LINE}`;
  }
  return rendered;
}
