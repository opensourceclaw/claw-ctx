#!/usr/bin/env node
/**
 * audit-seat-execution.mjs — did each substage actually get done by its seat?
 *
 * Why this exists (claw-ctx v6.23.0, 2026-12-14):
 *   ArchitectAgent performed `l25-autopr` / `github-release` / `npm-publish`
 *   itself, while SubStageRegistry declares `executor: edith` for all three.
 *   The gates did not notice, because `GitHubReleaseGate` only checks that a
 *   report FILE exists — it never reads who signed it. Nothing failed; a human
 *   spotted it two hours later, after the tag and the npm package were out.
 *
 * This is the post-hoc detector. It is NOT the primary barrier (that is the
 * tag ruleset + the release workflow's seat guard); it exists so that any
 * deviation is loud within minutes instead of relying on someone noticing.
 *
 * Reads:
 *   - the registry (dist_ts) for the declared executor of each substage
 *   - .devclaw/substage/<stage>/<artifact> reports for their `From:` line
 * Emits a table and exits 1 when a signed report's seat != declared executor.
 *
 * Usage:
 *   node scripts/audit-seat-execution.mjs [--project <root>] [--json] [--strict]
 *
 * Default (advisory): prints findings, always exits 0. Safe to run in CI as a
 *   report. A `SubStage:` line means "this receipt concerns that substage",
 *   NOT "its executor wrote it" — gate signatures and independent reviews
 *   legitimately carry the same SubStage without being the executor. Treating
 *   those as failures would make the check noisy and train people to ignore it.
 * --strict: only the canonical validator-read reports under
 *   .devclaw/substage/<stage>/*-report-v*.md, where the required signer IS
 *   well-defined. Exits 1 on mismatch.
 *
 * Known limitation (needs a WI): receipts have no structured "this is the
 *   executor report" field, so the advisory pass cannot separate an executor
 *   receipt from a gate receipt by data alone. Fix: add `Role: executor|gate|
 *   review` to the receipt template, then this becomes exact.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const PROJECT = path.resolve(arg("project", process.cwd()));
const AS_JSON = process.argv.includes("--json");
const STRICT = process.argv.includes("--strict");

// ── registry ────────────────────────────────────────────────────────────────
// SUB_STAGE_DEFINITIONS is the flat declaration list (29 entries). Using it
// avoids depending on an instance method, and it is what the registry itself
// is built from.
let subs;
try {
  const mod = require_(
    path.join(PROJECT, "..", "devclaw", "dist_ts", "src", "process", "SubStageRegistry.js"),
  );
  subs = mod.SUB_STAGE_DEFINITIONS;
} catch (e) {
  console.error(`[seat-audit] cannot load devclaw SubStageRegistry: ${e.message}`);
  console.error("[seat-audit] pass --project <repo> or build devclaw (npm run build).");
  process.exit(2);
}

if (!Array.isArray(subs) || !subs.length) {
  console.error("[seat-audit] SUB_STAGE_DEFINITIONS missing or empty (devclaw build too old).");
  process.exit(2);
}

// ── report files: <stage>/<artifact prefix> ────────────────────────────────
// Only artifacts that ARE reports (a `From:` line is the marker). Anything
// else in .devclaw/substage is evidence and is skipped.
const SUBSTAGE_DIR = path.join(PROJECT, ".devclaw", "substage");

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p));
    else if (ent.name.endsWith(".md")) out.push(p);
  }
  return out;
}

function readFrom(file) {
  const text = fs.readFileSync(file, "utf-8");
  const m = text.match(/^\*\*From\*\*:\s*(.+)$/m) ?? text.match(/^From:\s*(.+)$/m);
  return m ? m[1].trim() : null;
}

/** `SubStage:` from the report HEADER only. Reports legitimately quote other
 *  substage names in their body (the v6.23.0 security-scan report embeds a
 *  comparison table that mentions `SubStage: testing`), so a whole-file match
 *  picks up prose and misattributes the report. The header is the first
 *  front-matter block or the first ~20 lines. */
function readSubStage(file) {
  const text = fs.readFileSync(file, "utf-8");
  const head = text.split(/\n---\s*\n/)[0]; // front matter, if delimited
  const window = (head.length > 40 ? head : text.split("\n").slice(0, 24).join("\n"));
  const m = window.match(/SubStage\**\s*:\s*\**\s*([A-Za-z0-9-]+)/i);
  return m ? m[1].toLowerCase() : null;
}

// ── seat aliases ───────────────────────────────────────────────────────────
// A report may name the persona ("Karen"), the role ("TestAgent") or both
// ("Karen (TestAgent)"). The registry declares `executor` as one of those. So
// build, for each declared executor, the set of names that mean the same seat.
function loadSeatMap() {
  const candidates = [
    path.join(PROJECT, "configs", "role-mapping.json"),
    path.join(PROJECT, "..", "devclaw", "configs", "role-mapping.json"),
  ];
  for (const p of candidates) {
    try {
      const m = JSON.parse(fs.readFileSync(p, "utf-8"));
      return m.agents ?? {};
    } catch { /* try next */ }
  }
  return {};
}
const SEAT_MAP = loadSeatMap(); // persona -> agentId

// The registry is INCONSISTENT: 25 substages declare a persona ("jarvis",
// "friday", "edith", "peter") while the four TEST ones declare a generic
// role face ("test"). Verified 2026-12-14:
//   {jarvis:10, friday:7, edith:7, test:4, peter:1}
// Any consumer of `executor` must normalise both shapes. This table mirrors
// src/permissions/role.ts's roleFace() for the faces that actually appear.
const FACE_TO_AGENT = {
  test: "TestAgent",
  code: "DevAgent",
  build: "DevAgent",
  release: "ReleaseAgent",
  deploy: "ReleaseAgent",
  operate: "ReleaseAgent",
  plan: "ProductAgent",
  govern: "ProductAgent",
  observe: "ProductAgent",
  product: "ProductAgent",
};

/** Every name that resolves to the same seat as `executor`. */
function aliasesFor(executor) {
  const e = String(executor).toLowerCase();
  const out = new Set([e]);
  const asAgent = FACE_TO_AGENT[e];
  const targets = new Set([e, ...(asAgent ? [asAgent.toLowerCase()] : [])]);
  for (const [persona, agentId] of Object.entries(SEAT_MAP)) {
    const p = persona.toLowerCase();
    const a = String(agentId).toLowerCase();
    if (targets.has(p) || targets.has(a)) {
      out.add(p);
      out.add(a);
    }
  }
  return out;
}

/** All word tokens in a `From:` value, lowercased: `CodeAgent (Friday)` ->
 *  {codeagent, friday}. Role and persona both count. */
function tokensOf(from) {
  return new Set((from.match(/[A-Za-z][A-Za-z0-9]*/g) ?? []).map((t) => t.toLowerCase()));
}

/** Which substage does this report belong to? Prefer the report's own
 *  `SubStage:` field; fall back to the filename prefix. */
function ownerSubStage(file) {
  const declared = readSubStage(file);
  if (declared) {
    const byField = subs.find((s) => s.id === declared);
    if (byField) return byField;
  }
  const base = path.basename(file);
  const token = base.split(/[-.]/)[0];
  const byPrefix = subs.find((s) => s.id === token);
  if (byPrefix) return byPrefix;
  return subs.find((s) => base.startsWith(`${s.id}-`) || base.includes(`-${s.id}-`)) ?? null;
}

const rows = [];
for (const file of walk(SUBSTAGE_DIR)) {
  const from = readFrom(file);
  if (!from) continue; // not a report
  const sub = ownerSubStage(file);
  rows.push({
    file: path.relative(PROJECT, file),
    substage: sub?.id ?? "(unmapped)",
    declared: sub?.executor ?? "(none)",
    signed: from,
  });
}

if (!rows.length) {
  if (AS_JSON) console.log(JSON.stringify({ rows: [], mismatches: 0 }, null, 2));
  else console.log("[seat-audit] no signed reports under .devclaw/substage (nothing to check)");
  process.exit(0);
}

// ── verdict ────────────────────────────────────────────────────────────────
let mismatches = [];
for (const r of rows) {
  if (r.declared === "(none)" || r.substage === "(unmapped)") continue;
  const allowed = aliasesFor(r.declared);
  const signed = tokensOf(r.signed);
  const ok = [...allowed].some((a) => signed.has(a));
  r.ok = ok;
  if (!ok) mismatches.push(r);
}

// ── receipts live in inbox/inbox-results/, not only .devclaw/substage ──────
// Only read them in advisory mode: see the header note on why a receipt's
// `SubStage:` is not an executor claim.
const RECEIPTS = path.join(PROJECT, "inbox", "inbox-results");
if (!STRICT) {
  for (const file of fs.existsSync(RECEIPTS)
    ? fs.readdirSync(RECEIPTS).filter((f) => f.endsWith(".md")).map((f) => path.join(RECEIPTS, f))
    : []) {
    const from = readFrom(file);
    const subId = readSubStage(file);
    if (!from || !subId) continue;
    const sub = subs.find((s) => s.id === subId);
    if (!sub) continue;
    const allowed = aliasesFor(sub.executor);
    const ok = [...allowed].some((a) => tokensOf(from).has(a));
    rows.push({
      file: path.relative(PROJECT, file),
      substage: sub.id,
      declared: sub.executor,
      signed: from,
      ok,
    });
    if (!ok) mismatches.push(rows[rows.length - 1]);
  }
}

if (AS_JSON) {
  console.log(JSON.stringify({ rows, mismatches: mismatches.length }, null, 2));
} else {
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`${pad("SUBSTAGE", 20)} ${pad("DECLARED", 16)} ${pad("SIGNED", 26)} OK`);
  for (const r of rows) {
    console.log(
      `${pad(r.substage, 20)} ${pad(r.declared, 16)} ${pad(r.signed, 26)} ${r.ok === false ? "NO" : "yes"}`,
    );
  }
}

if (mismatches.length) {
  const label = STRICT ? "[seat-audit] FAIL" : "[seat-audit] warning";
  console.error(`\n${label}: ${mismatches.length} substage(s) signed by a different seat:`);
  for (const m of mismatches) {
    console.error(`  - ${m.substage}: declared "${m.declared}", report signed "${m.signed}"`);
    console.error(`    ${m.file}`);
  }
  console.error(
    "\n  A report proves WHAT was done, not that the right seat did it.\n" +
      "  Re-dispatch the substage to its declared executor and have them\n" +
      "  re-issue the report; do not edit the From line.",
  );
  // Advisory by default: a noisy blocking check gets ignored, which is worse
  // than no check. --strict is the version wired into a gate.
  process.exit(STRICT ? 1 : 0);
}

if (!AS_JSON) console.log("\n[seat-audit] OK: every checked report matches its declared executor");
process.exit(0);