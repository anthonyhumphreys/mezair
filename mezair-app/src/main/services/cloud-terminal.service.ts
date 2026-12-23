import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { IPty } from 'node-pty';
import { privateChannel, type PrivateChannel } from './cloud-live.service.js';
import type { RemoteSessionResult } from './mesh-session.service.js';

const requireNode = createRequire(import.meta.url);
const BINARY = '/opt/mezair/node_modules/.bin/claude';
const CA = '/etc/cloudflare/certs/cloudflare-containers-ca.crt';
type Transport = Parameters<typeof privateChannel>[0];
type Terminal = Pick<IPty, 'pid' | 'write' | 'resize' | 'kill' | 'onData' | 'onExit'>;
type Spawn = (cwd: string, env: Record<string, string>) => Terminal;

const spawn: Spawn = (cwd, env) => {
  const pty = requireNode('node-pty') as typeof import('node-pty');
  return pty.spawn(BINARY, [], { cwd, env, name: 'xterm-256color', cols: 96, rows: 24 });
};

/** Interactive only. Do not attach the normal terminal service, a logger,
 * any provider credential, shell startup command, prompt or CLI flags.
 * Never parse the terminal stream or retain it for replay. */
export async function runCloudTerminal(
  input: {
    cwd: string;
    dataDir: string;
    context: Transport['context'];
    attempt: Transport['attempt'];
    cancelled: () => boolean;
    timeoutMs: number;
  },
  open = privateChannel,
  launch = spawn,
): Promise<RemoteSessionResult> {
  const parent = join(realpathSync(input.dataDir), 'mesh-claude-terminal');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync(parent) !== parent) throw new Error('Private terminal storage unavailable.');
  const home = mkdtempSync(join(parent, 'session-'));
  const env: Record<string, string> = {
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    TMPDIR: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    PATH: '/usr/local/bin:/usr/bin:/bin',
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    ...(process.env.SSL_CERT_FILE === CA
      ? { SSL_CERT_FILE: CA, NODE_EXTRA_CA_CERTS: CA, GIT_SSL_CAINFO: CA }
      : {}),
  };
  let channel: PrivateChannel | undefined, proc: Terminal | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let force: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<RemoteSessionResult>((resolve, reject) => {
      const deadline = Date.now() + input.timeoutMs;
      let idle = Date.now() + 5 * 60_000;
      let detachedUntil = idle;
      let connected = false,
        finished = false;
      let stopping: RemoteSessionResult['turnStatus'] | undefined;
      let cols = 96,
        rows = 24;
      const finish = (turnStatus: RemoteSessionResult['turnStatus']) => {
        if (finished) return;
        finished = true;
        channel?.send({ kind: 'complete' });
        resolve({
          providerThreadId: null,
          turnId: null,
          resumeHandle: null,
          cliVersion: null,
          turnStatus,
          cancelled: turnStatus === 'cancelled',
          assistantOutput: turnStatus === 'completed' ? 'Private terminal closed.' : '',
        });
      };
      const signal = (name: 'SIGTERM' | 'SIGKILL') => {
        if (!proc) return;
        try {
          if (launch === spawn && proc.pid > 1) process.kill(-proc.pid, name);
          else proc.kill(name);
        } catch {
          try {
            proc.kill(name);
          } catch {
            /* already exited */
          }
        }
      };
      const stop = (status: RemoteSessionResult['turnStatus']) => {
        if (stopping || finished) return;
        stopping = status;
        if (!proc) {
          finish(status);
          return;
        }
        force = setTimeout(() => {
          signal('SIGKILL');
          force = setTimeout(
            () => reject(new Error('Private terminal did not stop. End the worker.')),
            2000,
          );
        }, 2000);
        signal('SIGTERM');
      };
      const attach = () => {
        if (finished || stopping || input.cancelled() || Date.now() >= deadline) {
          stop('cancelled');
          return;
        }
        try {
          if (proc) {
            // Trigger a native redraw on reattach. No screen buffer is kept.
            proc.resize(cols, rows === 24 ? 23 : 24);
            proc.resize(cols, rows);
            return;
          }
          proc = launch(input.cwd, env);
          proc.onExit(({ exitCode }) =>
            finish(stopping ?? (exitCode === 0 ? 'completed' : 'failed')),
          );
          proc.onData((data) => {
            if (!connected || finished || stopping) return;
            for (let offset = 0; offset < data.length;) {
              let end = Math.min(data.length, offset + 4096);
              if (end < data.length && /[\ud800-\udbff]/.test(data[end - 1])) end--;
              if (!channel?.send({ kind: 'output', data: data.slice(offset, end) })) {
                stop('failed');
                return;
              }
              offset = end;
            }
          });
        } catch {
          stop('failed');
        }
      };
      timer = setInterval(() => {
        if (input.cancelled()) stop('cancelled');
        else if (
          Date.now() >= deadline ||
          Date.now() >= idle ||
          (!connected && Date.now() >= detachedUntil)
        )
          stop('interrupted');
      }, 250);
      channel = open({
        attempt: input.attempt,
        context: input.context,
        side: 'worker',
        ready: (online) => {
          connected = online;
          if (online) attach();
          else detachedUntil = Date.now() + 60_000;
        },
        received: (msg) => {
          if (!connected || !proc || stopping || finished || input.cancelled()) return;
          try {
            if (msg.kind === 'resize') {
              cols = msg.cols;
              rows = msg.rows;
              proc.resize(cols, rows);
            } else if (msg.kind === 'input') {
              idle = Date.now() + 5 * 60_000;
              proc.write(msg.data);
            }
          } catch {
            stop('failed');
          }
        },
      });
    });
  } finally {
    clearTimeout(force);
    clearInterval(timer);
    channel?.close();
    rmSync(home, { recursive: true, force: true });
  }
}
