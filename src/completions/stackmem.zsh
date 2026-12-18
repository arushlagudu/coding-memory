#compdef cm stackmem
# stackmem zsh completion — generated from src/completions.ts.
# Usage: source <(cm completions zsh)
_stackmem() {
  local -a commands
  commands=(
    'start:stackmem start'
    'save:stackmem save'
    'fix:stackmem fix'
    'analyze:stackmem analyze'
    'search:stackmem search'
    'resolve:stackmem resolve'
    'pin:stackmem pin'
    'unpin:stackmem unpin'
    'review:stackmem review'
    'edit:stackmem edit'
    'delete:stackmem delete'
    'restore:stackmem restore'
    'inspect:stackmem inspect'
    'compress:stackmem compress'
    'init:stackmem init'
    'uninstall:stackmem uninstall'
    'link:stackmem link'
    'login:stackmem login'
    'open:stackmem open'
    'purge:stackmem purge'
    'sync:stackmem sync'
    'context:stackmem context'
    'why:stackmem why'
    'session-end:stackmem session-end'
    'doctor:stackmem doctor'
    'status:stackmem status'
    'brief:stackmem brief'
    'log:stackmem log'
    'undo:stackmem undo'
    'export:stackmem export'
    'import:stackmem import'
    'telemetry:stackmem telemetry'
    'completions:stackmem completions'
    'help:stackmem help'
  )

  if (( CURRENT == 2 )); then
    _describe 'command' commands
    return
  fi

  if [[ ${words[2]} == "save" && CURRENT == 4 ]]; then
    _values 'memory type' 'decision' 'rejection' 'constraint' 'discovery' 'convention' 'gotcha' 'ownership'
    return
  fi

  case "${words[2]}" in
      start) _values 'flag' '--hook' '--local' '--json' ;;
      save) _values 'flag' '--force' '--local' ;;
      fix) _values 'flag' '--local' ;;
      analyze) _values 'flag' '' ;;
      search) _values 'flag' '--project' '--local' '--json' ;;
      resolve) _values 'flag' '' ;;
      pin) _values 'flag' '' ;;
      unpin) _values 'flag' '' ;;
      review) _values 'flag' '--project' ;;
      edit) _values 'flag' '' ;;
      delete) _values 'flag' '' ;;
      restore) _values 'flag' '' ;;
      inspect) _values 'flag' '--json' ;;
      compress) _values 'flag' '' ;;
      init) _values 'flag' '--config' '--wizard' ;;
      uninstall) _values 'flag' '' ;;
      link) _values 'flag' '' ;;
      login) _values 'flag' '' ;;
      open) _values 'flag' '--project' ;;
      purge) _values 'flag' '--project' '--all' ;;
      sync) _values 'flag' '' ;;
      context) _values 'flag' '--project' '--hook' '--local' '--model' ;;
      why) _values 'flag' '--project' '--json' ;;
      session-end) _values 'flag' '--summary' '--errors' '--files' '--approaches' '--hook' ;;
      doctor) _values 'flag' '--fix' '--json' ;;
      status) _values 'flag' '--project' '--json' ;;
      brief) _values 'flag' '--project' '--output' '--json' ;;
      log) _values 'flag' '--project' '--limit' '--type' '--json' ;;
      undo) _values 'flag' '' ;;
      export) _values 'flag' '' ;;
      import) _values 'flag' '' ;;
      telemetry) _values 'flag' '--enable' '--disable' ;;
      completions) _values 'flag' '' ;;
      help) _values 'flag' '' ;;
  esac
}
_stackmem
