import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { agySpawnEnv } from './agent-spawn-env.js';

const execFileAsync = promisify(execFile);

/** Check the local binary without opening ACP, loading a model, or checking login. */
export async function detectAgyCli(): Promise<{ installed: boolean; version?: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('agy', ['--version'], {
      env: agySpawnEnv(),
      timeout: 5_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    const version = /\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/.exec(stdout + '\n' + stderr)?.[0];
    return version ? { installed: true, version } : { installed: true };
  } catch {
    return { installed: false };
  }
}
