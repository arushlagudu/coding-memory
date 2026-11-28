// Regression test for Phase 2, Item 12 (Claude Code slash commands).
// These are static markdown files with no executable logic of their own
// — Claude Code itself reads them, not this CLI — so the only thing
// worth guarding against is accidental deletion/corruption of the three
// files. Pure filesystem check. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const COMMANDS_DIR = path.join(import.meta.dirname, "..", "..", ".claude", "commands");

const EXPECTED_FILES: Record<string, { description: string; runLine: string }> = {
  "remember.md": { description: "Save something to stackmem memory", runLine: 'cm save $PROJECT decision "$ARGUMENTS"' },
  "recall.md": { description: "Search stackmem memories", runLine: 'cm search --project $PROJECT "$ARGUMENTS"' },
  "why.md": { description: "Show decisions for a file", runLine: 'cm why --project $PROJECT "$ARGUMENTS"' },
};

for (const [filename, expected] of Object.entries(EXPECTED_FILES)) {
  test(`.claude/commands/${filename} exists with the expected frontmatter and run line`, () => {
    const content = fs.readFileSync(path.join(COMMANDS_DIR, filename), "utf-8");
    assert.match(content, /^---\n/);
    assert.match(content, new RegExp(`description: ${expected.description}`));
    assert.match(content, /\$ARGUMENTS/);
    assert.ok(content.includes(expected.runLine), `expected "${expected.runLine}" in ${filename}`);
  });
}
