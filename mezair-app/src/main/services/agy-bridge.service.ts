import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgyCliStatus } from '../../shared/types.js';
import { isolatedDirectory, removeDirectory } from './agent-probe-directory.js';
import { agySpawnEnv } from './agent-spawn-env.js';

const execFileAsync = promisify(execFile);
const STATUS_CACHE_MS = 60_000;
let cached: { at: number; status: AgyCliStatus } | undefined;
let probing: Promise<AgyCliStatus> | undefined;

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
  } catch (error) {
    const failure = error as NodeJS.ErrnoException | undefined;
    if (failure?.code === 'ENOENT') return { installed: false };
    if (failure?.code === 'EACCES' || failure?.code === 'EPERM')
      throw new Error('Antigravity CLI could not be launched. Check the executable permissions.');
    throw new Error('Antigravity CLI did not respond to the version check.');
  }
}

/** `agy models` prints one tab-separated ID and display name per variant on stdout. */
export function parseAgyModels(output: string): AgyCliStatus['models'] {
  const models = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts.length !== 2) continue;
    const id = parts[0].trim();
    const label = parts[1].trim();
    if (!/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(id) || id === 'auto' || models.has(id)) continue;
    if (!label || label.length > 200 || /\p{Cc}/u.test(label)) continue;
    models.set(id, label);
  }
  return Array.from(models, ([id, label]) => ({ id, label }));
}

async function probeAgyModels(): Promise<AgyCliStatus> {
  const status = await detectAgyCli();
  if (!status.installed) return { ...status, models: [] };
  let cwd: string | undefined;
  try {
    cwd = await isolatedDirectory();
    const { stdout } = await execFileAsync('agy', ['models'], {
      cwd,
      env: agySpawnEnv(),
      timeout: 8_000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
    return { ...status, models: parseAgyModels(stdout) };
  } catch {
    // Auto still works with older CLIs. Never forward login diagnostics over IPC.
    return { ...status, models: [] };
  } finally {
    if (cwd) await removeDirectory(cwd);
  }
}

/** Settings, the chat picker and Companion share one probe. Chat startup stays version-only. */
export function getAgyCliStatus(force = false): Promise<AgyCliStatus> {
  if (probing) return probing;
  if (!force && cached && Date.now() - cached.at < STATUS_CACHE_MS)
    return Promise.resolve(cached.status);
  cached = undefined;
  probing = probeAgyModels()
    .then((status) => {
      cached = { at: Date.now(), status };
      return status;
    })
    .finally(() => {
      probing = undefined;
    });
  return probing;
}
