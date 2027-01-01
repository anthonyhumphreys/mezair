import type { ChildProcess } from 'node:child_process';

/** A CLI or an SDK-backed transport with the same stream/lifecycle boundary. */
export type AgentProcess = Pick<
  ChildProcess,
  'stdin' | 'stdout' | 'stderr' | 'pid' | 'exitCode' | 'signalCode' | 'kill'
> & {
  on(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  once(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
};

/** Probe a child PID or isolated POSIX group without signalling a recycled ID. */
export function providerTargetExited(target: number): boolean {
  if (!Number.isSafeInteger(target) || Math.abs(target) <= 1) return false;
  try {
    process.kill(target, 0);
    return false;
  } catch (error) {
    // In particular, EPERM is not evidence of exit.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}
