/**
 * claw-ctx v6.24.0 — internal-record classifier (single source for the recap
 * and relevant-information paths).
 *
 * Internal derived records (session snapshots, pre-compaction flushes,
 * subagent records, compaction summaries) are written for dedicated readers
 * (recap / checkpoint recovery). They must never enter the generic
 * relevant-information injection path. This module owns the classification
 * rules so both paths agree:
 *   - recap-loader.ts (v6.23.0 precedent): refuses internal records in
 *     parseRecap / isSummaryCandidate.
 *   - engine.ts assemble() relevant-injection screen (v6.24.0): drops
 *     snapshot / pre-compact / subagent / derived records unconditionally and
 *     collapses JSON-shape session_summary records to the newest per session.
 *
 * Classification is cheap by design (review condition C1): content prefix and
 * brace checks gate JSON parsing — the hot recall path never fully parses
 * every candidate body.
 */

import { isLegacyCompactionSummary } from "./derived-meta.js";

export type InternalRecordKind = "snapshot" | "pre-compact" | "subagent" | "summary" | "derived";

/**
 * Prefix guard shape (v6.23.0 R-1): internal serialized records start with a
 * lowercase bracketed token (`[session_snapshot]`, `[pre-compact]`,
 * `[subagent]`). Only the reserved tokens in `INTERNAL_RESERVED_TOKENS` are
 * internal (CR-2); any other lowercase bracketed token is ordinary prose.
 * User text that merely starts with `[` (measured: `[Other files` ×16,
 * `[the moved paragraph verbatim]` ×1) is uppercase or contains spaces — this
 * shape deliberately does NOT match it.
 */
export const INTERNAL_PREFIX_RE = /^\[[a-z][a-z0-9_-]*\]/;

/**
 * Ordered reserved-token list (CR-2): ONLY these bracketed tokens are
 * internal records. Any other lowercase bracketed token (e.g. `[todo] ...`)
 * is ordinary prose and returns null — narrowing the prefix guard so the
 * generic recall path does not over-swallow user memories. The same ordered
 * list is authoritative for the recap reader.
 */
export const INTERNAL_RESERVED_TOKENS: ReadonlyArray<readonly [string, InternalRecordKind]> = [
  ["[session_snapshot]", "snapshot"],
  ["[pre-compact]", "pre-compact"],
  ["[subagent]", "subagent"],
];

/** Runtime mirror of derived-meta.ts `DerivedBy` markers. */
export const INTERNAL_DERIVED_BY_MARKERS: ReadonlySet<string> = new Set([
  "session-summary",
  "structural-digest",
  "reset-handoff",
  "checkpoint",
  "compaction-summary",
  "fold",
  "fold-file",
]);

const SUMMARY_TAGS = new Set(["session_summary", "continuity"]);
const SNAPSHOT_TAGS = new Set(["session_snapshot"]);
const PRE_COMPACT_TAGS = new Set(["pre-compaction", "pre-compact"]);
const SUBAGENT_TAGS = new Set(["subagent"]);
const DERIVED_TAGS = new Set(["compaction", "post-compact"]);

// Cheap pre-parse gate (C1): only candidates whose JSON head mentions one of
// the internal/summary shape keys are parsed. 1024 chars covers the live
// snapshot/summary field order without scanning whole bodies.
const JSON_PROBE_HEAD_CHARS = 1024;
const JSON_SUSPECT_RE = /"(?:theme|pendingTasks|keyPoints|turnCount|derivedBy|startedAt|lastActiveAt)"\s*:/;
const LEGACY_TEXT_SUMMARY_RE = /Session Recap:\s*\S/i;

function tagMatches(record: unknown, set: ReadonlySet<string>): boolean {
  const tags = (record as any)?.tags;
  if (!Array.isArray(tags)) return false;
  for (const tag of tags) {
    if (typeof tag === "string" && set.has(tag.toLowerCase())) return true;
  }
  return false;
}

/** True when the record carries a summary tag (`session_summary` / `continuity`). */
export function hasSummaryTag(record: unknown): boolean {
  return tagMatches(record, SUMMARY_TAGS);
}

/** Cheap marker check for pre-v6.14.1-style untagged session summaries. */
export function hasSessionSummaryDerivedMarker(record: unknown): boolean {
  const content = typeof (record as any)?.content === "string" ? (record as any).content : "";
  if (!content.trimStart().startsWith("{")) return false;
  return /"derivedBy"\s*:\s*"session-summary"/.test(content.slice(0, 4096));
}

/**
 * CR-1: reset-handoff summaries (`ResetHandoff.capture()`, src/reset-handoff.ts)
 * are readable handoff JSON tagged session_summary/continuity with
 * `derivedBy: "reset-handoff"` and summary keys. The shared classifier still
 * returns "derived" for them, so the generic recall screen keeps refusing them
 * as internal; the RECAP path separately accepts them via this helper
 * (tag + summary keys + reset-handoff marker). Split is intentional.
 */
export function isResetHandoffSummaryContent(content: unknown): boolean {
  if (typeof content !== "string") return false;
  const trimmed = content.trimStart();
  if (!trimmed.startsWith("{")) return false;
  if (!trimmed.includes('"reset-handoff"')) return false;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown> | null;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
    if (typeof (obj as any).turnCount === "number" && !("theme" in obj)) return false;
    const derived = (obj as any).derived;
    const derivedBy = derived && typeof derived === "object"
      ? (derived as any).derivedBy
      : (obj as any).derivedBy;
    if (derivedBy !== "reset-handoff") return false;
    return "theme" in obj || "pendingTasks" in obj || "keyPoints" in obj;
  } catch {
    return false;
  }
}

/** Tag evidence accepted alongside a reset-handoff summary marker on the recap path. */
export function hasResetHandoffTag(record: unknown): boolean {
  const tags = (record as any)?.tags;
  if (!Array.isArray(tags)) return false;
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const lower = tag.toLowerCase();
    if (lower === "reset-handoff" || SUMMARY_TAGS.has(lower)) return true;
  }
  return false;
}

/**
 * Classify one candidate record. Returns null for ordinary memories (and for
 * legacy textual summaries, which the review ruling keeps outside the
 * JSON-shape collapse so they only face content-hash dedup).
 */
export function classifyInternalRecord(record: unknown): InternalRecordKind | null {
  const r = record as any;
  const content = typeof r?.content === "string" ? r.content : "";
  if (!content) return null;
  const trimmed = content.trimStart();

  // 1. Cheap prefix guard — ordered reserved-token list only (CR-2). Other
  // lowercase bracketed tokens (e.g. "[todo] ship release notes") are ordinary
  // prose, not internal records.
  const prefix = trimmed.match(INTERNAL_PREFIX_RE)?.[0];
  if (prefix) {
    for (const [token, kind] of INTERNAL_RESERVED_TOKENS) {
      if (prefix === token) return kind;
    }
    return null;
  }

  // 2. Legacy compaction summary content shape (derived-meta.ts reuse).
  if (isLegacyCompactionSummary(content)) return "derived";

  // 3. JSON-shape probe behind the cheap head gate.
  let parsedSummaryKeys = false;
  if (trimmed.startsWith("{")) {
    const head = trimmed.slice(0, JSON_PROBE_HEAD_CHARS);
    if (JSON_SUSPECT_RE.test(head)) {
      try {
        const obj = JSON.parse(trimmed) as Record<string, unknown> | null;
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          // Snapshot shape wins over lying tags: bare snapshot JSON tagged as
          // a summary is still a snapshot (recap T-3b precedent).
          if (typeof (obj as any).turnCount === "number" && !("theme" in obj)) return "snapshot";
          const derived = (obj as any).derived;
          const derivedBy = derived && typeof derived === "object"
            ? (derived as any).derivedBy
            : (obj as any).derivedBy;
          if (typeof derivedBy === "string" && INTERNAL_DERIVED_BY_MARKERS.has(derivedBy)) {
            return derivedBy === "session-summary" ? "summary" : "derived";
          }
          // CR-3: summary-specific discriminator, not a bare "theme" key.
          // theme + (pendingTasks OR keyPoints) — a user JSON such as
          // {"theme":"dark","fontSize":12} is not a session summary.
          parsedSummaryKeys = "theme" in obj && ("pendingTasks" in obj || "keyPoints" in obj);
          if (parsedSummaryKeys) return "summary";
        }
      } catch {
        // Malformed JSON falls through to tag/text checks (fail-open for prose).
      }
    }
  }

  // 4. Tag hints for the unconditional-drop classes (shape/prefix checks above
  // win over tags: V-1 "shape authoritative").
  if (tagMatches(r, SNAPSHOT_TAGS)) return "snapshot";
  if (tagMatches(r, PRE_COMPACT_TAGS)) return "pre-compact";
  if (tagMatches(r, SUBAGENT_TAGS)) return "subagent";
  if (tagMatches(r, DERIVED_TAGS)) return "derived";

  // 5. Legacy textual summary ("Session Recap: ..."): never joins the
  // JSON-shape collapse (review ruling 2 / V-2) — left to tags / content-hash
  // dedup. Checked before the summary-tag hint so a tagged legacy record is
  // not promoted into the JSON-shape collapse either.
  if (!trimmed.startsWith("{") && LEGACY_TEXT_SUMMARY_RE.test(trimmed)) return null;

  // 6. Summary tag hint requires summary evidence (CR-3: tag + derived/summary
  // evidence, not a bare tag on unrelated prose). The JSON-shape case already
  // returned "summary" at step 3, so only the derived marker can reach here.
  if (tagMatches(r, SUMMARY_TAGS) && hasSessionSummaryDerivedMarker(r)) {
    return "summary";
  }

  return null;
}

/** Resolve the session key used for newest-summary collapse (all live spellings). */
export function internalSessionKey(record: unknown): string | null {
  const r = record as any;
  const direct = [r?.session_id, r?.metadata?.session_id, r?.metadata?.sessionId, r?.sessionId];
  for (const value of direct) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  const content = typeof r?.content === "string" ? r.content.trimStart() : "";
  if (content.startsWith("{")) {
    try {
      const obj = JSON.parse(content) as Record<string, any> | null;
      if (obj && typeof obj === "object") {
        if (typeof obj.sessionId === "string" && obj.sessionId !== "") return obj.sessionId;
        if (typeof obj.derived?.sourceSessionId === "string" && obj.derived.sourceSessionId !== "") {
          return obj.derived.sourceSessionId;
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return null;
}

function toEpoch(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

/** Newest-first timestamp resolution for summary collapse. */
export function internalRecordTimestamp(record: unknown): number {
  const r = record as any;
  const ordered = [
    r?.timestamp,
    r?.ts,
    r?.metadata?.timestamp,
    r?.metadata?.created_at,
    r?.metadata?.createdAt,
  ];
  for (const value of ordered) {
    const ts = toEpoch(value);
    if (ts > 0) return ts;
  }
  const content = typeof r?.content === "string" ? r.content.trimStart() : "";
  if (content.startsWith("{")) {
    try {
      const obj = JSON.parse(content) as Record<string, any> | null;
      const ts = toEpoch(obj?.timestamp ?? obj?.derivedAt);
      if (ts > 0) return ts;
    } catch {
      // ignore malformed JSON
    }
  }
  return 0;
}