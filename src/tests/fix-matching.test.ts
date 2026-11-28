// Integration tests for Phase 2, Item 1 (error-to-fix fingerprint
// matching). Hits the real Supabase backend (same convention as
// hook.test.ts and regression.test.ts) — each test uses its own
// throwaway project name, cleaned up in `after()` regardless of
// pass/fail. Run with `npm test`.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

import { supabase } from "../storage.js";
import { getDeviceId } from "../device.js";

const CLI_PATH = path.join(import.meta.dirname, "..", "..", "dist", "cli.js");
const projectsToCleanUp: string[] = [];
let uniqueCounter = 0;

function uniqueProject(label: string): string {
  uniqueCounter++;
  const project = `fixtest-${label}-${Date.now()}-${uniqueCounter}`;
  projectsToCleanUp.push(project);
  return project;
}

// Deliberately does NOT override HOME: cm fix/cm start touch nothing under
// $HOME, and the parent test process's own `supabase` import (used by
// fetchFixes/the direct insert below) is scoped to the ambient device
// identity — overriding HOME per-call would give each subprocess a
// different device_id and the RLS policy would hide every row from the
// others, including from this test's own assertions.
function runFix(
  args: string[],
  input?: string
): { stdout: string; stderr: string; status: number } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: tmpdir(),
      encoding: "utf-8",
      input: input ?? "",
    });
    return { stdout, stderr: "", status: 0 };
  } catch (error: any) {
    return {
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
      status: error.status ?? 1,
    };
  }
}

async function fetchFixes(
  project: string
): Promise<Array<{ id: string; problem: string; solution: string | null; resolved: boolean; problem_fingerprint: string | null }>> {
  const { data, error } = await supabase
    .from("execution_log")
    .select("id, problem, solution, resolved, problem_fingerprint")
    .eq("project", project);
  if (error) throw new Error(error.message);
  return data ?? [];
}

after(async () => {
  for (const project of projectsToCleanUp) {
    await supabase.from("execution_log").delete().eq("project", project);
    await supabase.from("memories").delete().eq("project", project);
  }
});

test("cm fix stores a problem_fingerprint on insert", async () => {
  const project = uniqueProject("fingerprint");
  runFix(["fix", project, "TypeError in src/auth.ts: getUserById is not a function", "null-check the lookup"]);

  const fixes = await fetchFixes(project);
  assert.equal(fixes.length, 1);
  assert.ok(fixes[0].problem_fingerprint && fixes[0].problem_fingerprint.length > 0);
  assert.match(fixes[0].problem_fingerprint!, /getuserbyid/);
});

test("cm fix prompts on a similar problem and resolves the existing fix on 'y'", async () => {
  const project = uniqueProject("resolve-dup");
  runFix(["fix", project, "tsc error: moduleResolution must be set to Node16", "set moduleResolution to Node16 in tsconfig"]);

  const result = runFix(
    ["fix", project, "tsc fails with moduleResolution Node16 error", "this should not be used"],
    "y\n"
  );

  assert.match(result.stdout, /Similar fix found/);
  assert.match(result.stdout, /Resolved existing fix/);

  const fixes = await fetchFixes(project);
  assert.equal(fixes.length, 1, "expected no duplicate row to be created");
  assert.equal(fixes[0].resolved, true);
});

test("cm fix prompts on a similar problem but creates a new fix on 'n'", async () => {
  const project = uniqueProject("keep-both");
  runFix(["fix", project, "tsc error: moduleResolution must be set to Node16", "set moduleResolution to Node16 in tsconfig"]);

  const result = runFix(
    ["fix", project, "tsc fails with moduleResolution Node16 error", "actually a different root cause"],
    "n\n"
  );

  assert.match(result.stdout, /Similar fix found/);
  assert.match(result.stdout, /Fix recorded/);

  const fixes = await fetchFixes(project);
  assert.equal(fixes.length, 2, "expected both the original and the new fix to exist");
});

test("cm start surfaces a heads-up warning when a pending error matches a solved fix", async () => {
  const project = uniqueProject("headsup");
  // cm start returns early with no memories at all, regardless of fixes —
  // seed one so this exercises the normal path (every real project has at
  // least one memory from `cm init`'s seeding).
  runFix(["save", project, "discovery", "tech stack: typescript"]);
  runFix(["fix", project, "tsc error: moduleResolution must be set to Node16", "set moduleResolution to Node16 in tsconfig"]);

  const { error } = await supabase.from("execution_log").insert({
    project,
    problem: "tsc fails with moduleResolution Node16 error",
    solution: null,
    resolved: false,
    device_id: getDeviceId(),
  });
  assert.equal(error, null);

  const result = runFix(["start", project]);
  assert.match(result.stdout, /Heads up: you've hit this before/);
  assert.match(result.stdout, /set moduleResolution to Node16 in tsconfig/);
});
