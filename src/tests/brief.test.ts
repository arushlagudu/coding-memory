// Integration tests for Phase 2, Item 7 (`cm brief`). Hits the real
// Supabase backend (same convention as fix-matching.test.ts) — no HOME
// override, since cm save/cm fix/cm brief touch nothing under $HOME and
// this process's own `supabase` import needs to share device identity
// with the CLI subprocess under RLS. Each test uses its own throwaway
// project name, cleaned up regardless of pass/fail. Run with `npm test`.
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
  const project = `brieftest-${label}-${Date.now()}-${uniqueCounter}`;
  projectsToCleanUp.push(project);
  return project;
}

function runCli(args: string[]): string {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    cwd: os.tmpdir(),
    encoding: "utf-8",
  });
}

after(async () => {
  for (const project of projectsToCleanUp) {
    await supabase.from("memories").delete().eq("project", project);
    await supabase.from("execution_log").delete().eq("project", project);
  }
});

test("cm brief includes every section with the right memories", () => {
  const project = uniqueProject("sections");

  runCli(["save", project, "discovery", "tech stack: express, postgres"]);
  runCli(["save", project, "decision", "use connection pooling for the test db"]);
  runCli(["save", project, "constraint", "never expose the service role key"]);
  runCli(["save", project, "gotcha", "calling this API with an empty array returns all records"]);
  runCli(["save", project, "discovery", "open TODO: optimize the clustering algorithm"]);
  runCli(["fix", project, "webhook returned 400", "verify the signature header first"]);

  const output = runCli(["brief", "--project", project]);

  assert.match(output, new RegExp(`# Project Brief: ${project}`));
  assert.match(output, /Generated: \d{4}-\d{2}-\d{2}/);
  assert.match(output, /## Stack/);
  assert.match(output, /tech stack: express, postgres/);
  assert.match(output, /## Key Decisions/);
  assert.match(output, /use connection pooling for the test db/);
  assert.match(output, /## Active Constraints/);
  assert.match(output, /never expose the service role key/);
  assert.match(output, /## Known Gotchas/);
  assert.match(output, /calling this API with an empty array returns all records/);
  assert.match(output, /## Recent Fixes/);
  assert.match(output, /webhook returned 400 → verify the signature header first/);
  assert.match(output, /## Open TODOs/);
  assert.match(output, /open TODO: optimize the clustering algorithm/);
  assert.match(output, new RegExp(`Run 'cm start ${project}' for full context\\.`));
});

test("cm brief prints 'None.' for empty sections instead of omitting them", () => {
  const project = uniqueProject("empty");
  runCli(["save", project, "decision", "the only memory this project has"]);

  const output = runCli(["brief", "--project", project]);
  assert.match(output, /## Active Constraints\nNone\./);
  assert.match(output, /## Known Gotchas\nNone\./);
});

test("cm brief --output writes the same content to a file instead of stdout", () => {
  const project = uniqueProject("output");
  runCli(["save", project, "decision", "a decision written to a brief file"]);

  const outputPath = path.join(os.tmpdir(), `brief-test-${Date.now()}.md`);
  try {
    const stdout = runCli(["brief", "--project", project, "--output", outputPath]);
    assert.match(stdout, /Wrote brief to/);
    assert.doesNotMatch(stdout, /# Project Brief/);

    const fileContent = fs.readFileSync(outputPath, "utf-8");
    assert.match(fileContent, new RegExp(`# Project Brief: ${project}`));
    assert.match(fileContent, /a decision written to a brief file/);
  } finally {
    fs.rmSync(outputPath, { force: true });
  }
});
