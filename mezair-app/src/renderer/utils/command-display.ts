// Agents run commands through a login shell (`/bin/zsh -lc '…'`). Show the
// command the agent meant; copying still uses the full original string.

const SHELL_WRAPPER = /^(?:\/(?:usr\/)?bin\/(?:env\s+)?)?(?:ba|z|da|k)?sh\s+-l?c\s+([\s\S]+)$/;

function unquoteShellArgument(value: string): string | null {
  const text = value.trim();
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    // POSIX single quotes: the only escape is closing, escaping and reopening (`'\''`).
    const inner = text.slice(1, -1);
    if (/'(?!\\'')/.test(inner.replace(/'\\''/g, ''))) return null;
    return inner.replace(/'\\''/g, "'");
  }
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
  }
  return null;
}

/** `/bin/zsh -lc 'git status'` → `git status`; anything else is returned unchanged. */
export function displayCommand(command: string): string {
  const match = SHELL_WRAPPER.exec(command.trim());
  if (!match) return command;
  return unquoteShellArgument(match[1]) ?? command;
}

/** Splits a script into simple commands, dropping comments and keeping quoted text in one word. */
function shellCommands(script: string): string[][] {
  const commands: string[][] = [[]];
  // Line continuations, comments, separators, then words made of quoted and bare parts.
  const tokens =
    /\\\r?\n|(?<=^|[\s;&|()])#[^\n]*|[\n;&|()]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[^\n]|[^\s;&|()'"\\])+/g;
  for (const [token] of script.matchAll(tokens)) {
    if (/^(?:\\\r?\n|#)/.test(token)) continue;
    if (/^[\n;&|()]$/.test(token)) commands.push([]);
    else commands[commands.length - 1].push(token.replace(/^(['"])([\s\S]*)\1$/, '$2'));
  }
  return commands;
}

const COMMAND_PREFIX =
  /^(?:\w+=.*|if|while|until|then|else|do|!|\{|time|env|exec|command|nohup|timeout|\d+[smhd]?|-.*)$/s;
/** `env` and `timeout` options whose value is the next word. */
const PREFIX_OPTION_WITH_VALUE = /^(?:-[uCks]|--(?:unset|chdir|kill-after|signal))$/;

/** Whether a command watches GitHub checks or workflow runs, rather than mentioning it. */
export function watchesPullRequestChecks(command: string): boolean {
  return shellCommands(displayCommand(command)).some((words) => {
    let start = 0;
    while (start < words.length && COMMAND_PREFIX.test(words[start]))
      start += PREFIX_OPTION_WITH_VALUE.test(words[start]) ? 2 : 1;
    const [program = '', ...args] = words.slice(start);
    if (/(?:^|\/)(?:ba|z|da)?sh$/.test(program)) {
      const flag = args.findIndex((arg) => /^-\w*c$/.test(arg));
      return flag >= 0 && watchesPullRequestChecks(args[flag + 1] ?? '');
    }
    return (
      /(?:^|\/)gh$/.test(program) &&
      ((args[0] === 'run' && args[1] === 'watch') ||
        (args[0] === 'pr' &&
          args[1] === 'checks' &&
          args.some((arg) => arg === '--watch' || arg === '--watch=true')))
    );
  });
}

/** Keep the raw exit visible. Only classify standalone probes with explicit evidence. */
export function commandObservation(event: {
  command?: string;
  output?: string;
  exitCode?: number;
}): string | undefined {
  if (event.exitCode !== 1 || !event.command || event.output === undefined) return;
  const command = displayCommand(event.command).trim();
  if (/[;&|`$<>\n\r()]/.test(command)) return;
  if (/^(?:rg|grep|git\s+grep)\s/.test(command) && event.output === '') return 'No matches';
  if (/^gh\s+release\s+view\s/.test(command) && event.output.trim() === 'release not found')
    return 'Release not found';
}
