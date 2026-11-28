// Tests for Phase 2, Item 16 (benchmark suite in CI). Pure filesystem —
// no Supabase, no network. Checks the CI workflow's benchmark job shape
// and scripts/parse-benchmark.cjs's threshold-parsing logic against
// synthetic benchmark-output text. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO_ROOT = path.join(import.meta.dirname, "..", "..");
const PARSER_PATH = path.join(REPO_ROOT, "scripts", "parse-benchmark.cjs");

function runParser(outputText: string): { stdout: string; status: number; comment: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "benchmark-ci-test-"));
  try {
    const inputPath = path.join(dir, "benchmark-output.txt");
    const commentPath = path.join(dir, "comment.md");
    fs.writeFileSync(inputPath, outputText, "utf-8");

    try {
      const stdout = execFileSync(process.execPath, [PARSER_PATH, inputPath, commentPath], {
        encoding: "utf-8",
      });
      return { stdout, status: 0, comment: fs.readFileSync(commentPath, "utf-8") };
    } catch (error: any) {
      return {
        stdout: error.stdout ?? "",
        status: error.status ?? 1,
        comment: fs.existsSync(commentPath) ? fs.readFileSync(commentPath, "utf-8") : "",
      };
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function fakeBenchmarkOutput(tokenSavingsPct: number, dupF1Pct: number, automationPct: number): string {
  return [
    "1. TOKEN EFFICIENCY",
    `   Token savings:              ${tokenSavingsPct.toFixed(1)}%`,
    "",
    "2. CONTEXT RELEVANCE (Precision@5)",
    "",
    "3. DUPLICATE DETECTION",
    "   TP: 20  FP: 0  TN: 20  FN: 0",
    "   Precision:                  100.0%",
    "   Recall:                     100.0%",
    `   F1 Score:                   ${dupF1Pct.toFixed(1)}%`,
    "",
    "4. CONTRADICTION DETECTION",
    "   F1 Score:                   100.0%",
    "",
    "6. AUTOMATION RATE",
    `   Auto-captured memories:     ${automationPct.toFixed(1)}%  (64/72)`,
    "",
  ].join("\n");
}

test("parse-benchmark.cjs passes when all three thresholds are met", () => {
  const output = fakeBenchmarkOutput(99.4, 97.4, 97.9);
  const result = runParser(output);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Token reduction: 99\.4%/);
  assert.match(result.stdout, /Duplicate detection F1: 97\.4%/);
  assert.match(result.stdout, /Automation rate: 97\.9%/);
  assert.match(result.stdout, /Result: PASSED/);
});

test("parse-benchmark.cjs fails when token reduction is below 95%", () => {
  const output = fakeBenchmarkOutput(0, 97.4, 97.9);
  const result = runParser(output);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /❌ Token reduction: 0%/);
  assert.match(result.stdout, /Result: FAILED/);
});

test("parse-benchmark.cjs fails when duplicate F1 is below 90%", () => {
  const output = fakeBenchmarkOutput(99.4, 85, 97.9);
  const result = runParser(output);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /❌ Duplicate detection F1: 85%/);
});

test("parse-benchmark.cjs fails when automation rate is below 90%", () => {
  const output = fakeBenchmarkOutput(99.4, 97.4, 88.9);
  const result = runParser(output);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /❌ Automation rate: 88\.9%/);
});

test("parse-benchmark.cjs correctly reads duplicate F1, not contradiction F1", () => {
  // Deliberately different values for the two "F1 Score:" lines so a
  // regression that grabs the wrong one (section 4 instead of section 3)
  // is caught.
  const output = [
    "3. DUPLICATE DETECTION",
    "   F1 Score:                   60.0%",
    "",
    "4. CONTRADICTION DETECTION",
    "   F1 Score:                   99.9%",
    "",
    "Token savings:              99.4%",
    "Auto-captured memories:     97.9%  (64/72)",
  ].join("\n");
  const result = runParser(output);
  assert.match(result.stdout, /Duplicate detection F1: 60%/);
  assert.doesNotMatch(result.stdout, /Duplicate detection F1: 99\.9%/);
});

test("parse-benchmark.cjs fails with a diagnostic when a metric can't be parsed at all", () => {
  const result = runParser("some unrelated output with none of the expected lines\n");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /could not parse from benchmark output/);
});

test("parse-benchmark.cjs writes the same summary to the comment output file", () => {
  const output = fakeBenchmarkOutput(99.4, 97.4, 97.9);
  const result = runParser(output);
  assert.equal(result.comment.trim(), result.stdout.trim());
});

// The standalone `benchmark` CI job (originally Phase 2, Item 16) was
// removed: src/benchmark.ts measures stackmem's own real, continuously
// -evolving production data under RLS device-identity scoping, which
// turned out to be fundamentally unsuited to a deterministic CI gate —
// the same "automation rate" naturally drifts over time regardless of
// correct device credentials, so a fixed threshold was never going to
// be stable. The benchmark stays a local, manual command; this just
// guards against that live-data CI job being silently reintroduced.
test("ci.yml does not run the live benchmark as a CI gate", () => {
  const workflow = fs.readFileSync(path.join(REPO_ROOT, ".github", "workflows", "ci.yml"), "utf-8");
  assert.doesNotMatch(workflow, /npx tsx src\/benchmark\.ts/);
  assert.doesNotMatch(workflow, /createCommitComment/);
});
