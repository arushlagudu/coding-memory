// Unit tests for Phase 2, Item 10 (shell completions). Pure — no
// Supabase, no network. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  buildBashCompletion,
  buildCompletionScript,
  buildFishCompletion,
  buildZshCompletion,
  COMPLETION_COMMANDS,
} from "../completions.js";

const REPO_ROOT = path.join(import.meta.dirname, "..", "..");
const CLI_PATH = path.join(REPO_ROOT, "dist", "cli.js");

test("every command's static entry in usage() has a matching completions.ts entry", () => {
  const cliSource = fs.readFileSync(path.join(REPO_ROOT, "src", "cli.ts"), "utf-8");
  for (const command of COMPLETION_COMMANDS) {
    if (command.name === "completions") continue; // added by this item itself
    assert.match(
      cliSource,
      new RegExp(`cm ${command.name}([ \\[]|$)`, "m"),
      `expected a "cm ${command.name}" usage line in cli.ts`
    );
  }
});

// The reverse direction of the test above: every dispatch case in cli.ts's
// switch statement (the actual, authoritative list of user-facing
// subcommands) has a matching COMPLETION_COMMANDS entry. "restore" shipped
// without one for a while — this test exists specifically so a future
// command can't slip through the same way without tab-completion for it.
test("every case in cli.ts's dispatch switch has a matching completions.ts entry", () => {
  const cliSource = fs.readFileSync(path.join(REPO_ROOT, "src", "cli.ts"), "utf-8");
  const INTERNAL_COMMANDS = new Set(["check-commit", "flag-stale"]);
  const completionNames = new Set(COMPLETION_COMMANDS.map((c) => c.name));

  const dispatchNames = Array.from(cliSource.matchAll(/^\s*case "([a-z-]+)":/gm), (m) => m[1]).filter(
    (name) => !INTERNAL_COMMANDS.has(name)
  );

  assert.ok(dispatchNames.length > 0, "expected to find at least one dispatch case in cli.ts");
  for (const name of dispatchNames) {
    assert.ok(completionNames.has(name), `expected COMPLETION_COMMANDS to include "${name}"`);
  }
});

test("the static src/completions/*.{bash,zsh,fish} files match the generator's current output", () => {
  const files: Array<[string, () => string]> = [
    ["stackmem.bash", buildBashCompletion],
    ["stackmem.zsh", buildZshCompletion],
    ["stackmem.fish", buildFishCompletion],
  ];
  for (const [filename, build] of files) {
    const onDisk = fs.readFileSync(path.join(REPO_ROOT, "src", "completions", filename), "utf-8");
    assert.equal(onDisk, build(), `${filename} is out of sync with its generator — regenerate it`);
  }
});

test("buildCompletionScript returns null for an unsupported shell", () => {
  assert.equal(buildCompletionScript("powershell"), null);
});

test("bash completion includes every command name and every memory type", () => {
  const script = buildBashCompletion();
  for (const command of COMPLETION_COMMANDS) {
    assert.match(script, new RegExp(`\\b${command.name}\\b`));
  }
  assert.match(script, /decision rejection constraint discovery convention gotcha ownership/);
});

test("cm completions bash prints a script containing the completion function", () => {
  const output = execFileSync(process.execPath, [CLI_PATH, "completions", "bash"], { encoding: "utf-8" });
  assert.match(output, /_stackmem_complete/);
  assert.match(output, /complete -F _stackmem_complete cm/);
});

test("cm completions with an unsupported shell fails with a targeted error", () => {
  try {
    execFileSync(process.execPath, [CLI_PATH, "completions", "powershell"], { encoding: "utf-8" });
    assert.fail("expected cm completions powershell to exit non-zero");
  } catch (error: any) {
    assert.match(error.stderr, /Unsupported shell 'powershell'/);
  }
});
