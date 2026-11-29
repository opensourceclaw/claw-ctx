/**
 * claw-ctx — M3.2 (task book §5.2): fold one oversized kept message.
 *
 * WHAT THIS IS
 * ------------
 * Compaction keeps recent messages. If a *single* kept message is bigger than the
 * whole remaining budget, keeping it whole guarantees non-convergence (this is the
 * M3 defect: `minKeep: 20` with no volume cap, `compacted: true` returned anyway).
 *
 * A fold replaces the middle of that one message with a marker and keeps its head
 * and tail. The full original is never discarded: the caller persists it — either
 * as a derived transcript entry or, when even that would be too big, as a file
 * under `.claw-ctx/folds/<sessionId>/` — and the folded text carries a pointer
 * (ADR D-1: no discard without a source pointer).
 *
 * WHY head + tail
 * ---------------
 * Tool output is front-loaded (command line, headers, first results) and
 * tail-loaded (exit status, final error, last entries). The error message the
 * agent most needs is at the end. Keeping both ends with a big hole in the middle
 * costs the least usefulness per token.
 *
 * Token accounting inside this module uses the same `chars / 4` caliber as the
 * host's general path — it is only used to size head/tail against a budget that
 * was itself derived from the host-aligned estimator, so the units agree.
 */

/** Marker pieces. `foldMessage` inserts a counted version between the two. */
export const FOLD_POINTER_PREFIX = "[… folded:";
export const FOLD_REFETCH_HINT = "re-fetch from source rather than reconstruct.";
/** Exact prefix of a file-pointer body — the GC scans transcripts for it. */
export const FOLD_FILE_POINTER_PREFIX = "[fold original:";

export interface FoldResult {
  /** Folded text (head + marker + tail). */
  folded: string;
  /** Tokens of the ORIGINAL content (chars / 4). */
  originalTokens: number;
  /** Tokens of the folded text (chars / 4). */
  foldedTokens: number;
  /** Characters kept from the head of the original. */
  keptHeadChars: number;
  /** Characters kept from the tail of the original. */
  keptTailChars: number;
  /** The pointer line that was inserted. */
  marker: string;
}

export interface FoldOptions {
  /** Share of the budget spent on the head (0..1). Default 0.5. */
  headRatio?: number;
  /** Tool name, surfaced in the marker so the agent can judge re-fetch cost. */
  toolName?: string;
  /** Transcript entry id of the original (printed in the marker). */
  entryId?: string;
  /** Chars per token used for sizing. Default 4 (host general path). */
  charsPerToken?: number;
}

/** Rough token count for a string under the host's general caliber. */
export function foldTokens(text: string, charsPerToken = 4): number {
  return Math.ceil(text.length / charsPerToken);
}

/** Try to cut at a line boundary near `pos`, preferring the closest one ≤ pos. */
function lineBoundary(text: string, pos: number): number {
  if (pos <= 0) return 0;
  if (pos >= text.length) return text.length;
  const back = text.lastIndexOf("\n", pos - 1);
  const forward = text.indexOf("\n", pos);
  // Prefer the previous newline if it is not too far away (≤ 10% of the span).
  const lookbackLimit = Math.max(0, pos - Math.floor(text.length * 0.05));
  if (back >= lookbackLimit) return back;
  if (forward >= 0) return forward;
  return back >= 0 ? back : pos;
}

/** Build the marker text for a folded message. */
export function buildFoldMarker(opts: {
  originalTokens: number;
  entryId?: string;
  toolName?: string;
}): string {
  const where = opts.entryId
    ? ` original available as a derived transcript entry (id: ${opts.entryId}).`
    : "";
  const tool = opts.toolName ? ` tool=${opts.toolName}.` : "";
  return (
    `${FOLD_POINTER_PREFIX} ${opts.originalTokens} tokens, ${FOLD_REFETCH_HINT}` +
    `${where}${tool}]`
  );
}

/**
 * Fold `content` down to about `budgetTokens`.
 *
 * Returns `null` when no fold is needed — specifically when the content already
 * fits (`tokens <= budgetTokens`) or when folding cannot actually save anything
 * (the marker alone does not fit). A `null` result means "leave this message
 * alone", which is what keeps the reverse-protection rule (UT-8) honest: short
 * messages never get rewritten.
 */
export function foldMessage(
  content: string,
  budgetTokens: number,
  opts: FoldOptions = {},
): FoldResult | null {
  if (typeof content !== "string" || content === "") return null;
  const cpt = opts.charsPerToken ?? 4;
  const originalTokens = foldTokens(content, cpt);
  if (originalTokens <= budgetTokens) return null;

  const headRatio = clampRatio(opts.headRatio ?? 0.5);
  const marker = buildFoldMarker({
    originalTokens,
    entryId: opts.entryId,
    toolName: opts.toolName,
  });
  const markerTokens = foldTokens(marker, cpt);

  // Folding only makes sense if head + marker + tail is meaningfully smaller.
  if (markerTokens + 8 >= budgetTokens) return null;

  const keepTokens = Math.max(8, budgetTokens - markerTokens);
  const headTokens = Math.max(1, Math.floor(keepTokens * headRatio));
  const tailTokens = Math.max(1, keepTokens - headTokens);
  let headChars = Math.min(content.length, headTokens * cpt);
  let tailChars = Math.min(content.length - headChars, tailTokens * cpt);

  headChars = lineBoundary(content, headChars);
  const tailStart = lineBoundary(content, content.length - tailChars);
  tailChars = content.length - tailStart;

  if (headChars <= 0 && tailChars <= 0) return null;

  const head = content.slice(0, headChars);
  const tail = tailChars > 0 ? content.slice(content.length - tailChars) : "";
  const folded = `${head}\n\n${marker}\n\n${tail}`;

  // A fold that does not save tokens is not a fold (rounding can defeat it on
  // very small budgets) — refuse rather than lie about the result.
  if (foldTokens(folded, cpt) >= originalTokens) return null;

  return {
    folded,
    originalTokens,
    foldedTokens: foldTokens(folded, cpt),
    keptHeadChars: headChars,
    keptTailChars: tailChars,
    marker,
  };
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(0.9, Math.max(0.1, value));
}

/** Body of a file-pointer entry (transcript stands in for the original). */
export function buildFilePointer(relPath: string, originalTokens: number): string {
  return `${FOLD_FILE_POINTER_PREFIX} ${relPath} (${originalTokens} tokens)]`;
}

/** Extract the path from a file-pointer body; null when it is not one. */
export function parseFilePointer(text: string): string | null {
  if (typeof text !== "string" || !text.startsWith(FOLD_FILE_POINTER_PREFIX)) return null;
  const rest = text.slice(FOLD_FILE_POINTER_PREFIX.length).trim();
  const close = rest.lastIndexOf("]");
  let inner = (close >= 0 ? rest.slice(0, close) : rest).trim();
  // Strip the human-readable token suffix: "<path> (184320 tokens)".
  inner = inner.replace(/\s+\(\d+\s+tokens\)\s*$/i, "").trim();
  return inner === "" ? null : inner;
}

/**
 * Find a folded message's original source in the folded text: head and tail are
 * verbatim slices of the original, so `head ∩ tail = ∅` and `head + marker +
 * tail` reconstructs the boundary. Used by tests and by anyone auditing a fold.
 */
export function isFoldedText(text: string): boolean {
  return typeof text === "string" && text.includes(FOLD_POINTER_PREFIX);
}
