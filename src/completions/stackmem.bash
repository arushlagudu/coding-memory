# stackmem bash completion — generated from src/completions.ts.
# Usage: source <(cm completions bash)
_stackmem_complete() {
  local cur prev cmd
  cur="${COMP_WORDS[COMP_CWORD]}"
  cmd="${COMP_WORDS[1]}"

  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=($(compgen -W "start save fix analyze search resolve pin unpin review edit delete restore inspect compress init uninstall link login open purge sync context why session-end doctor status brief log undo export import telemetry completions help" -- "$cur"))
    return
  fi

  if [ "$cmd" = "save" ] && [ "$COMP_CWORD" -eq 3 ]; then
    COMPREPLY=($(compgen -W "decision rejection constraint discovery convention gotcha ownership" -- "$cur"))
    return
  fi

  case "$cmd" in
    start) COMPREPLY=($(compgen -W "--hook --local --json" -- "$cur")) ;;
    save) COMPREPLY=($(compgen -W "--force --local" -- "$cur")) ;;
    fix) COMPREPLY=($(compgen -W "--local" -- "$cur")) ;;
    analyze) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    search) COMPREPLY=($(compgen -W "--project --local --json" -- "$cur")) ;;
    resolve) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    pin) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    unpin) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    review) COMPREPLY=($(compgen -W "--project" -- "$cur")) ;;
    edit) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    delete) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    restore) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    inspect) COMPREPLY=($(compgen -W "--json" -- "$cur")) ;;
    compress) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    init) COMPREPLY=($(compgen -W "--config --wizard" -- "$cur")) ;;
    uninstall) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    link) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    login) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    open) COMPREPLY=($(compgen -W "--project" -- "$cur")) ;;
    purge) COMPREPLY=($(compgen -W "--project --all" -- "$cur")) ;;
    sync) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    context) COMPREPLY=($(compgen -W "--project --hook --local --model" -- "$cur")) ;;
    why) COMPREPLY=($(compgen -W "--project --json" -- "$cur")) ;;
    session-end) COMPREPLY=($(compgen -W "--summary --errors --files --approaches --hook" -- "$cur")) ;;
    doctor) COMPREPLY=($(compgen -W "--fix --json" -- "$cur")) ;;
    status) COMPREPLY=($(compgen -W "--project --json" -- "$cur")) ;;
    brief) COMPREPLY=($(compgen -W "--project --output --json" -- "$cur")) ;;
    log) COMPREPLY=($(compgen -W "--project --limit --type --json" -- "$cur")) ;;
    undo) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    export) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    import) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    telemetry) COMPREPLY=($(compgen -W "--enable --disable" -- "$cur")) ;;
    completions) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    help) COMPREPLY=($(compgen -W "" -- "$cur")) ;;
    *) COMPREPLY=() ;;
  esac
}
complete -F _stackmem_complete cm
complete -F _stackmem_complete stackmem
