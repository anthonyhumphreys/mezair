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
  /^(?:\w+=.*|if|while|until|then|else|do|!|\{|time|env|exec|command|nohup|timeout|\d+[smhd]?)$/s;

/** Whether a command actually runs `gh pr checks --watch`, rather than mentioning it. */
export function watchesPullRequestChecks(command: string): boolean {
  return shellCommands(displayCommand(command)).some((words) => {
    const start = words.findIndex((word) => !COMMAND_PREFIX.test(word));
    const [program, group, action, ...args] = start < 0 ? [] : words.slice(start);
    return (
      /(?:^|\/)gh$/.test(program ?? '') &&
      group === 'pr' &&
      action === 'checks' &&
      args.some((arg) => arg === '--watch' || arg === '--watch=true')
    );
  });
}
