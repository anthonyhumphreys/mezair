import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { meshExecEnv, providerSpawnEnv } from './agent-spawn-env.js';

export type CursorRuntimeKind = 'legacy' | 'unified';
export interface CursorRuntime {
  kind: CursorRuntimeKind;
  executable: 'cursor-agent' | 'grok';
  version?: string;
  path?: string;
}

export const LEGACY_CURSOR_RUNTIME: CursorRuntime = {
  kind: 'legacy',
  executable: 'cursor-agent',
};

let cachedRuntimes: { expires: number; result: Promise<CursorRuntime[]> } | undefined;

export function classifyCursorRuntime(
  executable: CursorRuntime['executable'],
  version: string,
): CursorRuntimeKind | undefined {
  if (/^(?:grok\s+)?2\.\d+\.\d+\b/i.test(version)) return 'unified';
  if (executable === 'cursor-agent' && /^(?:agent\s+)?20\d{2}\.\d{2}\.\d{2}\b/i.test(version))
    return 'legacy';
  return undefined;
}

async function probe(executable: CursorRuntime['executable']): Promise<CursorRuntime | undefined> {
  try {
    const execFileAsync = promisify(execFile);
    const { stdout } = await execFileAsync(executable, ['--version'], {
      env: meshExecEnv(),
      timeout: 5_000,
    });
    const version = stdout.trim().split(/\r?\n/)[0];
    const kind = classifyCursorRuntime(executable, version);
    if (kind) {
      const location = await execFileAsync(
        process.platform === 'win32' ? 'where' : 'which',
        [executable],
        { timeout: 2_000 },
      ).catch(() => undefined);
      return { kind, executable, version, path: location?.stdout.trim().split(/\r?\n/)[0] };
    }
  } catch {
    // A CLI may be absent, or the old Cursor command may now be a Grok alias.
  }
  return undefined;
}

/** Existing Cursor installs keep their runtime. Grok-only installs use the unified CLI. */
export async function resolveCursorRuntime(
  required?: CursorRuntimeKind,
  force = false,
): Promise<CursorRuntime | undefined> {
  if (force || !cachedRuntimes || Date.now() >= cachedRuntimes.expires) {
    const result = Promise.all([probe('cursor-agent'), probe('grok')]).then((runtimes) =>
      runtimes.filter((runtime): runtime is CursorRuntime => runtime !== undefined),
    );
    cachedRuntimes = { expires: Date.now() + 30_000, result };
  }
  const runtimes = await cachedRuntimes.result;
  const legacy = runtimes.find((runtime) => runtime.kind === 'legacy');
  const unified =
    runtimes.find((runtime) => runtime.executable === 'grok') ??
    runtimes.find((runtime) => runtime.kind === 'unified');
  return required === 'legacy' ? legacy : required === 'unified' ? unified : (legacy ?? unified);
}

export function cursorAcpArgs(kind: CursorRuntimeKind): string[] {
  return kind === 'unified' ? ['--no-auto-update', 'agent', 'stdio'] : ['acp'];
}

export function cursorRuntimeEnv(
  kind: CursorRuntimeKind,
  extra?: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  if (kind === 'legacy') return providerSpawnEnv(extra);
  return providerSpawnEnv({
    GROK_HOME: process.env.GROK_HOME,
    XAI_API_KEY: process.env.XAI_API_KEY,
    ...extra,
    CURSOR_API_KEY: undefined,
  });
}

export function cursorAcpAuthentication(
  kind: CursorRuntimeKind,
  result: unknown,
  hasApiKey: boolean,
): { methodId: string; _meta?: { headless: true } } | undefined {
  if (kind === 'legacy') return { methodId: 'cursor_login' };
  const initialize = result as {
    authMethods?: { id?: string }[];
    _meta?: { defaultAuthMethodId?: string };
  } | null;
  const methods = new Set(
    Array.isArray(initialize?.authMethods)
      ? initialize.authMethods.map((method) => method?.id)
      : [],
  );
  const cached = initialize?._meta?.defaultAuthMethodId;
  const methodId =
    hasApiKey && methods.has('xai.api_key')
      ? 'xai.api_key'
      : methods.has('cached_token')
        ? 'cached_token'
        : cached && methods.has(cached)
          ? cached
          : undefined;
  return methodId ? { methodId, _meta: { headless: true } } : undefined;
}

const UNIFIED_SESSION_PREFIX = 'grok:';

export function encodeCursorSessionId(kind: CursorRuntimeKind, sessionId: string): string {
  return kind === 'unified' ? `${UNIFIED_SESSION_PREFIX}${sessionId}` : sessionId;
}

export function decodeCursorSessionId(handle: string): { kind: CursorRuntimeKind; id: string } {
  return handle.startsWith(UNIFIED_SESSION_PREFIX)
    ? { kind: 'unified', id: handle.slice(UNIFIED_SESSION_PREFIX.length) }
    : { kind: 'legacy', id: handle };
}
