#!/usr/bin/env node
// Runs after tsc as part of `npm run build`. tsc copies the #!/usr/bin/env
// node shebang through unchanged but never sets the executable bit, and
// git doesn't track file modes under dist/ (it's gitignored) — so a fresh
// clone + build would otherwise produce a dist/cli.js that npm's bin
// symlink points at but the OS refuses to exec directly.
try {
  const fs = require("node:fs");
  const path = require("node:path");

  const distDir = path.join(__dirname, "..", "dist");
  for (const file of ["cli.js", "index.js"]) {
    const filePath = path.join(distDir, file);
    if (fs.existsSync(filePath)) {
      fs.chmodSync(filePath, 0o755);
    }
  }
} catch (error) {
  console.error(`chmod-bin: ${error.message}`);
  process.exit(1);
}
