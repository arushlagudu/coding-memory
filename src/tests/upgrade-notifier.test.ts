// Integration tests for Phase 2, Item 11 (upgrade notifier). Pure
// filesystem + a real (but detached, background) network call — no
// Supabase. Each test uses an isolated $HOME so it never touches the
// real ~/.stackmem-version-check. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const CLI_PATH = path.join(import.meta.dirname, "..", "..", "dist", "cli.js");

function runWithHome(args: string[], home: string): string {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    env: { ...process.env, HOME: home },
    encoding: "utf-8",
  });
}

function writeCache(home: string, lastChecked: string, latestVersion: string): void {
  writeFileSync(
    path.join(home, ".stackmem-version-check"),
    JSON.stringify({ lastChecked, latestVersion }),
    "utf-8"
  );
}

test("prints an update banner when the cache shows a newer version", () => {
  const home = mkdtempSync(path.join(tmpdir(), "stackmem-upgrade-test-"));
  try {
    writeCache(home, new Date().toISOString(), "99.0.0");
    const output = runWithHome(["help"], home);
    assert.match(output, /Update available: .* → 99\.0\.0/);
    assert.match(output, /Run: npm install -g stackmem/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("prints no banner when the cache shows the same version as installed", () => {
  const home = mkdtempSync(path.join(tmpdir(), "stackmem-upgrade-test-"));
  try {
    const pkg = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "..", "package.json"), "utf-8"));
    writeCache(home, new Date().toISOString(), pkg.version);
    const output = runWithHome(["help"], home);
    assert.doesNotMatch(output, /Update available/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("prints no banner when the cache shows an older version than installed", () => {
  const home = mkdtempSync(path.join(tmpdir(), "stackmem-upgrade-test-"));
  try {
    writeCache(home, new Date().toISOString(), "0.0.1");
    const output = runWithHome(["help"], home);
    assert.doesNotMatch(output, /Update available/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("suppresses the banner with --json even when a newer version is cached", () => {
  const home = mkdtempSync(path.join(tmpdir(), "stackmem-upgrade-test-"));
  try {
    writeCache(home, new Date().toISOString(), "99.0.0");
    const output = runWithHome(["doctor", "--json"], home);
    assert.doesNotMatch(output, /Update available/);
    JSON.parse(output); // must still be valid, unpolluted JSON
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// Regression test for the real bug this item surfaced: an in-process,
// un-awaited fetch kept the event loop (and so the whole process) alive
// until the network call settled, adding real wall-clock delay (measured
// ~4.6s on `cm help`) to every command whenever the daily cache was
// stale. The fix spawns the actual network check as a detached child
// process so the parent exits the moment its own output is done.
test("a stale/missing cache does not add multi-second delay to the command", () => {
  const home = mkdtempSync(path.join(tmpdir(), "stackmem-upgrade-test-"));
  try {
    // No cache file at all — the "never checked" path, which triggers
    // refreshVersionCheckInBackground().
    const start = Date.now();
    runWithHome(["help"], home);
    const elapsedMs = Date.now() - start;
    assert.ok(elapsedMs < 2000, `expected cm help to return quickly, took ${elapsedMs}ms`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("package.json declares a stackmem bin alias pointing at the same entry as cm", () => {
  const pkg = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "..", "package.json"), "utf-8"));
  assert.ok(pkg.bin.stackmem, "expected a stackmem bin entry");
  assert.equal(pkg.bin.stackmem, pkg.bin.cm);
});
