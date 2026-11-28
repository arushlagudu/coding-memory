// Tests for Phase 2, Item 15 (lazy-load CLI modules). No Supabase, no
// network — these only check (a) the compiled CLI never statically
// imports ast-index.js at module scope, and (b) a command that touches
// none of cm analyze/cm why/session-end/seedMemories starts fast. Run
// with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CLI_PATH = path.join(import.meta.dirname, "..", "..", "dist", "cli.js");
const CLI_SOURCE_PATH = path.join(import.meta.dirname, "..", "..", "src", "cli.ts");

test("cli.ts never statically imports ast-index.js — only dynamic import() at call sites", () => {
  const source = fs.readFileSync(CLI_SOURCE_PATH, "utf-8");
  assert.doesNotMatch(
    source,
    /^import\s+\{[^}]*\}\s+from\s+["']\.\/ast-index\.js["']/m,
    "expected no static (non-type-only) import of ast-index.js — tree-sitter/better-sqlite3 are native and should only load for commands that need them"
  );

  const dynamicImportCount = (source.match(/await import\("\.\/ast-index\.js"\)/g) ?? []).length;
  assert.ok(dynamicImportCount >= 5, `expected at least 5 dynamic ast-index.js imports, found ${dynamicImportCount}`);
});

test("the compiled CLI never requires/imports tree-sitter at module scope", () => {
  const compiled = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "dist", "cli.js"), "utf-8");
  // Loose check: the string "tree-sitter" shouldn't appear in a static
  // top-of-file import/require at all, since ast-index.js (the only
  // thing that imports tree-sitter) is now always behind a dynamic import.
  const firstDynamicImportIndex = compiled.indexOf('import("./ast-index.js")');
  const staticImportSection = compiled.slice(0, firstDynamicImportIndex === -1 ? compiled.length : firstDynamicImportIndex);
  assert.doesNotMatch(staticImportSection, /from\s+["']\.\/ast-index\.js["']/);
});

test("cm help (touches neither ast-index nor Supabase) starts and exits quickly", () => {
  const start = Date.now();
  const output = execFileSync(process.execPath, [CLI_PATH, "help"], { encoding: "utf-8" });
  const elapsedMs = Date.now() - start;
  assert.match(output, /cm — coding memory CLI/);
  // Generous threshold — this guards against a gross regression (e.g. a
  // reintroduced static native-module import), not a tight perf SLA.
  assert.ok(elapsedMs < 500, `expected cm help to start quickly, took ${elapsedMs}ms`);
});
