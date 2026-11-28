// Contract tests for the MCP server (src/index.ts), run against the real
// Supabase backend (matching the convention in crud.test.ts /
// regression.test.ts) via a dedicated throwaway project name, cleaned up
// in after() regardless of pass/fail. The server is exercised exactly as
// a real MCP client would: spawned as a child process over stdio, using
// the SDK's own Client + StdioClientTransport rather than hand-rolled
// JSON-RPC framing.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { analyzeCodebase } from "../ast-index.js";
import { supabase } from "../storage.js";

const DIST_INDEX_PATH = path.join(import.meta.dirname, "..", "..", "dist", "index.js");
const TEST_PROJECT = `mcp-test-${Date.now()}`;
const UNKNOWN_PROJECT = `mcp-test-unknown-${Date.now()}`;

let client: Client;
let astProjectDir: string;
let unindexedProjectDir: string;

before(async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [DIST_INDEX_PATH] });
  client = new Client({ name: "mcp-contract-test-client", version: "0.0.0" });
  await client.connect(transport);

  // Seed a tiny real AST index directly via ast-index.ts (not through the
  // MCP "analyze_codebase" tool — that tool isn't one of the 6 under test
  // here) so get_file_summary / find_dependencies have something to find.
  astProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-test-ast-"));
  fs.writeFileSync(
    path.join(astProjectDir, "sample.ts"),
    [
      'import { readFileSync } from "node:fs";',
      "export function sampleFn() { return readFileSync; }",
      "export class SampleClass {}",
      "",
    ].join("\n")
  );
  analyzeCodebase(astProjectDir);

  // A second, never-indexed directory — the "unknown project" analog for
  // the two AST-index tools, which key off a filesystem path rather than
  // a project name.
  unindexedProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-test-unindexed-"));
});

after(async () => {
  await client.close();

  for (const project of [TEST_PROJECT, UNKNOWN_PROJECT]) {
    const { data: mem } = await supabase.from("memories").select("id").eq("project", project);
    const ids = (mem ?? []).map((m: { id: string }) => m.id);
    if (ids.length > 0) {
      const idList = ids.join(",");
      await supabase.from("memory_links").delete().or(`source_id.in.(${idList}),target_id.in.(${idList})`);
    }
    await supabase.from("memories").delete().eq("project", project);
    await supabase.from("execution_log").delete().eq("project", project);
  }

  fs.rmSync(astProjectDir, { recursive: true, force: true });
  fs.rmSync(unindexedProjectDir, { recursive: true, force: true });
});

// --- session_start -----------------------------------------------------

test("session_start: happy path returns memories/fixes/budget shape", async () => {
  const result: any = await client.callTool({ name: "session_start", arguments: { project: TEST_PROJECT } });
  assert.equal(result.isError, undefined);
  assert.ok(Array.isArray(result.structuredContent.memories));
  assert.ok(Array.isArray(result.structuredContent.fixes));
  assert.ok(result.structuredContent.context_budget);
});

test("session_start: missing required param errors instead of crashing", async () => {
  const result: any = await client.callTool({ name: "session_start", arguments: {} });
  assert.equal(result.isError, true);
});

test("session_start: unknown project returns empty, not an error", async () => {
  const result: any = await client.callTool({ name: "session_start", arguments: { project: UNKNOWN_PROJECT } });
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent.memories, []);
  assert.deepEqual(result.structuredContent.fixes, []);
});

// --- save_memory ---------------------------------------------------------

test("save_memory: happy path saves and reports created", async () => {
  const result: any = await client.callTool({
    name: "save_memory",
    arguments: {
      project: TEST_PROJECT,
      type: "decision",
      content: "mcp contract test: decided to use connection pooling for the test db",
    },
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.saved, true);
  assert.equal(result.structuredContent.action, "created");
});

test("save_memory: missing required param errors instead of crashing", async () => {
  const result: any = await client.callTool({
    name: "save_memory",
    arguments: { project: TEST_PROJECT },
  });
  assert.equal(result.isError, true);
});

test("save_memory: unknown project is accepted, not an error", async () => {
  const result: any = await client.callTool({
    name: "save_memory",
    arguments: {
      project: UNKNOWN_PROJECT,
      type: "discovery",
      content: "mcp contract test: a never-seen project name still saves cleanly",
    },
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.saved, true);
});

// --- search_past_solutions ------------------------------------------------

test("search_past_solutions: happy path returns a results array", async () => {
  const result: any = await client.callTool({
    name: "search_past_solutions",
    arguments: { project: TEST_PROJECT, query: "pooling" },
  });
  assert.equal(result.isError, undefined);
  assert.ok(Array.isArray(result.structuredContent.results));
});

test("search_past_solutions: missing required param errors instead of crashing", async () => {
  const result: any = await client.callTool({
    name: "search_past_solutions",
    arguments: { project: TEST_PROJECT },
  });
  assert.equal(result.isError, true);
});

test("search_past_solutions: unknown project returns empty, not an error", async () => {
  const result: any = await client.callTool({
    name: "search_past_solutions",
    arguments: { project: UNKNOWN_PROJECT, query: "anything" },
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent.results, []);
});

// --- record_fix ------------------------------------------------------------

test("record_fix: happy path records and reports saved", async () => {
  const result: any = await client.callTool({
    name: "record_fix",
    arguments: {
      project: TEST_PROJECT,
      problem: "mcp contract test: problem X",
      solution: "mcp contract test: solution Y",
    },
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.saved, true);
});

test("record_fix: missing required param errors instead of crashing", async () => {
  const result: any = await client.callTool({
    name: "record_fix",
    arguments: { project: TEST_PROJECT, problem: "missing solution" },
  });
  assert.equal(result.isError, true);
});

test("record_fix: unknown project is accepted, not an error", async () => {
  const result: any = await client.callTool({
    name: "record_fix",
    arguments: {
      project: UNKNOWN_PROJECT,
      problem: "mcp contract test: unknown-project problem",
      solution: "mcp contract test: unknown-project solution",
    },
  });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.saved, true);
});

// --- get_file_summary --------------------------------------------------------

test("get_file_summary: happy path returns the indexed functions/classes", async () => {
  const result: any = await client.callTool({
    name: "get_file_summary",
    arguments: { project_path: astProjectDir, file_name: "sample.ts" },
  });
  assert.equal(result.isError, undefined);
  assert.ok(result.structuredContent.functions.includes("sampleFn"));
  assert.ok(result.structuredContent.classes.includes("SampleClass"));
});

test("get_file_summary: missing required param errors instead of crashing", async () => {
  const result: any = await client.callTool({
    name: "get_file_summary",
    arguments: { project_path: astProjectDir },
  });
  assert.equal(result.isError, true);
});

// Unlike the project-keyed memory tools, there's no sensible "empty" shape
// for a file lookup with no index at all — getFileSummary/findDependencies
// (src/ast-index.ts) deliberately throw in that case, which the MCP SDK
// converts into a graceful isError:true tool result rather than crashing
// the server. That's the correct behavior here, not a bug.
test("get_file_summary: unindexed project path errors gracefully, not a crash", async () => {
  const result: any = await client.callTool({
    name: "get_file_summary",
    arguments: { project_path: unindexedProjectDir, file_name: "sample.ts" },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /AST index|analyze_codebase/i);
});

// --- find_dependencies ----------------------------------------------------

test("find_dependencies: happy path returns the indexed imports", async () => {
  const result: any = await client.callTool({
    name: "find_dependencies",
    arguments: { project_path: astProjectDir, file_name: "sample.ts" },
  });
  assert.equal(result.isError, undefined);
  assert.ok(result.structuredContent.imports.includes("node:fs"));
});

test("find_dependencies: missing required param errors instead of crashing", async () => {
  const result: any = await client.callTool({
    name: "find_dependencies",
    arguments: { file_name: "sample.ts" },
  });
  assert.equal(result.isError, true);
});

test("find_dependencies: unindexed project path errors gracefully, not a crash", async () => {
  const result: any = await client.callTool({
    name: "find_dependencies",
    arguments: { project_path: unindexedProjectDir, file_name: "sample.ts" },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /AST index|analyze_codebase/i);
});

// --- get_symbol_memories (Phase 2, Item 4) ---------------------------------

test("get_symbol_memories: happy path returns memories linked to a symbol", async () => {
  const content = "mcp contract test: sampleFn silently swallows errors on empty input";
  const saveResult: any = await client.callTool({
    name: "save_memory",
    arguments: { project: TEST_PROJECT, type: "gotcha", content },
  });
  assert.equal(saveResult.isError, undefined);

  const { data: savedRow, error: lookupError } = await supabase
    .from("memories")
    .select("id")
    .eq("project", TEST_PROJECT)
    .eq("content", content)
    .single();
  assert.equal(lookupError, null);
  const memoryId = savedRow!.id;
  await supabase.from("memories").update({ symbol_links: ["sampleFn"] }).eq("id", memoryId);

  const result: any = await client.callTool({
    name: "get_symbol_memories",
    arguments: { project: TEST_PROJECT, symbol_name: "sampleFn" },
  });
  assert.equal(result.isError, undefined);
  assert.ok(result.structuredContent.results.some((m: any) => m.id === memoryId));
});

test("get_symbol_memories: missing required param errors instead of crashing", async () => {
  const result: any = await client.callTool({
    name: "get_symbol_memories",
    arguments: { project: TEST_PROJECT },
  });
  assert.equal(result.isError, true);
});

test("get_symbol_memories: unknown symbol returns empty, not an error", async () => {
  const result: any = await client.callTool({
    name: "get_symbol_memories",
    arguments: { project: TEST_PROJECT, symbol_name: "noSuchSymbolAnywhere" },
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent.results, []);
});

// --- resources and prompts (Phase 2, Item 13) ------------------------------

test("stackmem://project/{name}/memories resource returns the project's memories as JSON", async () => {
  const content = "mcp contract test: resource read of this decision";
  await client.callTool({
    name: "save_memory",
    arguments: { project: TEST_PROJECT, type: "decision", content },
  });

  const result: any = await client.readResource({ uri: `stackmem://project/${TEST_PROJECT}/memories` });
  assert.equal(result.contents.length, 1);
  assert.equal(result.contents[0].mimeType, "application/json");
  const parsed = JSON.parse(result.contents[0].text);
  assert.equal(parsed.project, TEST_PROJECT);
  assert.ok(parsed.memories.some((m: any) => m.content === content));
});

test("stackmem://project/{name}/memories resource returns an empty list for an unknown project", async () => {
  // A fresh name, not UNKNOWN_PROJECT — that one already has a memory
  // saved to it by an earlier test in this file ("save_memory: unknown
  // project is accepted, not an error"), so it's not actually empty by
  // this point.
  const neverSeenProject = `mcp-test-never-seen-${Date.now()}`;
  const result: any = await client.readResource({ uri: `stackmem://project/${neverSeenProject}/memories` });
  const parsed = JSON.parse(result.contents[0].text);
  assert.deepEqual(parsed.memories, []);
});

test("stackmem://project/{name}/brief resource returns the project brief as markdown", async () => {
  await client.callTool({
    name: "save_memory",
    arguments: { project: TEST_PROJECT, type: "gotcha", content: "mcp contract test: a gotcha for the brief resource" },
  });

  const result: any = await client.readResource({ uri: `stackmem://project/${TEST_PROJECT}/brief` });
  assert.equal(result.contents[0].mimeType, "text/markdown");
  const text = result.contents[0].text;
  assert.match(text, new RegExp(`# Project Brief: ${TEST_PROJECT}`));
  assert.match(text, /## Known Gotchas/);
  assert.match(text, /a gotcha for the brief resource/);
});

test("remember_this prompt returns a save-decision message with the given content", async () => {
  const result: any = await client.getPrompt({ name: "remember_this", arguments: { content: "use postgres" } });
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].role, "user");
  assert.match(result.messages[0].content.text, /Save this decision to stackmem: use postgres/);
});

test("recall_context prompt returns a load-context message with the given project", async () => {
  const result: any = await client.getPrompt({ name: "recall_context", arguments: { project: TEST_PROJECT } });
  assert.equal(result.messages.length, 1);
  assert.match(
    result.messages[0].content.text,
    new RegExp(`Load stackmem context for project: ${TEST_PROJECT}`)
  );
});
