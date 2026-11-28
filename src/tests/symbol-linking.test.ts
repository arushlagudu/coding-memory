// Integration tests for Phase 2, Item 4 (symbol-linked memories): `cm
// analyze` linking memory content to AST-indexed symbols, propagating a
// rename, and `cm why` surfacing memories linked via a file's symbols.
// Hits the real Supabase backend (same convention as hook.test.ts and
// fix-matching.test.ts) — each test uses its own throwaway project name
// and temp directory, cleaned up regardless of pass/fail. Run with
// `npm test`.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { supabase } from "../storage.js";

const CLI_PATH = path.join(import.meta.dirname, "..", "..", "dist", "cli.js");
const projectsToCleanUp: string[] = [];
let uniqueCounter = 0;

function uniqueProject(label: string): string {
  uniqueCounter++;
  const project = `symtest-${label}-${Date.now()}-${uniqueCounter}`;
  projectsToCleanUp.push(project);
  return project;
}

function makeTempProject(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "stackmem-symtest-repo-"));
}

// Same rationale as fix-matching.test.ts: no HOME override, so this
// process's own `supabase` import and the CLI subprocess share one device
// identity — otherwise RLS hides each one's rows from the other.
function runCli(args: string[], cwd: string): string {
  return execFileSync(process.execPath, [CLI_PATH, ...args], { cwd, encoding: "utf-8" });
}

async function fetchMemory(
  project: string,
  content: string
): Promise<{ id: string; symbol_links: string[] | null }> {
  const { data, error } = await supabase
    .from("memories")
    .select("id, symbol_links")
    .eq("project", project)
    .eq("content", content)
    .single();
  if (error) throw new Error(error.message);
  return data;
}

after(async () => {
  for (const project of projectsToCleanUp) {
    await supabase.from("memories").delete().eq("project", project);
  }
});

test("cm analyze links a memory's content to a matching indexed symbol", async () => {
  const project = uniqueProject("link");
  const dir = makeTempProject();
  try {
    fs.writeFileSync(path.join(dir, "sample.ts"), "export function getUserById(id) { return id; }\n");

    const content = "gotcha: getUserById silently returns null on a malformed id";
    runCli(["save", project, "gotcha", content], dir);

    const analyzeOutput = runCli(["analyze", project, dir], dir);
    assert.match(analyzeOutput, /Linked 1 memory\(ies\) to symbols/);

    const memory = await fetchMemory(project, content);
    assert.ok(memory.symbol_links?.includes("getUserById"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cm analyze propagates a rename to a memory's symbol_links", async () => {
  const project = uniqueProject("rename");
  const dir = makeTempProject();
  try {
    const filePath = path.join(dir, "sample.ts");
    fs.writeFileSync(filePath, "export function getUserById(id) { return id; }\n");

    const content = "gotcha: getUserById silently returns null on a malformed id";
    runCli(["save", project, "gotcha", content], dir);
    runCli(["analyze", project, dir], dir);

    fs.writeFileSync(filePath, "export function getUserByUuid(id) { return id; }\n");
    const secondAnalyzeOutput = runCli(["analyze", project, dir], dir);
    assert.match(secondAnalyzeOutput, /Updated symbol link: getUserById → getUserByUuid/);

    const memory = await fetchMemory(project, content);
    assert.ok(memory.symbol_links?.includes("getUserByUuid"));
    assert.ok(!memory.symbol_links?.includes("getUserById"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cm why shows a memory linked via a symbol defined in the file, with no file mention", async () => {
  const project = uniqueProject("why");
  const dir = makeTempProject();
  try {
    fs.writeFileSync(path.join(dir, "sample.ts"), "export function getUserById(id) { return id; }\n");

    const content = "gotcha: getUserById silently returns null on a malformed id";
    runCli(["save", project, "gotcha", content], dir);
    runCli(["analyze", project, dir], dir);

    const whyOutput = runCli(["why", "--project", project, "sample.ts"], dir);
    assert.match(whyOutput, /getUserById silently returns null/);
    assert.match(whyOutput, /via symbol: getUserById/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
