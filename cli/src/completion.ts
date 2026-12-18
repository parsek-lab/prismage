/* eslint-disable no-useless-escape -- the generated shell scripts contain literal "${...}" arrays. */
import { CliError } from './config';

// Top-level completions: every command and global flag, unchanged.
const words =
  'login logout whoami health config projects teams properties assets settings notes tasks notifications summary push search audit users profile admin completion guide update --json --profile --url --verbose --help --version --yes --assets --transfer';
/**
 * Lifecycle context shared by the generated scripts: the new asset commands and the explicit
 * choices/flags of the task and project lifecycle commands. Pure data, no request or credential.
 */
const lifecycle = {
  assets: 'rename detach unlink',
  taskChoices: 'delete leave',
  projectChoices: 'delete reassign',
  taskMoveFlags: '--project --yes',
  projectDeleteFlags: '--assets --yes',
  reassignFlags: '--project --transfer --yes',
  banner:
    '# prismage lifecycle: assets rename detach unlink; tasks delete --assets delete leave; projects delete --assets delete reassign; flags --project --transfer --yes',
} as const;

function bash() {
  return `${lifecycle.banner}
_prismage_complete() {
  local cur prev command sub reassign i
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  command="\${COMP_WORDS[1]}"
  sub="\${COMP_WORDS[2]}"
  reassign=0
  if [ "$command" = projects ] && [ "$sub" = delete ]; then
    i=3
    while [ "$i" -lt "$((COMP_CWORD - 1))" ]; do
      if [ "\${COMP_WORDS[i]}" = --assets ] && [ "\${COMP_WORDS[$((i + 1))]}" = reassign ]; then
        reassign=1
        break
      fi
      i=$((i + 1))
    done
  fi
  case "$prev" in
    --assets)
      case "$command" in
        tasks) COMPREPLY=(\$(compgen -W "${lifecycle.taskChoices}" -- "$cur")); return ;;
        projects) COMPREPLY=(\$(compgen -W "${lifecycle.projectChoices}" -- "$cur")); return ;;
      esac ;;
    reassign)
      COMPREPLY=(\$(compgen -W "${lifecycle.reassignFlags}" -- "$cur")); return ;;
    --project|--transfer) COMPREPLY=(); return ;;
  esac
  case "$command" in
    assets) COMPREPLY=(\$(compgen -W "${lifecycle.assets}" -- "$cur")); return ;;
    tasks)
      case "$sub" in
        delete) COMPREPLY=(\$(compgen -W "--assets --yes" -- "$cur")); return ;;
        move) COMPREPLY=(\$(compgen -W "${lifecycle.taskMoveFlags}" -- "$cur")); return ;;
      esac ;;
    projects)
      if [ "$sub" = delete ]; then
        if [ "$reassign" = 1 ]; then
          COMPREPLY=(\$(compgen -W "${lifecycle.reassignFlags}" -- "$cur"))
        else
          COMPREPLY=(\$(compgen -W "${lifecycle.projectDeleteFlags}" -- "$cur"))
        fi
        return
      fi ;;
  esac
  COMPREPLY=(\$(compgen -W "${words}" -- "$cur"))
}
complete -F _prismage_complete prismage`;
}

function zsh() {
  return `#compdef prismage
${lifecycle.banner}
_prismage() {
  local -a candidates
  local prev=\${words[CURRENT-1]}
  local command=\${words[2]}
  local sub=\${words[3]}
  case \${prev} in
    --assets)
      case \${command} in
        tasks) candidates=(${lifecycle.taskChoices}) ;;
        projects) candidates=(${lifecycle.projectChoices}) ;;
      esac ;;
    reassign) candidates=(${lifecycle.reassignFlags}) ;;
  esac
  if (( \${#candidates} )); then
    compadd -- \${candidates}
    return
  fi
  case \${command} in
    assets) compadd -- ${lifecycle.assets} ;;
    tasks)
      case \${sub} in
        delete) compadd -- --assets ;;
        move) compadd -- ${lifecycle.taskMoveFlags} ;;
      esac ;;
    projects)
      if [[ \${sub} == delete ]]; then
        compadd -- ${lifecycle.projectDeleteFlags}
      fi ;;
    *)
      compadd -- ${words} ;;
  esac
}
compdef _prismage prismage`;
}

function fish() {
  const seen = (command: string, sub: string) =>
    `-n '__fish_seen_subcommand_from ${command}; and __fish_seen_subcommand_from ${sub}'`;
  return [
    lifecycle.banner,
    `complete -c prismage -f -a '${words
      .split(' ')
      .filter((word) => !word.startsWith('--'))
      .join(' ')}'`,
    `complete -c prismage ${seen('assets', 'assets')} -f -a '${lifecycle.assets}'`,
    `complete -c prismage ${seen('tasks', 'delete')} -l assets -x -a '${lifecycle.taskChoices}'`,
    `complete -c prismage ${seen('tasks', 'move')} -l project -x`,
    `complete -c prismage ${seen('tasks', 'move')} -l yes`,
    `complete -c prismage ${seen('projects', 'delete')} -l assets -x -a '${lifecycle.projectChoices}'`,
    `complete -c prismage ${seen('projects', 'delete')} -l project -x`,
    `complete -c prismage ${seen('projects', 'delete')} -l transfer -x`,
    `complete -c prismage ${seen('projects', 'delete')} -l yes`,
  ].join('\n');
}

function powershell() {
  return `${lifecycle.banner}
Register-ArgumentCompleter -Native -CommandName prismage -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $tokens = $commandAst.ToString().Split(' ')
  $prev = if ($tokens.Count -gt 1) { $tokens[-2] } else { '' }
  $command = if ($tokens.Count -gt 1) { $tokens[1] } else { '' }
  $sub = if ($tokens.Count -gt 2) { $tokens[2] } else { '' }
  $candidates = switch ($prev) {
    '--assets' {
      if ($command -eq 'tasks') { 'delete', 'leave' }
      elseif ($command -eq 'projects') { 'delete', 'reassign' }
    }
    'reassign' { '--project', '--transfer', '--yes' }
    default {
      if ($command -eq 'assets') { 'rename', 'detach', 'unlink' }
      elseif ($command -eq 'tasks' -and $sub -eq 'delete') { '--assets' }
      elseif ($command -eq 'tasks' -and $sub -eq 'move') { '--project', '--yes' }
      elseif ($command -eq 'projects' -and $sub -eq 'delete') { '--assets', '--yes' }
      else { '${words}'.Split(' ') }
    }
  }
  $candidates | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }
}`;
}

export function completion(shell: string | undefined): string {
  switch (shell) {
    case 'bash':
      return bash();
    case 'zsh':
      return zsh();
    case 'fish':
      return fish();
    case 'powershell':
      return powershell();
    default:
      throw new CliError('Expected completion bash|zsh|fish|powershell.');
  }
}
