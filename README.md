# stackmem

Persistent memory for AI coding agents. Zero config. Installs in 60 seconds.

## The problem

Every session with an AI coding agent starts from zero. You re-explain the same stack, the same constraints, the same "we tried that and it didn't work" — and the agent repeats mistakes it already made last week, because nothing it learned last session survived the chat closing.

## Install

```
npm install -g stackmem
```

## Setup

```
cd myproject
cm init myapp .
```

```
✓ .gitignore created
✓ Git hook installed
✓ MCP server registered
✓ CLAUDE.md written
✓ AGENTS.md written
✓ GEMINI.md written
✓ .cursorrules written
✓ .windsurfrules written
✓ .cursor/rules/stackmem.md written
✓ Seeded 2 memories from project scan
✓ Backend connection verified

stackmem is live. Open Claude Code and ask "what do you know about this project?" to verify.
```

That's it. Open Claude Code and ask "what do you know about this project?" to verify.

## Troubleshooting

**`npm install -g stackmem` fails with `EACCES` (permission denied)** — your global npm prefix isn't writable by your user. Don't fix this with `sudo`; point npm at a prefix you own instead:

```
mkdir -p ~/.npm-global
npm config set prefix ~/.npm-global
```

Add this to `~/.zshrc` (or `~/.bashrc`):

```
export PATH="$HOME/.npm-global/bin:$PATH"
```

Restart your shell (or run `source ~/.zshrc`), then reinstall: `npm install -g stackmem`.

**`cm` is "command not found," or runs an old version after reinstalling** — your shell cached an old lookup, or an older `cm` earlier on `PATH` is shadowing the new one. Run `hash -r` (works in both zsh and bash) to clear the shell's command cache, then `which -a cm` to list every `cm` on `PATH` in lookup order — the first one is what actually runs.

## How it works

Four layers, each feeding the next:

- **Capture** — a git post-commit hook saves memories automatically on every commit: removed dependencies, new config files, auth-related files, TODOs, schema changes, and the commit message itself when it's substantive. No manual annotation — see Benchmark results below for the current automation rate.
- **Semantic organization** — hybrid containment-trigram scoring deduplicates new memories against existing ones, links related memories bidirectionally, and resolves contradictions ("we switched from X to Y") automatically.
- **Temporal ranking** — an exponential decay score ranks memories by recency and access frequency, then a 2000-token budget decides what actually gets injected.
- **Delivery** — an MCP server, a full-featured CLI (see CLI commands below for the complete list), and the Memory Vault web dashboard all read from the same store and deliver it back into every new session.

## Claude Code (automatic)

`cm init` registers the MCP server AND writes three Claude Code hooks to `.claude/settings.json`:

- **SessionStart** — injects memories before every session
- **Stop** — captures learnings when the session ends
- **PreCompact** — saves context before compaction

Memories load and save automatically with zero interaction.

It also ships three slash commands (`.claude/commands/*.md`):

- **`/remember <text>`** — `cm save $PROJECT decision "<text>"`
- **`/recall <query>`** — `cm search --project $PROJECT "<query>"`
- **`/why <file>`** — `cm why --project $PROJECT "<file>"`

## Cursor and Windsurf (automatic)

`cm init` writes both `.cursorrules` (legacy) and `.cursor/rules/stackmem.md` (current format). The git hook keeps both current after every commit. No sync commits — files update on disk only.

```
# stackmem — project memory (auto-updated)
## Project: myapp

### Constraints
- required env vars: DATABASE_URL, API_KEY

### Discoveries
- tech stack: express

---
*Last updated: 10/13/2026, 5:37:45 PM*
*Run `cm start` for full details with decay scores*
```

## All editors

`cm init` detects and registers the MCP server for:

- Claude Code (`~/.claude.json`)
- Cursor (`~/.cursor/mcp.json`)
- Windsurf (`~/.codeium/windsurf/mcp_config.json`)
- VS Code Copilot
- Zed (`~/.config/zed/settings.json`)

Also writes `AGENTS.md` (for Codex CLI) and `GEMINI.md` (for Gemini CLI).

## Automatic session capture

Hook captures start as `suggested` — the agent auto-captured them, you haven't vetted them yet. Run `cm review` to triage: keep, edit, or drop. Or use the vault Inbox tab.

Conventional commits are routed automatically:

- `feat`/`fix`/`refactor` → decision
- `chore`/`docs`/`style`/`test` → skipped (noise filtered out)
- `BREAKING CHANGE` → constraint

## Local-only mode

Keep everything on-device — no Supabase:

```
cm save decision 'use postgres' --local
cm start --local
```

Or set `localOnly: true` in `.stackmem.json`.

## Privacy & telemetry

Telemetry is off by default and opt-in: nothing is sent until you explicitly run `cm telemetry --enable` (or say yes to it in `cm init --wizard`). Until then, every telemetry call is a no-op.

Once enabled, the install ping sends `event`, `os`, and `node_version`. The other three events (`init`, `session_start`, `daily_active`) also send `version` (the installed stackmem version). That's the complete payload in every case — never code, file paths, project names, memory content, or any identifier.

Every telemetry call, including the one `npm install` itself fires on install, is wrapped in try/catch, time-bounded (2s), and never awaited by the command that triggered it — a slow or unreachable telemetry endpoint can't add latency to a command or hang an install. It's also a no-op in CI (`CI` env var) and can be force-disabled on any machine with `STACKMEM_NO_TELEMETRY=1`, regardless of the opt-in flag file's state.

## CLI commands

| Command | Description |
|---|---|
| `cm start [project]` | Load all unresolved memories, decay-ranked and budget-capped, grouped by type with linked memory ids. |
| `cm save [project] <type> <content>` | Save a new memory (`decision`, `constraint`, `discovery`, or `rejection`). Links to related memories automatically; prompts on contradiction unless `--force`. |
| `cm fix [project] <problem> <solution>` | Record a problem and its solution for future reference. |
| `cm analyze [project] <path>` | Build a Tree-sitter AST index (files, functions, classes) for the codebase. Supports TypeScript/TSX, JavaScript/JSX, Python, Go, Rust, and Java, auto-detected by file extension. |
| `cm search [--project <name>] <query>` | Search memories and past fixes for a project matching a query. |
| `cm resolve [project] <memory-id>` | Mark a memory as resolved. |
| `cm delete [project] <memory-id>` | Soft-delete a memory (sets `deleted_at`) — hidden from every query but recoverable with `cm restore`. Links are left alone and reappear automatically on restore. |
| `cm restore [project] <memory-id>` | Undo `cm delete` — clears `deleted_at` on a tombstoned memory. |
| `cm inspect [project] <memory-id>` | Show a single memory's full detail: type, content, decay score, access count, linked memories, and related fixes. |
| `cm compress [project]` | Cluster related memories (needs 20+) and collapse clusters of 3+ into a summary memory. |
| `cm init <project> <path>` | Install the git hook, register the MCP server, seed memories from the project scan, and write `.gitignore`, `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, and `.cursor/rules/stackmem.md`. |
| `cm sync` | Regenerate `.cursorrules` and `.windsurfrules` from current memories and recent fixes. |
| `cm context [--project <name>] <task> [--model <name>]` | Return the top 5 memories most relevant to a specific task, capped at a token budget (2000 by default, or 15% of `modelContextWindow` if set in `.stackmem.json`). `--model` uses that model's own budget for this call only — `claude-3-5-sonnet`/`claude-3-opus` (30000), `gpt-4o` (19200), `gemini-1.5-pro` (150000); an unrecognized name falls back to 2000. |
| `cm session-end [project]` | Capture what happened in a session and extract memories, errors, and rejected approaches. |
| `cm doctor [--fix]` | Check every integration point — backend, MCP registration, `.stackmem`, git hook, memory count — and report what's broken. With `--fix`, repair what it can automatically. |
| `cm undo [project]` | Delete the most recently saved unresolved memory. |
| `cm export [filename]` | Export all unresolved memories, fixes, and links to a JSON file. |
| `cm import [project] <filename>` | Import memories and fixes from a file produced by `cm export`. |
| `cm why [--project] <file>` | Git blame for decisions — show which memories trace back to a given file. |
| `cm pin [project] <id>` | Pin a memory so it never decays. |
| `cm unpin [project] <id>` | Unpin a memory, returning it to normal decay. |
| `cm review [--project]` | Triage suggested memories captured by hooks: keep, edit, or drop. |
| `cm edit [project] <id>` | Edit a memory's content in place. |
| `cm status [--project]` | Show a project health summary. |
| `cm open [--project]` | Open the Memory Vault for this project in your browser. |
| `cm purge [project] [--all]` | Delete memories for a project, or everything with `--all`. |
| `cm link` | Pair this device with your account in the hosted vault (prints a 6-digit code to enter at the vault's `/link` page). Per-device — run once per machine. |
| `cm login` | Plain GitHub sign-in via the device flow, unrelated to the vault — stores a token and your GitHub username at `~/.stackmem-auth`. |
| `cm telemetry [--enable/--disable]` | Opt in or out of anonymous usage stats. |
| `cm init --wizard` | Interactive, guided setup. |
| `cm init --config` | Write a `.stackmem.json` config file. |
| `cm uninstall [project] [path]` | Clean removal — reverses everything `cm init` wrote. |
| `cm brief [--project] [--output <file>]` | Generate a structured project briefing for onboarding a new agent or teammate. |
| `cm log [--project] [--limit N] [--type <type>]` | Reverse-chronological timeline mixing memories and fixes. |
| `cm completions [bash\|zsh\|fish]` | Print a shell completion script to stdout. |
| `cm help` | Show the full help message. |

## MCP server

The CLI is one of two ways in — `src/index.ts` runs a standalone MCP server over stdio for any client that talks MCP directly instead of shelling out to `cm`.

**Tools**

| Tool | Description |
|---|---|
| `session_start` | Load a project's unresolved memories (decay-ranked, 2000-token budget, with linked memory ids) and its 5 most recent open fixes. |
| `save_memory` | Persist a decision, rejection, constraint, discovery, convention, gotcha, or ownership memory. Dedupes/supersedes automatically — no prompt, since there's no stdin to ask on this path. |
| `search_past_solutions` | Search a project's recorded fixes. |
| `record_fix` | Record a problem and its solution. |
| `analyze_codebase` | Build the Tree-sitter AST index for a project path (TypeScript/TSX, JavaScript/JSX, Python, Go, Rust, Java). |
| `get_file_summary` | Look up the functions/classes recorded for a file in the AST index. |
| `find_dependencies` | Look up what a file imports, from the AST index. |
| `get_symbol_memories` | Return every memory linked to a given function/class name. |
| `session_end` | Capture a session's errors, failed approaches, a summary decision, and auth-file touches; re-indexes the AST if code files were touched. |

**Resources**

| Resource | Description |
|---|---|
| `stackmem://project/{name}/memories` | Every unresolved memory for a project, as JSON. |
| `stackmem://project/{name}/brief` | The same onboarding brief `cm brief` prints, as markdown. |

**Prompts**

| Prompt | Description |
|---|---|
| `remember_this` | Save a decision to stackmem. |
| `recall_context` | Load stackmem context for a project. |

## Staying up to date

Every command checks a once-a-day cached npm lookup and prints a banner if a newer `stackmem` is out:

```
-----------------------------------
  Update available: 1.0.29 → 1.0.30
  Run: npm install -g stackmem
-----------------------------------
```

The check itself runs in a detached background process — it only ever shows yesterday's cached result, so a slow or offline npm registry never adds latency to a command.

## Shell completions

`cm completions` prints a tab-completion script for your shell — every subcommand, each subcommand's flags, and memory type values for `cm save`:

```
# bash
source <(cm completions bash)

# zsh
source <(cm completions zsh)

# fish
cm completions fish | source
```

Add the matching line to your shell's startup file (`~/.bashrc`, `~/.zshrc`, or `~/.config/fish/config.fish`) to load it in every new shell.

## The Memory Vault

`stackmem-vault.vercel.app`

Sign in with GitHub. Seven tabs per project:

- **Memories** — with inline editing, bulk actions, filters by type/date, and per-project search
- **Inbox** — suggested memories to review before they become permanent
- **Files** — file tree showing which memories came from which files
- **Fixes** — problem/solution pairs
- **Stats** — total/weekly/duplicate-prevented/token-savings tiles, a top-accessed memories list, and a per-type bar chart
- **Graph** — D3.js force-directed knowledge network (desktop-only)
- **Timeline** — full chronological history with GitHub commit links

Global features: settings page with linked devices and danger zone, keyboard shortcuts (`?`), mobile layout, global search.

## How memory works

Memories are decisions, constraints, discoveries, and rejections, scoped to a project. Fixes are stored separately as a problem string and the solution that closed it, so the same error doesn't cost another 20 minutes next month.

Every save checks new content against existing memories with a **hybrid score**: 0.7 × entity containment (shared terms over the size of the smaller set) + 0.3 × character-trigram Jaccard overlap. The trigram component catches lexical near-misses that containment alone can't — e.g. `"removed dependency: node:path"` vs `"removed dependency: node:url"`, which share identical entity sets but diverge in the actual package name. Above 0.85 with no negation word, it's a duplicate and gets skipped. With a negation word like "switched" or "no longer" and a score above 0.4, it's a contradiction.

`cm save` stops and asks whether to keep the old memory or replace it, unless `--force` is passed. The MCP `save_memory` tool always replaces automatically, since nothing is watching stdin on that path.

The hybrid-score check above is a client-side SELECT-then-INSERT, which is inherently racy — concurrent saves of identical content can all decide "create" before any of them commits. A DB-level unique index on `(project, commit_sha)` is the backstop: content without a real commit SHA (manual/MCP saves) gets a SHA-256 hash of its own text in that column instead, so a losing race comes back as a clean "duplicate, skipped" instead of a duplicate row or a crash.

New memories are also compared against everything else and linked above a lower threshold of 0.15, using the same hybrid score. `cm start` and `cm context` show those links without any manual tagging.

Relevance decays over time: `score = (1 + ln(1 + accessCount)) * exp(-0.05 * daysSinceCreated)`. Frequently accessed memories decay slower, but nothing survives forever. The 0.05 constant works out to roughly a 14-day half life.

`cm start` and `cm context` cap output at a token budget — 2000 by default, or 15% of `modelContextWindow` if set in `.stackmem.json` (`cm context --model <name>` overrides it for that one call with a known model's own budget instead). They fill from the highest-ranked memory down until the next one would push past that limit.

Past 20 unresolved memories, `cm compress` clusters related memories by hybrid score above 0.2 using union-find. Clusters of 3 or more collapse into a single summary memory.

## Reality checks (stale detection)

The post-commit hook doesn't just capture new memories — it checks whether old ones are still true. When a commit removes a `package.json` dependency or deletes a file, the hook flags every unresolved memory that mentions that dependency or lists that file in its `file_paths` with a `stale_reason`. Re-flagging with the same reason is a no-op, so this stays idempotent across `git commit --amend` and rebases.

`cm start` pulls flagged memories into their own "⚠ Possibly Stale" section and shows it first, ahead of pinned memories and everything else — the agent sees "verify this before relying on it" up front instead of it being buried in a type group.

## Symbol-linked memories

`cm analyze` doesn't just index files, functions, and classes — it links every unresolved memory to any function or class name from the AST index that its content mentions (additive, so a later run never drops a link a memory already had). The MCP tool `get_symbol_memories` and `cm why` can then look up every memory tied to a given symbol.

Renaming a symbol doesn't orphan its memories: `cm analyze` diffs this run's AST extraction against the previous one, and any memory linked to the old name gets carried forward to the new one.

## Benchmark results

Measured against stackmem's own real production data — not synthetic fixtures. These numbers move with every commit to this repo (more memories, more links, more auto-captures), so treat them as a snapshot, not a fixed guarantee.

Measured on stackmem's own project as of 2026-12-17. Reproduce with `npx tsx src/benchmark.ts`.

| Metric | Result |
|---|---|
| Token reduction vs. full codebase dump | 99.1% (124,522 → 1,100 tokens) |
| Duplicate detection F1 | 94.7% (P=1.00, R=0.90) |
| Contradiction detection F1 | 100.0% (P=1.00, R=1.00) |
| Semantic linking SNR | 6.5x (linked: 0.46, random: 0.07) |
| Automation rate | 90.0% (72/80 memories auto-captured) |

## Research

Ideas taken from a few papers, not implementations of them.

- Codebase-Memory: Tree-Sitter-Based Knowledge Graphs for LLM Code Exploration via MCP (arXiv:2603.27277)
- Feedback-Normalized Developer Memory for Reinforcement-Learning Coding Agents (arXiv:2605.01567)
- A-MEM: Agentic Memory for LLM Agents (arXiv:2502.12110, NeurIPS 2025)
- SWE-MeM: Learning Adaptive Memory Management for Long-Horizon Coding Agents (arXiv:2606.28434)
- AtomMem: Learnable Dynamic Agentic Memory with Atomic Memory Operation (arXiv:2601.08323)

## Paper

[stackmem: MCP, Tree-Sitter AST Graphs, Hybrid Containment-Trigram Scoring, and Temporal Decay for Persistent AI Coding Agent Memory](https://github.com/arushlagudu/coding-memory/blob/main/docs/paper.pdf)
