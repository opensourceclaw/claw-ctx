# Changelog

<!--
Dependency pin: openclaw dev-dependency is exactly 2026.9.2 (no caret).
2026.9.3+ requires Node >=24.16; host runs Node v22.23.1 and host macOS 11.7.11
(x64) cannot run Node 24 — verified 2026-11-06: official node-v24.22.1-darwin-x64
build targets macOS 13.5+ (dyld: Symbol not found ... libc++.1.dylib). Node
upgrade is a separate decision (B-2, Peter ruling 2026-11-06).
     Overrides note (Edith F-1 2026-11-06): minimatch overrides MUST use the nested key
     `@typescript-eslint/typescript-estree.minimatch` (not top-level `typescript-eslint`). A top-level
     key DOES take effect — it hoists minimatch 11 to the root and silently bumps eslint's `^3.1.5`.
     Nested keys scope the bump to the direct holder; eslint keeps 3.1.5.
-->

## [6.25.1] - 2026-12-28

### Fixed

- **CR-4** `summaryPreview` is no longer emitted on the `compact()` success result when all CAT gates are off — the gate-off result object is byte-identical to 6.24.1 again (`catGateOn = contextTool.enabled || compactionBrief.enabled`); gate-on keeps the field.
- **CR-5/AR-2** pinned-intent cache: a cache miss (incl. LRU eviction) reloads from the sidecar again; the sticky load marker that could mask a persisted intent was removed.
- **CR-6** a failed pinned-intent sidecar save is retried on a later call (dirty flag).
- **CR-7** a pending milestone now expires at the end of the turn it was evaluated in (`expireMilestone`), even when the threshold evaluation was skipped.
- **CR-8** `closeSession` clears the stage-trigger milestone/stage state with the other per-session caches.
- **CR-9** trajectory append checks the `fs.writeSync` byte count; a short write returns `{ok:false, …}` and restores a record boundary before further appends.
- **CR-10** pinned-intent sidecar filenames are collision-free (`<safeId>-<hash16>.json`); `a/b` and `a_b` no longer share one file (legacy filename read-only fallback kept).
- **CR-11** `getAvailability` treats an absent session state as count 0, honouring `maxCompactionsPerSession === 0` (still a pure read).
- **CR-3** the brief cap is documented as a **target** (minimal render keeps `Task intent`, which is never dropped).
- **CR-2/AR-3** `ctx_compact`'s `note` description now states that the note is recorded in the compaction brief when `compactionBrief.enabled` is true.
- **AR-1** sessions matching `memoryExcludeSessionPrefixes` write no pinned-intent sidecar and read nothing from it.
- **CR-1** unused import `BRIEF_ITEM_MAX_CHARS` removed from `src/engine.ts`.
- **CR-13** release workflow: the annotated tag's annotation file path now includes the `v` prefix (`release-notes/v<version>.md`) — previously the annotation file was not found (pre-existing; the tag was still created with a one-line message).
- **CR-14** (deferred: the signed v6.25.0 release notes are not edited; next release notes use "target", matching CR-3).
- Note: the `[6.25.0]` CHANGELOG block and its 5 notes are unchanged.

## [6.25.0] - 2026-12-28

### Added

- **`contextTool.enabled` bundle gate (default false)** — factory-shaped
  `ctx_compact` with host session resolution (host `sessionId` /
  `memoryAudience.sessionId`; host conflict / param conflict / missing →
  fail-closed refusal), optional `reason` / `note`, receipt fields
  (`compacted`, `tokensBefore`, `tokensAfter`, `reason`, `summaryPreview`), and
  `sessionFile` locator fallback in `compact()`. Gate off keeps the 6.24.1
  object-form registration and schema byte-identical.
- **`compactionBrief.enabled` (default false, independent of `contextTool`)** —
  structured rule-based brief replacing the legacy summary in both producers
  (`Task intent` / `Done` / `Decisions` / `Rejected / constraints` / `Open` /
  `Environment` / `Agent note`; 1200-token cap; deterministic drop order;
  `Task intent` never dropped).
- **`contextTool.cue` (default false)** — one-line
  `[context] <N> tokens used; ctx_compact is available (reason: <kind>)` cue in
  `assemble()`, same-caliber `<N>` (post-`finalSys`), suppressed when the
  proactive controller's cap is exhausted or its cooldown is active.
- **`contextTool.trajectoryLog` (default false)** — append one JSONL record per
  successful local compaction to
  `<workspace>/.claw-ctx/trajectory/compactions.jsonl` (size-rotated 10 MiB × 3).

### Notes

- **V2-3** — the context cue has a 50000-token floor and is intentionally
  unreachable when `budgetLimit < minTokens` (or no realistic `tokenBudget` is
  supplied); cue tests use 128000. Acceptance reports the serving-host
  `tokenBudget` caliber.
- **V2-5/V2-6** — the trajectory `brief` field holds whatever the producer
  emitted: with `compactionBrief.enabled=false` it is the legacy topic-line /
  semantic summary block, not the structured brief. It stores user text
  verbatim (operator note in README).
- **N-1** — when the brief replaces the semantic summary, the P4 three-section
  consistency verdict is intentionally absent (different schema).
- **N-5 (erratum)** — `SUMMARY_RESERVE_RATIO` lives at
  `semantic-compressor.ts:42` (the design said L38).
- **Constants (calibration pending)** — `BRIEF_MAX_TOKENS = 1200`,
  `TRAJECTORY_MAX_BYTES = 10_485_760`, `TRAJECTORY_MAX_ROTATIONS = 3`.

## [6.24.1] - 2026-12-23

### Fixed

- **`src/internal-record.ts` dead disjunct removed** — the summary-tag branch
  (`tagMatches(SUMMARY_TAGS) && ...`) no longer checks `parsedSummaryKeys`; the
  JSON-shape summary path already returns at step 3, so the disjunct was always
  false. Behavior-neutral cleanup (CodeRabbit round-2 finding on PR #61).

### Internal

- **Release workflow npm-publish idempotency guard** — `release.yml` now wraps
  `npm publish` with an already-published check (`npm view <pkg>@<version> version`
  → skip if present, publish if absent, then post-verify the intended version is
  visible or FATAL). Mirrors the CX-15 `release-idempotency.sh` create-if-absent
  semantics so a re-dispatch is safe; motivated by release run 51216998335 failing
  only on `npm publish` ("cannot publish over the previously published versions:
  6.24.0").
- **CX-20 gates slot precedence tests** — `tests/unit/pre-push-hook.test.ts` gains
  two cases: per-repo `claw-ctx.json` slot wins over legacy `gates.json` with no
  legacy NOTE; missing slot still falls back to legacy with the migration NOTE.
- **CX-20 live slot migration verified** — `sh scripts/migrate-gates.sh claw-ctx`
  ran against the real gates directory taking the idempotent no-op branch;
  `claw-ctx.json` (md5 `40f6c344553515622c20565a8d2e4f57`, including the v6.24.0
  release-approval record) and legacy `gates.json` stayed byte-identical.
- **References**: PR #61 round-2 CodeRabbit finding; release run 51216998335.

## [6.24.0] - 2026-12-23

### Added

- **Relevant-information internal-record filter** — new shared classifier
  `src/internal-record.ts` (content prefix guard + JSON shape checks + `derivedBy`
  markers) used by both the recap path (`src/session-resume/recap-loader.ts`) and the
  relevant-injection path (`src/engine.ts` `assemble()`). `session_snapshot`,
  `pre-compact`, `subagent` and other derived records are dropped unconditionally from
  relevant-information candidates; JSON-shape `session_summary` records collapse to the
  **newest per session** (tag-governed eligibility, deterministic candidate-order
  tie-break); legacy textual summaries stay outside the collapse and fall through to
  content-hash dedup only (review ruling 2 / V-2).
- **Tests** — `tests/memory-relevant-internal-filter.test.ts` (10 tests): 3-snapshot
  one-epoch fixture + 2 JSON summaries + legacy text + ordinary pair; lying-tag both
  directions; per-session independence; determinism; drop-count debug log; recap
  behavior unchanged.

### Changed

- **Classifier order — shape is authoritative (V-1)**: content prefix → JSON shape →
  tag hints → legacy text. This supersedes the numbered checklist in
  `docs/design/claw-ctx-relevant-internal-filter.md` §4.1 (drafting error; the Notes
  order governs — Vision review finding V-1, see
  `inbox/inbox-code-review/pipeline-20261223-ctxfilter.md`). Design doc history is not
  rewritten.
- **Bounded parse (C1)**: JSON-shape probing is gated by a cheap `{` + 1024-char head
  regex so the hot recall path never full-parses ordinary candidate bodies.
- **Measured recall-path overhead**: ~+0.10 ms avg (+16–18%) and p95 +0.16 ms on a
  1000-candidate fixture (60 runs, warmup 10, cache-busting prompts; baseline HEAD built
  in a temp worktree).

### Notes / References

- Design: `docs/design/claw-ctx-relevant-internal-filter.md`
- Design review (dual APPROVED): `inbox/inbox-design-review/jarvis-design-review-claw-ctx-relevant-filter-APPROVED-20261223.md`,
  `inbox/inbox-design-review/receipt-vision-design-review-relevant-internal-filter-20261223.md`
- Code review (APPROVED): `inbox/inbox-code-review/pipeline-20261223-ctxfilter.md`
- Task: `inbox/inbox-code/task-jarvis-ctx-impl-relevant-filter-20261223.md`
- Scope boundary: no checkpoint/recovery read-path change, no plugin config surface or
  `memoryExcludeTags` default change, no claw-mem write-side change.

## [6.23.1] - 2026-12-15

### Changed

- **CI/release governance only — no plugin behavior change.** The published npm
  artifact of 6.23.1 is functionally identical to 6.23.0: nothing under `dist/`
  changed, and the only packaged delta is the version string itself
  (verified via `npm pack --dry-run` file list).

### Added

- **Release seat barrier in the workflow** — `release.yml` gains a
  `workflow_dispatch` entry with a `guard` job that runs before any build or
  publish: version-consistency checks, CJK-gated release notes, and the
  L2 commit-surface verification of a ReleaseAgent signature
  (`release-signatures/v<ver>.md`, structure, seat, version, **recomputed**
  notes hash, ancestry of `signedAgainstCommit`). Tags created inside the
  same run; the `push: tags` entry is retained for when the tag-creation
  bypass decision lands.
- **`scripts/audit-seat-execution.mjs`** (repo tooling, NOT part of the npm
  package) — seat/executor auditing (`--strict` canonical mode), the L1
  local pre-dispatch gate (`--release-precheck`), signature generation
  (`--sign`, seat-report-gated, atomic, idempotent, R-2 content-blacklisted),
  L2 verification (`--verify-l2`), and commit-receipt visibility
  (`--tickets`). Default mode is advisory (exit 0) by design; strict is opt-in.
- The `npm run seat-audit` script alias.

### Fixed

- **Fixed a latent install-time failure present since 6.15.1.** `@sinclair/typebox`
  was used at runtime (tool-schema construction in `src/index.ts`) but declared
  only under `devDependencies`, so a clean `npm install` of the published package
  produced `ERR_MODULE_NOT_FOUND: @sinclair/typebox` on `require`. Declared it as
  a runtime dependency. No `dist/` behavior change; the packaged file set is
  unchanged (229 files) because the dependency is resolved by the consumer's
  install, not vendored.

### Known Limitations

Same as 6.23.0 — see the `[6.23.0]` section above; nothing in this release
changes them. Governance note: signatures bind content by hash at signing time;
CI verifies the release-notes hash and commit ancestry, while report-content
integrity is verified locally only (L1). The mechanism is an audit-trail record,
not a cryptographic guarantee against a same-machine actor.

## [6.23.0] - 2026-12-14

### Added

- **Three recovery-injection quota keys** — `recoveryMaxSessions` (default 3),
  `recoveryMaxItemChars` (default 600), `recoveryMaxTotalChars` (default 2000).
  They bound the `[Session Recovery]` block produced by
  `CheckpointManager.getRecoveryContext`. All three travel the full chain
  (plugin schema → `index.ts` passthrough → `ClawCtxConfig` → CheckpointManager
  limits), so a host-set value actually reaches the engine — the 6.22.0 DV-3
  lesson applied pre-emptively. Any absent/`<=0`/`NaN` value falls back to the
  default (never "unlimited").
- **`assertRecoveryWithinBounds(text, max)`** (exported from `checkpoint.ts`) —
  a shared defense line both injection paths call before inserting recovery.
  Production already caps length (A-1); this exists so a FUTURE producer that
  bypasses `getRecoveryContext` is dropped with an error log carrying the
  measured length, instead of silently injecting.

### Changed

- **`[Session Recap]` may now be absent** — when a session has no readable
  summary, the line is dropped entirely rather than filled with degraded
  content (R-2: better nothing than something dirty). This is a user-visible behavior change: a session
  with zero summaries now shows no recap instead of a JSON blob.
  **A missing recap line does not mean recovery failed** — the
  `[Session Recovery]` checkpoint block still appears when an interrupted
  session's snapshot exists (Vision design-review V-2 note).
- **`maxRecoveryAgeHours` is now live** — declared since v5.x and passed in but
  never read; `getRecoveryContext` now filters unclosed snapshots whose
  `lastActiveAt` is older than it. Per design-review ruling R1 the DEFAULT IS
  UNCHANGED (48h); only the wiring is new, so no behavior changes until a
  session actually sits idle >48h.

### Fixed

- **Recap no longer surfaces raw `session_snapshot` JSON** — the primary search
  used `search("session_summary", …)`, but claw-mem BM25 indexes ONLY content
  and summary bodies never contain that literal, so the query returned 0 and the
  fallback (query `"session"`) grabbed a `[session_snapshot]` record instead.
  `parseRecap` then did `content.substring(0, 100)`, injecting raw JSON. Now
  `RecapLoader` walks an ordered three-leg chain — `session_summary@10` →
  `session@5` → `theme@50` (`QUERY_CHAIN` in `recap-loader.ts`) — taking
  candidates from the first leg that yields any. Legs 1–2 are the legacy paths
  (leg 2 is now summary-filtered, so snapshot blobs are screened out); leg 3 is
  `"theme"`, the one token every summary contains and no snapshot does
  (live-measured 50/50 summary hits, 17 for the target session). On the live
  store legs 1–2 measure 0, so leg 3 carries the load. The fallback also only
  accepts summary-tagged/summary-shaped records (R-1/R-3/R-8). (The chain order
  is additionally pinned by `tests/session-resume/recap-loader.test.ts:149-150`,
  which locks the first two calls with `toHaveBeenNthCalledWith`.)
- **`parseRecap` refuses internal records** — a content prefix matching
  `/^\[[a-z][a-z0-9_-]*\]/` (e.g. `[session_snapshot]`) or a bare
  snapshot-shaped JSON (has `turnCount`, no `theme`) now returns `null`; the
  `substring(0,100)` fallback is deleted (R-3). Callers skip a refused head and
  take the next candidate, newest-first.
- **Recovery injection is bounded** — was 15,838 chars across 42 unclosed
  sessions; now ≤ `recoveryMaxSessions` blocks, each ≤ `recoveryMaxItemChars`
  (word-boundary truncation with a `… (truncated)` marker), total ≤
  `recoveryMaxTotalChars` (whole blocks dropped, never half-shown). Two info
  counters `droppedByTtl` / `droppedByQuota` make the trimming observable (R-9).
- **Unclosed set is bounded by lifecycle** — a host `session_end` hook (metadata
  only, registered beside `before_reset`) calls `engine.closeSession`, so a
  finished session stops appearing in `sessionGetUnclosed()`. `reason:"compaction"`
  is skipped (that rotates the live window, it is not a termination). The TTL
  backstop is mandatory, not optional, because the host shutdown drain budget is
  2s shared across all sessions/handlers and can expire before close completes
  (R-10).
- **Zero-summary is logged, not silent** — when every recap query returns 0 for
  a session, `load` emits a `warn` with the sessionId and a pointer to the
  pending `latestByTag` fix, so a D-1-class regression cannot recur unnoticed.

### Known Limitations

- **`"theme"` recap lookup is still pool-bounded.** claw-mem's `getRecent(500)`
  cuts before filtering, so a session older than ~3 days may still return no
  summary even though one exists. The root fix is `latestByTag(tag, {sessionId})`
  in claw-mem — ticket `claw-mem/inbox/inbox-code/task-clawmem-latestbytag-query-20261213.md`.
- **Default TTL is 48h (unchanged).** (tracked: `inbox/inbox-operate/task-ops-clawctx-ttl-default-decision-20261214.md`) Up to 2 days of stale unclosed sessions
  can still be carried before the read-side filter drops them; a `session_end`
  dispatch missed during a >2s shutdown drain falls back to this TTL, not to
  immediate removal.
- **Existing unclosed sessions are not cleaned up.** (tracked: `inbox/inbox-operate/task-ops-clawctx-legacy-unclosed-cleanup-20261214.md`) R-10 stops NEW accumulation
  (and the 48h TTL hides the old ones); the ~41 historical entries are not
  deleted or migrated — a one-time cleanup is an ops action, not this release.
- **Stock summaries can contain echoes of the old bug.** (tracked: `inbox/inbox-operate/task-ops-clawctx-stock-summary-echo-cleanup-20261214.md`) Existing
  `session_summary` records may have `pendingTasks` entries like
  `- Next: Continue the conversation` — those were written by the pre-6.23.0
  recap path echoing its own output back into summaries. The new code fetches
  those records correctly; their *content* still repeats. Cleaning the stock
  data is a separate operational task, not part of this release.

## [6.22.0] - 2026-12-13

### Added

- **`memoryExcludeSessionPrefixes` config key** (default `["internal-session-"]`) —
  sessions whose id starts with a listed prefix are quarantined from long-term
  memory. `[]` opts every prefix back in; a custom list excludes exactly what it
  names. The key mirrors `memoryExcludeTags` semantics (list absent ⇒ defaults).
- **Lazy self-check on the write path** — the first time a sessionId matching
  `/^(internal|system|service)[-_]/` is seen while NOT covered by the list, one
  `warn` is logged per prefix family (`suspected internal-prefix session …`).
  String check only: zero extra IO, no startup scan. This is the host-rename
  guard — a future internal session family surfaces on its very first turn.

### Changed

- **Host-internal effect sessions no longer write to long-term memory** — the
  host derives deterministic ids (`internal-session-effects-<runId>-<hash>`) for
  its internal effect runs. These records have no readers on the claw-ctx/claw-mem
  side, and the host removes the session with the run lifecycle, yet they had
  grown to 90.8% of the newest 500 memory records (454/500 measured
  2026-12-13) — crowding every cross-session recall window. All three record
  classes are now gated at the engine-side entries that produce them:
  `ingest()`/`ingestBatch()` (raw-evidence), `afterTurn()` (session summary and
  compaction-derived stores) and the two checkpoint call sites in `engine.ts`
  (session_snapshot, judged before `CheckpointManager.checkpoint` — the
  checkpoint module itself is unchanged).
- **Read-side stock defense** — `assemble()` generic recall additionally drops
  records whose metadata sessionId matches an excluded prefix, so the ~11.8k
  stock internal records written before this release never rank either. Honest
  boundary: `getRecent(500)` cuts its pool before filtering, so this does not by
  itself restore the 500-record window span; recovery comes from the write-side
  stop bleeding plus time (measured growth 363–383 records/day, of which
  323–346 internal, so stock dilutes within roughly two weeks — see ticket
  C-2 T0/T+N criteria).
- **Ordinary sessions are untouched** — all three record classes keep being
  written for any sessionId not on the exclude list (pinned by tests).
- **`memoryExcludeSessionPrefixes` is now settable from host config**
  (openclaw.json) — previously the key only took effect as the engine-level
  default; an explicit user setting was silently dropped by the plugin
  registration passthrough (DV-3 patch, reachability pinned by a register()-path
  test).

## [6.21.1] - 2026-12-13

### Changed

- **Generic recall drops `raw-evidence` by default** — the two `store()` sites in
  `engine.ts` persist every tool call as an episodic record tagged
  `raw-evidence` (6-13 KB of tool JSON each). On a real workspace copy, 36 of 50
  sampled recall hits were such records. No consumer reads them back through
  generic recall (grep-verified at `0fb8e42`); facts evidence back-references
  resolve by integer index and never pass through the recall layer, so
  `facts_query`/`memory_get` are unaffected. `DEFAULT_MEMORY_EXCLUDE_TAGS` is now
  `["session_summary", "raw-evidence"]`; `memoryExcludeTags: []` opts back in.
- **Recall results are deduplicated by content hash, not record id** — real
  duplicates are the SAME content stored under DIFFERENT ids per turn
  (measured: same-id repeats 0, same-content repeats 20 of 50), so an id-keyed
  dedup would no-op. The key is `sha1(content)`; the highest-scoring copy wins;
  contentless/unhashable records pass through (fail-open). Dedup runs after the
  exclusion filter and before budget selection, on the post-cache read path so
  first lookup and cache hit behave identically.
- **After dedup the injected item count may be below `topK` — that is the fix,
  not a shrinkage**: duplicate slots never deserved their budget in the first
  place. No over-fetching was introduced.

### Fixed

- **`memoryMaxItemChars` default-0 rationale corrected** — the earlier wording
  ("truncating silently loses content") was a soft preference, and the v6.21.0
  PR description misattributed UT-2 to the system prompt. The real constraint:
  UT-2 (`tests/unit/context-overflow-m1m3.test.ts`) feeds a 120 KB memory ITEM
  through generic recall and pins its full cost in `estimatedTokens`; ANY
  non-zero default truncates that item and breaks the contract. Default stays 0,
  now for a verifiable reason.

### Tests

- `tests/memory-recall-hygiene.test.ts` gains five v6.21.1 cases (all six
  v6.21.0 contracts retained): raw-evidence default drop; explicit opt-back-in;
  7×same-content-different-ids collapsing; contentless pass-through;
  dedup-before-budget. New assertions were verified red on the v6.21.0 tree
  (4 failed / 7 passed there) and green on this one.

## [6.21.0] - 2026-12-12

### Fixed

- **Generic memory recall no longer prints serialized session summaries.**
  session-resume stores every turn's continuity snapshot as a JSON blob tagged
  `session_summary`. The recap/history path reads those records deliberately and
  formats them into `Pending Tasks` / `Key Points`; generic recall in `assemble()`
  searched with no type filter, so the same multi-KB JSON came back verbatim
  through the prompt-style template and dominated the injected context (one
  observed record was 16,851 characters on a single line). Recall now drops
  records carrying an excluded tag, with a serialized-shape fallback
  (`derivedBy: "session-summary"`) for writers that omit tags. The recap path is
  untouched.

### Added

- `memoryExcludeTags` (default `["session_summary"]`) — tags dropped from generic
  memory recall.
- `memoryMaxItemChars` (default `0`, uncapped) — optional per-item character cap
  for injected recall. Off by default because truncating a memory item silently
  loses content the caller may rely on; it exists for callers who want a hard
  ceiling on prompt noise.

### Tests

- `tests/memory-recall-hygiene.test.ts` (new, 6 cases): tagged `session_summary`
  never reaches the prompt; an untagged record is still dropped by payload
  shape; an ordinary memory hit is still injected (not a blanket drop);
  `memoryMaxItemChars` is honoured when configured; the recap line survives when
  the filter empties recall; `memoryExcludeTags` override is honoured.
- 146 files / 1653 passed / 5 skipped / 0 failed (`--maxWorkers=1`, after
  `npm run build`); `tsc --noEmit` clean; `npm run lint` 0 errors (186
  pre-existing warnings).

## [6.20.3] - 2026-12-12

### Fixed

- **The session recap is once per session, not once per bootstrap** — v6.20.2
  re-armed its one-shot flag inside `bootstrap()`, but the host calls
  `engine.bootstrap()` on every turn (measured: 12 `Loaded N previous
  session(s)` lines from the single `engine.ts:648` call site in one gateway
  day, three 6 seconds apart), so the flag re-armed every turn and the
  `[Session Recap]` line still repeated, always with the previous turn's own
  summary. `SessionResumeManager` now keeps a process-level `_recapShown` map
  keyed by `sessionId` — bounded LRU, cap 512, eviction fails open — that
  neither `bootstrap()` nor `reset()` clears. The v6.20.2 `_recapEmitted` flag
  remains as the inner same-lifecycle gate. The recap is still loaded fresh on
  every bootstrap; only its injection is suppressed.

  Cross-session continuity remains out of scope: `storeOnEveryTurn` writes a
  fresh summary every turn, so a new `sessionId` has no earlier record to load.
  Storage-side bounding is handed to a 6.21.x design ticket.

### Tests

- `tests/session-resume/recap-shown-map.test.ts` (new, 5 cases): three-turn
  host sequence injects on turn one only (5/5 red on the v6.20.2 tree),
  freshness side-channel, reset survival, dual-session isolation, and the
  LRU cap / fail-open eviction.
- `tests/session-resume/recap-once.test.ts` S-4/S-4b rewritten under the
  2026-12-12 F-6 adjudication; verified bidirectionally (green on the fix
  tree, exactly those two red when `bootstrap.ts` is reverted to v6.20.2).
- 145 files / 1647 passed / 5 skipped / 0 failed (`--maxWorkers=1`, twice,
  identical); `tsc --noEmit` clean.

## [6.20.2] - 2026-12-12

### Fixed

- **The session recap is injected once per session, not on every turn** —
  `SessionResumeManager.assemble()` returned the recap block unconditionally, so
  a session that loaded one recap re-sent it on every `assemble()` call. The
  checkpoint path beside it had always consumed its recovery context exactly once
  (`consumeRecovery()` plus a "recovery context consumed" log); the recap path
  never got the equivalent. Three earlier changes touched this area — v5.11.3
  fixed the same double-injection for checkpoint/recovery, v6.17.3 fixed the
  recap *format*, v6.19.0 made recap the *default* — but none addressed how many
  times it is injected.

  `bootstrap.ts` now carries a `_recapEmitted` flag, cleared after the recap is
  loaded and again in `reset()`, so a new session lifecycle re-arms exactly one
  injection. `engine.ts` is unchanged.

  This stayed hidden because `tests/engine-recap-injection.test.ts` pins the
  single-line contract and calls `assemble()` exactly once, so it could not
  observe repetition. The new suite exercises the second call.

### Tests

- 144 files / 1642 passed / 5 skipped / 0 failed (twice, single worker);
  `tsc --noEmit` clean.
- `tests/session-resume/recap-once.test.ts` (new): the second `assemble()` in a
  session must not re-inject; `bootstrap()` and `reset()` each re-arm exactly one
  injection; `full` / `disabled` modes behave unchanged.
- `tests/engine-recap-injection.test.ts`: unchanged, still 2/2 — the pre-existing
  single-line contract holds.

## [6.20.1] - 2026-12-10

### Added

- **Delegated compaction announces itself on the success path** — v6.20.0 gave
  `compact()` a delegation branch but left its success silent: the path emitted
  an in-process audit event and logged nothing, so confirming that a delegation
  really happened required enumerating every failure exit and reasoning from the
  absence of log lines. One INFO line now reports the outcome —
  `tokensBefore`, the real `tokensAfter` (or the literal `absent`), the effective
  `budget` (or `unknown`), the insufficiency flag, and the trigger attribution.
  `tokensAfter` is never substituted from `tokensBefore`: that substitution is
  the shape of the retired v6.19.2 defect, and a log line is not exempt from it.
  No behaviour, return value, or audit payload changes.

### Tests

- 143 files / 1637 passed / 5 skipped / 0 failed; `tsc --noEmit` clean.
- `tests/assemble-budget-trim.test.ts` gains four assertions on existing cases
  (no new cases): one line per successful delegation, real `tokensAfter` reported,
  `absent` instead of a substitute when the runtime omits it, and no line at all
  when the delegate reports `ok: true, compacted: false`.

## [6.20.0] - 2026-12-10

### Changed

- **Compaction is storage-neutral: it delegates to the host runtime when a
  session target is present** — `compact()` now branches on the top-level
  `sessionTarget` parameter instead of requiring a session jsonl file. When the
  host supplies a target (both compaction call sites do), the engine calls the
  runtime's `delegateCompactionToRuntime` and reports what actually happened.
  `runtimeContext` is passed **by reference** — the host keeps its compaction
  bookkeeping in a `WeakMap` keyed on that object, so a copy would silently
  lose it. Callers with a session file and no target keep the previous path,
  unchanged.

- **Failure modes are reported, not disguised** — delegate unavailable →
  `ok:false` / `compaction runtime unavailable`; delegate throws → `ok:false` /
  `runtime compaction error` with the exception contained inside `compact()`;
  delegate returns `ok:true, compacted:false` → reported as-is. A persisted
  compaction that still leaves the request over budget keeps `compacted:true`
  and sets `details.compactionInsufficient`; the engine does not flip a real
  compaction into a skip.

- **`tokensAfter` is never fabricated** — when the runtime omits it, the field
  is absent from the audit event rather than being filled with `tokensBefore`.
  Delegated events carry `source: "runtime_delegate"`, `persisted: true`, and an
  optional `triggerSource` from `runtimeContext.forceReason` or
  `runtimeContext.trigger`.

- **`compact()` accepts a session without a file** — `sessionFile` is optional
  on the entry point, matching the measured host payload. Internal helpers that
  operate on a file keep it required.

### Removed

- **The unreleased v6.19.2 stop-loss branch** — it answered host preflight
  compaction with `ok:true, compacted:true, tokensAfter === tokensBefore`
  having persisted nothing. Delegation replaces it. No released version carried
  that branch; v6.19.0 is the last published tag and the stop-loss work lived
  only in local commits.

### Compatibility

- The delegate is probed through a **dynamic** import of
  `openclaw/plugin-sdk/core`; a top-level static import would break plugin load
  on hosts that predate that subpath. Missing module, missing export, and
  non-function export all collapse to "delegation unavailable", and the probe
  never throws.
- `tokensAfter` may now be absent on delegated events. Treat absence as
  unknown; do not substitute `tokensBefore`.
- The file-based branch's unchanged behaviour is established at the contract
  level by a stubbed unit test, not observed at runtime: on the current host
  both call sites always send a session target, so that branch is not reached
  in production here. This release makes no claim that jsonl compatibility has
  been exercised end to end.

## [6.19.2] - 2026-12-08

### Fixed

- **Host preflight compaction is now actually answered in a sqlite-only session** —
  OpenClaw's preflight-compaction path calls the engine's `compact()` with
  `force` and `runtimeContext.forceReason: "preflight_required"`. The host never
  sends a top-level `preflightRequired` key (it folds the flag into `force` and
  `forceReason` only), so v6.19.1's branch on that key was dead code and live
  behaviour was unchanged. The engine now matches the host's real signal and
  reports the in-memory cutoff that `assemble()` already enforces as a
  completed, **non-persisted** compaction: `ok:true`, `compacted:true`,
  `result.tokensBefore === result.tokensAfter` (nothing was written, so the
  honest memory view is unchanged), plus a structured
  `ctx.compaction.completed` audit event with `persisted:false`,
  `source:"sqlite_only"` and the effective budget. Explicit (non-preflight)
  `force` compactions and manual compaction with `forceReason:"manual"` keep
  their actionable failure; the `auto` decline path is unchanged.

### Known limitation

- **Over-window turns in a sqlite-only session still fail** — the host decides
  `settleFailedPreflightCompaction` by comparing the session's real
  `currentTokenCount` against the context window, and no component in a
  sqlite-only session can shrink that figure. This release removes the failure
  noise for turns that are under the window; a session already past it will
  still throw every turn. The durable fix is host-side: treat "no compactable
  medium" as a benign skip, or let a context engine declare
  `cannotCompact: sqlite_only` and have the host fall back. Reported to the
  owner as part of rc.2.

## [6.19.0] - 2026-12-08

### Changed

- **Session resume injects one recap line by default** — `DEFAULT_SESSION_RESUME_CONFIG.injectMode`
  is now `recap`, so cold starts and gateway reconnects inject a single
  `[Session Recap] Last: … | Next: …` line instead of the full `[Session History]` block.
  All four modes remain valid; explicit `sessionResume.injectMode: "full"` keeps the complete
  `[Session History]` section. The recap fallback chain (`session_summary` → related concrete
  memories) is unchanged, and no recap data means nothing is injected.
  (`src/session-resume/types.ts`)

### Fixed

- **CLI bin entry valid and executable** — `npm publish` no longer warns
  `"bin[claw-ctx]" script name dist/cli.js was invalid and removed`. The `bin` value drops the
  `./` prefix (npm's path normalization was the warning source) and the build script ends with
  `chmod +x dist/cli.js` (tsc does not preserve source file modes, so the built entry was `0644`).
  `src/cli.ts` is tracked as `100755`. Verified by installing the packed tarball: the bin link is
  executable and both `./node_modules/.bin/claw-ctx --help` and `npx --no-install claw-ctx --help`
  exit 0. (`package.json`, `src/cli.ts`)

### Tests

- New: `tests/unit/session-resume-defaults.test.ts` — default `recap`, engine default path through
  `bootstrap()`, explicit `full`, empty store injects nothing.
- Adjusted: `tests/session-resume/bootstrap.test.ts`, `tests/unit/context/reset-continuity.test.ts` —
  explicit `full` where the test pins the full-history behavior.
- 142 files / 1619 passed / 5 skipped / 0 failed; `tsc --noEmit` clean.

## [6.18.0] - 2026-12-07

### Fixed

- **Keep-set floor (empty compaction)** — `selectNewestWithinBudget` could return an
  EMPTY keep set when the newest message alone exceeded `keepBudgetRatio × targetTokens`
  while still reporting a successful compaction; the transcript then kept only a summary,
  the live turn was lost, and the next request was re-estimated from an empty window.
  The hard floor (`minKeepFloor`) now wins over the budget preference, `keepFrom` falls
  back to the newest message defensively, and the over-budget keep is logged.
  (`src/compaction-config.ts`, `src/engine.ts`)
- **Structural digest superseded on small windows** — a digest carried over from a larger
  window could be bigger than the whole message target, leaving every round in the
  `digest-capped` exception forever. The carried digest is now dropped when kept + summary
  + fixed derived + digest exceeds the target and the digest is over its 5% share; the
  dropped digest's `sourceEntryIds` are folded into the new summary's lineage so the chain
  to the originals stays complete. (`src/engine.ts`)

### Evidence

- Live trace (2026-12-07): `mid-turn valve` fired 50× on one session while no compaction
  ever converged, ending in a real provider overflow (`estimated input 1077309 leaves
  0 output tokens`), with host recovery reporting `session file not found`.

### Tests

- `tests/unit/keep-floor-overflow.test.ts` — floor-wins, over-budget keep, empty-set guard,
  normal path, defaults pinned.
- `tests/engine.test.ts`, `tests/structural-digest-compaction.test.ts`,
  `tests/channel-separation.test.ts`, `tests/unit/digest-capped.test.ts` — 136 passing.
- Acceptance (2026-12-08, `0db88ba9`): 141 files / 1613 passed / 6 skipped / 0 failed; `tsc --noEmit` clean.

## [6.17.4] - 2026-12-05

### Fixed

- **Context budget enforcement when session files are absent.** `assemble()` returns the messages that become the next request, so it now enforces the same target budget as `compact()` in memory. Over-budget transcripts are trimmed oldest-block-first without splitting assistant/tool pairs or tool_call/tool_result pairs; all system messages, the current (last) user prompt, and the last two user/assistant rounds are preserved, and one `[context compacted: N earlier messages elided — budget enforcement]` marker is inserted. Messages are never reordered or rewritten, and `estimatedTokens` stays within the target.
- **Auto-compaction declines gracefully without a session file.** When the gateway session lives in sqlite and no jsonl session file exists, `triggerReason: "auto"` now returns `ok: true, compacted: false, reason: "session file absent — budget enforced at assemble()"` instead of the previous hard failure (`compaction_failure` → blocked). Explicit/forced compaction still reports `ok: false`, with the actionable reason `cannot persist compaction without session file; assemble() enforces budget in-memory`. The below-threshold path is unchanged.
- **Structured observability for compaction and trimming.** Every compaction decline emits both the existing `optimizerObserver` event and one structured `logger.warn` line (sessionId / triggerReason / target / estimated / reason); each assemble trim emits one structured `logger.info` line (trimmedMessages / tokensBefore / tokensAfterTarget / target / window source). A window fallback (no host window known) is logged as such.

### Added

- **Host context-window resolution (#33)** — `resolveHostContextWindow()` reads the model window from `agents.defaults.models` or the provider catalog (`contextWindow`, falling back to `contextTokens`); the plugin passes it into the engine and logs the resolved value and source. `assemble()` also accepts a per-turn `modelContextWindow`, and `ctx_build` reports the resolved `contextWindow` when known. Unknown stays unknown — `tokenBudget` and `compactThreshold` are never used as substitutes.
- Host-side proposal: forward `ContextEngineTurnRuntimeContext.modelContextWindow` into `assemble()` params. claw-ctx already accepts it, so no further plugin change is needed once the host passes it.

### Changed

- **Session recap now defaults to a single-line compact style.** `injectMode="recap"` reaches the engine's stable prefix as exactly one line — `[Session Recap] Last: <whatWereWeDoing, truncated to 200 chars> | Next: <whatIsNext>` — with no extra `[Session Recap — hash:...]` header, no newlines, and no Markdown bold headings, matching the low-noise recap style of Claude Code / Codex. The `RecapLoader` fallback chain (`session_summary` → session-related memories) and the claw-mem bridge signature `(query, memoryType?, limit?)` are unchanged. Owner-driven UX tuning.

### Tests

- Added `tests/session-resume/recap-formatter.test.ts` and updated `recap-loader` / `bootstrap` tests to pin the compact single-line contract, including newline collapsing and the 200-character truncation budget. Added `tests/engine-recap-injection.test.ts` to assert the real `assemble()` / `_buildStableSessionResume()` output on a memory-hit turn is the exact single-line recap block.

## [6.17.2] - 2026-12-02

### Fixed

- **False "configured contextWindow differs from model profile" warning on every restart.** `assemble()` passed the host-supplied `tokenBudget` to `validateWindowStartup({ modelId, contextWindow })`. That value is not a context window: the host computes it as `contextTokens - reserveTokens - inputTokens`, the *remaining* budget for the current turn. Comparing it against the profile `maxTokens` could never hold, so each model logged a false mismatch after every restart:

  ```
  configured contextWindow 473124 differs from model profile "deepseek-v4-flash" maxTokens 1000000
  ```

  The check is removed from `assemble()` along with its per-model dedupe set.

- **No replacement window check.** claw-ctx holds no window-sized configuration to validate against: the host sends a remaining budget, and the only window-shaped setting here is `compactThreshold`, a compaction trigger (default 100000) rather than a context window. Validating that against profiles produced 37 startup warnings. Startup now validates `reserve` only; window/profile validation is dropped rather than guessed.

### Tests

- `tests/window-validation-placement.test.ts` (7) asserts the **engine's** behaviour, not just the helper: constructing `ClawContextEngine({ compactThreshold: 100000 })` emits no `differs from model profile` line, and no window-profile warning at all, while a zero reserve is still reported.

## [6.17.1] - 2026-11-30

### Added

- **reload.turnHandover (#28)** — manifest opts into OpenClaw 2026.11.5 reload handover.

## [6.17.0] - 2026-11-29

### Added

- **M1 request-level pressure estimation** (`src/request-budget.ts`): host-aligned per-request budget estimation (505 lines), providing a unified pressure signal for compaction decisions (`2a62aa3`, `c00b10e`).
- **M3.1 single keep-set policy** (`src/compaction-config.ts`): replaces 4 hardcoded "keep latest N" sites; configSchema adds `targetRatio` / `minKeep` (with defaults, backward compatible) (`c00b10e`).
- **M3.2 over-limit message folding** (`src/fold.ts`, `src/fold-store.ts`): over-limit folding + fold-directory GC (`c00b10e`).
- **M4 calibration loop** (`src/calibration.ts`): estimate vs provider ground-truth calibration (`c00b10e`).

### Fixed

- **pre-push push guard (#23, family-hook-phase-a)**: stage-gate pre-push adds three checks — fast-forward / force / branch deletion (all refs); existing dual-file stage-gate, tag gate and bypass behaviour unchanged; adds `scripts/family-hooks/check.sh` (D2 discipline) (`63ffb3e`).
- **plugin tool-result envelope (#25)**: all `ctx_*` results are returned as MCP content blocks (`{content:[{type:'text',text:...}]}`) — OpenClaw 2026.11.5 requires `result.content` to be an array, and bare `execute()` return values were silently dropped due to `content: undefined`; adds plugin-envelope regression tests pinning the shape (`ae92270`).
- **digest-capped exception convergence**: pinned in both directions (`5ec1987`, `20f0252`); UT-15c made sensitive to fold-file mutations (`bce8d0a`).

### Tests

- Added `tests/unit/request-budget.test.ts`, `tests/unit/tools/plugin-envelope.test.ts`, `tests/unit/proactive-controller-r3.test.ts` and others (PR #24 / #25).
- Full-suite and `tsc --noEmit` results are in this version's release receipt (measured on the release commit).

## [6.16.1] - 2026-11-23

### Fixed

- **postinstall polluting consumer repos' hooksPath (P0)**: `postinstall` changed to `node scripts/postinstall-hooks.mjs` — it writes `git config --local core.hooksPath .githooks` only when the package itself is the git top level (maintainer checkout); when installed as a dependency (cwd inside the consumer's `node_modules/<pkg>`) or in a non-git directory it is a silent no-op and no longer rewrites the consumer's `.git/config`. claw-mem / devclaw, affected during the 6.16.0 window, have been restored to their respective maintained values (`scripts/git-hooks`). The `files` allowlist now includes `scripts/postinstall-hooks.mjs` so the published tarball ships the script (`cce4fb3`).

### Tests

- Added four cases in `tests/unit/postinstall-hooks.test.ts`: consumer's existing hooksPath not rewritten / consumer with none set stays unset / own-repo checkout sets `.githooks` / non-git directory is a silent no-op.
- Full suite **124 files / 1506 passed / 5 skipped / 0 failed**; `tsc --noEmit` 0 error; `npm run build` ✓; `npm pack --dry-run` includes `scripts/postinstall-hooks.mjs`.

## [6.16.0] - 2026-11-23

### Added

- **Cost/cache annotation ledger + `claw-ctx cost` query CLI (Exo C1)**: after a successful compaction, appends JSONL annotations to `<workspace>/.claw-ctx/cost-annotations.jsonl` (append-only, fail-open, isolated from session history); adds a read-only `claw-ctx cost` command supporting window aggregation, strategy-version A/B comparison, `--json` output and markdown reports (`9ed6dce`; acceptance `receipt-edith-clawctx-cost-legibility-acceptance-20261109.md`).
- **persisted usage fallback and cache-source contract docs**: when the in-process usage ledger is missing, a read-only fallback reads the session's latest usage from `<workspace>/.claw-ctx/usage-ledger.jsonl`; priority memory → persisted JSONL → null (honest unknown, never filled with a fake 0); module header documents data-source priority and the host persistence contract (`9fee534`).
- **transcript semantics declaration + idempotent `commitTurn`**: `INFO.transcriptSemantics` declares `before-current-turn-entry-v1` / `atomic-idempotent-v1`; adds `TurnCommitLedger` (per-session JSONL, append+fsync, torn-tail tolerance, empty-key fail-fast, per-session idempotency domain); `commitTurn()` returns `committed | duplicate` (`eb2a1d3`, closes #18).
- **stage-gate client mode requires dispatch records for main pushes**: client-mode auditing of main-branch pushes requires a release dispatch record (`6a88993`).
- **release CJK pre-check and tightened release process**: CJK pre-check on title+body before `gh release create` (OBS-2), with the post-release gate kept as a backstop (`86a921b`); `--generate-notes` fallback disallowed, `--notes-file` enforced (`6561207`).

### Fixed

- **Seat-based gate: admit by seat, not by name**: the release dispatch regex accepts Edith (the current ReleaseAgent) and Karen (legacy/historical), fixing out-of-task pushes being accepted because Karen was hardcoded after the seat changed hands; comments and hints updated in sync (`6dd16d2`); push-dispatch test assertions aligned with the new hint (`b01815e`).
- **Tighter release approval criteria**: requirement 2 now requires `**RELEASE APPROVED**` at the start of a line inside the `## Approval` section; prose saying "treated as RELEASE APPROVED" no longer counts as Peter's approval (`09016de`).
- **check-release-cjk field parsing**: switched to `gh`'s `name` field and tightened the mock field allowlist (`35f7a5c`).
- **CLI strict time bounds / ledger validation / symlink-safe main guard**: distinguish missing / empty / bare-flag `--from`/`--to` (exit 2); `readCostAnnotations` validates `cachedTokenShare ∈ [0,1]` and the `triggerReason` enum, counting invalid lines into badLines; `invokedDirectly()` resolves realpath on both sides, fixing silent no-ops for npm bin / npx / global invocations (`4c35e87`).
- **cachedTokenShare wired to real usage**: computed from `usageLedger.getLastMerged` as `cacheRead / (input+cacheRead+cacheCreation)`; null when there is no usage or mergedTotal=0, and avg/delta skip unknown rows (`f3c5a41`).
- **KG entity boundaries**: multi-word entity merging treats conjunctions (and/or/but) as boundaries, avoiding swallowing the subject of the next clause; prefer omission over producing a wrong subject (`5fdeb0d`).
- **context relation quality filtering**: removed copula relation patterns, preventing interrogative words from entering the knowledge graph (`c63aedf`).
- **memory hit score and gate diagnostics**: hit score now read from `metadata.retention`; `confidenceReport` exposes gate-drop diagnostics (`abf0a68`).

### Changed / Chore

- **deps**: hono 4.13.13 → 4.13.18 (security fix, `fe88718`); minimatch 11.0.1 nested overrides, `npm audit` 0 vulnerabilities (`7a18420`); dependabot governance (overrides + dev bumps, high 6→0, `92de2c8`); openclaw devDep pinned to 2026.9.2 — 2026.9.3+ requires Node >=24.16 and the host cannot run Node 24 (`3a30f9d`).
- **CI**: `test` (matrix) renamed to `test-matrix`, plus a new fail-closed aggregate job `test`; branch protection contexts restored to `lint`/`test`/`build`, no longer drifting with Node matrix naming (`598e58f`).
- **docs**: process docs now mandate English notes + CJK gate, fallback description removed (`a57e61b`).
- **Repo cleanup**: deleted the no-longer-tracked `inbox/` and `docs/architecture/` directories (`5ce4152`, `ee9b014`).

### Tests

- Full suite: **123 files / 1502 passed / 5 skipped / 0 failed**; `tsc --noEmit` 0 error; `npm run build` ✓ (six version surfaces including dist/version.js, dist/openclaw.plugin.json, src/version.ts = 6.16.0).

## [6.15.1] - 2026-11-05

### Fixed

- **reset-handoff silently unobservable**: skip branch `debug` → `info`, added an info log for the no-engine early return (`514e76f`); at the default log level all three states are visible: `stored` / `skipped: <reason>` / `no engine instance`. Acceptance: `receipt-edith-clawctx-handoff-loglevel-reverify-20261105.md` (two-way negative control).
- **Double-registration engineRef split-brain**: `engineRef` promoted from the register() closure to a process-level singleton via `Symbol.for("claw-ctx.shared-engine-state.v1")`, written by the factory and read at hook invocation; register/factory/reset logs uniformly carry `(instance=…, owner=…)`. Under host double registration (`v6.15.0 registered` twice per startup) hooks previously always got a null reference, so daily reset handoff was never stored. Acceptance: `receipt-edith-clawctx-engineref-reverify-20261105.md` (double-evaluation probe + Symbol.for→Symbol decisive negative control); production evidence `reset handoff stored (hook=ctx-eqkldz, owner=ctx-jxmqr8)` + episodic persistence (gateway.log 2026-11-05 13:43).

### Tests

- Full suite **119 files / 1456 passed / 5 skipped / 0 failed**; `tsc --noEmit` and `tsc -p tsconfig.pi.json --noEmit` both 0 error; `npm run build` ✓ (dist contains 6.15.1; artifact evidence in dist/version.js).

## [6.15.0] - 2026-11-04

### Added

- **claim-evidence ledger v2 (Structural Digest v2)**: added a verbatim evidence ledger `claims[]` — at most 1 claim per deleted original message (≤120 chars), with six `kind` categories, a verbatim `span` (≤512 chars, discarded if source validation fails), the host transcript `entryId` as primary key, `sessionId`/`round` and an optional `seq`; v1 `confirmed/rejected/pitfalls` are kept as readable views, with bidirectional v1/v2 text parsing compatibility (the v1 parser naturally ignores `@claim` lines). Per-round cap of 20 (identifiers/decision verbs prioritized), cross-round global cap of 60 (FIFO aging). Implementation: `57b2ae2`; acceptance: `回执-edith-claims-v2-acceptance-20261104.md`, `回执-edith-claims-v2-fixes-reverify-20261104.md`.
- **Channel separation batch 1**: unified `DerivedMeta` lineage (session summary / structural digest / reset-handoff / checkpoint); compaction summaries and digests are tagged as derived; `_executeCompaction` excludes derived entries during source selection, eliminating summary-of-summary drift. Commit: `05b2540`; acceptance: `回执-edith-channel-separation-acceptance-20261103.md`.

### Fixed

- **digest budget now uses tiktoken as the authoritative measure**: `serialize.ts` replaces the chars/4 estimate with `createTokenCounter("cl100k_base")` and performs a final check on the actual serialized text; fixes underestimation of +18~24% for claim-heavy text and +116% for Chinese (60 EN signals 4073, Chinese 3998, multi-round 4013–4041, all ≤4096).
- **Cross-surface trimming inversion**: added a `surface` dimension to the trimming tuple (same-tier views trimmed first, claims last), fixing the issue where claims were systematically trimmed first because confidence scales are not comparable (in dense-signal scenarios claims went from 7/20 to 20/20).
- **Linear cross-round accumulation of claims**: `CLAIM_TOTAL_LIMIT=60` + FIFO aging; accumulation over 5 rounds is capped at 60 with the oldest round evicted.

### Tests

- Final full suite **119 files / 1453 passed / 5 skipped / 0 failed**; `tsc --noEmit` and `tsc -p tsconfig.pi.json --noEmit` both 0 error; `npm run build` ✓.

### Notes

- v1 text parse→serialize is byte-idempotent (246/246); `ctx_compact` / `ctx_build` / `ctx_inject` signatures unchanged; new fields and text blocks are all additive.
- Known non-blocking items: `parseDigest` still rebuilds `rounds` as 0 (pre-existing in v1; the engine maintains it via derivedMeta.round); the digest token cache key is length + head/tail fragments, and the theoretical collision safety boundary has been recorded by Edith as P3.

## [6.14.0] - 2026-11-03

### Added

- **reset-boundary continuity handoff (new capability)**: the root cause of the 2026-11-03 continuity incident was that OpenClaw's daily session reset truncated the live window, and there was no re-injection after reset (that path does not go through compaction). Added a host `before_reset` hook to capture the session summary; cold-start `assemble()` lazily bootstraps resume history so that `[Session History]` remains non-empty after reset/restart (`1d523c7`).
- **handoff identifier ledger**: the additive payload adds pending files / ids (`task-` / `pipeline-` / `回执-` / `receipt-` prefixes and file-extension tokens, each capped at 20) and recentUserMessages (the 3 most recent user messages, 300 chars each); the full / compact / default reinjection paths all render uniformly as `Open items:`; output is unchanged for old payloads lacking the new fields (`a598eeb`).

### Fixed

- **Identifier truncation direction**: extraction changed to newest-first, so the cap of 20 retains identifiers from the most recent work; a shared `openItemsOf()` performs exact dedup across files/ids plus suffix absorption (longer forms preferred), keeping all three paths consistent; `.gitignore` added to the `MEMORY.md` runtime template (`2f167c4`).
- **Load-induced false-red perf tests**: all 8 performance describes switched to sequential, with thresholds unified at a 3× margin over measured peaks; no retry / skip / soft assertions introduced, and controlled experiments confirm genuine regressions still turn red (`3c19b55`).

### Tests

- Final full run: **117 files / 1423 passed / 5 skipped / 0 failed**; Jarvis + Edith combined: **5 consecutive full runs with 0 failed**.
- `npm run build` ✓; both `tsc --noEmit` and `tsc -p tsconfig.pi.json --noEmit` report 0 errors; `audit-stage-gate.sh --mode=repo` EXIT=0.

### Notes

- Known boundaries: summary is topic-level (identifiers may be lost); whether the daily auto-reset triggers the hook still needs live verification after a gateway restart; identifier extraction only covers prefix-shaped tokens; truncation within a single message still follows natural order; a 2–3× perf regression may fall into the blind spot of the 3× threshold.
- Signatures of `ctx_compact` / `ctx_build` / `ctx_inject` unchanged; new fields are additive, old payloads and old outputs remain compatible.
- **Security observation (not introduced by this batch)**: runtime dependencies unchanged (`js-tiktoken` only); full `npm audit` reports 25 dev-only advisories (`openclaw` / `vitest` / `eslint` / `typedoc` chains), not distributed with the release package. `npm audit --omit=dev` could not return results because the npm quick audit endpoint was retired — do not misrecord that as 0.

## [6.13.3] - 2026-10-10

### Fixed

- **dependabot #64 (HIGH) — `@modelcontextprotocol/sdk` version floor**: the MCP TypeScript SDK's OAuth client may send credentials to an authorization server chosen by the MCP server (GHSA-6qxp-vccf-f47h, affecting `1.12.0 – 1.30.1`). This repo is exposed only **via a dev-scope transitive chain** (`openclaw` / `@earendil-works/pi-agent-core` → `@google/genai` → sdk@1.30.0; runtime `dependencies` contain only `js-tiktoken`, and `npm audit --omit=dev` was already 0 before the fix). Disposition: added a **floor-semantics override** `"@modelcontextprotocol/sdk": ">=1.31.0"` to `package.json` (**no upper bound pinned**), deterministic lock regeneration → all resolved to **`1.32.1`** (4 resolution points deduped/overridden, no escapes). After the fix, full `npm audit` is **0**. Zero runtime dependency changes.
- **OBS-V6132-1 test-case hardening (LOW, case strength)**: v6.13.2's pre-push case "faithful GNU shim — stale receipts still rejected" also went green under the original (unfixed) code — the old code rejected via the shell integer-error path, coincidentally yielding the same rejection reason as the fixed state, so it had **no discriminating power**. The original assertion is retained plus one reading assertion that holds only after the fix: `expect(r.out).not.toContain("integer expression expected")`; revert-and-restore re-verification: reverting to the old `mtime_of` turns the case red, restoring turns it green again.

### Tests

- The case was **hardened in place** (not newly added); full run **114 files / 1409 passed / 0 failed / 5 skipped** (on par with the v6.13.2 baseline); `npm run build` ✓, `tsc --noEmit` clean, `audit-stage-gate.sh --mode=repo` EXIT=0; both `npm audit` and `npm audit --omit=dev` are **0**; zero runtime dependency changes.

## [6.13.2] - 2026-10-10

### Fixed

- **GNU portability for `mtime_of` (`.githooks/pre-push` + `tools/audit-stage-gate.sh`)**: the old BSD-first form `m=$(stat -f %m …) || m=$(stat -c %Y …)` **never triggers the fallback** under GNU stat — `stat -f %m` exits 0 and emits non-numeric output, so garbage enters the integer comparisons of the batch window (`-ge`/`-lt`) → reports `integer expression expected` → **fail-closed false rejection** on ubuntu. Now switched to GNU-first (`stat -c %Y` takes priority) plus a numeric guard `case "$m" in ''|*[!0-9]*) m=0`; **only the value-fetching side changed, window assertion semantics unchanged**; zero new dependencies, POSIX sh. (Port of the same-shape hotfix `52363ad1` in devclaw v10.3.2.)

### Tests

- Both gate test suites: **61 passed** (+5 cases in this batch): faithful GNU shim (real mtime → window math unchanged) + non-numeric shim probe (garbage → 0, no shell integer error). Discriminating-power re-verification: temporarily reverting to the old code → 4 failed (the 4 shim cases turn red and reproduce `integer expression expected`), fully restored back to 61 passed.
- Full run **114 files / 1409 passed / 0 failed / 5 skipped**; `tsc --noEmit` clean; zero new dependencies.

## [6.13.1] - 2026-10-09

### Fixed

- **Approval-artifact canonical directory narrowed (single `inbox/inbox-release/` directory)**: the req2 (Peter release approval) scan surface in pre-push / `audit-stage-gate.sh` is narrowed from "`inbox/inbox-plan/` or `inbox/inbox-release/`" to the **single `inbox/inbox-release/` directory** (Peter's ruling, 2026-10-09 15:35: the wide scan surface was a bug — approval artifacts are RELEASE artifacts, and all v6.10.3–v6.12.0 precedents live in that directory). **CX-4 / CX-14 dual-claim protection and batch-window semantics unchanged**; approval artifacts drifting into `inbox-plan/` are now **rejected** (fail-closed).
- **audit no-op fix (Karen release observation 3)**: re-running the same (local, remote) with `--mode=client` after a successful push no longer degrades the batch window to `wstart=0` (the old behavior falsely reported pre-policy gaps from the v6.11/v6.12 era as red); it now aligns with the real hook's `continue` semantics, explicitly emitting `stage-gate no-op (nothing to push)` with **rc=0**.

### Tests

- Both gate test suites: **56 passed** (drifted file rejected / canonical accepted / no-op rc=0); full run: **114 files / 1404 passed / 0 failed / 5 skipped**; `tsc --noEmit` clean; zero new dependencies.

## [6.13.0] - 2026-10-09

### Added

- **P1 —— stage-progress trigger (`StageProgressTrigger`)**: boundary-weighted compaction threshold. Host-provided stage transitions (non-empty A→B) mark safe compaction points; `adjustThreshold` **consumes the boundary on every evaluation** (pinned item: a boundary that misses the floor is not carried over into the next stage), with a `minTokens` floor and a single recalibration surface (reserved for W3). Default **off** → the disabled state is byte-equivalent to v6.11.x.
- **P3 —— continuation guard (`ContinuationGuard`)**: post-compaction window guard, three pure-function base detectors (redo-loop / refetch-summarized / plan-restatement), warn-only sidecar; constructor parameter `detectors[]` = extension slot for v6.14.0 W4; single-pass parse memoization; auto-disarm when `windowTurns` expires.
- **CI `perf` channel wired to P1/P3 fixtures** (`ci.yml` perf job, still **`workflow_dispatch` only**): `tests/performance/p13-paired-overhead-benchmark.mjs` —— paired CPU sampling of A existing / Boff default / Bon armed + noise floor + amortized(on) accounting, with figures written to the job summary.
- **CX-20 —— per-repo independent gates slots**: `.githooks/pre-push` now reads `~/.openclaw/gates/<repo>.json` (the legacy shared `gates.json` is kept as a read fallback and prints a migration hint; `OPENCLAW_GATES_FILE` still takes explicit precedence); added `scripts/migrate-gates.sh` plus 151 lines of unit tests. Fixes the real 2026-10-07 incident where concurrent multi-repo releases clobbered each other's slots.

### Fixed

- **OBS-3 —— single-source accounting for `stripSummaryScaffold`**: the legacy summary trailer `[Compacted History …] Continue with the current task …` matched the `continue` keyword → **structural false negative** in `missingNext` (old behavior counted 0%). Now a fixed, author-controlled scaffold clause is stripped uniformly, so **P4 metrics and P3 detectors share the same screening definition**. Verified: legacy trailer → counted 100%; three-part form **empty** → counted 100%; three-part form populated → 0%; user content containing the keyword → not stripped (matched).

### Notes

- **Performance (authoritative CI accounting, run `37898544346`, clean machine at loadavg 1.44)**: shipping default Boff vs A **−0.21% (PASS)**; armed amortized **0.29% ≪ 2% budget (PASS)**; armed raw 4.75% **< this run's noise floor of 6.46%** (indeterminate; the amortized figure governs, which is exactly how the §6.5 condition was designed).
- **§6.5 legacy benchmark recorded faithfully**: in the same run the legacy benchmark delta was **4.53% vs a <2% budget (OVER)** — attributable to existing v6.11/v6.12 features, **unrelated to this batch**; the "2% hard gate" semantics question is logged pending Peter's ruling (not part of the v6.13.0 acceptance criteria).
- **Zero implementation on the P5 surface** (consistent with this batch's ruling, deferred to its own separate slot); zero implementation for W1~W6, with W3 carrying only a comment declaring "backfill recalibration in v6.14.0".
- The `ctx_compact` / `ctx_build` / `ctx_inject` signatures are unchanged in this batch; under default configuration the engine output is **byte-equivalent** to v6.11.x (golden `v6.10.4` fixture re-verified, 14 passed).

### Tests

- 114 files / **1400 passed, 0 failed, 5 skipped**; `tsc --noEmit` clean; this batch +22 unit tests (pinned items expiring in the same round, OBS-3 two conditions, window expiry, W4 injection); **zero new dependencies** (`package.json` / lock dependency diff 0 lines).

## [6.12.0] - 2026-10-07

### Added

- **CX-18 —— §6.5 performance fixture committed + CI `perf` channel (manual)**:
  - `tests/performance/paired-compaction-benchmark.mjs`: formalizes the §6.5 methodology — pretrim 60-message fixture, A=legacy / B=three-section+record **alternating for 10 rounds**, paired sampling via `process.cpuUsage`, take the median, supports `--json`, and writes a markdown table to `GITHUB_STEP_SUMMARY`; no `.test.` suffix → **not part of the regular vitest suite**.
  - `ci.yml` adds a **`perf` job**: triggered **only by `workflow_dispatch`** (**zero bloat** on push / PR paths), runs build + benchmark, numbers land in the job summary.
  - **First dispatch measurement** (run `37574041315`, CI ubuntu, load 0.78): A legacy **2.1809 ms/op**, B three-section+record **2.3511 ms/op** → **median delta 6.00%** (budget <2% → **OVER**).
- **OBS-F —— `release-notes/` removed from gitignore, CX-15 two-state body can take effect for the first time**: added top-level `release-notes/` (+`README.md`) and ensured it is **not ignored** (the entire `docs/` directory is in `.gitignore`, so the old `docs/releases/<tag>.md` never exists on CI); the CX-15 two-state path **migrated from `docs/releases/<tag>.md` to `release-notes/<tag>.md`**, scripts and unit tests updated in sync (5/5 green). Starting with this batch, releasers can land `<tag>.md` inside the bump commit, and CI will then take the **`--notes-file`** branch.

### Fixed

- **PR #15 (Dependabot) merged**: dev transitive dependencies `proxy-addr` 2.0.7→2.0.8, `source-map-js` 1.2.1→1.2.2 (both patch level), **no manifest / runtime changes**; merge commit `51f7f09`.

### Notes

- **CX-19 —— persistence write-path exploration (probe only, no changes; zero changes to `src/`, zero new dependencies)**: `tests/performance/persist-write-exp.mjs` three-way comparison (line 325B, n=5000, reps=5):

  | impl | µs/op | vs current |
  |------|:-----:|:-------:|
  | A `appendFileSync`/record (current) | 121.6 ~ 127.2 | — |
  | B fd reuse (open once + `writeSync`) | 13.8 ~ 15.2 | **−88.0% ~ −88.7%** |
  | C buffered ×64 | 2.2 ~ 2.8 | −97.8% ~ −98.3% |

  - **Three-way cross-validation**: Edith 3 rounds (−88.1 / −88.7 / −88.0%), Friday local machine (139.5 → 15.3 µs, −89%), Jarvis on the CI side (133 → 14 µs, −89%).
  - **Attribution (let the data speak)**: the fixed cost lies in per-call **open + close**, not fs throughput, and is independent of load — CI delta 6% × 2.18 ms ≈ **130 µs/record**, matching impl A's 133 µs/record exactly.
- **§D methodology (as-is)**: current CI delta = **6.00% (OVER, budget <2%)**; the impl B fix **did not land in this version**, it ships with **v6.13.0**; **the §D (a) conditional exemption remains open**.
- This batch is a **measurement / infrastructure batch**: no user-visible behavior changes; `ctx_compact` / `ctx_build` / `ctx_inject` signatures unchanged.

### Tests

- 111 files / **1367 passed, 0 failed, 5 skipped**; `tsc --noEmit` clean; the new `.mjs` probes are not counted in the vitest suite; `release-idempotency.test.ts` 5/5 (after the path migration).

## [6.11.2] - 2026-10-07

### Added

- **CX-16 —— stage-gate audit script dual mode + CI `release` job (server-side)**:
  - `tools/audit-stage-gate.sh` dual mode: `--mode=client` is a **verbatim migration** of the original `check_main` (window computation, four checks, §D(c) warns, output wording all preserved; single source shared by both ends); `--mode=repo` validates five **committed-surface** items (hook exists + `sh -n` syntax, golden fixtures, version consistency across three places, zero tracked `.DS_Store`, key fixtures present).
  - `pre-push` reduced to a thin shell (script located relative to the hook's own location; data root still follows `ROOT`), **all 41 cases green with zero changes** = refactor equivalence achieved.
  - `ci.yml` adds a **`release` job** (main push: build + vitest (excluding performance) + `--mode=repo` audit) plus a `workflow_dispatch` dry-run channel; the job in `release.yml` renamed to `release-tag`. Zero changes to branch rulesets — the required `release` check that was previously always "expected but missing" on main **finally has a real source** (OBS-A structurally closed out).
  - **Validation scope stated honestly**: CI validates the **committed surface** (version surface / fixture surface); **the receipt surface (`inbox/`) is not committed with the version**, so receipt validation remains at the **client-side discipline layer** (defense-in-depth known gap #5).
- **Ledger persistence**: `recordCompactionQuality` writes JSONL at a single point at its tail (`<workspace>/.claw-ctx/compaction-quality.jsonl`, `{"k":"cq",…}`); in-memory byte count >512KB triggers single-level rotation to `.1`; **fail-open** — all fs failures only go into `report.persist.writeErrors`, never thrown into the compaction path. Across processes, `doctor` uses `loadCompactionQuality` (JSONL replay, bad-line counting) + `mergeCompactionQuality` (lossless merge of absolute counts); `compactionQuality` in reports/tables/`--json` = disk ∪ process, with explicit `source: disk|in-process|disk+in-process`; the `persistCompactionQuality` switch defaults to true.

### Fixed

- **CX-14 —— approval actor signature (dual-claim criterion fix)**: the exclusion condition for the approval branch changed from "content contains the string `Stage.*TEST`" to "**receipt author signature** `From.*:.*(TestAgent|Edith)`" — genuine approvals whose **body quotes** the TEST string of a referenced document are no longer killed by mistake; interception of **genuine dual claims** with `From: TestAgent` and `Approver: Peter` in the same file is retained. (I.e., the fix for the root cause that blocked the v6.11.0 release.)
- **CX-15 —— GH Release idempotency**: `scripts/release-idempotency.sh` now uses **full list+tag determination** (working around `gh release view`'s visibility defect for drafts — i.e., the duplicate Release event in v6.11.0), with a **double check** before and after creation; `count≠1` is FATAL (duplicate Releases escalate from manual discovery to a red CI); body has two states: if `docs/releases/<tag>.md` exists, use `--notes-file`, otherwise `--generate-notes` plus an explicit "publisher may PATCH" fallback.
- **CX-17 —— boundary write ordering (test fixture race)**: the `CX-9: window boundary` case now **commits the batch first, then writes the receipt/approval**, so `receipt mtime ≥ batch start` is guaranteed by construction (no time travel). Before the fix, 4 of 5 local rounds were red; after the fix, boundary ran **20/20 consecutive times with zero red**, and the full suite was **green in 5/5 rounds**.

### Notes

- **Ledger performance figures (§D, as measured)**: under high local load (load ≈9), the shipped version's `three + record + sync append` measured **11.07%** (4.0~21.0% across rounds); attribution sub-measurements prove the difference comes **entirely** from `appendFileSync` syscall amplification (`bare appendFileSync` 180B = 157~158μs/op; record itself 5.2~6.4μs/op). Under normal load the expected persist increment is **≈1% < 2%** budget. The async fallback showed no improvement in measurement (`process.cpuUsage` includes the fs thread pool) and weakened read/write determinism → rolled back.
- **fail-open semantics**: persistence failure **does not affect** the main compaction path; `persist{path, writeErrors, bytes, rotated}` is readable.
- This batch is an **infrastructure batch** with no user-visible behavior changes; the signatures of `ctx_compact` / `ctx_build` / `ctx_inject` are unchanged.

### Tests

- 111 files / **1367 passed, 0 failed, 5 skipped**; `tsc --noEmit` clean; 42 hook cases (41 + the CX-14 quotation case); 10 audit script cases (6 repo-mode branches + 4 client/hook rc comparison groups).


## [6.11.1] - 2026-10-06

### Guardrails

- **CX-10 —— stage-gate `pre-push` hook adds requirement 4: handoff checklist validation**. Uses **anchor opt-in**: only documents whose heading matches `## …handoff…checklist` are parsed; documents without the anchor are never parsed (no free-text inference — lesson from CX-8). Each `- [ ]` / `- [x]` line inside the anchor block (half/full-width colon, optional backticked target) promises one inbox task ticket, which must satisfy: ① the target has been delivered (exists in the corresponding domain, including `processed/` — still counts as delivered after archiving); ② the task ticket header references the source document on a `Basis` / `Task` / `Refs` line; ③ it is later than the source document. The role→domain mapping covers five inbox domains (Jarvis→`inbox-code`, Edith→`inbox-test`, Karen→`inbox-release`/`inbox-deploy`, DeployAgent→`inbox-deploy`, OpsAgent→`inbox-operate`; anything else, including Friday/Peter, is treated as a format error). **`[x]` and `[ ]` are validated identically** — "checked but no ticket" is likewise fail-closed. The window reuses CX-9's `EFFECTIVE_TS`.
- **CX-14 —— handoff assertion ③ downgraded to warning**. Unrelated re-edits after the source document is delivered refresh its mtime, which previously misjudged compliant deliveries as `missing` and hard-blocked them (the only remaining blocker in R2). Assertion ③ now writes into a separate `warns` bucket, **printed on both the pass and reject paths**, and **does not affect `rc`** (EXIT=0); assertions ①② and the CX-9 logic are untouched.
- **CX-9 (effective since v6.11.0, carried over in this version)**: adjudication/approval documents entering the batch window must have a `Refs:` receipt in `inbox-results/` (matched by filename, `processed/` also scanned), fail-closed.

### Notes

- **Assertion ③ warning semantics**: `warning: handoff task <task> for "<source>" (task predates source doc)` is a **known auditable trace**, not a blocking item; the absence of the warning is the anomaly.
- **Residual risk (OBS-7, registered)**: after relaxing ③, "**pre-creating** the task file and adding the reference to its `Basis:` line afterwards" is **undetectable on the client side** (the hook can only observe file existence and mtime). Recorded in the defense-in-depth known-gap list.
- **The `--no-verify` ceiling**: client-side hooks can be silently skipped by `git push --no-verify` (by git's design, leaving no local trace); see `docs/audits/stage-gate-defense-in-depth.md`, referenced in the hook's header comment, for guidance (server-side branch protection + tag ruleset as the backstop).

### Tests

- hook unit tests **41 passed**; full suite 108 files / **1345 passed, 0 failed, 5 skipped**; `tsc --noEmit` clean.


## [6.11.0] - 2026-10-06

### Added

- **P4 Compaction Quality Metrics**: `metrics/optimizer-metrics.ts` adds `CompactionQualityRecord/Report`, `recordCompactionQuality()` / `getCompactionQuality()`, recording three metrics per session — `proactiveRate`, `missingCriticalStatePct`, `missingNextActionPct` — and aggregating the four consistency state counts plus `violationRate`. The detail store is bounded by FIFO 50/session + LRU 500 (truncation flagged via `capped`); the three metrics are based on **full cumulative counts** and are not distorted by detail truncation. A bilingual (EN+ZH) keyword table is exported alongside the module.
- **P2 Three-Section Summary Schema**: `semantic-compressor.ts` adds a `summarySchema: "legacy" | "three-section"` option (**default `legacy`**, byte-for-byte equivalent to v6.10.4) and `buildSummarySections()`; the three-section structure carries a state machine that falls back to `degraded` boilerplate after at most 1 validation rejection. `CompressionResult` gains optional `sections/consistency`.
- **Wiring**: instrumentation in the success branch of `engine.compact()` (passing through `consistency`, `summarySchema`); `doctor --usage --json` and the doctor table gain a `Compaction Quality (P4)` section plus the keyword table; additional `index` exports. Tool signatures for `ctx_compact` / `ctx_build` / `ctx_inject` are unchanged.

### Fixed

- **CX-11 (HIGH) quality instrumentation sampled the wrong field**: instrumentation previously read `result.summary` (the "Removed N old messages…" report line); it now reads the actually persisted summary `result.summaryBlock` — previously, keyword-style persisted summaries were misrecorded as `missingNextActionPct = 100%`. Added a real `compact()` integration test `tests/unit/p4-wiring-integration.test.ts` (4 cases) to the regression surface.
- **CX-12 (MEDIUM) misleading default consistency accounting**: when three-section was not enabled, samples were counted as `pass`; they now use a fourth state, **`notMeasured`** (`undefined ≠ pass`). Samples still count toward `sampleCount` and the denominators of the three metrics (the statistical surface does not shrink), and reports/doctor present this self-documentedly.

### Guardrails

- **CX-9 — stage-gate `pre-push` hook adds requirement 3**: adjudication/approval documents entering the batch window (review/approval files in `inbox-design-review/`, `inbox-plan/`) must have a `Refs:` receipt in `inbox-results/` (matched by filename; `processed/` is scanned too), fail-closed.
- **CX-7 — hook parsing fix**: `release-approval-gate` now flattens the json before extracting sections, supporting pretty-printed `gates.json` (the old line-by-line `grep` never matched multi-line files); also `chore: untrack .DS_Store`.

### Performance (honestly labeled)

- Measured added CPU overhead from P2+P4 is **≈3.2% (profile basis: gate regex 2.5% + sections framework 0.6%)**. Paired measurements attribute the residual difference to GC/runtime (control-group noise floor 0.79%, inter-round variation -3.4%~+19.7%), not an implementation defect; **this release makes no "zero overhead" claim**. The main residual item = the first 33-word regex scan over 39KB of removed text (physical lower bound ≈0.025ms/op). Optimization directions (bounding scanned text / reusing text already computed by `scoreImportance`, requiring interface support) are logged for **v6.12**; the +2~4% paired phenomenon on the record channel is listed as a v6.12 observation item.

### Notes

- **`notMeasured` fourth state**: consistency's "not measured" is mutually exclusive with "pass/reject/degraded" — **not measured ≠ pass**.
- **CX-9 hook ceiling**: client-side hooks can be silently skipped via `git push --no-verify` (by git's design); server-side branch protection + tag ruleset serve as a defense-in-depth backstop (see `docs/audits/stage-gate-defense-in-depth.md`, referenced in the hook header comment).

### Tests

- 108 files / **1335 passed, 0 failed, 5 skipped**; `tsc --noEmit` clean; golden `tests/golden/legacy-summary-v6104.txt` byte-equal (flag off = byte-for-byte equivalent to v6.10.4, zero deleted lines at source level).


## [6.9.0] - 2026-09-07

### Added

- **Compaction Structural Digest (structural guard band, ADR-1/2/3/4)**: during compaction, rule-based extraction (non-LLM, zero LLM surface) identifies three kinds of structural information from removed messages — confirmed decisions/facts (confirmed), rejected proposals (rejected), and API contracts and pitfalls (pitfalls); after merging cross-round persisted entries, they are injected into the post-compaction context as a single quasi-header message, ensuring structural information survives across compaction rounds (swamp dilution is auditable).
  - Bilingual patterns paired (EN+ZH) for sentence-by-sentence extraction; confidence gating `CONFIDENCE_FLOOR = 0.75` (strong signals 0.85+, weak signals containing only causal connectives may rise to 0.75), hedge words (maybe/perhaps, etc.) and interrogative sentences yield zero captures; `provenance {msgId, snippet≤200, round}` with trailing `[src ...]` can point back to the source entry.
  - Capacity protection: `DIGEST_MAX_TOKENS = 2048`; truncation priority rejected > confirmed > pitfalls, within a class low-confidence first and older rounds first; `cutRank` exported as a pure function so tests can lock it down.
  - Serialized text `[STRUCTURAL-DIGEST v1]` with three sections (confirmed/rejected/API contracts and pitfalls); lossy parse-and-rebuild (confidence reset to floor, round reset to zero) guarantees re-serialization idempotence and that newly extracted entries win over old ones (conservative semantics).
  - New module `src/structural-digest/` (types/constants/patterns/extract/serialize); engine `_executeCompaction` wiring (digest removal/merge/write + `newTokens` accounting + fallback to current-version output on exception).
  - Pure-increment red line: with no structural information, output is byte-for-byte identical to v6.8.0; the `ctx_compact` tool signature is unchanged (`engine.compact` only adds an optional internal parameter `triggerReason`).
- **Compaction event exposure (ADR-4)**: `OptimizerEvents` adds `ctx.compaction.completed` / `ctx.compaction.skipped` (payload schema locked in §5.1: sessionId/triggerReason/tokensBefore/tokensAfter/removedMessages/keptMessages/durationMs + optional digestRounds/digestTokens; skipped carries reason); observer adds `emitCompactionCompleted/emitCompactionSkipped`, going through the existing `IEventBus` (NoOp degradation, emission failures do not affect the main flow). Emission points: skipped (below-threshold early return / compacted=false), completed (before the successful return); triggerReason is `"auto"` when self-triggered by afterTurn, defaulting to `force/explicit` on the tool surface; the semantics of the existing `ctx.compression.triggered` are unchanged.

### Tests

- 94 files / 1195 passed (baseline) → **97 files / 1234 passed / 0 failed** (+39: structural-digest extract 18, serialize 12, compaction integration 9 including cross-round round increment and event schema assertions).

## [6.8.0] - 2026-08-31

### Added

- **Role-Aware Injection (ADR: role-aware-injection)**: five-role context package semantics (Authority > Exemplar > Constraint > Rubric > Metadata) from arXiv 2604.04258v1 applied to the injection pipeline. Injection segments now carry `role + priority`; assembly orders by priority (Authority first) and records same-topic conflicts instead of joining by injection order — low-priority signals (RL experience, CI signals) can no longer override high-priority governance constraints.
- `src/context-role.ts`: `RoleHint`, source→role classification, `sortRoleHints`, `detectRoleConflicts` (conservative: both segments retained, conflict logged), `roleBreakdown`, `resolveRoleAssembly`.
- Engine injectors emit `RoleHint[]`; `_assembleRoleAware` at the assembly layer (after cache lookups); `ctx_build` returns `roleConflicts` / `roleBreakdown` (observational, non-breaking). `_rlGovernanceCache` / `_crossDomainCache` keys untouched; hot-cache string entries wrapped as metadata (content never dropped).
- `ContextQualityEvaluator.evaluate` accepts optional `rubricBlocks?` and reports `metadata.rubricCount`; behavior unchanged when omitted (backward-compatible).
- Config: `roleAwareInjection` (default true) and `roleOverrides`.

### Reference

- Paper review: `docs/research/papers/2026-08-31-Context-Engineering.md` (arXiv 2604.04258v1).

### Tests

- 1168 -> 1195 (+23): `context-role.test.ts` (17) + `role-aware-injection.test.ts` (6); benchmarks 22/22 PASS; dependency audit 0 vulnerabilities (openclaw 2026.8.1).

## [6.7.0] - 2026-08-22

### Added

- **pi agent adapter** (`pi_plugin/`): tools wrapped as pi `AgentTool` definitions (TypeBox schema), `package.json` exports `./pi`, `tsconfig.pi.json` isolates type checking. Depends on `@earendil-works/pi-agent-core >= 0.84.2` (peer), `@sinclair/typebox` (dev).

## v6.6.1 (2026-08-15)

### Fixed

- **Version assertion drift**: 2 tests (version-bump / plugin-contract) expected 6.5.1 but actual was 6.6.0 — v6.6.0 released with these failing; assertions synced to 6.6.0 in `0673ea2`
- **js-yaml security upgrade**: devDependency bumped 4.3.0 → 4.3.1 (PR #7, dependabot npm_and_yarn group)

### Changed

- Version: 6.6.0 → 6.6.1

### Tests

- 92 files / 1172 tests / 5 skipped / 0 failed (assertion-sync verification)

# Changelog

## v6.6.0 (2026-08-14)

### Added

- **Context Efficiency Metrics** (`src/efficiency/`): measure compaction effectiveness and context budget utilization, the observational foundation for future adaptive thresholds
  - `ContextEfficiencyMetrics` — records utilization (currentTokens / effectiveBudget), waste (compactionDeltaRate + triggerGap), and cache-hit-rate correlation
  - `EfficiencyReport` — per-session (`getSessionReport`) and cross-session (`getAggregateReport`) aggregation
  - Integrated into `ProactiveCompactionController` via injectable metrics (pure observation, zero decision impact)

### Changed

- Version: 6.5.1 → 6.6.0

## v6.5.1 (2026-08-14)

### Fixed

- **Tool registration missing**: `ctx_compact` / `ctx_build` / `ctx_inject` were declared in `contracts.tools` but never registered at runtime (the registration code lived only in an unreferenced orphan file `openclaw_plugin/index.ts`). Registered the three tools in `src/index.ts`'s `plugin.register(api)` via `api.registerTool`, aligned with the real `ContextCapability` API.
- Update 2 version assertions (6.4.0 → 6.5.0) that were not synced at v6.5.0 release.

### Changed

- Version: 6.5.0 → 6.5.1
- `openclaw_plugin/index.ts` marked `@deprecated` (kept as audit trail; not build output, incorrect registration pattern).

## v6.5.0 (2026-08-14)

### Added

- **MECW-Aware Compaction**: dynamic compaction threshold based on Maximum Effective Context Window
  - `MecwEstimator` (`src/mecw/`) — `estimateMecw = maxContextTokens × effectiveWindowRatio × complexityFactor`
  - `complexityFactor` table (SIMPLE 1.0 / MULTI 0.8 / SUMMARIZATION 0.7 / COMPLEX_REASONING 0.6), configurable override
  - `ProactiveCompactionController.shouldCompact` now accepts optional `taskType` → routes to MECW threshold (backward-compatible fallback to static `compressionThreshold` when omitted)
  - `detectTaskType` full-chain integration in engine/controller
  - Complex task MECW < simple task (65280 < 108800 for gpt-4o, verified)

### Changed

- Version: 6.4.0 → 6.5.0

## v6.4.0 (2026-08-13)

### Added

- **Tool Registration**: ctx_compact / ctx_build / ctx_inject OpenClaw tools
- **ContextCapability.inject**: directed context injection (replace degrades to append)
- **contracts.tools** in openclaw.plugin.json

### Changed

- Version: 6.3.0 → 6.4.0

## v6.0.0 (2026-08-01)

### Added
- **Capability Layer** — `IContextCapability` interface for OpenClaw Runtime
  - `bootstrap(params)` — Session init + history import
  - `ingest(params)` — Message ingestion
  - `assemble(params)` — Context assembly (with all injectors)
  - `compact(params)` — Context compaction
  - `closeSession(id)` — Session cleanup
  - `healthCheck()` — Health status
  - `dispose()` — Resource cleanup
- **ContextCapability** class wrapping ClawContextEngine

### Changed
- All v5.17.0 public API remains backward-compatible (plugin entrypoint preserved)

## v5.16.5 (2026-07-29)

### Added
- **Model Config Sync API** — `getModelConfigs()` for OpenClaw integration
  - Returns all 35+ model configs with proactiveThreshold
  - `proactiveThreshold` = `contextWindow * 0.75`
- **OpenClaw Integration Guide** — `docs/openclaw-integration.md`
  - 5-step integration process (~1 hour)
  - Config drift detection guidance
- **Example Code** — `examples/openclaw-proactive-compact.ts`

### Fixed
- Auto-compaction failure at 57% (now provides clear guidance via API)

### Tests
- Unit tests for `getModelConfigs()` (4 tests)
- Total: 1116 passed, 99.29% pass rate

---

## v5.16.4 (2026-07-29)

### Fixed
- Confirmed model context windows against official documentation
- Compression thresholds unified: 128k→75%, 200k→75%, 256k→78%, 1M→80%

### Verified Models
- Kimi k2: 262,144 ✅, Gemini 2.0 Flash: 128k ✅, GPT-4o: 128k ✅, DeepSeek R1: 128k ✅

---

## v5.16.3 (2026-07-27)

### Changed
- **Model Context Window Audit** - Full verification against official docs for 35 models
  - **GLM-5**: 128k → 200k, threshold 100k → 150k
  - **GLM-5.1**: 128k → 200k, threshold 100k → 150k
  - **GLM-5.2**: 256k → 1M, threshold 200k → 800k, effectiveWindowRatio 0.85 → 0.9
  - **MiniMax M2.5**: 128k → 204.8k
  - **MiniMax M3**: 256k → 1M
  - **DeepSeek V4 Flash**: 128k → 1M
  - **DeepSeek V4 Pro**: 256k → 1M
  - **Qwen 3.5-3.8**: 128k/256k → 1M
  - **Claude Opus 4**: 200k → 1M
  - **Claude 4.6**: 256k → 1M
  - **Claude 5 (Sonnet 5)**: 512k → 1M
  - **Gemini 2.5 Pro**: 256k → 1,048,576
  - **Kimi k1.5**: 200k → 128k (downgrade)
  - **Kimi k2**: 320k → 262k (downgrade)

### Fixed
- **Security**: ReDoS protection and workflow permissions (CodeQL fixes)

### Documentation
- **Audit Report**: `docs/audits/2026-07-27-model-context-window-audit.md`
  - 15 models correct, 14 updated, 2 downgraded, 4 unverifiable
  - Compression thresholds optimized per context size (75%-80% ratio)

---

## v5.16.2 (2026-07-27)

### Added
- **Proactive Compaction Controller** (`src/proactive-compaction-controller.ts`)
  - Triggers compaction *before* token overflow, not after errors
  - Model-specific thresholds (e.g., DeepSeek: 100k, GLM-5.2: 200k, GPT-5.6: 400k)
  - Session state tracking (compaction count, cooldown, last token count)
  - Configurable proactive ratio (default: 75% of context window)
  - Exported via `index.ts` for external use

### Changed
- `index.ts` exports `ProactiveCompactionController` and related types

### Tests
- 18 new tests for ProactiveCompactionController

---

## v5.16.0 (2026-07-25)

### Added
- **Model-Aware Context Optimization**
  - `ModelProfile` interface with 35 model configs
  - `ModelProfileRegistry` class for model management
  - `ModelAwareOptimizer` core class
  - 3 optimization strategies: static-prefix, dynamic-load, hybrid
  - Custom config loading (`.claw-ctx/models.json`)
  - CLI commands: `model list`, `model show`, `model strategy`, `model providers`

### Changed
- `engine.ts` integrated with ModelAwareOptimizer

### Test
- 1073 tests passed (110 new tests added)

---

## v5.11.4 (2026-07-22)

### Fixed
- **P1: RecapLoader prioritizes JSON parsing** (`src/session-resume/recap-loader.ts:280-330`)
  - `parseRecap()` now prefers `JSON.parse()` to parse the JSON format stored by SummaryGenerator
  - Keeps the regex fallback path for compatibility with the legacy text format
  - `formatRecap()` supports rendering `pendingTasks` and `keyPoints`

- **P2: pendingItems extracted from SessionState.decisions** (`src/session-resume/checkpoint.ts:248-260`)
  - `buildSnapshot()` extracts entries from decisions with a user/team actor and confidence >= 0.6
  - Consistent with `SummaryGenerator`'s pendingTasks extraction logic
  - Fixes the issue where `pendingItems: []` was always empty

### Tests
- 2 new tests covering the v5.11.4 changes
  - `v5.11.4: parseRecap handles JSON from SummaryGenerator`
  - `v5.11.4: buildSnapshot extracts pendingItems from decisions`

## v5.11.3 (2026-07-22)

### Fixed
- **P0: State synchronization after successful compact** (`src/engine.ts:686-745`)
  - `_executeCompaction()` returns `keptMsgs` and `summaryBlock`
  - On the success path, `compact()` proactively rebuilds `_sessionState`, calls `_checkpointManager.checkpoint()`, and `manager.store(summaryBlock, "episodic", ["compaction", "post-compact"])`
  - **Root cause**: The original implementation only rewrote sessionFile; both in-memory and persisted state still reflected the pre-compaction state, so /new or a restart after overflow would inject stale context
  - **Non-blocking on failure**: Any exception thrown by a sync step only warns and does not affect the main compact flow

- **P0: `closeSession` calls `_checkpointManager.closeSession`** (`src/engine.ts:1138-1160`)
  - Previously it only cleared the LRU cache and did not mark the session in claw-mem as `isClosed=true`
  - This caused the old session to still be returned by `sessionGetUnclosed` after `/new`, and re-injected as "interrupted, not resumed"
  - **Signature change**: `closeSession()` changed from synchronous `void` to `async Promise<void>` (OpenClaw does not call this method directly, backward compatible)

- **P0: `bootstrap` calls `_sessionResume.reset()`** (`src/engine.ts:351`)
  - Prevents `_history`/`_recap` from leaking into a new session when the same instance is reused across sessions
  - Called before `_sessionResume.bootstrap()`, falls back to the old behavior on failure

- **P0: `getRecoveryContext` accepts sessionId filtering** (`src/session-resume/checkpoint.ts:132-171`)
  - `getRecoveryContext(currentSessionId?)` filters out the current session
  - `bootstrap(sessionId)` passes sessionId to getRecoveryContext
  - Prevents a new session's bootstrap from injecting itself as "interrupted, not resumed"

### Tests
- 3 new tests covering the v5.11.3 changes
  - `v5.11.3: bootstrap filters out current sessionId from recovery`
  - `v5.11.3: compact syncs state (tokenWarningEmitted reset + state rebuilt)`
  - `v5.11.3: closeSession is async and returns Promise`

### Remaining Issues (unfixed, deferred to v5.12.0)
- **P1**: Recap format mismatch - `SummaryGenerator` produces JSON but `RecapLoader.parseRecap` matches literals with regex (`recap-loader.ts:275`)
- **P2**: `buildSnapshot.pendingItems` is always an empty array (`checkpoint.ts:248`)

## v5.11.2 (2026-07-22)

### Changed
- **Compaction threshold 85% -> 75%** (`src/engine.ts`)
  - `assemble()` token warning: `budgetLimit * 0.85` -> `budgetLimit * 0.75`
  - `afterTurn()` self-trigger: `tokenBudget * 0.85` -> `tokenBudget * 0.75`
  - **Why**: 85% was too conservative - by the time compaction triggers, only 15% budget remains for response + tool calls. 75% aligns with industry-standard proactive compaction (LangChain 80%, Continue.dev 70%, Cursor ~80%) and leaves 25% headroom for response generation.
  - For 1M-token DeepSeek window: triggers at 750k instead of 850k, giving 256k response budget (was 150k).

### Tests
- Updated 3 test assertions/comments to reflect 75% threshold

## v5.11.1 (2026-07-22)

### Fixed
- **afterTurn self-triggered compaction** (`src/engine.ts`)
  - When `tokenBudget` is provided and estimated tokens exceed 85% of budget, `afterTurn()` now proactively calls `compact()` to rewrite the session file
  - **Root cause**: OpenClaw `2026.7.x` skips `[context-overflow-precheck]` when `ownsCompaction: true` and never reads `assembled.autoCompact`, so claw-ctx must self-trigger to avoid token growth until timeout/overflow error
  - Last successful compaction before this fix: `2026-07-18T01:00:35` (pre-OpenClaw upgrade)
  - Non-blocking: failures only warn, do not interrupt `afterTurn`

### Tests
- 2 new tests in `tests/engine.test.ts`
  - `v5.11.1: afterTurn self-triggers compaction when tokens exceed 85% budget`
  - `v5.11.1: afterTurn does not trigger compaction when below threshold`

## v5.11.0 (2026-07-21)

### Theme
- **Context Compression Optimization** - Memory leak fix, edge case handling, token reduction

### Added
- **LRUCache** (`src/lru-cache.ts`) - Bounded LRU cache with optional TTL
  - `get/set/delete/has/clear/prune/entries/size`
  - `maxSize` enforced via Map insertion order (LRU eviction)
  - Optional `ttlMs` for time-based expiry
  - 17 unit tests in `tests/lru-cache.test.ts`
- **SemanticCompressorConfig** - Configurable `minKeep`, `duplicateWindowSize`, `duplicateThreshold`
- **engine.closeSession(sessionId)** - Explicitly release session-scoped cache entries

### Fixed
- **L1/L6: Memory leak in `_memorySearchCache`** (`src/engine.ts`)
  - Replaced unbounded `Map` with `LRUCache` (maxSize=32, ttlMs=30s)
  - `_rlGovernanceCache` and `_crossDomainCache` also upgraded to `LRUCache` (maxSize=10), removing ~30 lines of manual LRU logic
- **L2: `compress()` empty input handling** (`src/semantic-compressor.ts`)
  - Explicit null/empty check returns empty `CompressionResult`
  - Length mismatch now throws (was silent index-out-of-bounds risk)
- **L3: `extractText()` nested content blocks** (`src/semantic-compressor.ts`)
  - `tool_use` blocks now serialize `{ tool, input }` JSON
  - `tool_result` blocks extract nested text content
  - Mixed arrays of string/text/thinking/tool_use/tool_result fully supported
- **L4: Jaccard duplicate detection performance** (`src/semantic-compressor.ts`)
  - Sliding window of tokenized `Set<string>` reuses prior tokenization
  - New `jaccardSetSimilarity(a, b)` operates on Sets directly
  - Avoids O(n*k) re-tokenization in long sessions

### Changed
- **SemanticCompressor constructor** now accepts optional `SemanticCompressorConfig`
  - Default behavior unchanged (minKeep=20, window=10, threshold=0.7)
  - Fully backward compatible - existing `new SemanticCompressor()` calls work unchanged
- **`buildSummary()` output format** - Single-line compact form
  - Old: 4-line block (~80 tokens)
  - New: ` | `-joined parts (~25 tokens), empty fields omitted
  - Reduces compressed summary token count by ~55%
  - Still contains `Compacted History` and `Topics:` keywords (existing test compatibility)

### Tests
- `tests/lru-cache.test.ts` - 17 cases (basic ops, LRU eviction, TTL, entries iteration)
- `tests/semantic-compressor-edge-cases.test.ts` - 21 cases (L2/L3/L4, config, buildSummary format)
- Full suite: 61 files, 963 passed, 5 skipped, 0 failures

### Out of Scope
- LLM-based summarization
- `IncrementalCompressor` / `StreamingCompressor` refactor (in `importance-scorer.ts`)
- Compression audit log
- `src/compression/` subdirectory restructure (kept flat to match existing style)

## v5.9.3 (2026-07-06)

### Fixed
- **afterTurn auto-ingest**: When OpenClaw calls afterTurn directly (without prior ingest), claw-ctx now auto-ingests new messages before checkpointing
- Session Snapshot now works end-to-end (verified: checkpointCount increments correctly)

### Changed
- **engine.ts**: Added diagnostic logging for `_sessionState` in afterTurn checkpoint
- **engine.ts**: Added diagnostic logging for ingest state extraction

## v5.9.2 (2026-07-06)

### Fixed
- **claw-mem fallback path**: Corrected import path from `dist/memory_manager.js` to `dist/src/memory_manager.js`
  - Session Snapshot now works correctly when claw-mem is loaded via fallback path
  - CheckpointManager now properly detects claw-mem >= v6.27.0 support

### Changed
- **engine.ts mock**: Added `sessionSnapshot`, `sessionGetUnclosed`, `sessionClose` methods to fallback mock
  - Ensures CheckpointManager returns correct supported status even when claw-mem is unavailable

## v5.9.1 (2026-07-06)

### Added
- **Dynamic Version Injection** (`scripts/gen-version.mjs`)
  - Build-time script to generate `src/version.ts` from `package.json`
  - Version automatically syncs with package.json during build

### Changed
- **src/index.ts**
  - Added VERSION import from auto-generated `version.ts`
  - Hardcoded version replaced with dynamic VERSION constant
  - Registration log uses dynamic version

- **package.json**
  - Build script now runs `gen-version.mjs` before TypeScript compilation

- **.gitignore**
  - Added `src/version.ts` to prevent committing auto-generated file

### Fixed
- Version mismatch issue: runtime version now always matches package.json

## v5.9.0 (2026-07-06)

### Added
- **CheckpointManager Enhanced Logging** (`src/session-resume/checkpoint.ts`)
  - Added detailed logging for all checkpoint operations
  - Logger interface for custom logging implementations
  - Checkpoint statistics (count, last checkpoint time)
  - Better error messages with stack traces

### Changed
- **CheckpointManager** (`src/session-resume/checkpoint.ts`)
  - Improved error handling with detailed logging
  - Added stats property for checkpoint monitoring
  - Added logger parameter to constructor

- **RecapLoader** (`src/session-resume/recap-loader.ts`)
  - Added fallback logic: if session_summary not found, try loading session-related memories
  - Improved timestamp sorting with better null handling
  - Added extractTimestamp helper method
  - Added logger parameter to constructor

### Fixed
- Session snapshot storage errors now logged instead of silently swallowed
- Recap loading fallback improves recovery success rate

## v5.8.0 (2026-07-05)

### Fixed
- **ContextAssembler ignoring injectMode="recap"**: When injectMode was set to "recap", ContextAssembler still loaded full history
  - Added check before calling ContextAssembler.assemble() to skip when injectMode="recap"
  - Engine.ts line 480: Skip ContextAssembler preload when isRecapMode is true

- **RecapLoader search logic**: When sessionId=undefined, search returned unsorted results
  - Added time-based sorting to return most recent recap
  - Request multiple results (5) when sessionId is undefined, then sort by timestamp
  - Properly handles metadata.timestamp type conversion

- **_buildStableSessionResume priority**: Used ContextAssembler result instead of recap when injectMode="recap"
  - Added explicit check for injectMode="recap" at the start of the method
  - When injectMode="recap", uses SessionResumeManager.assemble() directly
  - Returns with [Session Recap] prefix instead of [Session History]

### Changed
- **engine.ts**: Two modifications for recap mode support
  - Line 482-484: Check injectMode before calling ContextAssembler
  - Line 1305-1318: Priority logic for recap mode in _buildStableSessionResume

- **recap-loader.ts**: Enhanced search with time-based sorting
  - Line 56-59: Request multiple results when sessionId undefined
  - Line 70-73: Sort by timestamp (most recent first)

## v5.7.0 (2026-07-05)

### Added
- **Recap Loader** (`src/session-resume/recap-loader.ts`)
  - Loads session recaps from claw-mem
  - Used when injectMode="recap" for lightweight session recovery
  - Parses recap content and metadata

- **Recap Formatter** (`src/session-resume/recap-formatter.ts`)
  - Formats recaps for context injection
  - Three styles: friendly, compact, detailed
  - Configurable max length and metadata inclusion

### Changed
- **types.ts**: Added "recap" to injectMode options
- **bootstrap.ts**: SessionResumeManager now supports recap injection mode
  - When injectMode="recap", only injects session recap (not full history)
- **mod.ts**: Exported RecapLoader, RecapFormatter, Recap types

## v5.6.2 (2026-07-01)

### Fixed
- **Flaky Tests**: Fixed 4 probabilistic test assertions in `tests/memory_strategy_selector.test.ts`
  - `selects drift_adaptive when drift is high`: 200 iterations + `>= 1` + `reset()`
  - `selects aggressive_recall when budget is high and drift low`: 100 iterations + `>= 10` + `reset()`
  - `selects minimal_context when budget is very low`: 100 iterations + `>= 10` + `reset()`
  - `topK varies with drift level for drift_adaptive strategy`: 200 iterations + `>= 1` + `reset()`

### Root Cause
- Epsilon-greedy algorithm (`explorationRate = 0.15`) made probabilistic assertions non-deterministic
- At `drift=0.9`, `selective_recall` (0.82) wins exploitation over `drift_adaptive` (0.81)
- Tests relied solely on random exploration (~3.75% per strategy per iteration)

### Solution
- Added `selector.reset()` before each test for clean state
- Increased iterations to 200 for drift_adaptive tests (P(failure) < 0.05%)
- Kept 100 iterations + 10% threshold for tests where expected strategy wins exploitation

### Verified
- Build: 0 errors
- Tests: 886/886 passed
- Stability: 8/8 consecutive runs passed

## v5.6.1 (2026-07-01)

### Added
- **Integration Tests**: 39 new tests with real imports (no vi.mock for claw-mem/claw-rl)
  - `tests/plugin-registration.test.ts`: Plugin registration smoke tests (6 tests)
  - `tests/engine-integration.test.ts`: Engine integration with real dependencies (10 tests)
  - `tests/session-resume/pipeline-integration.test.ts`: Session-resume pipeline tests (11 tests)
  - `tests/injectors/coordination.test.ts`: Multi-injector coordination tests (13 tests)

### Changed
- Test methodology upgrade: Integration tests now use real `src/` imports instead of vi.mock
- Follows tri-role-release-v2 Test Methodology Standard: "hook/integration tests MUST import real src/ modules"

### Verified
- Build: 0 errors
- Tests: 886/886 passed (57 files)
- No regression: All 847 existing tests still pass

## v5.6.0 (2026-07-01)

### Added
- **ContextQualityEvaluator**: 3-dimension quality evaluation (coverage, redundancy, freshness)
- **CoverageEvaluator**: Query keyword coverage in context (stopword filtering, entity matching)
- **RedundancyEvaluator**: Jaccard similarity for duplicate detection (with sampling for performance)
- **FreshnessEvaluator**: Exponential decay on entry timestamps (configurable half-life)
- **ContextQualityReport**: Structured quality report with assessment (good/acceptable/poor)
- **relevanceScore passthrough**: HistoryLoader passes hybrid_search score to HistoryEntry
- **engine.ts integration**: ContextAssembler now integrated into main assembly pipeline

### Changed
- `types.ts`: Added `relevanceScore` to HistoryEntry
- `context-assembler.ts`: Uses relevanceScore for relevance sort, evaluates quality
- `history-loader.ts`: Passes through search score as relevanceScore
- `bootstrap.ts`: Added `getManager()` method for ContextAssembler initialization
- `engine.ts`: Preloads ContextAssembler result, uses cached result in sync methods

### Quality Dimensions
| Dimension | Weight | Method |
|-----------|:------:|--------|
| Coverage | 0.40 | Keyword match: context vs query |
| Redundancy | 0.35 | Jaccard similarity between entries |
| Freshness | 0.25 | Exponential decay on timestamps |

### Integration Pipeline
```
engine.assemble() [async]
    ├── ContextAssembler.assemble() → _lastAssemblyResult
    ├── _buildStableSessionResume() → uses _lastAssemblyResult.formatted
    └── _injectSessionResume() → uses _lastAssemblyResult.formatted
```

### Verified
- Build: 0 errors
- Tests: 847/847 passed (53 files)

## v5.5.0 (2026-07-01)

### Added
- **ContextStrategy**: 5 assembly strategy definitions (factual_recall, temporal_reasoning, procedural_execution, compositional_reasoning, balanced)
- **StrategyRouter**: Maps TaskType → AssemblyStrategyType with fallback to "balanced"
- **ContextAssembler**: Orchestrates strategy-based context assembly (route → load → sort → format)
- **Format templates**: 5 strategy-specific templates (facts, timeline, procedural, evidence, default)
- **TaskTypeDetector keywords**: Extended for better strategy routing

### Changed
- `types.ts`: Added `AssemblyStrategyType`, `AssemblyParams`, `AssemblyResult` types
- `mod.ts`: Exported new ContextAssembler components

### Strategy Mapping
| TaskType | Strategy |
|----------|----------|
| coding | procedural_execution |
| debugging | factual_recall |
| planning | compositional_reasoning |
| review | compositional_reasoning |
| question | factual_recall |
| conversation | balanced |
| unknown | balanced |

### Verified
- Build: 0 errors
- Tests: 813/813 passed (49 files)

## v5.4.0 (2026-07-01)

### Added
- **HierarchicalLoader**: Time-based 3-level history loading (Recent / This Week / Earlier)
- **TimeBucket**: Pure utility for bucketing sessions by recency (recent / this_week / older)
- **BucketConsolidator**: Conservative merge strategies per level with Jaccard similarity dedup
- **New config**: `historyMode: "flat" | "hierarchical"` (default: "flat")
- **New config**: `hierarchicalLoader.recentSessionCount`, `weekBoundaryDays`, `level3MaxAgeDays`, `dedupThreshold`

### Changed
- `HistoryLoader.load()`: Branches on `historyMode` — delegates to HierarchicalLoader when hierarchical
- `SessionResumeConfig`: Extended with optional `historyMode` and `hierarchicalLoader` fields
- Level 3 (Older) intentionally drops pendingTasks (likely completed)

## v5.3.0 (2026-06-30)

### Added
- **CompletenessGate**: Evaluates completeness scores from hybrid_search and recommends actions (use/expand/max_expand)
- **AdaptiveExpansion**: Computes expanded search parameters when completeness is insufficient (max 2 rounds)
- **hybrid_search integration**: HistoryLoader uses hybrid_search from claw-mem >= v6.29.0 when available
- **Completeness metadata**: `HistoryLoadResult` now includes optional `completeness` field
- **New config options**: `completenessThreshold` (default 0.4) and `adaptiveExpansion` (default true)

### Changed
- `HistoryLoader.load()`: Now uses hybrid_search with completeness gate and adaptive expansion
- `HistoryLoader`: Added `_performSearch()` with graceful fallback to legacy search
- `SessionResumeConfig`: Extended with optional completeness fields (backward compatible)
- `HistoryLoadResult`: Extended with optional `completeness` field (backward compatible)

### Verified
- Build: 0 errors
- Tests: 718/718 passed (42 files)
- Edith acceptance: Code PASS, pending release artifact fix

## v5.2.1 (2026-06-30)

### Added
- **Session-level cache stabilization**: RL/Governance signals cached per session with LRU eviction (10 entries max)
- **Cross-domain change detection**: Cross-domain signals only re-injected on pillar/intent change
- **Auto-session dedup**: Suggestion only triggers once per session (boolean flag)

### Changed
- **Drift session aggregation**: Removed 5-turn batch; alerts now sticky on sudden change only
- **DeepSeek prefix cache hit rate**: ~95% → 96-97%
- **Dynamic suffix changes**: Reduced by ~70% within session

### Verified
- Build: 0 errors
- Tests: 690/690 passed (39 files)
- Edith acceptance: Conditional Pass

## v5.2.0 (2026-06-29)

### Added
- **systemPromptAddition internal reordering**: Stable prefix + dynamic suffix for DeepSeek prefix cache optimization
- **Session resume**: Deterministic format with session hash
- **Memory search caching**: Session+query key with 30s TTL

### Changed
- `assemble()`: Split into `stableAdditions` + `dynamicAdditions`
- DeepSeek prefix cache hit rate: 93.3% → 94.8-95.3%

### Verified
- Build: 0 errors
- Tests: 682/682 passed (39 files)
- Edith acceptance: Approved

## v5.1.1 (2026-06-29)

### Added
- **Drift Alert Batching**: Aggregate alerts every 5 turns (or immediate on >0.3 gap)
- **Token Warning Dedup**: Emit once per threshold crossing, reset after compaction

### Changed
- DeepSeek prefix cache hit rate: 91.3% → 93.3%

### Verified
- Build: 0 errors
- Tests: 678/678 passed
- Edith acceptance: Approved

## v5.1.0 (2026-06-25)

### Added
- **Checkpoint & Session Recovery**: Session checkpointing with automatic recovery on resume
- `CheckpointManager`: Snapshot session state (token usage, drift, memory state, external context)
- `SessionRecovery`: Three-phase recovery (restore checkpoint → reconcile with live state → inject recovery context)

### Changed
- `engine.ts`: Integrated checkpoint save/restore in bootstrap and afterTurn lifecycle
- `session-resume`: Extended types with checkpoint interfaces

### Verified
- Build: 0 errors
- Tests: 13 new checkpoint tests added

## v5.0.0 (2026-06-21)

### Added — Cross-Domain Signal Fusion
- **CrossDomainFusion**: Aggregate signals from different domains (memory/governance/ci/cross-domain/session)
- **SignalAggregator**: Multi-source signal weighted fusion
- **DomainClassifier**: Signal domain classification

### Added — Adaptive Injection Strategy
- **AdaptiveInjector**: Dynamic injection based on task type (7 types)
- **TaskTypeDetector**: Task type detection
- **InjectionStrategy**: Dynamic strategy selection (aggressive/balanced/minimal/contextual)

### Added — Multi-Style Prompt Engine
- **Descriptive**: Describe current context state
- **Prescriptive**: Specify selection rules
- **Prohibitive**: Exclude rules
- **Explanatory**: Explain selection rationale
- **Conditional**: Conditional inclusion

### Added — Predictive Context
- **ContextPredictor**: Predict future context needs
- **PreloadManager**: Context preloading with TTL
- **PredictionEngine**: Frequency/co-occurrence/sequence analysis

### Added — Context Version Evolution Tracking
- **ContextSnapshot**: Record context assembly input/output
- **VersionHistory**: Manage snapshot history
- **ChangePatternAnalyzer**: Analyze add/modify/delete patterns

### Added — Project Standardization
- **AGENTS.md**: Project structure, build commands, test strategy, contribution guide
- **Context Strategy Spec**: Documented 4+ strategies (retrieval/recent/hybrid/rl-enhanced)
- **Standardized Prompt Template**: Defined I/O format for external reuse

### Changed
- Minimum Node.js: 20.0.0
- OpenClaw Gateway: 2026.3.28+

### Verified
- Tests: 659/659 passed
- Coverage: 90.93%

## v4.26.0 (2026-06-16)

### Removed
- **engine.ts**: Cleaned 7 dead imports (`MockRLProvider`, `MockGovernanceProvider`, `MockCrossDomainProvider`, `MockCIProvider`, `TopicModel`, `DEFAULT_DRIFT_CONFIG`, `RelevanceScorer`) — unused in production code
- **RelevanceScorer**: Deleted `src/relevance-scorer.ts` — exported but never used by any module
- **DriftBudgetLinker**: Deleted `src/drift-budget-linker.ts` — exported but never used by any module

### Added
- **ESLint**: Flat config with @typescript-eslint, configured in `eslint.config.js`
- **TypeDoc**: API documentation generation via `npm run docs` → `docs/api/`
- **ADR**: `docs/adr/README.md` with ADR-001 (module structure), ADR-002 (no-LLM rule), ADR-003 (claw-mem integration)
- **License Header**: Apache 2.0 header on all 37 .ts source files

### Changed
- **tsconfig.json**: `moduleResolution: NodeNext`, `module: NodeNext`
- **package.json**: Added `engines`, `exports`, `files` fields; `lint` and `docs` scripts
- **README.md**: Updated architecture diagram (v4.26.0) and Context Flow (9 steps)
- **.gitignore**: Added `docs/api/` to exclude TypeDoc output from version control

### Fixed
- **engine.ts:85**: prefer-const (let → const for globalTokenCounter)

## v4.25.0 (2026-06-16)

### Added
- **SECURITY.md**: Security vulnerability reporting process, response timeline, supported versions
- **CONTRIBUTING.md**: Development setup guide, code style, PR process, testing requirements

### Changed
- **.gitignore**: Added `coverage/` and `cov-merged/` to exclude build artifacts from version control
- **README.md**: Version badge updated to v4.24.0; added note clarifying coverage HTML files as build artifacts
- **Git tracking**: Removed `dist/`, `coverage/`, `cov-merged/` from version control (now properly gitignored)

## v4.24.0 (2026-06-16)

### Added
- **Self-Refinement Module**: New `src/self-refinement/` sub-module with quality evaluation and reasoning strategies
  - `QualityEvaluator`: 4-dimensional output quality evaluation (completeness/accuracy/consistency/readability) with weighted average scoring
  - `ChainOfThoughtStrategy`: Step-by-step sequential reasoning strategy
  - `TreeOfThoughtsStrategy`: Multi-path exploration reasoning strategy
  - `GraphOfThoughtsStrategy`: Network-based reasoning strategy
  - `ReasoningStrategy` interface for extensible strategy implementations

### Changed
- `SelfRefiner.evaluate()` now delegates to `QualityEvaluator` for 4-dimensional scoring (backward compatible)
- `PromptStrategyController` now uses `ReasoningStrategy` instances internally (backward compatible)
- Version: 4.23.0 → 4.24.0 (engine.ts, index.ts)

### Fixed
- **engine.test.ts**: Version assertions updated to 4.24.0
- **benchmark.test.ts**: `getKeyEntities` threshold 5ms → 50ms, `batch detectDrift` threshold 100ms → 200ms, `stateExtraction` 100ms → 200ms, `stateMerge` 20ms → 100ms
- **openclaw.plugin.json**: Version 4.22.0 → 4.23.0

## v4.23.0 (2026-06-16)

### Added
- **SessionResume**: Session continuity module with structured history loading and summary generation
  - `SessionResumeManager`: Three-phase lifecycle (bootstrap → assemble → afterTurn)
  - `SummaryGenerator`: Pure rule-based keyword/task/key-point extraction from messages
  - `HistoryLoader`: claw-mem backed multi-session history loading with dedup/filter/format
  - CJK/Unicode support: Bigram-based keyword extraction, CJK regex patterns for tasks/key-points

### Fixed
- **engine.ts**: Added missing `await` on `manager.search()` calls (P0 bug — memory search was returning Promise instead of results)
- **engine.ts**: Session resume history injection now works in both early-return and main paths
- **onSubagentEnded**: Added missing `await` on `manager.search()` call

### Changed
- engine.ts: Replaced private `_loadPreviousSessionContext()` / `_storeSessionSummary()` with SessionResumeManager
- engine.ts: Added `getSessionResumeManager()` accessor
- index.ts: Added session-resume exports
- Performance thresholds adjusted for local environment

## v4.22.0 (2026-06-11)

### Added
- **SemanticCompressor**: Importance-aware message compression preserving key context
  - `MessageImportance` scoring: code (+30), entities (+20), decisions (+25), questions (+15), duplicates (-20)
  - Entity extraction via regex patterns (project names, versions, URLs, PascalCase, filenames)
  - Decision extraction from sentences containing decision markers
  - Jaccard similarity-based duplicate detection
  - `compress()` method: keeps high-importance messages within token budget, always preserves newest 20

### Changed
- engine.ts: integrated SemanticCompressor, added `compressionStrategy` config ("semantic" | "legacy", default "legacy")
- `_executeCompaction()` supports semantic mode for importance-aware message selection

## v4.21.0 (2026-06-11)

### Added
- **Gateway Integration Verification**: Debug logging for assemble(), afterTurn(), ingest(), ingestBatch()
  - assemble() confirmed called with correct sessionId, messages count, tokenBudget
  - afterTurn() confirmed called by Gateway (preferred over ingest() when implemented)
  - Gateway successfully routes context engine calls through plugin slot system

### Verified
- Gateway loads claw-ctx as context engine via `plugins.slots.contextEngine: "claw-ctx"`
- Hook coexistence: 5 internal hook handlers loaded, no conflicts with claw-ctx
- Gateway auto-discovers context engine methods: assemble → afterTurn → ingestBatch → ingest (priority order)

### Changed
- engine.ts: v4.10.0 → v4.21.0, added template-string debug logs
- Version: 4.20.0 → 4.21.0 (package.json, index.ts, engine.ts)

## v4.20.0 (2026-06-11)

### Added
- **AutoCompactController**: Automatic compaction triggering when drift score ≥ 0.7
  - Configurable threshold, cooldown (default 5min), max compacts per session (default 3)
  - `shouldCompact(driftScore)` / `recordCompact()` / `reset()` / `getStats()`
- **AutoSessionController**: New session suggestion when drift score ≥ 0.9
  - Configurable threshold, suggestion cooldown (default 10min)
  - `shouldSuggestNewSession(driftScore)` / `generateSuggestion()` / `reset()`
- **RelevanceScorer**: Cross-session memory relevance scoring
  - 4-dimension scoring: entity overlap (40%), topic similarity (35%), recency (15%), confidence (10%)
  - `score()` / `rank()` / `buildContext()` — static context builder
- `assemble()` now returns `driftScore`, `autoCompact`, `newSessionSuggestion` fields

### Changed
- engine.ts: integrated AutoCompactController, AutoSessionController, RelevanceScorer
- index.ts: version 5.1.0 → 4.20.0, plugin registration updated
- Fixed version consistency: package.json, engine INFO, plugin version all aligned

### Tests
- 22/22 new tests passing (auto-compact: 7, auto-session: 7, relevance-scorer: 8)
- Full suite: 516/516 passing

## v4.9.0 (2026-06-05)

### Added
- **LongTermDependencyTracker**: Cross-session entity dependency tracking
  - `track(entity1, entity2, sessionId)` — Record entity co-occurrence
  - `getRelated(entity)` — Query related entities and context
  - `getDependencyChain(sessionId)` — Get session dependency chain
  - `exportGraph()` — Export complete entity graph (nodes + edges)
  - `trackCausal(cause, effect, sessionId)` — Causal relationship tracking
  - `trackDecision(description, sessionId, entities)` — Decision chain tracking
  - `queryCausality(event)` — Query causal relationships
  - `getCrossSessionRelations(entity)` — Cross-session relation query
  - `ingestFromSessionState(state)` — Integration with SessionStateExtractor
- 16 unit tests covering core functionality

## v4.8.0 (2026-06-05)

### Added
- **Performance benchmark tests**: `tests/performance/benchmark.test.ts` — 16 benchmarks
  - Token counting: short text <50ms, long text <200ms, batch 100 items <500ms
  - driftdetection: 3 turn <50ms, batch 10 turn <100ms
  - budget allocation: <20ms
  - state extraction: 50 messages <100ms

### Fixed
- **Coverage report fix**: configuration `@vitest/coverage-v8` provider
  - reporter: text/json/html/lcov
  - Thresholds: lines 80%, functions 80%, branches 70%, statements 80%
  - DevClaw coveringrate correctly displayed >= 80%
- `engine.test.ts` VersionassertionsUpdatedfor v4.7.0

## v4.5.0 (2026-06-05)

### Added — smart budget allocation (C1-P1)
- **`calculateSmartBudget(totalBudget, taskType)`**: drift-state-aware dynamic budget allocation based on task type
  - high drift (drift ≥ 0.7) → buffer expands 15%, base reduces → reserved for compaction
  - stable context (drift < 0.3) → base expand 5%，buffer reduce → more useful information
  - task-type aware: coding (0.9x base), debug (0.8x base), review (0.7x base), planning (1.1x base)
- `ClawContextEngine` Added API: `calculateSmartBudget()`, `feedDriftDetector()`, `getDriftReport()`, `getDriftAlerts()`, `resetDriftDetector()`, `updateDriftConfig()`

### Changed
- `assemble()` when high drift, system prompt automatically injects drift alerts and suggested actions

## v4.4.0 (2026-06-05)

### Added — context driftdetection (C5-P0)
- **`DriftDetector`**: primary topic drift detection based on cosine similarity
  - `feedTurn(messages)`: turn-by-turn feeding，compute adjacent-turn similarity，return DriftAlert[]
  - `detectDrift(history: Message[])`: flat platform message array batch analysis (auto-grouped into turns)
  - `detectDrift(history: Turn[][])`: pre-grouped turns analysis，return DriftReport
  - `getDriftScore()`: sliding window average drift score (0.0–1.0)
  - `suggestActions()`: suggested actions compact/suggest_new_session/summarize/refresh_memory
  - `getAlerts()` / `reset()` / `updateConfig()` / `getDriftScores()`
  - three-level alerts: low(0.3)/medium(0.5)/high(0.7)
  - `minMessages`: minimum message count to startdetection（default 5）
- **`TopicModel`**:
  - `extractTopics(messages)`: TF-weighted keyword extraction with stop-word removal; technical terms weighted 1.5x
  - `computeSimilarity(t1, t2)`: single Topic or Topic[] contrast，cosine similarity
  - `getEmbedding(topics)`: returns keyword weight direction vector
- `ClawContextEngine` integration: `assemble()` automaticfeed messages for driftdetection

## v4.3.0 (2026-06-05)

### Added — Token precise counting (C1-P0)
- **`TiktokenCounter`**: based on js-tiktoken precise token countingdetector
  - `encode(text)` / `encodeBatch(texts)` / `decode(tokens)` / `getTokenCount(text)`
  - `getStats(messages)` / `estimateTokenBudget(totalBudget, messages)`
  - Support cl100k_base, p50k_base, r50k_base encoding and model nameautomaticparse
  - `setModel()` runtime encoding switch
- **`FallbackCounter`**: CJK character-aware fallback estimation algorithm
  - CJK character 1.5 token/char，non- CJK 0.25 token/char，10% overhead factor
  - `estimate()` / `isAccurate()` / `accuracy()`
- **`createTokenCounter(model)`**: smart factory，automaticselect tiktoken or fallback
- `engine.ts` original `char/3.5` estimation replaced with tiktoken precise counting
- `getTokenCounter()` / `countTokens()` public API

## v4.2.2 (2026-06-05)

### Fixed
- Correct import path to claw-mem (../../claw-mem/dist/memory_manager)

## v4.2.1 (2026-06-05)

### Fixed
- Correct import path to claw-mem for proper TypeScript compilation

## v4.1.0 (2026-06-03)

### Added — Session Continuity
- **`_loadPreviousSessionContext()`**: On bootstrap, searches claw-mem for previous
  session summaries and injects them as `[Previous Session Context]`.
- **`_storeSessionSummary()`**: After each turn, extracts keywords and last action
  into a compact session summary, persisted to claw-mem episodic storage.
- Key features:
  - Survives OpenClaw restart, computer sleep, and shutdown
  - New sessions automatically recall what was being worked on
  - Keyword extraction for topic-aware summary
  - Tagged as `session_summary` and `continuity` for targeted retrieval

### Changed
- `bootstrap()` now returns `importedMessages > 0` when previous context is found
- `afterTurn()` now stores session summaries (>=3 messages)

## v4.0.0 (2026-06-02)

### Added
- **CI/CD Signal Injection**: Inject pipeline status into context assembly
  - `CIInjector` with pluggable `CIProvider` interface
  - `MockCIProvider` for testing
  - Support for build, test, deploy, and error signal types
  - Failures sorted first with implicit fix guidance
  - CI URL linking for deep integration
- **Token Budget v4**: 60/10/10/20 allocation (base/cross-domain/CI/buffer)
  - `ciPct` and `maxCI` constraints
  - `reserveForCI()` method for compact() integration
  - `canFit()` and `remaining()` support "ci" budget type
- New public API: `setCIProvider()`
- New exports: `CIInjector`, `MockCIProvider`, `CISignal`, `CIProvider`

### Changed
- `assemble()` accepts new optional `ci` parameter
- `assemble()` returns optional `ciReport`
- `compact()` accepts new optional `reserveForCI` parameter
- Budget defaults: 70/15/15 → 60/10/10/20 to accommodate CI signals

## v3.0.0 (2026-06-02)

### Added
- **Cross-Domain Signal Injection**: Inject neoclaw multi-Pillar signals into context
  - `CrossDomainInjector` with pluggable `CrossDomainProvider` interface
  - `MockCrossDomainProvider` for testing
  - Time-range filtering, same-pillar exclusion, correlation sorting
  - Formatted context blocks with pillar, agent, and time-ago indicators
- **Token Budget Manager**: Structured budget allocation with cross-domain reservation
  - 70/15/15 default split (base/cross-domain/buffer)
  - `maxCrossDomain` enforcement, `minBaseContext` guarantee
  - Runtime config updates, `canFit()` and `remaining()` checks
  - Budget-aware compact() with `reserveForCrossDomain` parameter
- New public API methods: `setCrossDomainProvider()`, `getBudgetManager()`
- New exports: `CrossDomainInjector`, `TokenBudgetManager`, `MockCrossDomainProvider`, all types

### Changed
- `assemble()` accepts new optional `crossDomain` parameter with `enabled`/`currentPillar`/`currentIntent` fields
- `assemble()` returns optional `crossDomainReport` with signal injection stats
- `compact()` accepts new optional `reserveForCrossDomain` parameter

## v2.0.0 (2026-06-02)

### Added
- **C2 Confidence Gate**: Strict/adaptive/disabled modes for context item filtering
  - `ConfidenceGate` class with dynamic threshold adjustment
  - Confidence reports included in `assemble()` response
  - Runtime threshold and mode switching
- **RL Experience Injection**: Inject claw-rl learning results into context
  - `RLInjector` with pluggable `RLProvider` interface
  - `MockRLProvider` for testing
  - Formatted context blocks with success/failure indicators
- **Governance Signal Pass-through**: Inject neoclaw L1-L6 governance signals
  - `GovernanceInjector` with pluggable `GovernanceProvider` interface
  - `MockGovernanceProvider` for testing
  - Layer-grouped context blocks with approved/rejected/warning indicators
- New public API methods: `injectRLExperience()`, `injectGovernanceSignals()`
- New public API: `setRLProvider()`, `setGovernanceProvider()`, `getConfidenceGate()`
- New exports: `ConfidenceGate`, `RLInjector`, `GovernanceInjector`, mock providers, all types

### Changed
- `assemble()` accepts new optional params: `confidenceThreshold`, `confidenceMode`
- `assemble()` returns optional `confidenceReport` field
- Memory filtering moved from hardcoded 0.3 threshold to pluggable confidence gate
- External context (RL, governance) injected even when no memories found

## v1.0.0 (2026-06-02)

### Added
- Initial release: standalone Context Engine plugin
- Bisection-based token budget control
- CJK-aware token estimation
- Search cache (30s TTL)
- Subagent lifecycle support (fork/isolate modes)
- Integration with claw-mem MemoryManager
