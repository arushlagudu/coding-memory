// Adversarial CRUD tests for Phase 2, Item 18 — test cases that try to
// break the system rather than just exercise the happy path. Hits the
// real Supabase backend (same convention as fix-matching.test.ts/brief
// test.ts) — no HOME override except where a test specifically needs
// one (cm init touches global Claude Code config), since most of these
// commands touch nothing under $HOME and this process's own `supabase`
// import needs to share device identity with CLI subprocesses under
// RLS. Each test uses its own throwaway project name, cleaned up
// regardless of pass/fail. Run with `npm test`.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { supabase } from "../storage.js";
import { getDeviceId } from "../device.js";

const CLI_PATH = path.join(import.meta.dirname, "..", "..", "dist", "cli.js");
const projectsToCleanUp: string[] = [];
let uniqueCounter = 0;

function uniqueProject(label: string): string {
  uniqueCounter++;
  const project = `adversarial-${label}-${Date.now()}-${uniqueCounter}`;
  projectsToCleanUp.push(project);
  return project;
}

function runCli(args: string[]): { stdout: string; stderr: string; status: number } {
  return runCliInDir(args, os.tmpdir());
}

function runCliInDir(args: string[], cwd: string): { stdout: string; stderr: string; status: number } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      encoding: "utf-8",
    });
    return { stdout, stderr: "", status: 0 };
  } catch (error: any) {
    return { stdout: error.stdout ?? "", stderr: error.stderr ?? "", status: error.status ?? 1 };
  }
}

function runCliAsync(args: string[]): Promise<{ stdout: string; stderr: string; status: number }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], { cwd: os.tmpdir() });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk));
    child.on("close", (status: number) => resolve({ stdout, stderr, status: status ?? 0 }));
  });
}

after(async () => {
  for (const project of projectsToCleanUp) {
    await supabase.from("memories").delete().eq("project", project);
    await supabase.from("execution_log").delete().eq("project", project);
  }
});

// 1. Concurrent saves: 10 truly simultaneous `cm save` calls (separate OS
// processes, not sequential awaits) with IDENTICAL content.
//
// FIXED: decideSaveAction's duplicate check is a classic check-then-act
// race (SELECT existing memories, decide, THEN insert) — 10 processes
// racing all SELECT before any of them INSERTs, so all 10 independently
// decide "created." That race is closed at the DB level, not the
// client level: a memories_project_sha_unique unique index on (project,
// commit_sha) now rejects every insert after the first with Postgres
// error 23505 (unique_violation). Manual/MCP saves don't have a real
// git commit SHA, so cmdSave/save_memory populate commit_sha with a
// SHA-256 hash of the content instead (computeContentShaForDedup in
// storage.ts) — two saves of identical content hash identically and
// collide on the index. insertMemoryOrDuplicate (storage.ts) catches
// the 23505 and returns a structured duplicate result instead of
// letting the raw Postgres error surface, so the losing 9 processes
// exit 0 with "Duplicate memory detected" rather than crashing.
test("concurrent saves: 10 simultaneous cm save calls produce exactly 1 row, no crashes", async () => {
  const project = uniqueProject("concurrent");
  const content = "concurrent save race condition test content";

  const results = await Promise.all(Array.from({ length: 10 }, () => runCliAsync(["save", project, "decision", content])));

  let savedCount = 0;
  let duplicateCount = 0;
  for (const result of results) {
    assert.equal(result.status, 0, `expected every concurrent save to exit 0, got stderr: ${result.stderr}`);
    if (/Saved decision/.test(result.stdout)) savedCount++;
    else if (/Duplicate memory detected — skipping/.test(result.stdout)) duplicateCount++;
    else assert.fail(`unexpected output for a concurrent save: ${result.stdout}`);
  }

  assert.equal(savedCount, 1, "expected exactly one of the 10 concurrent saves to actually create a row");
  assert.equal(duplicateCount, 9, "expected the other 9 to lose the race and report a duplicate");

  const { data } = await supabase.from("memories").select("id").eq("project", project);
  assert.equal(data!.length, 1, "expected exactly 1 row after 10 concurrent identical saves");
});

// 2. Malformed UUID to cm delete — must fail cleanly (a clear error
// message and a non-zero exit), not crash with an unhandled exception.
test("cm delete with a malformed (non-UUID) id fails gracefully, not with a crash", () => {
  const project = uniqueProject("malformed-uuid");
  const result = runCli(["delete", project, "not-a-valid-uuid-at-all"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Failed to delete memory/);
  assert.doesNotMatch(result.stderr, /at Object\.<anonymous>|node:internal\/process/, "expected a clean error, not a raw stack trace");
});

// 3. 1000-character content to cm save — rejected cleanly (the 500-char
// limit already exists; this just verifies it holds for 1000 chars).
test("cm save with 1000-character content is rejected cleanly", () => {
  const project = uniqueProject("long-content");
  const longContent = "x".repeat(1000);
  const result = runCli(["save", project, "decision", longContent]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /too long/);
});

// 4. Unicode and emoji in memory content — saved and retrieved exactly,
// byte-for-byte.
test("unicode and emoji content is saved and retrieved correctly", async () => {
  const project = uniqueProject("unicode");
  const content = "🎉 héllo wörld 日本語 test — ñ, ü, 中文, emoji: 🚀🔥💯";
  const result = runCli(["save", project, "discovery", content]);
  assert.equal(result.status, 0);

  const { data, error } = await supabase
    .from("memories")
    .select("content")
    .eq("project", project)
    .single();
  assert.equal(error, null);
  assert.equal(data!.content, content);
});

// 5. SQL injection attempt in memory content — stored as inert plain
// text, never executed. (Supabase/PostgREST parameterizes every query
// under the hood, but this verifies it empirically rather than just
// trusting the client library.)
test("SQL injection attempt in content is stored as plain text, not executed", async () => {
  const project = uniqueProject("sql-injection");
  const maliciousContent = "'; DROP TABLE memories; --";
  const result = runCli(["save", project, "decision", maliciousContent]);
  assert.equal(result.status, 0);

  const { data, error } = await supabase
    .from("memories")
    .select("content")
    .eq("project", project)
    .single();
  assert.equal(error, null);
  assert.equal(data!.content, maliciousContent);

  // The memories table must still exist and be queryable at all —
  // the strongest possible evidence nothing was executed.
  const { error: tableStillExistsError } = await supabase.from("memories").select("id", { head: true }).limit(1);
  assert.equal(tableStillExistsError, null);
});

// 6. cm init on a repo with 1000 existing files — completes in under
// 10 seconds. Scoped to a throwaway $HOME — cm init registers the MCP
// server and writes Claude Code hooks into $HOME/.claude*, which must
// never touch the real environment running this test.
test("cm init on a repo with 1000 existing files completes in under 10 seconds", () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "stackmem-adversarial-1000files-"));
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "stackmem-adversarial-1000files-home-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    for (let i = 0; i < 1000; i++) {
      fs.writeFileSync(path.join(repoDir, `file-${i}.ts`), `export const value${i} = ${i};\n`);
    }

    fs.writeFileSync(path.join(fakeHome, ".claude.json"), JSON.stringify({ mcpServers: {} }), "utf-8");
    const project = uniqueProject("1000files");

    const start = Date.now();
    execFileSync(process.execPath, [CLI_PATH, "init", project, "."], {
      cwd: repoDir,
      env: { ...process.env, HOME: fakeHome },
    });
    const elapsedMs = Date.now() - start;

    assert.ok(elapsedMs < 10_000, `expected cm init to finish in under 10s, took ${elapsedMs}ms`);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

// 7. cm start with 500 memories — returns in under 5 seconds. Bulk
// inserted directly via Supabase (not 500 individual `cm save` calls)
// since this measures cm start's READ-path performance, not insert
// throughput.
test("cm start with 500 memories returns in under 5 seconds", async () => {
  const project = uniqueProject("500memories");
  const rows = Array.from({ length: 500 }, (_, i) => ({
    project,
    type: "discovery",
    content: `synthetic memory number ${i} for the 500-memory load test`,
    device_id: getDeviceId(),
    source: "manual",
  }));

  // Supabase/PostgREST caps request size — insert in batches.
  for (let i = 0; i < rows.length; i += 100) {
    const { error } = await supabase.from("memories").insert(rows.slice(i, i + 100));
    assert.equal(error, null);
  }

  const start = Date.now();
  const result = runCli(["start", project]);
  const elapsedMs = Date.now() - start;

  assert.equal(result.status, 0);
  assert.ok(elapsedMs < 5000, `expected cm start to finish in under 5s, took ${elapsedMs}ms`);
});

// 8. Rapid fire: 50 cm save calls in sequence — all succeed, no rate
// limit errors (USE_EDGE_FUNCTION is false, so nothing routes through
// the rate-limited edge function path — see src/storage.ts).
test("rapid fire: 50 sequential cm save calls all succeed with no rate-limit errors", () => {
  const project = uniqueProject("rapidfire");
  for (let i = 0; i < 50; i++) {
    const result = runCli(["save", project, "discovery", `rapid fire memory number ${i} with distinct content`]);
    assert.equal(result.status, 0, `save #${i} failed: ${result.stderr}`);
    assert.doesNotMatch(result.stderr, /rate limit/i);
  }
});

// 9. cm export then cm import — round-trip preserves all fields,
// including columns added after export/import were first written
// (stale_reason, symbol_links, deleted_at, pinned).
test("cm export then cm import preserves all fields across the round-trip", async () => {
  const sourceProject = uniqueProject("export-source");
  const destProject = uniqueProject("import-dest");
  const content = "a decision for the export/import round-trip test";

  runCli(["save", sourceProject, "decision", content]);
  const { data: saved } = await supabase
    .from("memories")
    .select("id")
    .eq("project", sourceProject)
    .eq("content", content)
    .single();

  runCli(["pin", sourceProject, saved!.id]);
  await supabase
    .from("memories")
    .update({ stale_reason: "manually flagged for round-trip test", symbol_links: ["someFunction"] })
    .eq("id", saved!.id);

  // `cm export` has no project argument — it reads the project from a
  // .stackmem file in cwd, unlike cm import which takes one explicitly.
  const exportScratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "stackmem-adversarial-export-"));
  fs.writeFileSync(path.join(exportScratchDir, ".stackmem"), sourceProject, "utf-8");
  const exportPath = path.join(os.tmpdir(), `adversarial-export-${Date.now()}.json`);
  try {
    const exportResult = runCliInDir(["export", exportPath], exportScratchDir);
    assert.equal(exportResult.status, 0);
    assert.ok(fs.existsSync(exportPath));

    const exportedJson = JSON.parse(fs.readFileSync(exportPath, "utf-8"));
    const exportedMemory = exportedJson.memories.find((m: any) => m.id === saved!.id);
    assert.ok(exportedMemory, "expected the memory to be in the export file");
    assert.equal(exportedMemory.pinned, true);
    assert.equal(exportedMemory.stale_reason, "manually flagged for round-trip test");
    assert.deepEqual(exportedMemory.symbol_links, ["someFunction"]);

    const importResult = runCli(["import", destProject, exportPath]);
    assert.equal(importResult.status, 0);
    assert.match(importResult.stdout, /Imported 1 memories/);

    const { data: imported } = await supabase
      .from("memories")
      .select("*")
      .eq("project", destProject)
      .eq("content", content)
      .single();

    assert.ok(imported, "expected the imported memory to exist in the destination project");
    assert.equal(imported!.type, "decision");
    assert.equal(imported!.pinned, true);
    assert.equal(imported!.stale_reason, "manually flagged for round-trip test");
    assert.deepEqual(imported!.symbol_links, ["someFunction"]);
    assert.equal(imported!.device_id, getDeviceId());
  } finally {
    fs.rmSync(exportPath, { force: true });
    fs.rmSync(exportScratchDir, { recursive: true, force: true });
  }
});

// 10. cm uninstall on a project that was never initialized — fails
// gracefully (a clean no-op, not a crash).
test("cm uninstall on a never-initialized project fails gracefully", () => {
  const neverInitDir = fs.mkdtempSync(path.join(os.tmpdir(), "stackmem-adversarial-never-init-"));
  try {
    const result = runCli(["uninstall", "a-project-that-was-never-initialized", neverInitDir]);
    assert.equal(result.status, 0, `expected a graceful no-op, got stderr: ${result.stderr}`);
    assert.match(result.stdout, /uninstalled/);
  } finally {
    fs.rmSync(neverInitDir, { recursive: true, force: true });
  }
});
