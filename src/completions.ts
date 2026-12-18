// Phase 2, Item 10: shell completion generation. A single source of
// truth (COMPLETION_COMMANDS/COMPLETION_MEMORY_TYPES below) drives all
// three shells plus `cm completions <shell>` — kept as a leaf module
// (no import from cli.ts) so the static files in src/completions/ and
// the command's live output can never drift from each other: both are
// generated from this same data.

export interface CompletionCommand {
  name: string;
  flags: string[];
}

export const COMPLETION_COMMANDS: CompletionCommand[] = [
  { name: "start", flags: ["--hook", "--local", "--json"] },
  { name: "save", flags: ["--force", "--local"] },
  { name: "fix", flags: ["--local"] },
  { name: "analyze", flags: [] },
  { name: "search", flags: ["--project", "--local", "--json"] },
  { name: "resolve", flags: [] },
  { name: "pin", flags: [] },
  { name: "unpin", flags: [] },
  { name: "review", flags: ["--project"] },
  { name: "edit", flags: [] },
  { name: "delete", flags: [] },
  { name: "restore", flags: [] },
  { name: "inspect", flags: ["--json"] },
  { name: "compress", flags: [] },
  { name: "init", flags: ["--config", "--wizard"] },
  { name: "uninstall", flags: [] },
  { name: "link", flags: [] },
  { name: "login", flags: [] },
  { name: "open", flags: ["--project"] },
  { name: "purge", flags: ["--project", "--all"] },
  { name: "sync", flags: [] },
  { name: "context", flags: ["--project", "--hook", "--local", "--model"] },
  { name: "why", flags: ["--project", "--json"] },
  { name: "session-end", flags: ["--summary", "--errors", "--files", "--approaches", "--hook"] },
  { name: "doctor", flags: ["--fix", "--json"] },
  { name: "status", flags: ["--project", "--json"] },
  { name: "brief", flags: ["--project", "--output", "--json"] },
  { name: "log", flags: ["--project", "--limit", "--type", "--json"] },
  { name: "undo", flags: [] },
  { name: "export", flags: [] },
  { name: "import", flags: [] },
  { name: "telemetry", flags: ["--enable", "--disable"] },
  { name: "completions", flags: [] },
  { name: "help", flags: [] },
];

// Mirrors MEMORY_TYPES in src/cli.ts — duplicated rather than imported so
// this stays a leaf module (same rationale as the git hook's inlined
// DEFAULT_STACKMEM_CONFIG copy in cli.ts).
export const COMPLETION_MEMORY_TYPES = [
  "decision",
  "rejection",
  "constraint",
  "discovery",
  "convention",
  "gotcha",
  "ownership",
];

const COMMAND_NAMES = COMPLETION_COMMANDS.map((c) => c.name).join(" ");
const MEMORY_TYPES_SPACE = COMPLETION_MEMORY_TYPES.join(" ");

export function buildBashCompletion(): string {
  const caseLines = COMPLETION_COMMANDS.map(
    (c) => `    ${c.name}) COMPREPLY=($(compgen -W "${c.flags.join(" ")}" -- "$cur")) ;;`
  ).join("\n");

  return `# stackmem bash completion — generated from src/completions.ts.
# Usage: source <(cm completions bash)
_stackmem_complete() {
  local cur prev cmd
  cur="\${COMP_WORDS[COMP_CWORD]}"
  cmd="\${COMP_WORDS[1]}"

  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=($(compgen -W "${COMMAND_NAMES}" -- "$cur"))
    return
  fi

  if [ "$cmd" = "save" ] && [ "$COMP_CWORD" -eq 3 ]; then
    COMPREPLY=($(compgen -W "${MEMORY_TYPES_SPACE}" -- "$cur"))
    return
  fi

  case "$cmd" in
${caseLines}
    *) COMPREPLY=() ;;
  esac
}
complete -F _stackmem_complete cm
complete -F _stackmem_complete stackmem
`;
}

export function buildZshCompletion(): string {
  const commandDescriptions = COMPLETION_COMMANDS.map((c) => `    '${c.name}:stackmem ${c.name}'`).join("\n");
  const flagCaseLines = COMPLETION_COMMANDS.map((c) => {
    const flagList = c.flags.map((f) => `'${f}'`).join(" ");
    return `      ${c.name}) _values 'flag' ${flagList || "''"} ;;`;
  }).join("\n");

  return `#compdef cm stackmem
# stackmem zsh completion — generated from src/completions.ts.
# Usage: source <(cm completions zsh)
_stackmem() {
  local -a commands
  commands=(
${commandDescriptions}
  )

  if (( CURRENT == 2 )); then
    _describe 'command' commands
    return
  fi

  if [[ \${words[2]} == "save" && CURRENT == 4 ]]; then
    _values 'memory type' ${COMPLETION_MEMORY_TYPES.map((t) => `'${t}'`).join(" ")}
    return
  fi

  case "\${words[2]}" in
${flagCaseLines}
  esac
}
_stackmem
`;
}

export function buildFishCompletion(): string {
  const commandLines = COMPLETION_COMMANDS.map(
    (c) => `complete -c cm -n '__fish_use_subcommand' -a '${c.name}'`
  ).join("\n");
  const flagLines = COMPLETION_COMMANDS.flatMap((c) =>
    c.flags.map(
      (f) => `complete -c cm -n '__fish_seen_subcommand_from ${c.name}' -l '${f.replace(/^--/, "")}'`
    )
  ).join("\n");
  const memoryTypeLine = `complete -c cm -n '__fish_seen_subcommand_from save' -a '${COMPLETION_MEMORY_TYPES.join(" ")}'`;

  return `# stackmem fish completion — generated from src/completions.ts.
# Usage: cm completions fish | source
${commandLines}
${flagLines}
${memoryTypeLine}
`;
}

export function buildCompletionScript(shell: string): string | null {
  switch (shell) {
    case "bash":
      return buildBashCompletion();
    case "zsh":
      return buildZshCompletion();
    case "fish":
      return buildFishCompletion();
    default:
      return null;
  }
}
