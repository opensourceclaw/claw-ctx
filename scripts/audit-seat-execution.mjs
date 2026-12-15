#!/usr/bin/env node
/**
 * audit-seat-execution.mjs — 「谁做的」审计器(v6.23.1, ticket
 * task-friday-clawctx-release-seat-barrier-implementation-20261214, 交付 B)
 *
 * 存在理由:2026-12-14 ArchitectAgent 替 ReleaseAgent 席位做了
 * l25-autopr/github-release/npm-publish,所有 gate 只查「报告文件存在」,
 * 没有一个查「签名席位」。本脚本把 From: 与 SubStageRegistry.executor 对齐,
 * 让越权在分钟级可见(P2),并为 dispatch 前本地校验提供 --release-precheck(P0 补位)。
 *
 * 用法:
 *   node scripts/audit-seat-execution.mjs [--project <root>] [--json]
 *       advisory:全量 .devclaw/substage 报告,表格 + mismatch 列表,恒 exit 0
 *   ... --strict
 *       只判规范 validator 目录 (.devclaw/substage 下带 From: 的报告),
 *       有 mismatch → exit 1。不阻断 inbox 里的人工回执(它们天然由
 *       gate/reviewer 署名,席位语义不同)。
 *   ... --release-precheck <version>
 *       发布前本地闸门(CI 的 checkout 看不见 gitignored 的 .devclaw 报告,
 *       席位报告校验必须在触发方机器上完成):notes+CJK / 版本一致 /
 *       github-release 报告存在且 ReleaseAgent 签名。GO/NO-GO,exit 0/1。
 *   ... --tickets
 *       交付 C:扫描 origin/main 近 --since 个 commit 的 `Ticket:` 引用,
 *       报告 (1) 引用了不存在票据的 commit (2) 触碰发布面/源码却零回执的 merge。
 *
 * 三个实现红线(票 §四,均有针对性回归验证):
 *   坑1 executor 混用 persona(jarvis/friday/edith/peter)与泛角色面(test)
 *        → 名字先归一到 canonical agentId 再比集合。
 *   坑2 SubStage 只许读头部(front-matter 或前 20 行)+ 行首锚定。
 *        反例:security-scan 报告正文有 `next_substage: testing`,
 *        全文无锚定 match 会把报告错判给 testing —— 假 mismatch,比没有
 *        mismatch 更毒(票 §四坑2「不加断言会以为审计器抓到了问题」)。
 *   坑3 `SubStage:`/`From:` 均有粗体与非粗体两种活体写法,解析必须兼容。
 *
 * 明确不做(票 §五):不改任何已有报告、不加白名单、不静音两条真实 mismatch。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// ── args ────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, fb) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fb;
};
const PROJECT = path.resolve(opt("project", process.cwd()));
const JSON_OUT = flag("json");
const STRICT = flag("strict");
const PRECHECK = opt("release-precheck", null);
const TICKETS_MODE = flag("tickets");
const TICKETS_SINCE = opt("since", "50");
// release-signature pipeline (ticket task-friday-clawctx-release-signature-implementation):
const SIGN = opt("sign", null);            // L1-gated generator; --out only for verification runs
const VERIFY_L2 = opt("verify-l2", null);  // commit-surface verifier (CI guard entry)
const SIGN_OUT = opt("out", null);
// --out is a TEST-ONLY seam. CI must never pass it: the guard reads the
// canonical release-signatures/v<ver>.md. If you find yourself adding --out
// to a workflow, you are bypassing the commit-surface check.
const SIGN_NOTE = opt("note", "");

// ── name → canonical seat (坑1 的解法) ─────────────────────────────────────
// 三层命名空间:persona(Jarvis/Friday/…) → agentId(role-mapping.json:
// ProductAgent/DevAgent/ReleaseAgent/TestAgent/AdvisoryAgent)→ 报告里惯用的
// AgentRole face(ArchitectAgent/CodeAgent/… = 席位对外的名字)。
// 归一化规则:任何名字(小写化)→ 尽量映射到一个 agentId;映射不到返回 null
// (unknown token,不参与比较但不误伤:token 命中 persona 表也能等值)。
function loadRoleMaps() {
  const candidates = [
    path.join(PROJECT, "configs", "role-mapping.json"),
    path.join(PROJECT, "..", "devclaw", "configs", "role-mapping.json"),
  ];
  let agents = {};
  for (const p of candidates) {
    try {
      agents = JSON.parse(fs.readFileSync(p, "utf-8")).agents ?? {};
      break;
    } catch { /* next */ }
  }
  // AgentRole face(as used in `From:` lines)→ agentId。
  // 源:devclaw src/permissions/role.ts roleFace() 的投影 + 本地观测的活体写法。
  const FACE = {
    architectagent: "ProductAgent", productagent: "ProductAgent",
    governagent: "ProductAgent", observeagent: "ProductAgent",
    codeagent: "DevAgent", buildagent: "DevAgent", devagent: "DevAgent",
    testagent: "TestAgent", test: "TestAgent",
    releaseagent: "ReleaseAgent", deployagent: "ReleaseAgent", operateagent: "ReleaseAgent",
    advisoryagent: "AdvisoryAgent",
  };
  const personaLower = Object.fromEntries(
    Object.entries(agents).map(([p, a]) => [p.toLowerCase(), String(a).toLowerCase()]),
  );
  const faceLower = Object.fromEntries(Object.entries(FACE).map(([k, v]) => [k, v.toLowerCase()]));
  /** @returns {string[]} canonical seat ids this name can mean ([] = unknown) */
  const canon = (name) => {
    const n = String(name).toLowerCase().trim();
    const out = new Set();
    if (personaLower[n]) out.add(personaLower[n]);
    else {
      // persona key may itself be an agentId spelling (friday -> devagent)
      const byFace = faceLower[n];
      if (byFace) out.add(byFace);
      // a raw agentId token equals itself as a seat
      if (Object.values(personaLower).includes(n)) out.add(n);
    }
    return [...out];
  };
  return { agents, canon };
}
const { canon } = loadRoleMaps();

/** tokens of a name-string, canonicalized; also keeps the raw tokens so
 *  equal-but-unmapped names still match (persona not in role-mapping). */
function seatsOf(text) {
  const tokens = (String(text).match(/[A-Za-z][A-Za-z0-9]*/g) ?? []).map((t) => t.toLowerCase());
  const out = new Set(tokens);
  for (const t of tokens) for (const c of canon(t)) out.add(c);
  return out;
}
const hit = (a, b) => [...a].some((x) => b.has(x));

// ── registry (executor 声明源) ─────────────────────────────────────────────
// LAZY on purpose: only the table/strict audit needs devclaw. --sign,
// --verify-l2 and --tickets must run where no devclaw checkout exists (the
// CI guard). Candidates: explicit --devclaw, sibling of --project, sibling of
// cwd — no silent fallback to the caller's tree (wrong registry is worse).
let subs = [];
function ensureRegistry() {
  if (subs.length) return;
  const REG = "dist_ts/src/process/SubStageRegistry.js";
  const regCandidates = [
    opt("devclaw", "") ? path.join(opt("devclaw", ""), REG) : "",
    path.join(PROJECT, "..", "devclaw", REG),
    path.join(process.cwd(), "..", "devclaw", REG),
  ].filter(Boolean);
  let regErr = "no candidates";
  for (const regPath of regCandidates) {
    try {
      subs = require(regPath).SUB_STAGE_DEFINITIONS ?? [];
      if (subs.length) return;
    } catch (e) { regErr = e.message; }
  }
  console.error(`[seat-audit] cannot load SubStageRegistry: ${regErr} (tried: ${regCandidates.join(" ; ")})`);
  process.exit(2);
}

// ── header-only metadata parsing(坑2 + 坑3)────────────────────────────────
function headerWindow(text) {
  // front matter block if present; else first 20 lines. Body prose NEVER counts.
  const m = text.match(/^---[ \t]*\n([\s\S]*?)\n---/);
  if (m) return m[1];
  return text.split("\n").slice(0, 20).join("\n");
}
const FIELD = (name) => new RegExp(`^\\s*\\*{0,2}${name}\\*{0,2}\\s*:\\s*(.+)$`, "im");
function readField(file, name) {
  let text;
  try { text = fs.readFileSync(file, "utf-8"); } catch { return null; }
  const m = headerWindow(text).match(FIELD(name));
  return m ? m[1].trim().replace(/\*+$/, "") : null;
}

function ownerSub(file) {
  const byField = readField(file, "SubStage")?.toLowerCase().replace(/[^a-z0-9-]/g, "");
  const byFieldHit = byField ? subs.find((s) => s.id === byField) : null;
  if (byFieldHit) return byFieldHit;
  const base = path.basename(file);
  const tok = base.split(/[-.]/)[0];
  const byPrefix = subs.find((s) => s.id === tok);
  if (byPrefix) return byPrefix;
  const byContain = subs.find((s) => base.includes(`${s.id}-`));
  if (byContain) return byContain;
  // fallback for short filenames that only PREFIX the registry id
  // (e2e-report-* → e2e-scenarios). Ambiguous prefixes stay unmapped —
  // a wrong attribution is worse than a conservative skip (坑2's lesson).
  const starts = subs.filter((s) => s.id.startsWith(`${tok}-`));
  return starts.length === 1 ? starts[0] : null;
}

function walkMd(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkMd(p));
    else if (ent.name.endsWith(".md")) out.push(p);
  }
  return out;
}

// ── core audit (skipped entirely by the signature/tickets modes: they must
//    work in a CI checkout where devclaw does not exist at all) ─────────────
const SUBSTAGE_DIR = path.join(PROJECT, ".devclaw", "substage");
if (!PRECHECK && !SIGN && VERIFY_L2 === null && !TICKETS_MODE) {
const files = walkMd(SUBSTAGE_DIR).filter((f) => readField(f, "From"));
// strict/advisory see the SAME set (.devclaw/substage is entirely the
// validators' canonical territory — filenames vary: *-report-v*.md,
// github-release-v*.md); they differ only in exit-code semantics below.
  // F-E2E-1: on a clean CI checkout there is no devclaw sibling to load —
  // --strict is defense-in-depth, it must say "cannot check" and pass,
  // NOT crash the release chain with exit 2 (a silent exit 0 would be
  // fake-green; these two lines are the difference).
  const REG_TRIES = [
    opt("devclaw", "") ? path.join(opt("devclaw", ""), "dist_ts/src/process/SubStageRegistry.js") : "",
    path.join(PROJECT, "..", "devclaw", "dist_ts/src/process/SubStageRegistry.js"),
    path.join(process.cwd(), "..", "devclaw", "dist_ts/src/process/SubStageRegistry.js"),
  ].filter(Boolean);
  let haveRegistry = false;
  for (const rp of REG_TRIES) {
    try { subs = require(rp).SUB_STAGE_DEFINITIONS ?? []; if (subs.length) { haveRegistry = true; break; } } catch { /* next */ }
  }
  if (!haveRegistry) {
    console.log("[seat-audit] no SubStageRegistry available (no devclaw checkout) — cannot resolve declared executors; skipping seat comparison.");
    console.log("[seat-audit] this is expected on a clean CI checkout; --strict is defense-in-depth, not a release gate.");
    process.exit(0);
  }
const rows = [];
for (const f of files) {
  const from = readField(f, "From");
  const sub = ownerSub(f);
  const signed = seatsOf(from);
  const ok = sub ? hit(seatsOf(sub.executor), signed) : true; // unmapped ≠ mismatch
  rows.push({
    file: path.relative(PROJECT, f),
    substage: sub?.id ?? "(unmapped)",
    declared: sub?.executor ?? "(none)",
    signed: from,
    ok,
  });
}
const mismatches = rows.filter((r) => !r.ok);

if (JSON_OUT) {
  console.log(JSON.stringify({ rows, mismatches: mismatches.length }, null, 2));
} else {
  const w = (s, n) => String(s).padEnd(n);
  console.log(w("SUBSTAGE", 18) + w("DECLARED", 10) + w("SIGNED", 30) + "FILE");
  for (const r of rows) console.log(w(r.substage, 18) + w(r.declared, 10) + w(r.signed, 30) + r.file);
  console.log(`\n[seat-audit] ${rows.length} reports, ${mismatches.length} mismatches${STRICT ? " (STRICT)" : " (advisory)"}`);
  for (const m of mismatches) console.log(`  MISMATCH: ${m.substage} declared=${m.declared} signed by "${m.signed}" (${m.file})`);
}
process.exit(STRICT && mismatches.length > 0 ? 1 : 0);
}

// ── L1 core (shared by --release-precheck and --sign; design §二 layer L1) ──
// seatsOf("edith releaseagent") hardcodes a persona — RULING-2 says the unit
// of authorization is the SEAT; resolve it via role-mapping so the source
// never enumerates personas either.
function releaseSeatSet() {
  const want = new Set(["releaseagent", "edith", "release"]);
  const out = new Set();
  for (const [persona, agentId] of Object.entries(loadRoleMaps().agents ?? {})) {
    if (want.has(String(agentId).toLowerCase()) || want.has(persona.toLowerCase())) {
      for (const s of seatsOf(`${persona} ${agentId}`)) out.add(s);
    }
  }
  for (const t of want) out.add(t); // raw fallbacks when role-mapping absent
  return out;
}
function runL1(V) {
  const ok = [];
  const fails = [];
  const notes = path.join(PROJECT, "release-notes", `v${V}.md`);
  if (fs.existsSync(notes)) {
    ok.push(`notes: release-notes/v${V}.md present`);
    try {
      execFileSync(process.execPath, [path.join(PROJECT, "scripts", "check-release-cjk.mjs"), "--file", notes], { stdio: "pipe" });
      ok.push("notes: CJK preflight ok");
    } catch (e) { fails.push(`notes: CJK preflight FAILED — ${String(e.stdout || e.message).split("\n")[0]}`); }
  } else fails.push(`notes: missing release-notes/v${V}.md`);
  let pv = "", mv = "";
  try { pv = JSON.parse(fs.readFileSync(path.join(PROJECT, "package.json"), "utf-8")).version; } catch { /* fail below */ }
  try { mv = JSON.parse(fs.readFileSync(path.join(PROJECT, "openclaw.plugin.json"), "utf-8")).version; } catch { /* fail below */ }
  if (pv === V) ok.push(`version: package.json=${pv} matches`); else fails.push(`version: package.json=${pv} != ${V}`);
  if (mv === V) ok.push(`version: openclaw.plugin.json=${mv} matches`); else fails.push(`version: openclaw.plugin.json=${mv} != ${V}`);
  const rel = path.join(SUBSTAGE_DIR, "release", `github-release-v${V}.md`);
  if (fs.existsSync(rel)) {
    const from = readField(rel, "From");
    if (from && hit(seatsOf(from), releaseSeatSet())) ok.push(`seat-report: ${path.relative(PROJECT, rel)} signed by "${from}" (ReleaseAgent) ✓`);
    else fails.push(`seat-report: ${path.relative(PROJECT, rel)} signed "${from ?? "(no From)"}", NOT the ReleaseAgent seat`);
  } else fails.push(`seat-report: missing ${path.relative(PROJECT, rel)} — the ReleaseAgent seat must produce this before dispatch`);
  return { ok, fails };
}

// ── --release-precheck: dispatch 前本地闸门(CI checkout 无 .devclaw 的补位)─
if (PRECHECK !== null) {
  const V = String(PRECHECK).replace(/^v/, "");
  const { ok, fails } = runL1(V);
  for (const l of ok) console.log(`[precheck] OK   ${l}`);
  for (const l of fails) console.log(`[precheck] FAIL ${l}`);
  console.log(fails.length ? `[precheck] NO-GO for ${V} (${fails.length} blocking)` : `[precheck] GO for ${V}`);
  process.exit(fails.length ? 1 : 0);
}

// ── --sign <ver>: L1-gated signature generator (交付 A) ────────────────────
// RULING 2 (design-review): the signature file's SUBJECT is a claim by the
// ReleaseAgent seat. Running this mode from any other seat is equivalent to
// forgery — the only machine-side gate is L1 itself (it demands a
// ReleaseAgent-SIGNED github-release report before writing anything).
// --out is a verification seam for CI/tests only; the canonical path is
// release-signatures/v<ver>.md, first real file authored by the seat.
if (SIGN !== null) {
  const V = String(SIGN).replace(/^v/, "");
  const { ok, fails } = runL1(V);
  for (const l of ok) console.log(`[sign] L1 OK   ${l}`);
  for (const l of fails) console.log(`[sign] L1 FAIL ${l}`);
  if (fails.length) { console.log(`[sign] REFUSED: L1 not green for ${V}, nothing written`); process.exit(1); }

  const sha256 = (file) => require("node:crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  let commit = "";
  try { commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: PROJECT, encoding: "utf-8" }).trim(); } catch { /* fail below */ }
  if (!/^[0-9a-f]{40}$/.test(commit)) { console.log("[sign] REFUSED: cannot resolve HEAD"); process.exit(1); }
  const reportFile = path.join(SUBSTAGE_DIR, "release", `github-release-v${V}.md`);

  const content = [
    "---",
    "sigVersion: 1",
    "Seat: ReleaseAgent",
    `version: ${V}`,
    `signedAt: ${new Date().toISOString().replace(/\.\d{3}Z$/, "Z")}`,
    `notesSha256: ${sha256(path.join(PROJECT, "release-notes", `v${V}.md`))}`,
    `reportSha256: ${sha256(reportFile)}`,
    `signedAgainstCommit: ${commit}`,
    "verdict: PASS",
    "---",
    "",
    `# Release Signature — v${V}`,
    "",
    "The ReleaseAgent seat approved this release. It is an audit-trail record,",
    "not a cryptographic guarantee against an attacker inside the same user",
    "account (see the pipeline design, C-3).",
    "",
    "Verification boundary, by design:",
    `- CI (L2) re-computes notesSha256 against release-notes/v${V}.md and checks`,
    "  signedAgainstCommit as an ancestor of the released commit.",
    "- The seat report lives in a gitignored directory; its content hash",
    "  (reportSha256) was verified locally (L1) at signing time only.",
    "",
  ].join("\n") + (SIGN_NOTE ? `${String(SIGN_NOTE).trim()}\n` : "");

  // R-2 blacklist — data-driven: personas come from role-mapping, paths from
  // the known internal layout. Never hardcode names in source (that would
  // itself put personas into the public repo).
  const personaRe = new RegExp(`\\b(${Object.keys(loadRoleMaps().agents ?? {}).join("|") || "x^"})\\b`);
  const BANNED = [
    [/inbox\//, "inbox/ path"],
    [/\.devclaw\//, ".devclaw/ path"],
    [/docs\/detailed\//, "docs/detailed/ path"],
    [personaRe, "persona name"],
    [/\/Users\/|\/home\/[a-z]/, "local absolute path"],
  ];
  const violations = BANNED.filter(([re]) => re.test(content)).map(([, why]) => why);
  if (violations.length) { console.log(`[sign] REFUSED: signature content violates R-2 (${violations.join(", ")}) — nothing written`); process.exit(1); }

  const target = SIGN_OUT ? path.resolve(SIGN_OUT) : path.join(PROJECT, "release-signatures", `v${V}.md`);
  if (fs.existsSync(target)) {
    const cur = fs.readFileSync(target, "utf-8");
    const sameExceptTime = (a, b) => a.replace(/signedAt: .*\n/, "") === b.replace(/signedAt: .*\n/, "");
    if (cur === content) { console.log(`[sign] unchanged: ${target} already identical, not rewritten`); process.exit(0); }
    if (sameExceptTime(cur, content)) { console.log(`[sign] unchanged (modulo signedAt): ${target}, not rewritten`); process.exit(0); }
    console.log(`[sign] REFUSED: ${target} exists with DIFFERENT content — refusing to overwrite (overwriting hides post-signature notes changes). Re-sign under a new decision instead.`);
    process.exit(2);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, target); // atomic: never a half-written signature
  console.log(`[sign] wrote ${target}`);
  process.exit(0);
}

// ── --verify-l2 <ver>: commit-surface verifier (CI guard entry, 交付 B) ─────
// Every check reads ONLY committed paths (R-1's whole point). The last line
// keeps the C-2 boundary VISIBLE in CI logs instead of silently skipping it.
if (VERIFY_L2 !== null) {
  const V = String(VERIFY_L2).replace(/^v/, "");
  const fatal = [];
  const sigPath = SIGN_OUT ? path.resolve(SIGN_OUT) : path.join(PROJECT, "release-signatures", `v${V}.md`);
  if (!fs.existsSync(sigPath)) {
    console.log(`[l2] FATAL: missing ${path.relative(PROJECT, sigPath)} — the ReleaseAgent seat must run:`);
    console.log(`[l2]        npm run seat-audit -- --release-precheck ${V}   (L1, local)`);
    console.log(`[l2]        node scripts/audit-seat-execution.mjs --sign ${V}  (writes the signature)`);
    console.log(`[l2]        …then commit release-signatures/v${V}.md via PR.`);
    process.exit(1);
  }
  const REQUIRED = ["sigVersion", "Seat", "version", "signedAt", "notesSha256", "reportSha256", "signedAgainstCommit", "verdict"];
  const fields = {};
  for (const k of REQUIRED) fields[k] = readField(sigPath, k);
  const missing = REQUIRED.filter((k) => !fields[k]);
  if (missing.length) fatal.push(`missing/blank fields: ${missing.join(", ")}`);
  if (fields.sigVersion && fields.sigVersion !== "1") fatal.push(`unsupported sigVersion "${fields.sigVersion}" (this verifier implements 1)`);
  if (fields.Seat && fields.Seat.trim() !== "ReleaseAgent") fatal.push(`seat is "${fields.Seat}", required ReleaseAgent`);
  if (fields.version && fields.version.trim() !== V) fatal.push(`version mismatch: signature says "${fields.version}", releasing "${V}"`);
  if (fields.notesSha256 && !/^[0-9a-f]{64}$/.test(fields.notesSha256)) fatal.push("notesSha256 is not 64-hex");
  if (fields.reportSha256 && !/^[0-9a-f]{64}$/.test(fields.reportSha256)) fatal.push("reportSha256 is not 64-hex");
  if (fields.signedAgainstCommit && !/^[0-9a-f]{40}$/.test(fields.signedAgainstCommit)) fatal.push("signedAgainstCommit is not a full sha");
  // RULING 1: REAL recomputation against the committed notes — one modified
  // byte of notes MUST turn this red (verified with tamper fixtures).
  if (fields.notesSha256 && /^[0-9a-f]{64}$/.test(fields.notesSha256)) {
    const notes = path.join(PROJECT, "release-notes", `v${V}.md`);
    if (!fs.existsSync(notes)) fatal.push(`release-notes/v${V}.md absent — nothing to verify notesSha256 against`);
    else {
      const actual = require("node:crypto").createHash("sha256").update(fs.readFileSync(notes)).digest("hex");
      if (actual !== fields.notesSha256) fatal.push(`notesSha256 mismatch (actual ${actual.slice(0, 12)}… declared ${fields.notesSha256.slice(0, 12)}…) — notes changed after signing, redo L1`);
      else console.log(`[l2] OK notesSha256 recomputed and matches (${actual.slice(0, 12)}…)`);
    }
  }
  // commit ancestry
  if (fields.signedAgainstCommit && /^[0-9a-f]{40}$/.test(fields.signedAgainstCommit)) {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", fields.signedAgainstCommit, "HEAD"], { cwd: PROJECT, stdio: "pipe" });
      console.log(`[l2] OK signedAgainstCommit ${fields.signedAgainstCommit.slice(0, 12)}… is an ancestor of HEAD`);
    } catch (e) {
      // F-REL-1: git exit codes carry DIFFERENT meanings and must not share one
      // message. A shallow checkout (unresolvable object, exit 128) previously
      // reported "unmerged branch or stale HEAD" — sending the investigation
      // after the signature instead of after the checkout.
      const code = typeof e?.status === "number" ? e.status : undefined;
      if (code === 1) {
        fatal.push(`signedAgainstCommit ${fields.signedAgainstCommit.slice(0, 12)}… is NOT an ancestor of HEAD — signature from an unmerged branch or stale HEAD`);
      } else if (code === 128) {
        fatal.push(`signedAgainstCommit ${fields.signedAgainstCommit.slice(0, 12)}… cannot be resolved in this checkout (git exit 128) — the checkout is probably shallow; this check requires fetch-depth: 0`);
      } else {
        fatal.push(`signedAgainstCommit ancestry check failed with unexpected status ${code ?? "unknown"} (git error)`);
      }
    }
  }
  // C-2 visibility, never silence:
  console.log("[l2] NOTE: report integrity verified locally only (L1); reportSha256 recorded, not recomputable from the commit surface.");
  for (const f of fatal) console.log(`[l2] FATAL ${f}`);
  console.log(fatal.length ? `[l2] REJECTED v${V} (${fatal.length} fatal)` : `[l2] ACCEPTED v${V}`);
  process.exit(fatal.length ? 1 : 0);
}

// ── 交付 C(--tickets):无回执工作的可见性 ──────────────────────────────────
// 约定(main 上生效):凡 pipeline 工作,merge/squash commit 信息含
//   `Ticket: <repo-relative path>`
// 本模式双向检查:引用了不存在的票 → ORPHAN;触碰发布面/CI/源码但无任何
// Ticket 引用 → UNREPORTED。只读 git 历史,不改任何东西。
if (TICKETS_MODE) {
  // NOTE: `-- . origin/main` was tried once here and REMOVED: after `--`,
  // git treats BOTH tokens as pathspecs, silently dropping empty commits
  // without erroring — exactly the "check fails open" class this tool exists
  // to catch. Plain HEAD history is what we audit.
  let log = "";
  try {
    log = execFileSync("git", ["log", `-${TICKETS_SINCE}`, "--no-merges", "--pretty=format:%h\x01%s\x01%b\x02"], { cwd: PROJECT, encoding: "utf-8" });
  } catch (e) { console.error(`[tickets] git log failed: ${e.message}`); process.exit(2); }
  const entries = log.split("\x02").map((s) => s.trim()).filter(Boolean).map((s) => {
    const [h, subject, body = ""] = s.split("\x01");
    return { h, subject, body };
  });
  let refs = 0;
  const orphans = [];
  const unreported = [];
  const sensitive = /(\.github\/workflows|package\.json|openclaw\.plugin\.json|src\/)/;
  for (const e of entries) {
    const m = [...e.body.matchAll(/Ticket:\s*([^\s]+\.md)/g), ...e.subject.matchAll(/Ticket:\s*([^\s]+\.md)/g)];
    if (m.length) {
      refs++;
      for (const t of m) {
        const p = t[1];
        // refs may be repo-relative, workspace-relative ("devclaw/inbox/…")
        // or absolute — try all three spellings.
        const candidates = [path.join(PROJECT, p), path.join(PROJECT, "..", p), path.resolve(p)];
        if (!candidates.some((c) => fs.existsSync(c))) orphans.push(`${e.h} ${e.subject.slice(0, 60)} → ${p}`);
      }
    } else {
      let touched = "";
      try { touched = execFileSync("git", ["show", "--name-only", "--pretty=", e.h], { cwd: PROJECT, encoding: "utf-8" }); } catch { /* skip */ }
      if (sensitive.test(touched)) unreported.push(`${e.h} ${e.subject.slice(0, 72)}`);
    }
  }
  console.log(`[tickets] scanned ${entries.length} commits: ${refs} carry Ticket:, ${orphans.length} orphan refs, ${unreported.length} unreported sensitive commits`);
  for (const o of orphans) console.log(`  ORPHAN: ${o}`);
  for (const u of unreported) console.log(`  UNREPORTED: ${u}`);
  process.exit(0); // advisory-first policy (票 §三B 的理由)
}

// all modes exit in their own branch; the table/strict path exits inside its
// block (mismatches is block-scoped — no trailing reference here).
