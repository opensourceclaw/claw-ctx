/**
 * claw-ctx v6.23.0 BUILD/integration-test — I-2: the PACKAGED entry, not src.
 *
 * unit-test's P-1 imported src/index.js; this proves dist/src/index.js survives
 * the same host-dispatch journey end to end, plus the drift check the
 * integration ticket demands: src and dist must register the IDENTICAL hook
 * name set (catches "source changed, artifact rebuilt from stale tree").
 *
 * Same host modules as the src probe: createHookRunner + emitReplySessionEndHook
 * located by function-name scan (content-hashed chunk names are unstable).
 * Host dist absent -> explicit SKIP with printed reason, never silent green.
 * Store side effects stay on a TEMP workspace; ~/.openclaw is never written.
 */
import { describe, it, expect, vi } from "vitest";
import { pathToFileURL } from "node:url";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
// THE point of this file: dist, not src.
import pluginDist from "../../dist/src/index.js";
import pluginSrc from "../../src/index.js";

const silent = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function findHostDist(): string | null {
  const candidates = [
    path.join(os.homedir(), ".openclaw/git-install/openclaw/dist"),
    "/usr/local/lib/node_modules/openclaw/dist",
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}
function findChunk(dist: string, marker: string): string | null {
  for (const f of fs.readdirSync(dist)) {
    if (!/\.(mjs|js)$/.test(f)) continue;
    try {
      if (fs.readFileSync(path.join(dist, f), "utf8").includes(marker)) return path.join(dist, f);
    } catch { /* unreadable */ }
  }
  return null;
}

async function setupHostDispatch() {
  const dist = findHostDist();
  if (!dist) return null;
  const hooksFile = findChunk(dist, "function createHookRunner");
  const emitterFile = findChunk(dist, "function emitReplySessionEndHook");
  if (!hooksFile || !emitterFile) return null;
  const hooksMod: any = await import(pathToFileURL(hooksFile).href);
  const emitterMod: any = await import(pathToFileURL(emitterFile).href);
  const pick = (mod: any, test: (fn: any) => boolean) =>
    Object.values(mod).find((v: any) => typeof v === "function" && test(v)) as ((...a: any[]) => any) | undefined;
  const createHookRunner = pick(hooksMod, (fn) => String(fn).includes("typedHooks"));
  const emitReplySessionEndHook = pick(emitterMod, (fn) => String(fn).includes("runSessionEnd"));
  if (!createHookRunner || !emitReplySessionEndHook) return null;
  return { createHookRunner, emitReplySessionEndHook, hooksFile, emitterFile };
}

function registerIntoHostRegistry(pluginEntry: any, workspaceDir: string) {
  const registrations: Array<{ hookName: string; handler: any }> = [];
  let engine: any = null;
  pluginEntry.register({
    id: "i2-integration", config: {}, pluginConfig: { workspaceDir }, logger: silent,
    registerContextEngine: vi.fn((_n: string, factory: any) => { engine = factory({}); }),
    on: vi.fn((name: string, handler: any) => { registrations.push({ hookName: name, handler }); }),
  } as any);
  return { registrations, engine };
}

async function settle(predicate: () => Promise<boolean> | boolean, ms = 5000): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (await predicate()) return true;
    if (Date.now() - start >= ms) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("I-2 packaged dist entry dispatched by HOST modules (integration)", () => {
  it("dist/src/index.js: host session_end reset closes the store entry; compaction stays open", async () => {
    const host = await setupHostDispatch();
    if (!host) {
      console.log("SKIP I-2: host openclaw dist (createHookRunner/emitReplySessionEndHook) not found");
      return expect(host).toBeNull();
    }
    console.log("I-2 host chunks:", host.hooksFile, "+", host.emitterFile);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-i2-dist-"));
    const { registrations, engine } = registerIntoHostRegistry(pluginDist, dir);
    const se = registrations.find((r) => r.hookName === "session_end");
    expect(se).toBeTruthy();

    const runner = host.createHookRunner(
      { plugins: [{ id: "claw-ctx", source: "workspace" }], typedHooks: [{ pluginId: "claw-ctx", hookName: "session_end", handler: se!.handler, source: "workspace" }] },
      { logger: silent },
    );
    expect(runner.hasHooks("session_end")).toBe(true);

    const mgr = engine.manager;
    await (mgr.init ? mgr.init() : Promise.resolve());
    const SID = "i2-dist-probe-session";
    mgr.sessionSnapshot({
      snapshot: {
        sessionId: SID, startedAt: Date.now() - 60_000, lastActiveAt: Date.now(),
        turnCount: 3, currentTopic: "i2", recentDecisions: [], pendingItems: [], keyEntities: [], isClosed: false,
      },
    });
    expect((await mgr.sessionGetUnclosed()).sessions.some((s: any) => s.sessionId === SID)).toBe(true);

    // reset → closed, through the PACKAGED handler
    host.emitReplySessionEndHook({ hookRunner: runner, sessionId: SID, sessionKey: "k", agentId: "main", storePath: path.join(dir, "store"), reason: "reset", messageCount: 3 });
    expect(await settle(async () => !((await mgr.sessionGetUnclosed())?.sessions ?? []).some((s: any) => s.sessionId === SID))).toBe(true);

    // compaction → stays OPEN (second probe session)
    const SID2 = "i2-dist-compaction-session";
    mgr.sessionSnapshot({
      snapshot: {
        sessionId: SID2, startedAt: Date.now() - 30_000, lastActiveAt: Date.now(),
        turnCount: 2, currentTopic: "i2c", recentDecisions: [], pendingItems: [], keyEntities: [], isClosed: false,
      },
    });
    host.emitReplySessionEndHook({ hookRunner: runner, sessionId: SID2, sessionKey: "k2", agentId: "main", storePath: path.join(dir, "store"), reason: "compaction", messageCount: 2 });
    await new Promise((r) => setTimeout(r, 400));
    expect(((await mgr.sessionGetUnclosed())?.sessions ?? []).some((s: any) => s.sessionId === SID2)).toBe(true);
  });

  it("I-2 drift check: src and dist register the identical hook name set", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claw-ctx-i2-src-"));
    const src = registerIntoHostRegistry(pluginSrc, dir);
    const dst = registerIntoHostRegistry(pluginDist, dir);
    const srcHooks = new Set(src.registrations.map((r) => r.hookName));
    const distHooks = new Set(dst.registrations.map((r) => r.hookName));
    // non-empty guard: an empty==empty match would hide a registration regression
    expect(srcHooks.size).toBeGreaterThan(0);
    expect(distHooks).toEqual(srcHooks);
    expect(distHooks.has("session_end")).toBe(true);
    expect(distHooks.has("before_reset")).toBe(true);
  });
});
