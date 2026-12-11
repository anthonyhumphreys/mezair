import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import type { ProviderCloud, ProviderCloudTask } from '../../../shared/provider-cloud.js';
import { cliLoginEnv } from '../agent-spawn-env.js';
import { parseDevinAuthStatus } from '../devin-bridge.service.js';

const exec = promisify(execFile);

export function cloudCliEnv(provider: ProviderCloud): Record<string, string> {
  const env = cliLoginEnv();
  const config =
    provider === 'codex' ? 'CODEX_HOME' : provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : null;
  if (config && process.env[config] && isAbsolute(process.env[config]))
    env[config] = process.env[config];
  if (process.platform === 'win32' && process.env.USERPROFILE)
    env.USERPROFILE = process.env.USERPROFILE;
  const paths = (env.PATH ?? '').split(delimiter).filter(isAbsolute);
  if (process.platform !== 'win32')
    paths.push(join(homedir(), '.local', 'bin'), '/usr/bin', '/bin');
  env.PATH = [...new Set(paths)].join(delimiter);
  return env;
}

// Codex can infer a project from Git in the launch directory. Never run from the
// app or workspace, even for probes. Fail closed if TMPDIR is inside a checkout.
export async function isolatedDirectory(): Promise<string> {
  const root = await realpath(tmpdir()).catch(() => '');
  if (!isAbsolute(root)) throw new Error('Choose a temporary directory outside a repository.');
  for (let dir = root; ; dir = dirname(dir)) {
    const clear = await access(join(dir, '.git')).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
    );
    if (!clear) throw new Error('Choose a temporary directory outside a repository.');
    if (dirname(dir) === dir) break;
  }
  return mkdtemp(join(root, 'mezair-provider-'));
}

export async function removeDirectory(cwd: string): Promise<void> {
  await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
}

const probes = {
  codex: { help: ['exec', '--help'], auth: ['login', 'status'], login: 'codex login' },
  devin: { help: ['acp', '--help'], auth: ['auth', 'status'], login: 'devin auth login' },
  claude: { help: ['--help'], auth: ['auth', 'status', '--json'], login: 'claude auth login' },
};

export interface CliCheck {
  ready: boolean;
  detail: string;
  // Main only. The CLI may disclose only the *kind* of login (Codex).
  binding?: string;
}

export async function checkCli(provider: ProviderCloud): Promise<CliCheck> {
  const probe = probes[provider];
  const cwd = await isolatedDirectory();
  const options = {
    cwd,
    env: cloudCliEnv(provider),
    timeout: 10_000,
    windowsHide: true,
    maxBuffer: 128 * 1024,
  };
  try {
    const help = await exec(provider, probe.help, options).then(
      ({ stdout }) => stdout,
      () => '',
    );
    if (
      !help.includes('--cloud') ||
      (provider === 'codex' &&
        !['--env ', '--json', '--skip-git-repo-check'].every((flag) => help.includes(flag)))
    ) {
      return {
        ready: false,
        detail:
          'Install or update the ' + provider + ' CLI with --cloud support, then check again.',
      };
    }
    const { stdout, stderr } = await exec(provider, probe.auth, options);
    const output = (stdout + '\n' + stderr).trim();
    const signedIn =
      provider === 'codex'
        ? /^logged in (?:using|with) chatgpt/im.test(output)
        : provider === 'devin'
          ? parseDevinAuthStatus(stdout)
          : JSON.parse(stdout)?.loggedIn === true;
    if (signedIn)
      return {
        ready: true,
        detail: 'Signed in through the ' + provider + ' CLI. Cloud access depends on your plan.',
        binding: createHash('sha256').update(provider).update('\0').update(output).digest('hex'),
      };
  } catch {
    // CLI output may include credentials. Return only a recovery action.
  } finally {
    await removeDirectory(cwd);
  }
  return {
    ready: false,
    detail: 'Sign in with ' + probe.login + ' in a terminal, then check again.',
  };
}

export function cloudArguments(task: ProviderCloudTask): string[] {
  if (task.provider === 'devin') return ['acp', '--cloud'];
  if (task.provider === 'claude') {
    if (!task.sessionId) throw new Error('Enter an existing Claude Code cloud session ID.');
    return ['-p', '--cloud', task.sessionId, '--output-format', 'json'];
  }
  return [
    'exec',
    '--cloud',
    '--json',
    '--skip-git-repo-check',
    ...(task.sessionId
      ? ['resume', task.sessionId]
      : task.environmentId
        ? ['--env', task.environmentId]
        : []),
    '-',
  ];
}

export function startCli(task: ProviderCloudTask, cwd: string) {
  return spawn(task.provider, cloudArguments(task), {
    cwd,
    env: cloudCliEnv(task.provider),
    windowsHide: true,
    stdio: 'pipe',
    shell: false,
  });
}
