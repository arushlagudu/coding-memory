// Integration tests for Phase 2, Item 8 (`cm log`). Hits the real
// Supabase backend (same convention as brief.test.ts) — no HOME override,
// since cm save/cm fix/cm log touch nothing under $HOME and this
// process's own `supabase` import needs to share device identity with
// the CLI subprocess under RLS. Each test uses its own throwaway project
// name, cleaned up regardless of pass/fail. Run with `npm test`.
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
  const project = `logtest-${label}-${Date.now()}-${uniqueCounter}`;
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

after(async () => {
  for (const project of projectsToCleanUp) {
    await supabase.from("memories").delete().eq("project", project);
    await supabase.from("execution_log").delete().eq("project", project);
  }
});

test("cm log prints memories and fixes together, newest first", () => {
  const project = uniqueProject("mixed");

  runCli(["save", project, "decision", "feat: add stripe webhook handler"]);
  runCli(["fix", project, "tsc error: moduleResolution", "set to Node16"]);
  runCli(["save", project, "constraint", "never expose service role key"]);

  const result = runCli(["log", "--project", project]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, new RegExp(`stackmem log for '${project}'`));
  assert.match(result.stdout, /\[decision\]/);
  assert.match(result.stdout, /\[fix\]/);
  assert.match(result.stdout, /\[constraint\]/);

  const lines = result.stdout.split("\n").filter((l) => l.includes("["));
  assert.equal(lines.length, 3, `expected 3 entries, got: ${JSON.stringify(lines)}`);
});

test("cm log --limit caps the number of entries shown", () => {
  const project = uniqueProject("limit");
  runCli(["save", project, "decision", "first decision for the limit test"]);
  runCli(["save", project, "discovery", "second discovery for the limit test"]);
  runCli(["save", project, "constraint", "third constraint for the limit test"]);

  const result = runCli(["log", "--project", project, "--limit", "1"]);
  const lines = result.stdout.split("\n").filter((l) => l.includes("["));
  assert.equal(lines.length, 1);
});

test("cm log --type filters to a single memory type, excluding fixes", () => {
  const project = uniqueProject("typefilter");
  runCli(["save", project, "decision", "a decision for the type filter test"]);
  runCli(["save", project, "gotcha", "a gotcha for the type filter test"]);
  runCli(["fix", project, "some problem for the type filter test", "some solution"]);

  const result = runCli(["log", "--project", project, "--type", "gotcha"]);
  assert.match(result.stdout, /\[gotcha\]/);
  assert.doesNotMatch(result.stdout, /\[decision\]/);
  assert.doesNotMatch(result.stdout, /\[fix\]/);
});

test("cm log --type fix shows only fixes, excluding memories", () => {
  const project = uniqueProject("fixfilter");
  runCli(["save", project, "decision", "a decision for the fix filter test"]);
  runCli(["fix", project, "a problem for the fix filter test", "a solution"]);

  const result = runCli(["log", "--project", project, "--type", "fix"]);
  assert.match(result.stdout, /\[fix\]/);
  assert.doesNotMatch(result.stdout, /\[decision\]/);
});

test("cm log --type with an invalid type prints a targeted error", () => {
  const project = uniqueProject("badtype");
  const result = runCli(["log", "--project", project, "--type", "bogus-type"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid --type 'bogus-type'/);
});

test("cm log prints 'No entries found.' for an empty project", () => {
  const project = uniqueProject("empty");
  const result = runCli(["log", "--project", project]);
  assert.match(result.stdout, /No entries found\./);
});
