#!/usr/bin/env node
// Parses the stdout of `npx tsx src/benchmark.ts` (see that file's
// console.log format) and checks it against the CI gate thresholds used
// by .github/workflows/ci.yml's benchmark job (Phase 2, Item 16):
//   - Token reduction > 95%
//   - Duplicate detection F1 > 90%
//   - Automation rate > 90%
// A plain, untranspiled CommonJS script (same convention as
// scripts/track-install.cjs) — this never runs through tsx/tsc, so it
// must stay dependency-free and simple.
const fs = require("node:fs");

const inputPath = process.argv[2];
const commentOutputPath = process.argv[3];

if (!inputPath) {
  console.error("Usage: node parse-benchmark.cjs <benchmark-output-file> [comment-output-file]");
  process.exit(1);
}

const output = fs.readFileSync(inputPath, "utf-8");

function extractPercent(text, regex) {
  const match = text.match(regex);
  return match ? parseFloat(match[1]) : null;
}

// Section 1's "Token savings:" line.
const tokenReduction = extractPercent(output, /Token savings:\s*([\d.]+)%/);

// Section 3's "F1 Score:" line specifically — section 4 (contradiction
// detection) has its own "F1 Score:" line right after, so this slices to
// just the text between the two section headers first.
const dupSectionMatch = output.match(/3\.\s*DUPLICATE DETECTION([\s\S]*?)4\.\s*CONTRADICTION DETECTION/);
const duplicateF1 = dupSectionMatch ? extractPercent(dupSectionMatch[1], /F1 Score:\s*([\d.]+)%/) : null;

// Section 6's "Auto-captured memories:" line.
const automationRate = extractPercent(output, /Auto-captured memories:\s*([\d.]+)%/);

const CHECKS = [
  { name: "Token reduction", value: tokenReduction, min: 95 },
  { name: "Duplicate detection F1", value: duplicateF1, min: 90 },
  { name: "Automation rate", value: automationRate, min: 90 },
];

let anyFailed = false;
const lines = ["## Benchmark results", ""];

for (const check of CHECKS) {
  if (check.value === null) {
    anyFailed = true;
    lines.push(`- ❌ ${check.name}: could not parse from benchmark output`);
    continue;
  }
  const passed = check.value > check.min;
  if (!passed) anyFailed = true;
  lines.push(`- ${passed ? "✅" : "❌"} ${check.name}: ${check.value}% (threshold: > ${check.min}%)`);
}

lines.push("");
lines.push(
  anyFailed
    ? "**Result: FAILED** — at least one threshold was missed."
    : "**Result: PASSED** — every threshold was met."
);

const summary = lines.join("\n");
console.log(summary);

if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
}

if (commentOutputPath) {
  fs.writeFileSync(commentOutputPath, summary, "utf-8");
}

process.exit(anyFailed ? 1 : 0);
