// Unit tests for Phase 2, Item 6 additions to src/config-file.ts: the
// modelContextWindow config option, the known-model budget lookup table,
// and effectiveTokenBudget's precedence. Pure filesystem — no Supabase,
// no network. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  budgetForContextWindow,
  budgetForModel,
  DEFAULT_MODEL_BUDGET,
  DEFAULT_STACKMEM_CONFIG,
  effectiveTokenBudget,
  readStackmemConfig,
} from "../config-file.js";

function makeTempProject(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "stackmem-configtest-"));
}

test("DEFAULT_STACKMEM_CONFIG.modelContextWindow is null", () => {
  assert.equal(DEFAULT_STACKMEM_CONFIG.modelContextWindow, null);
});

test("effectiveTokenBudget falls back to the default 2000-token budget when modelContextWindow is null", () => {
  const config = { ...DEFAULT_STACKMEM_CONFIG, modelContextWindow: null };
  assert.equal(effectiveTokenBudget(config), 2000);
});

test("effectiveTokenBudget uses 15% of modelContextWindow when set", () => {
  const config = { ...DEFAULT_STACKMEM_CONFIG, modelContextWindow: 200_000 };
  assert.equal(effectiveTokenBudget(config), 30_000);
});

test("effectiveTokenBudget prefers modelContextWindow over an explicit tokenBudget", () => {
  const config = { ...DEFAULT_STACKMEM_CONFIG, tokenBudget: 5000, modelContextWindow: 100_000 };
  assert.equal(effectiveTokenBudget(config), 15_000);
});

test("readStackmemConfig parses a numeric modelContextWindow from .stackmem.json", () => {
  const dir = makeTempProject();
  try {
    fs.writeFileSync(
      path.join(dir, ".stackmem.json"),
      JSON.stringify({ modelContextWindow: 128_000 })
    );
    const config = readStackmemConfig(dir);
    assert.equal(config.modelContextWindow, 128_000);
    assert.equal(effectiveTokenBudget(config), 19_200);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readStackmemConfig treats an explicit null modelContextWindow the same as omitting it", () => {
  const dir = makeTempProject();
  try {
    fs.writeFileSync(path.join(dir, ".stackmem.json"), JSON.stringify({ modelContextWindow: null }));
    const config = readStackmemConfig(dir);
    assert.equal(config.modelContextWindow, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("budgetForModel returns the quoted table value for each known model", () => {
  assert.equal(budgetForModel("claude-3-5-sonnet"), 30_000);
  assert.equal(budgetForModel("claude-3-opus"), 30_000);
  assert.equal(budgetForModel("gpt-4o"), 19_200);
  assert.equal(budgetForModel("gemini-1.5-pro"), 150_000);
});

test("budgetForModel falls back to the conservative default for an unknown model", () => {
  assert.equal(budgetForModel("some-made-up-model"), DEFAULT_MODEL_BUDGET);
  assert.equal(DEFAULT_MODEL_BUDGET, 2000);
});

test("budgetForContextWindow is 15% of the given window, rounded", () => {
  assert.equal(budgetForContextWindow(1_000_000), 150_000);
  assert.equal(budgetForContextWindow(1), 0);
});
