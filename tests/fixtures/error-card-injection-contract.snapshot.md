<!--
Vendored snapshot of the claw-mem × claw-ctx error-card injection contract.

Source: claw-mem/docs/contracts/error-card-injection-contract.md
Captured: 2026-09-14 (claw-mem v7.8.0 / commit c0eeab08; the source lives under
claw-mem's gitignored docs/, so it is not reachable in CI's single-repo checkout —
this snapshot is the only cross-repo copy available at test time).

Sync responsibility: when the contract changes in claw-mem, re-vendor this
snapshot (content below must stay verbatim); tests/error-card-injection.test.ts
(#12) asserts against this file only.
-->

# Error Card Injection Contract (claw-mem × claw-ctx)

**Status**: **Active** (v7.8.0 additive extension §6 — mem-side implemented
2026-09-14; v7.7.0 / v6.10.0 base — design APPROVED 2026-09-13, mem-side
adapter implemented; design authority:
`claw-mem/docs/design/joint-v7.7.0-ctx-v6.10.0-injection-design.md` §4)
**Parties**: claw-mem (card store, query/format/hit-writeback), claw-ctx (status-driven
retrieval, reminder-block injection), host (task-status signals + reoccurrence verdicts)
**Frozen**: claw-rsi interfaces — untouched; enum alignment is test-locked (§4)

## 1. Query parameters (ctx → mem)

```
mem.findCardsForInjection({
  triggerQuery?: string,       // host task context, similarity-matched vs card.errorSignature.trigger
  triggerThreshold?: number,   // default = SIMILARITY_THRESHOLD (same "similar" as ADR-006 V3a)
  category?: RootCauseCategory // exact match; mem owns the enum (source of truth)
  limit?: number               // default 3 (to be calibrated)
}) → ErrorPatternCard[]        // active cards only; sorted similarity ↓ then lastHitAt ↓; no hits = [] (honest empty)
```

No synthesis, no guessing: an absent field never participates; mem never
ranks inactive cards into the injection face.

## 2. Card → reminder format (mem produces, ctx injects verbatim)

```
[Error Pattern Cards]
- ⚠️ [epc:<cardId> | root: <category> | from: <provenance.source>] <trigger> → <resolution first sentence>
(+N more suppressed)
```

- One line per card; whole-card drop on truncation (a half warning is noise),
  `(+N more suppressed)` trailer only when truncation occurred.
- Empty hit set → no block at all (no empty header).
- ctx passes the block through into its protected-region additions, ahead of
  the memory block, under the truncation priority:
  `rejected > error-cards > confirmed > pitfalls` (whole-block drop at domain budget).

## 3. hit / avoided writeback (host-driven, at run settlement)

| Step | Actor | Call / action |
|------|-------|---------------|
| run start | ctx/host | retrieve cards via §1; inject block via §2 |
| run end | host (or host-delegated ctx) | for **each card actually injected this run**: `mem.recordErrorPatternHit(cardId, { avoided, at })` |

**Verdict semantics (explicit — "recurrence" definition):**

- **hit** (always): the card was injected — `hitCount+1`, `lastHitAt` set.
  This is "the card was recalled", frequency evidence only.
- **avoided = true**: run completed normally **and** no error event in the run
  matched the card's `errorSignature.symptom` → the card worked (reuse value).
  Avoided hits auto-revive an inactive card (v7.6.0 mechanism).
- **avoided = false ("recurrence")**: an in-run error matched the card's symptom
  (literal/agreed symptom matching), or the run failed with a cause consistent
  with the card's `rootCauseCategory`/trigger. A run of HIT_WINDOW consecutive
  non-avoided hits demotes the card (mem-existing, never deleted).

**Verdict authority = the host.** mem and ctx never interpret error semantics
(same discipline as "the graph never judges run success"). The contract locks
fields and timing only. If the host never writes back, statistics simply stop
updating (v7.6.0 status quo) — there is no fabricated-data path.

## 4. Enum alignment (three-repo)

- claw-mem `RootCauseCategory` = `skill-defect | state-defect | invocation-timing |
  transition-judgment` (+ tolerant extension slot) — **source of truth**.
- claw-rsi `RootCauseCategoryLiteral` = same 4 literals (analyzer.ts, not exported).
- claw-ctx: **no local copy** — passes category through as an opaque string.
- Drift guard: mem-side source-lock test extracts rsi literals and asserts
  set-equality; ctx-side source-lock asserts no literal hardcoding in ctx src/.
- Verified aligned 2026-09-13 (joint design §1.3); no cross-repo defect.

## 5. Frozen surfaces

- claw-mem: card schema, version chain, ADR-006 write gate (V1/V2/V3a/V3b/V3c +
  rejection trail), existing query/match/hit APIs, T4 write filter.
- claw-ctx: `ctx_compact` / `ctx_build` / `ctx_inject` tool signatures;
  structural-digest behavior (existing truncation order preserved, error-cards
  inserted as a new tier only).
- claw-rsi: everything (zero touch this iteration).

## 6. v7.8.0 additive extension（dual-side card storage + strategy composition framework）

**Authority**: `claw-mem/docs/design/v7.8.0-strategy-cards-design.md`（APPROVED
2026-09-14）. Entirely **additive**: default-path (v7.7.0 caller) behavior unchanged verbatim.

### 6.1 cardType dimension (schema + query)

- `ErrorPatternCard.cardType?: "error-pattern" | "success-strategy"`——default =
  `"error-pattern"` (v7.6.0 zero-migration for cards; legacy card metadata does not write the `card_type` key, bytes unchanged).
- Success-side payload `successStrategy: { subtype: "procedural" | "strategic" | "tool-usage";
  applicableWhen: string; steps: string[≥1] }`——required when cardType = `"success-strategy"`
  (write gate **V1'** bidirectional validation: reject success cards missing the payload / reject non-success cards carrying it).
  Semantic reuse: `errorSignature.trigger` = mirror slot for applicableWhen (passed explicitly by the caller),
  `resolution` = one-sentence strategy summary.
- Query: `findCardsForInjection({ cardType? })`——defaults to `"error-pattern"`
  (v7.7.0 behavior byte-for-byte unchanged); `queryErrorPatternCards({ cardType? })`——defaults to
  `undefined` = both sides returned in full (audit-surface semantics).
- V3a cross-type duplicate detection still warns without rejecting (error card + strategy card coexisting = a legitimate and valuable state).

### 6.2 Injection format (✅ line + dual-side header)

```
[Experience Cards]                       ← block header when strategy cards are included; pure error cards still [Error Pattern Cards] (byte-for-byte unchanged)
- ⚠️ [<cardId> | root: <category> | from: <source>] <trigger> → <resolution first sentence>
- ✅ [<cardId> | strategy: <subtype> | from: <source>] <applicableWhen> → <steps[0]>…
```

- The sub-type segment of the ✅ line is structurally parallel to the ⚠️ line (cardId anchor + from provenance retained, for write-back references);
  the `…` after `steps[0]` appears only when more steps remain (single-step entries carry no ellipsis).
- The block header adapts between its two states based on content; for pure error-card lists the block header and lines are **byte-for-byte unchanged** (v7.7.0 compatibility lock).
  Truncation (whole-card drop / `(+N more suppressed)`) is shared by both sides.

### 6.3 Write-back extension (lifecycle, §3 extension fields)

`CardEffectiveness.lifecycle?: { stableRuns?: number; backwardRetention?: number;
pathAttribution?: string }`——host write-back (timing same as §3); this version **only creates the fields + persists +
surfaces them in reports, without fabricating data** (continuation of the v7.6.0 T3 honesty boundary).

### 6.4 T2 placeholder

`findCardsForInjection({ statusKey? })`——accepted but not weighted (ordering unchanged; weighting enabled once ctx
consumption has real measured data, design §3).
