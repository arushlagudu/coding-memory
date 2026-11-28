// Unit tests for Phase 2, Item 17 (multi-repo benchmark). Only the pure,
// deterministic logic — buildSyntheticCommitMessages' composition — is
// covered here, not the full clone-repos-and-commit integration path
// (that was manually validated end-to-end against express/supabase-js/
// got: all three produced exactly 10 unique decision memories with 100%
// duplicate-detection accuracy — see the Phase 2 report). Running that
// full path on every `npm test` would clone 3 real GitHub repos per
// run, which doesn't belong in the regular, network-independent test
// suite (same reasoning as src/benchmark.ts itself never being wired
// into npm test). Importing src/benchmark.js here does NOT trigger a
// live run — see its isMainModule guard. No Supabase, no network.
import { test } from "node:test";
import assert from "node:assert/strict";

import { buildSyntheticCommitMessages, DUPLICATES_INTRODUCED, EXPECTED_UNIQUE_DECISIONS } from "../benchmark.js";

test("buildSyntheticCommitMessages returns exactly 20 commits", () => {
  const messages = buildSyntheticCommitMessages();
  assert.equal(messages.length, 20);
});

test("buildSyntheticCommitMessages has the documented feat/fix/chore mix", () => {
  const messages = buildSyntheticCommitMessages();
  const featCount = messages.filter((m) => m.startsWith("feat:")).length;
  const fixCount = messages.filter((m) => m.startsWith("fix:")).length;
  const choreCount = messages.filter((m) => m.startsWith("chore:")).length;
  assert.equal(featCount, 8);
  assert.equal(fixCount, 6);
  assert.equal(choreCount, 6);
});

test("buildSyntheticCommitMessages contains exactly DUPLICATES_INTRODUCED exact repeats", () => {
  const messages = buildSyntheticCommitMessages();
  const seen = new Set<string>();
  let duplicateCount = 0;
  for (const message of messages) {
    if (seen.has(message)) duplicateCount++;
    seen.add(message);
  }
  assert.equal(duplicateCount, DUPLICATES_INTRODUCED);
});

test("EXPECTED_UNIQUE_DECISIONS matches (feat + fix count) - duplicates", () => {
  const messages = buildSyntheticCommitMessages();
  const decisionRouted = messages.filter((m) => m.startsWith("feat:") || m.startsWith("fix:")).length;
  assert.equal(EXPECTED_UNIQUE_DECISIONS, decisionRouted - DUPLICATES_INTRODUCED);
});

test("every duplicate message in buildSyntheticCommitMessages repeats an EARLIER message, not a later one", () => {
  // decideSaveAction's duplicate check only has something to compare
  // against once the original has already been saved — a "duplicate"
  // that appears before its original wouldn't be caught.
  const messages = buildSyntheticCommitMessages();
  const seenByIndex = new Map<string, number>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (seenByIndex.has(message)) {
      assert.ok(seenByIndex.get(message)! < i, `expected "${message}" at index ${i} to repeat an earlier index`);
    } else {
      seenByIndex.set(message, i);
    }
  }
});
