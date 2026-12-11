import type { Readable } from 'node:stream';
import type { ProviderCloudSession, ProviderCloudTask } from '../../../shared/provider-cloud.js';
import { checkCli, isolatedDirectory, removeDirectory, startCli } from './cli.js';
import { devinCloud, disconnected, type ProviderOutcome } from './devin.js';
import { record, validSession } from './validation.js';

type Progress = (sessionId: string, text?: string) => void;

async function* messages(stream: Readable): AsyncGenerator<Record<string, unknown>> {
  let pending = '';
  stream.setEncoding('utf8');
  for await (const chunk of stream) {
    pending += chunk;
    if (pending.length > 2 * 1024 * 1024) throw new Error('Oversize cloud event.');
    const lines = pending.split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      if (!line.trim()) continue;
      const event: unknown = JSON.parse(line);
      if (record(event)) yield event;
    }
  }
  if (pending.trim()) {
    const event: unknown = JSON.parse(pending);
    if (record(event)) yield event;
  }
}

export async function readCloudResponse(
  task: ProviderCloudTask,
  events: AsyncIterable<Record<string, unknown>>,
  progress: Progress,
): Promise<ProviderOutcome> {
  let id: string | undefined;
  let started = false;
  for await (const event of events) {
    if (task.provider === 'claude') {
      if (event.ok === false)
        return {
          status: 'failed',
          detail:
            'Claude could not queue this message. Check the session ID and your cloud access.',
        };
      if (event.ok !== true || event.session_id !== task.sessionId) return disconnected;
      return {
        status: 'queued',
        detail: 'Claude accepted the message. Follow progress in Claude Code on the web.',
      };
    }
    if (event.type === 'thread.started') {
      if (
        id ||
        !validSession('codex', event.thread_id) ||
        (task.sessionId && task.sessionId.toLowerCase() !== event.thread_id.toLowerCase())
      )
        return disconnected;
      id = event.thread_id;
      progress(id);
    } else if (event.type === 'turn.failed') {
      return {
        status: 'failed',
        detail: 'Codex reported a failed turn. Check the cloud thread before continuing.',
      };
    } else if (event.type === 'turn.started' && id) {
      started = true;
    } else if (event.type === 'item.completed' && id && started && record(event.item)) {
      const { type, text, phase } = event.item;
      if (
        type === 'agent_message' &&
        typeof text === 'string' &&
        (phase == null || phase === 'final_answer')
      )
        progress(id, text + '\n');
    } else if (event.type === 'turn.completed' && started) {
      return { status: 'completed' };
    }
  }
  return disconnected;
}

export async function runCli(
  task: ProviderCloudTask,
  binding: string,
  signal: AbortSignal,
  progress: Progress,
  receiveSessions?: (sessions: ProviderCloudSession[]) => void,
): Promise<ProviderOutcome> {
  const auth = await checkCli(task.provider);
  if (!auth.ready || auth.binding !== binding) {
    return {
      status: 'failed',
      detail: 'Your CLI sign-in changed. Check the connection and review the task again.',
    };
  }
  const cwd = await isolatedDirectory();
  try {
    if (signal.aborted) return { status: 'cancelled' };
    const child = startCli(task, cwd);
    child.stderr.resume();
    child.stdin.on('error', () => child.kill());
    child.on('error', () => child.stdout.destroy());
    const timeout = setTimeout(() => child.kill('SIGKILL'), receiveSessions ? 30_000 : 60 * 60_000);
    let stopTimeout: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (task.provider === 'codex') child.kill('SIGINT');
      // Devin sends session/cancel in the protocol handler. Lack of an
      // acknowledgement is always an unknown outcome, even on process exit.
      stopTimeout = setTimeout(() => child.kill('SIGKILL'), 10_000);
    };
    signal.addEventListener('abort', stop);
    try {
      const events = messages(child.stdout);
      if (task.provider === 'devin') {
        return await devinCloud(
          {
            signal,
            progress,
            events,
            send: (message) => {
              if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + '\n');
            },
          },
          receiveSessions ? { kind: 'list', receive: receiveSessions } : { kind: 'turn', ...task },
        );
      }
      child.stdin.end(task.prompt);
      return await readCloudResponse(task, events, progress);
    } catch {
      return disconnected;
    } finally {
      signal.removeEventListener('abort', stop);
      clearTimeout(timeout);
      clearTimeout(stopTimeout);
      child.stdin.end();
      if (child.exitCode === null && !child.signalCode) {
        // A completed provider response is terminal. Give the CLI time to
        // close normally before reaping an ACP relay that remains open.
        const reap = setTimeout(() => child.kill('SIGKILL'), 1500);
        reap.unref();
        child.once('close', () => clearTimeout(reap));
      }
    }
  } finally {
    await removeDirectory(cwd);
  }
}
