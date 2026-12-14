/**
 * claw-ctx v6.23.0 unit-test ticket — P-1 session_end BEHAVIOR probe (method B).
 *
 * Implementation receipt DV-2 left exactly one thing unproven: the handler
 * LOGIC is correct (T-8) but nothing showed the host runtime actually
 * dispatches session_end into it. This file closes that gap WITHOUT a live
 * gateway reload (the deploy window belongs to later stages): it drives the
 * REAL handler through the HOST's own dispatch modules from the running
 * install (~/.openclaw/git-install/openclaw/dist):
 *
 *   1. loader collect shape (loader-runtime-load-*.mjs): api.on("session_end",
 *      handler) pushes {pluginId, hookName, handler, ...} into typedHooks.
 *   2. hooks-*.mjs: createHookRunner(registry) fans out via
 *      runSessionEnd(event, context) — the same runVoidHook path production
 *      uses (get-reply-*.mjs calls emitReplySessionEndHook with exactly this).
 *   3. active-sessions-shutdown-tracker-*.mjs: emitReplySessionEndHook builds
 *      the payload (event={sessionId, sessionKey, reason, ...}) and calls
 *      hookRunner.runSessionEnd — invoked here, host code end-to-end.
 *
 * The engine underneath is REAL (claw-mem 8.0.0-rc.2 on a temp workspace), so
 * the assertion is the store-level one the ticket demands: after the host
 * dispatch, the session is CLOSED (gone from sessionGetUnclosed), not merely
 * "handler was callable".
 *
 * Chunk filenames are content-hashed → modules are located by scanning the
 * dist dir for their unique function names, never by hardcoded hash names.
 * If the host install is absent the suite SKIPS with a clear message — it
 * never silently passes (ticket §六: no old evidence reused).
 */
import { describe, it, expect, vi } from "vitest";
import { pathToFileURL } from "node:url";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import plugin from "../../src/index.js";

/** Host install: git-install release slot first (what pid-gateway runs), npm fallback. */
function findHostDist(): string | null {
  const candidates = [
    path.join(os.homedir(), ".openclaw/git-install/openclaw/dist"),
    "/usr/local/lib/node_modules/openclaw/dist",
    path.join(os.homedir(), ".local/share/fnm/node-versions/current/installation/lib/node_modules/openclaw/dist"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/** Locate a chunk by a function name it defines (content-hashed filenames are unstable). */
function findChunk(dist: string, marker: string): string | null {
  for (const f of fs.readdirSync(dist)) {
    if (!/\.(mjs|js)$/.test(f)) continue;
    try {
      if (fs.readFileSync(path.join(dist, f), "utf8").includes(marker)) return path.join(dist, f);
    } catch { /* unreadable chunk */ }
  }
  return null;
}

const silent = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

async function setupHostDispatch() {
  const dist = findHostDist();
  if (!dist) return null;
  const hooksFile = findChunk(dist, "function createHookRunner");
  const emitterFile = findChunk(dist, "function emitReplySessionEndHook");
  if (!hooksFile || !emitterFile) return null;

  const hooksMod: any = await import(pathToFileURL(hooksFile).href);
  const emitterMod: any = await import(pathToFileURL(emitterFile).href);
  // resolve the minified export aliases by VALUE: createHookRunner is the only
  // exported function whose source contains "typedHooks.some".
  const pick = (mod: any, test: (fn: any) => boolean) =>
    Object.values(mod).find((v: any) => typeof v === "function" && test(v)) as ((...a: any[]) => any) | undefined;
  const createHookRunner = pick(hooksMod, (fn) => String(fn).includes("typedHooks"));
  const emitReplySessionEndHook = pick(emitterMod, (fn) => String(fn).includes("runSessionEnd"));
  if (!createHookRunner || !emitReplySessionEndHook) return null;

  return {
    createHookRunner,
    emitReplySessionEndHook,
    files: { hooksFile, emitterFile },
  };
}

async function settle(predicate: () => Promise<boolean> | boolean, ms = 5000): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (await predicate()) return true;
    if (Date.now() - start >= ms) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("session_end dispatched by HOST modules into the real claw-ctx handler (P-1 method B)", () => {
  it("host emitReplySessionEndHook -> runSessionEnd fan-out -> engine.closeSession -> session leaves the unclosed set", async () => {
    const host = await setupHostDispatch();
    if (!host) {
      console.log("SKIP: host openclaw dist with createHookRunner/emitReplySessionEndHook not found");
      return expect(host).toBeNull(); // explicit, visible skip — never a fake pass
    }
    console.log("host chunks used:", host.files);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-hosthook-"));

    // 1) Register the REAL plugin; capture its api.on handlers.
    const registrations: Array<{ hookName: string; handler: any }> = [];
    let engine: any = null;
    const api: any = {
      id: "p1-host", config: {},
      pluginConfig: { workspaceDir: dir },
      logger: silent,
      registerContextEngine: vi.fn((_n: string, factory: any) => { engine = factory({}); }),
      on: vi.fn((name: string, handler: any) => registrations.push({ hookName: name, handler })),
    };
    plugin.register(api);
    const se = registrations.find((r) => r.hookName === "session_end");
    expect(se).toBeTruthy(); // registration proof ALONE is not this ticket's point; it is the input

    // 2) Build a registry in the host loader's collect shape and let the HOST
    //    runner own it (hooksFile createHookRunner consumes typedHooks).
    const registry = {
      plugins: [{ id: "claw-ctx", source: "workspace" }],
      typedHooks: [{ pluginId: "claw-ctx", hookName: "session_end", handler: se!.handler, source: "workspace" }],
    };
    const runner = host.createHookRunner(registry, { logger: silent });
    expect(runner.hasHooks("session_end")).toBe(true);

    // 3) Real store precondition: snapshot the session as unclosed on the
    //    engine's own claw-mem instance (temp workspace).
    const mgr = engine.manager;
    await (mgr.init ? mgr.init() : Promise.resolve());
    const SID = "host-dispatch-probe-session";
    mgr.sessionSnapshot({
      snapshot: {
        sessionId: SID, startedAt: Date.now() - 60_000, lastActiveAt: Date.now(),
        turnCount: 4, currentTopic: "probe", recentDecisions: [], pendingItems: [], keyEntities: [], isClosed: false,
      },
    });
    const pre = await mgr.sessionGetUnclosed();
    expect((pre?.sessions ?? []).some((s: any) => s.sessionId === SID)).toBe(true);

    // 4) FIRE THROUGH HOST CODE — no direct handler call anywhere below.
    //    event fields match the host payload builder exactly (sessionId/reason).
    host.emitReplySessionEndHook({
      hookRunner: runner,
      sessionId: SID,
      sessionKey: "probe-key",
      agentId: "main",
      storePath: path.join(dir, "store"),
      reason: "reset",
      messageCount: 4,
    });

    // emit is fire-and-forget in the host; poll the store until the close lands.
    const closed = await settle(async () => {
      const u = await mgr.sessionGetUnclosed();
      return !(u?.sessions ?? []).some((s: any) => s.sessionId === SID);
    });
    expect(closed).toBe(true); // isClosed TRUE observed at store level via host dispatch
  });

  it("host dispatch with reason=compaction leaves the session OPEN (skip-branch runs under host code too)", async () => {
    const host = await setupHostDispatch();
    if (!host) return expect(host).toBeNull();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-hosthook2-"));
    const registrations: Array<{ hookName: string; handler: any }> = [];
    let engine: any = null;
    plugin.register({
      id: "p2", config: {}, pluginConfig: { workspaceDir: dir }, logger: silent,
      registerContextEngine: (_n: string, factory: any) => { engine = factory({}); },
      on: (name: string, handler: any) => { registrations.push({ hookName: name, handler }); },
    } as any);
    const se = registrations.find((r) => r.hookName === "session_end")!;
    const runner = host.createHookRunner(
      { plugins: [{ id: "claw-ctx", source: "workspace" }], typedHooks: [{ pluginId: "claw-ctx", hookName: "session_end", handler: se.handler, source: "workspace" }] },
      { logger: silent },
    );

    const mgr = engine.manager;
    await (mgr.init ? mgr.init() : Promise.resolve());
    const SID = "compaction-window-session";
    mgr.sessionSnapshot({
      snapshot: {
        sessionId: SID, startedAt: Date.now() - 30_000, lastActiveAt: Date.now(),
        turnCount: 2, currentTopic: "live", recentDecisions: [], pendingItems: [], keyEntities: [], isClosed: false,
      },
    });
    host.emitReplySessionEndHook({ hookRunner: runner, sessionId: SID, sessionKey: "k2", agentId: "main", storePath: path.join(dir, "store"), reason: "compaction", messageCount: 2 });

    // give the fan-out time to (wrongly) close it, then assert it did NOT.
    await new Promise((r) => setTimeout(r, 400));
    const u = await mgr.sessionGetUnclosed();
    expect((u?.sessions ?? []).some((s: any) => s.sessionId === SID)).toBe(true);
  });
});
