#!/usr/bin/env node
// npm postinstall hook for the "install" telemetry event. Deliberately a
// plain, untranspiled script with no dist/ dependency — this must never
// fail (or block) `npm install`/`npm ci`, including for this very repo's
// own dev setup, which runs postinstall before `npm run build` has ever
// produced a dist/ directory.
//
// Sends only { event: "install", os: process.platform, node_version }.
// No code, file paths, memory content, usernames, or any identifier.
// Opted out by default (the ~/.stackmem-telemetry flag file must exist
// for anything below to even attempt a request — see src/telemetry.ts).
// Also skipped outright in CI or when STACKMEM_NO_TELEMETRY is set, and
// the request is both time-bounded and never awaited, with an explicit
// exit right after — so a hanging or unreachable endpoint can never add
// latency to `npm install`/`npm ci`, opted in or not.
try {
  if (process.env.STACKMEM_NO_TELEMETRY === "1" || process.env.CI) {
    process.exit(0);
  }

  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");

  const flagPath = path.join(os.homedir(), ".stackmem-telemetry");

  if (fs.existsSync(flagPath)) {
    fetch("https://api.stackmem.dev/telemetry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "install", os: process.platform, node_version: process.version }),
      signal: AbortSignal.timeout(2000),
    }).catch(() => {
      // Placeholder endpoint — unreachable by design. Fail silently.
    });
  }

  // Exit now rather than letting the event loop wait on the fetch above
  // (fire-and-forget, result never read) — install must never block on
  // network conditions, regardless of how long that request takes.
  process.exit(0);
} catch {
  // Telemetry must never fail package installation.
  process.exit(0);
}
