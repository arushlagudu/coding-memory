// Run these in the Supabase SQL editor after changing the RLS scoping
// mechanism from a session-config RPC to a request header. `set_config` from
// an RPC call doesn't persist to the next request under PostgREST (each call
// is its own transaction), so RLS now reads the 'x-device-id' header that
// supabase-js attaches to every request instead.
//
// DROP POLICY IF EXISTS "device owns memories" ON memories;
// CREATE POLICY "device owns memories" ON memories
// USING (device_id = (current_setting('request.headers', true)::json->>'x-device-id'))
// WITH CHECK (device_id = (current_setting('request.headers', true)::json->>'x-device-id'));
//
// DROP POLICY IF EXISTS "device owns execution_log" ON execution_log;
// CREATE POLICY "device owns execution_log" ON execution_log
// USING (device_id = (current_setting('request.headers', true)::json->>'x-device-id'))
// WITH CHECK (device_id = (current_setting('request.headers', true)::json->>'x-device-id'));
//
// DROP POLICY IF EXISTS "device owns memory_links" ON memory_links;
// CREATE POLICY "device owns memory_links" ON memory_links
// USING (
//   source_id in (
//     select id from memories
//     where device_id = (current_setting('request.headers', true)::json->>'x-device-id')
//   )
// );

import { createHash } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./config.js";
import { getDeviceId, getDeviceToken } from "./device.js";

// x-device-token rotates hourly (see device.ts) — computed via a custom
// fetch, not a static header, so a long-lived process (the MCP server in
// src/index.ts runs indefinitely, unlike the CLI's one-shot commands)
// still sends a fresh token after an hour boundary instead of the one
// captured at startup.
const rawSupabase: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  global: {
    headers: {
      "x-device-id": getDeviceId(),
    },
    fetch: (url, options = {}) => {
      const headers = new Headers(options.headers);
      headers.set("x-device-token", getDeviceToken());
      return fetch(url, { ...options, headers });
    },
  },
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// maxAttempts counts RETRIES, not total tries — the default (3 retries,
// 500ms base) produces exactly the 500ms / 1000ms / 2000ms backoff
// sequence across 4 total tries (1 initial + 3 retries).
export async function withRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 3,
  baseDelayMs = 500
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) break;

      const delayMs = baseDelayMs * 2 ** attempt;
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `Supabase request failed (retry ${attempt + 1}/${maxAttempts} in ${delayMs}ms): ${message}`
      );
      await sleep(delayMs);
    }
  }

  throw lastError;
}

// A 4xx response (bad request, not found, RLS denial) is a logic error —
// retrying it wastes time and can't succeed. status 0 (the fetch itself
// failed: DNS, connection refused, timeout) and 5xx (transient server
// errors) are the cases retrying can actually help with.
function isRetryableStatus(status: number): boolean {
  return status === 0 || status >= 500;
}

// Supabase/postgrest query results RESOLVE with { data, error, status }
// even on failure — they don't reject — so a plain try/catch around the
// call never sees a 5xx or network failure to retry. This wraps every
// query builder returned from `.from(...)` so that a retryable result
// is converted into a throw (for withRetry's catch to see), while a
// success or a non-retryable 4xx result still resolves normally, exactly
// as every existing `const { data, error } = await supabase.from(...)...`
// call site already expects — no call site elsewhere needs to change.
function wrapWithRetry<T>(target: T): T {
  if (target === null || typeof target !== "object") return target;

  return new Proxy(target as object, {
    get(obj: any, prop, receiver) {
      if (prop === "then") {
        return (onFulfilled?: unknown, onRejected?: unknown) => {
          const attempt = () =>
            new Promise((resolve, reject) => {
              obj.then(
                (result: any) => {
                  if (result && result.error && isRetryableStatus(result.status)) {
                    const err = new Error(
                      `Supabase request failed (status ${result.status}): ${result.error.message}`
                    );
                    (err as any).status = result.status;
                    (err as any).supabaseError = result.error;
                    reject(err);
                  } else {
                    resolve(result);
                  }
                },
                (err: unknown) => reject(err)
              );
            });

          return withRetry(attempt).then(
            onFulfilled as ((value: unknown) => unknown) | undefined,
            onRejected as ((reason: unknown) => unknown) | undefined
          );
        };
      }

      const value = Reflect.get(obj, prop, receiver);
      if (typeof value === "function") {
        return (...args: unknown[]) => wrapWithRetry(value.apply(obj, args));
      }
      return value;
    },
  }) as T;
}

export const supabase: SupabaseClient = new Proxy(rawSupabase, {
  get(obj, prop, receiver) {
    if (prop === "from") {
      return (...args: unknown[]) => wrapWithRetry((obj.from as (...a: unknown[]) => unknown)(...args));
    }
    return Reflect.get(obj, prop, receiver);
  },
}) as SupabaseClient;

// Run this migration in the Supabase SQL editor to add the access_count
// column used by the memory decay scoring in src/scoring.ts (computeDecayScore)
// and consumed by cm start / session_start in src/cli.ts and src/index.ts.
//
// ALTER TABLE memories ADD COLUMN IF NOT EXISTS access_count integer default 0;

// Run this migration in the Supabase SQL editor to create the memory_links
// table used by the semantic linking system in src/index.ts (save_memory /
// session_start). Assumes memories.id is a uuid, matching Supabase's default.
//
// create table memory_links (
//   id uuid primary key default gen_random_uuid(),
//   source_id uuid not null references memories(id) on delete cascade,
//   target_id uuid not null references memories(id) on delete cascade,
//   score double precision not null,
//   created_at timestamptz not null default now()
// );
//
// create index memory_links_source_id_idx on memory_links(source_id);
// create index memory_links_target_id_idx on memory_links(target_id);

// `cm link` (src/cli.ts) writes to a link_codes table, and the vault pairs
// devices to GitHub accounts via user_devices. The vault owns that schema —
// run supabase/migrations/001_user_devices_and_link_codes.sql from the
// stackmem-vault repo. link_codes is RLS-scoped to the same 'x-device-id'
// header as the policies above, so a device can create and poll only its own
// codes; the vault reads them with the service-role key.

// --- concurrent-duplicate handling -----------------------------------------
//
// memories_project_sha_unique is a unique index added directly in the
// Supabase SQL editor after the adversarial concurrency test (Phase 2,
// Item 18) found decideSaveAction's duplicate check is a classic
// check-then-act race: N processes all SELECT existing memories before
// any of them commits an INSERT, so every one of them independently
// decides "created" — 10 concurrent `cm save` calls with identical
// content produced 10 rows, not 1. This index is the DB-level backstop
// for exactly that case, which no amount of client-side SELECT-then-
// INSERT logic can close on its own. Postgres reports a violation as
// error code 23505 (unique_violation); every call site that inserts
// into memories after a decideSaveAction "created" decision wraps its
// insert with insertMemoryOrDuplicate below, so a race loses gracefully
// (a structured "duplicate" result) instead of surfacing a raw
// Postgres error or crashing the caller.
export interface ConcurrentDuplicateResult {
  action: "duplicate";
  reason: string;
}

// memories_project_sha_unique is defined on (project, commit_sha) — a
// hook-captured save already populates commit_sha with the real git
// SHA, but a manual (`cm save`) or MCP (`save_memory`) save never has
// one, so it stays null. Postgres's UNIQUE treats every NULL as
// distinct from every other NULL, so two manual saves of identical
// content — commit_sha: null on both — would never collide on the
// index at all; it'd have nothing to compare. This fills that gap with
// a SHA-256 hex digest of the content for any save that isn't already
// carrying a real commit SHA. 64 hex chars never collides with an
// actual git SHA (40 or fewer) by length alone, so this can't ever be
// mistaken for one downstream (e.g. the vault's GitHub-commit-link
// feature already short-circuits on a null repo_url for every manual/
// MCP save regardless, since only the hook populates repo_url).
export function computeContentShaForDedup(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function isUniqueViolation(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { code?: string }).code === "23505";
}

// A plain `"action" in result` check doesn't reliably narrow the union
// below for every call site (PostgrestSingleResponse's type doesn't rule
// the key out structurally) — this type predicate does.
export function isConcurrentDuplicate(result: unknown): result is ConcurrentDuplicateResult {
  return !!result && typeof result === "object" && (result as any).action === "duplicate";
}

export async function insertMemoryOrDuplicate<T extends { error: { code?: string } | null }>(
  insertPromise: PromiseLike<T>
): Promise<T | ConcurrentDuplicateResult> {
  const result = await insertPromise;
  if (isUniqueViolation(result.error)) {
    return { action: "duplicate", reason: "concurrent save — sha already exists" };
  }
  return result;
}

// --- save-memory edge function (infrastructure only, not wired in) --------
//
// supabase/functions/save-memory/index.ts enforces per-device/per-project
// save limits server-side (the anon key alone can't enforce a limit a
// client could just skip). Run this migration manually first:
//
// CREATE TABLE IF NOT EXISTS rate_limits (
//   device_id text NOT NULL,
//   window_start timestamptz NOT NULL,
//   window_type text NOT NULL, -- 'hour' or 'day'
//   count integer DEFAULT 0,
//   PRIMARY KEY (device_id, window_start, window_type)
// );
//
// USE_EDGE_FUNCTION is false — no call site routes through
// saveMemoryViaEdgeFunction yet. cmdSave/cmdFix/etc. still insert directly.
// Flip this (and update call sites) only after testing the deployed
// function directly.
export const USE_EDGE_FUNCTION = false;

export interface EdgeFunctionResult<T> {
  data: T | null;
  error: { message: string } | null;
}

// Calls the deployed save-memory edge function instead of inserting
// directly. Throws if USE_EDGE_FUNCTION is false — this is infrastructure
// a future call site will use, not something that should silently no-op
// if accidentally invoked before it's actually enabled.
export async function saveMemoryViaEdgeFunction(
  payload: Record<string, unknown>
): Promise<EdgeFunctionResult<Record<string, unknown>>> {
  if (!USE_EDGE_FUNCTION) {
    throw new Error("saveMemoryViaEdgeFunction called while USE_EDGE_FUNCTION is false");
  }

  try {
    const response = await fetch(`${SUPABASE_URL}/functions/v1/save-memory`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-id": getDeviceId(),
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify(payload),
    });

    const body = await response.json();
    if (!response.ok) {
      return { data: null, error: { message: body?.error ?? `Edge function returned ${response.status}` } };
    }
    return { data: body, error: null };
  } catch (error) {
    return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
  }
}
