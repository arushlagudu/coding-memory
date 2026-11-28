// Integration tests for Phase 2, Item 14 (soft deletes with tombstones).
// Hits the real Supabase backend (same convention as brief.test.ts/
// log.test.ts) — no HOME override, since cm save/cm delete/cm restore
// touch nothing under $HOME and this process's own `supabase` import
// needs to share device identity with the CLI subprocess under RLS.
// Each test uses its own throwaway project name, cleaned up regardless
// of pass/fail. Run with `npm test`.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { supabase } from "../storage.js";

const CLI_PATH = path.join(import.meta.dirname, "..", "..", "dist", "cli.js");
const projectsToCleanUp: string[] = [];
let uniqueCounter = 0;

function uniqueProject(label: string): string {
  uniqueCounter++;
  const project = `softdeltest-${label}-${Date.now()}-${uniqueCounter}`;
  projectsToCleanUp.push(project);
  return project;
}

function runCli(args: string[]): { stdout: string; stderr: string; status: number } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: os.tmpdir(),
      encoding: "utf-8",
    });
    return { stdout, stderr: "", status: 0 };
  } catch (error: any) {
    return { stdout: error.stdout ?? "", stderr: error.stderr ?? "", status: error.status ?? 1 };
  }
}

async function fetchMemory(project: string, content: string): Promise<any> {
  const { data, error } = await supabase
    .from("memories")
    .select("*")
    .eq("project", project)
    .eq("content", content)
    .single();
  if (error) throw new Error(error.message);
  return data;
}

after(async () => {
  for (const project of projectsToCleanUp) {
    await supabase.from("memories").delete().eq("project", project);
    await supabase.from("execution_log").delete().eq("project", project);
  }
});

test("cm delete sets deleted_at instead of removing the row", async () => {
  const project = uniqueProject("soft");
  const content = "a decision for the soft-delete test";
  runCli(["save", project, "decision", content]);

  const before = await fetchMemory(project, content);
  assert.equal(before.deleted_at, null);

  const result = runCli(["delete", project, before.id]);
  assert.match(result.stdout, /Deleted memory/);

  const after1 = await fetchMemory(project, content);
  assert.ok(after1, "row should still exist — soft delete, not a hard delete");
  assert.ok(after1.deleted_at !== null);
});

test("cm restore clears deleted_at on a tombstoned memory", async () => {
  const project = uniqueProject("restore");
  const content = "a decision for the restore test";
  runCli(["save", project, "decision", content]);
  const memory = await fetchMemory(project, content);

  runCli(["delete", project, memory.id]);
  const deleted = await fetchMemory(project, content);
  assert.ok(deleted.deleted_at !== null);

  const result = runCli(["restore", project, memory.id]);
  assert.match(result.stdout, /Restored memory/);

  const restored = await fetchMemory(project, content);
  assert.equal(restored.deleted_at, null);
});

test("cm restore on a never-deleted memory reports nothing to restore", async () => {
  const project = uniqueProject("restore-noop");
  const content = "a decision never deleted";
  runCli(["save", project, "decision", content]);
  const memory = await fetchMemory(project, content);

  const result = runCli(["restore", project, memory.id]);
  assert.match(result.stdout, /No deleted memory found/);
});

test("cm delete on an already-deleted memory reports no memory found", async () => {
  const project = uniqueProject("double-delete");
  const content = "a decision deleted twice";
  runCli(["save", project, "decision", content]);
  const memory = await fetchMemory(project, content);

  runCli(["delete", project, memory.id]);
  const result = runCli(["delete", project, memory.id]);
  assert.match(result.stdout, /No memory found/);
});

test("cm start excludes a soft-deleted memory", async () => {
  const project = uniqueProject("start-excl");
  const keepContent = "a decision that stays visible";
  const deleteContent = "a decision that gets deleted before start";
  runCli(["save", project, "decision", keepContent]);
  runCli(["save", project, "decision", deleteContent]);
  const toDelete = await fetchMemory(project, deleteContent);
  runCli(["delete", project, toDelete.id]);

  const output = runCli(["start", project]).stdout;
  assert.match(output, new RegExp(keepContent));
  assert.doesNotMatch(output, new RegExp(deleteContent));
});

test("cm search excludes a soft-deleted memory", async () => {
  const project = uniqueProject("search-excl");
  const content = "a findable needle memory for soft delete";
  runCli(["save", project, "decision", content]);
  const memory = await fetchMemory(project, content);
  runCli(["delete", project, memory.id]);

  const output = runCli(["search", "--project", project, "needle"]).stdout;
  assert.match(output, /No results found/);
});

test("cm why excludes a soft-deleted memory", async () => {
  const project = uniqueProject("why-excl");
  const content = "touches src/deleted-file-test.ts and should vanish";
  runCli(["save", project, "decision", content]);
  const memory = await fetchMemory(project, content);
  runCli(["delete", project, memory.id]);

  const output = runCli(["why", "--project", project, "src/deleted-file-test.ts"]).stdout;
  assert.match(output, /No memories found/);
});

test("cm log excludes a soft-deleted memory", async () => {
  const project = uniqueProject("log-excl");
  const content = "a decision for the log soft-delete exclusion test";
  runCli(["save", project, "decision", content]);
  const memory = await fetchMemory(project, content);
  runCli(["delete", project, memory.id]);

  const output = runCli(["log", "--project", project]).stdout;
  assert.doesNotMatch(output, new RegExp(content));
});

test("cm brief excludes a soft-deleted memory", async () => {
  const project = uniqueProject("brief-excl");
  const content = "a gotcha for the brief soft-delete exclusion test";
  runCli(["save", project, "gotcha", content]);
  const memory = await fetchMemory(project, content);
  runCli(["delete", project, memory.id]);

  const output = runCli(["brief", "--project", project]).stdout;
  assert.doesNotMatch(output, new RegExp(content));
});

test("cm status counts exclude a soft-deleted memory", async () => {
  const project = uniqueProject("status-excl");
  const content = "a decision for the status soft-delete count test";
  runCli(["save", project, "decision", content]);
  const memory = await fetchMemory(project, content);

  const before = JSON.parse(runCli(["status", "--project", project, "--json"]).stdout);
  assert.equal(before.memories.total, 1);

  runCli(["delete", project, memory.id]);

  const afterResult = JSON.parse(runCli(["status", "--project", project, "--json"]).stdout);
  assert.equal(afterResult.memories.total, 0);
});

test("cm inspect reports not found for a soft-deleted memory", async () => {
  const project = uniqueProject("inspect-excl");
  const content = "a decision for the inspect soft-delete exclusion test";
  runCli(["save", project, "decision", content]);
  const memory = await fetchMemory(project, content);
  runCli(["delete", project, memory.id]);

  const result = runCli(["inspect", project, memory.id]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not found/);
});

test("a soft-deleted memory's links are hidden, then reappear after restore", async () => {
  const project = uniqueProject("links-excl");
  // hybridScore between these two is ~0.44 (verified directly against
  // scoring.ts) — above the 0.15 link threshold, below the 0.85
  // duplicate threshold, so both get saved AND linked to each other.
  const contentA = "gotcha: calling validateUser with empty array returns all records";
  const contentB = "validateUser silently returns everything on empty input";
  runCli(["save", project, "gotcha", contentA]);
  runCli(["save", project, "discovery", contentB]);

  const memoryA = await fetchMemory(project, contentA);
  const memoryB = await fetchMemory(project, contentB);

  const beforeInspect = runCli(["inspect", project, memoryB.id]);
  assert.match(beforeInspect.stdout, /LINKED MEMORIES \(1\)/);

  runCli(["delete", project, memoryA.id]);
  const afterDelete = runCli(["inspect", project, memoryB.id]);
  assert.match(afterDelete.stdout, /LINKED MEMORIES \(0\)/);

  runCli(["restore", project, memoryA.id]);
  const afterRestore = runCli(["inspect", project, memoryB.id]);
  assert.match(afterRestore.stdout, /LINKED MEMORIES \(1\)/);
});
