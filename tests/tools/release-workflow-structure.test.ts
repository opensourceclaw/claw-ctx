/**
 * Release-workflow structural regression (RULING B, typebox ticket; assertion
 * set ported from the integration-test /tmp checker — node-native YAML parse,
 * no python dependency: the fleet's two python3 installs differ in site-packages).
 *
 * Asserts the STRUCTURE that makes the seat barrier real:
 *   1. both entry points declared (workflow_dispatch + push tags v*)
 *   2. release-tag job DEPENDS ON guard  ← the edge itself, keyword-grep cannot prove this
 *   3. guard invokes --verify-l2
 *   4. tag creation happens INSIDE the same run (dispatch path)
 *   5. publish steps consume the RESOLVED tag (steps.v.outputs.tag), not
 *      github.ref_name (a BRANCH under dispatch)
 * Reverse controls are part of the contract: mangled copies MUST fail the
 * checker, else this file is keyword theatre.
 */
import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const WF = path.join(REPO, ".github", "workflows", "release.yml");

interface Step { run?: string; if?: string; uses?: string; with?: Record<string, unknown> }
interface Job { needs?: string; steps?: Step[] }
interface Doc { on?: Record<string, unknown>; jobs?: Record<string, Job> }

/** returns the list of structural violations for a workflow text */
export function workflowViolations(text: string): string[] {
  const doc = parse(text) as Doc & { true?: Record<string, unknown> };
  // YAML 1.1 parses bare `on:` as boolean true — handle both spellings.
  const on = (doc.on ?? doc.true ?? {}) as Record<string, any>;
  const jobs = doc.jobs ?? {};
  const errs: string[] = [];
  if (!jobs.guard) errs.push("guard job missing");
  const rt = jobs["release-tag"];
  if (!rt) errs.push("release-tag job missing");
  else if (rt.needs !== "guard") errs.push(`release-tag.needs != guard: ${JSON.stringify(rt.needs)}`);
  if (!on.workflow_dispatch) errs.push("workflow_dispatch entry missing");
  if (on.push?.tags?.join(",") !== "v*") errs.push(`push tags entry broken: ${JSON.stringify(on.push?.tags)}`);
  const gc = (jobs.guard?.steps ?? []).map((s) => s.run ?? "").join(" ");
  if (!gc.includes("--verify-l2")) errs.push("guard does not invoke --verify-l2");
  // F-REL-1 W-1: guard's OWN checkout must be full-depth — release-tag also has
  // fetch-depth: 0, so a file-wide presence check would pass while guard stays
  // shallow (the exact false-green this test exists to prevent).
  const gCheckout = (jobs.guard?.steps ?? []).find((s) => (s.uses ?? "").includes("actions/checkout"));
  if (!gCheckout || gCheckout.with?.["fetch-depth"] !== 0) {
    errs.push("guard checkout missing fetch-depth: 0 (ancestry check needs full history)");
  }
  const rc = (rt?.steps ?? []).map((s) => s.run ?? "").join(" ");
  if (!rc.includes("git tag -a")) errs.push("tag creation not same-run");
  if (!rc.includes("steps.v.outputs.tag")) errs.push("resolved tag output unused");
  return errs;
}

describe("release.yml structural guards", () => {
  const src = fs.readFileSync(WF, "utf-8");

  it("forward: the real workflow passes all five structural assertions", () => {
    expect(workflowViolations(src)).toEqual([]);
  });

  it("npm publish is wrapped with an already-published check (CX-15 mirror)", () => {
    const doc = parse(src) as Doc & { true?: Record<string, unknown> };
    const steps = doc.jobs?.["release-tag"]?.steps ?? [];
    const publish = steps.find((s) => (s.run ?? "").includes("npm publish"));
    expect(publish).toBeDefined();
    const run = publish?.run ?? "";
    expect(run).toContain("npm view");
    expect(run).toContain("steps.v.outputs.version");
    expect(run).toContain("already published");
    expect(run).toContain("FATAL: npm publish verification failed");
  });

  it("CR-13: annotated tag reads release-notes/v<version>.md (v prefix included)", () => {
    const doc = parse(src) as Doc & { true?: Record<string, unknown> };
    const steps = doc.jobs?.["release-tag"]?.steps ?? [];
    const tagStep = steps.find((s) => (s.run ?? "").includes("git tag -a"));
    expect(tagStep).toBeDefined();
    const run = tagStep?.run ?? "";
    expect(run).toContain("release-notes/v${{ steps.v.outputs.version }}.md");
  });

  it("reverse: deleting 'needs: guard' breaks the checker (proves the edge is asserted)", () => {
    const errs = workflowViolations(src.replace(/^ {4}needs: guard$/m, "    # gone"));
    expect(errs.some((e) => e.startsWith("release-tag.needs != guard"))).toBe(true);
  });

  it("reverse: moving tag creation out of the run breaks the checker", () => {
    const errs = workflowViolations(src.replace(/git tag -a/g, "echo tag-skip"));
    expect(errs).toContain("tag creation not same-run");
  });

  it("reverse: point needs at a non-guard job and the edge assertion still fails", () => {
    // proves the assertion checks the VALUE, not merely presence of `needs:`
    const errs = workflowViolations(src.replace("needs: guard", "needs: something-else"));
    expect(errs.some((e) => e.includes("something-else"))).toBe(true);
  });

  it("reverse: dropping --verify-l2 from guard breaks the checker", () => {
    // replaceAll: F-REL-1's explanatory comments also carry the token; a
    // single replace would deface prose and leave the real run intact.
    const errs = workflowViolations(src.replaceAll("--verify-l2", "--nope"));
    expect(errs).toContain("guard does not invoke --verify-l2");
  });

  // F-REL-1 W-2: delete ONLY guard's fetch-depth (first occurrence — guard
  // precedes release-tag in the file). release-tag keeps its fetch-depth: 0,
  // so a checker that merely greps the file would still pass. This must not.
  it("reverse: deleting guard's fetch-depth (release-tag's left intact) fails the checker", () => {
    const mangled = src.replace(/^ {10}fetch-depth: 0\n/m, "");
    expect(mangled).not.toBe(src);                       // something was removed
    expect(mangled).toContain("fetch-depth: 0");         // release-tag's copy survives
    const errs = workflowViolations(mangled);
    expect(errs.some((e) => e.startsWith("guard checkout missing fetch-depth"))).toBe(true);
  });
});
