// Integration tests for Phase 2, Item 9 (`--json` on cm start, search,
// status, why, inspect, log, brief, doctor). Hits the real Supabase
// backend (same convention as brief.test.ts/log.test.ts) — no HOME
// override, since none of these commands touch $HOME and this process's
// own `supabase` import needs to share device identity with the CLI
// subprocess under RLS. Each test uses its own throwaway project name,
// cleaned up regardless of pass/fail. Run with `npm test`.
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
  const project = `jsontest-${label}-${Date.now()}-${uniqueCounter}`;
  projectsToCleanUp.push(project);
  return project;
}

function runCli(args: string[]): string {
  return execFileSync(process.execPath, [CLI_PATH, ...args], { cwd: os.tmpdir(), encoding: "utf-8" });
}

after(async () => {
  for (const project of projectsToCleanUp) {
    await supabase.from("memories").delete().eq("project", project);
    await supabase.from("execution_log").delete().eq("project", project);
  }
});

test("cm start --json returns the documented {project, memories, fixes, token_budget} shape", () => {
  const project = uniqueProject("start");
  runCli(["save", project, "decision", "a decision for the start json test"]);

  const output = runCli(["start", project, "--json"]);
  const parsed = JSON.parse(output);
  assert.equal(parsed.project, project);
  assert.ok(Array.isArray(parsed.memories));
  assert.ok(parsed.memories.some((m: any) => m.content === "a decision for the start json test"));
  assert.ok(Array.isArray(parsed.fixes));
  assert.equal(typeof parsed.token_budget.used, "number");
  assert.equal(typeof parsed.token_budget.total, "number");
});

test("cm search --json returns memories and fixes matching the query", () => {
  const project = uniqueProject("search");
  runCli(["save", project, "discovery", "the needle for the search json test"]);

  const output = runCli(["search", "--project", project, "needle", "--json"]);
  const parsed = JSON.parse(output);
  assert.equal(parsed.project, project);
  assert.equal(parsed.query, "needle");
  assert.ok(parsed.memories.some((m: any) => m.content.includes("needle")));
});

test("cm status --json returns structured counts", () => {
  const project = uniqueProject("status");
  runCli(["save", project, "decision", "a decision for the status json test"]);

  const output = runCli(["status", "--project", project, "--json"]);
  const parsed = JSON.parse(output);
  assert.equal(parsed.project, project);
  assert.equal(parsed.memories.total, 1);
  assert.equal(typeof parsed.token_budget.value, "number");
  assert.equal(typeof parsed.backend, "boolean");
});

test("cm why --json returns matched memories as structured data", () => {
  const project = uniqueProject("why");
  runCli(["save", project, "decision", "touches src/payments.ts for the why json test"]);

  const output = runCli(["why", "--project", project, "src/payments.ts", "--json"]);
  const parsed = JSON.parse(output);
  assert.equal(parsed.project, project);
  assert.equal(parsed.file, "src/payments.ts");
  assert.ok(parsed.memories.some((m: any) => m.content.includes("payments.ts")));
});

test("cm why --json returns an empty memories array (not text) when nothing matches", () => {
  const project = uniqueProject("why-empty");
  const output = runCli(["why", "--project", project, "never-touched.ts", "--json"]);
  const parsed = JSON.parse(output);
  assert.deepEqual(parsed.memories, []);
});

test("cm inspect --json returns the memory, linked memories, and related fixes", async () => {
  const project = uniqueProject("inspect");
  runCli(["save", project, "decision", "a decision for the inspect json test"]);

  const { data } = await supabase
    .from("memories")
    .select("id")
    .eq("project", project)
    .eq("content", "a decision for the inspect json test")
    .single();

  const output = runCli(["inspect", project, data!.id, "--json"]);
  const parsed = JSON.parse(output);
  assert.equal(parsed.memory.content, "a decision for the inspect json test");
  assert.ok(Array.isArray(parsed.linked_memories));
  assert.ok(Array.isArray(parsed.related_fixes));
});

test("cm log --json returns a reverse-chronological entries array", () => {
  const project = uniqueProject("log");
  runCli(["save", project, "decision", "a decision for the log json test"]);
  runCli(["fix", project, "a problem for the log json test", "a solution"]);

  const output = runCli(["log", "--project", project, "--json"]);
  const parsed = JSON.parse(output);
  assert.equal(parsed.project, project);
  assert.equal(parsed.entries.length, 2);
  assert.ok(parsed.entries.some((e: any) => e.label === "decision"));
  assert.ok(parsed.entries.some((e: any) => e.label === "fix"));
});

test("cm brief --json returns the structured sections, not markdown", () => {
  const project = uniqueProject("brief");
  runCli(["save", project, "gotcha", "a gotcha for the brief json test"]);

  const output = runCli(["brief", "--project", project, "--json"]);
  const parsed = JSON.parse(output);
  assert.equal(parsed.project, project);
  assert.ok(parsed.known_gotchas.includes("a gotcha for the brief json test"));
  assert.ok(Array.isArray(parsed.recent_fixes));
});

test("cm doctor --json returns a checks array with issues count", () => {
  const output = runCli(["doctor", "--json"]);
  const parsed = JSON.parse(output);
  assert.equal(typeof parsed.issues, "number");
  assert.ok(Array.isArray(parsed.checks));
  assert.ok(parsed.checks.every((c: any) => typeof c.ok === "boolean" && typeof c.name === "string"));
});

// Regression test: cm start --json on a project with zero memories used
// to fall through to the plain-text "No memories found" early return
// (found while building the Phase 2, Item 17 multi-repo benchmark —
// `JSON.parse()` on that text threw instead of getting an empty result).
test("cm start --json on a project with zero memories returns valid, empty JSON", () => {
  const project = uniqueProject("start-empty");
  const output = runCli(["start", project, "--json"]);
  const parsed = JSON.parse(output);
  assert.equal(parsed.project, project);
  assert.deepEqual(parsed.memories, []);
  assert.deepEqual(parsed.fixes, []);
  assert.equal(parsed.token_budget.used, 0);
  assert.equal(typeof parsed.token_budget.total, "number");
});
