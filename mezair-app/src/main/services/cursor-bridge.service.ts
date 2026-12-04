import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  cursorAcpArgs,
  cursorAcpAuthentication,
  cursorRuntimeEnv,
  resolveCursorRuntime,
  type CursorRuntime,
} from './cursor-runtime.js';
import type { CursorCliStatus, CursorDetectedModel } from '../../shared/types.js';

const execFileAsync = promisify(execFile);
const STATUS_CACHE_MS = 30_000;
const ACP_MODEL_DISCOVERY_TIMEOUT_MS = 15_000;
let cachedStatus: { at: number; status: CursorCliStatus } | null = null;

export function parseCursorModels(output: string): CursorDetectedModel[] {
  const models: CursorDetectedModel[] = [];
  const seen = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const match = line.trim().match(/^(\S+)\s+-\s+(.+)$/);
    if (!match || match[1] === 'Available' || seen.has(match[1])) continue;
    seen.add(match[1]);
    models.push({ id: match[1], label: match[2].trim() });
  }
  return models;
}

export function parseCursorAcpModels(output: string): CursorDetectedModel[] {
  const models: CursorDetectedModel[] = [];
  const seen = new Set<string>();

  for (const line of output.split(/\r?\n/)) {
    try {
      const message = JSON.parse(line) as Record<string, unknown>;
      const result = isRecord(message.result) ? message.result : undefined;
      const modelCatalog = isRecord(result?.models) ? result.models : undefined;
      const meta = isRecord(result?._meta) ? result._meta : undefined;
      const modelState = isRecord(meta?.modelState) ? meta.modelState : undefined;
      const catalog = modelCatalog?.availableModels ?? modelState?.availableModels;
      const availableModels = Array.isArray(catalog) ? catalog : [];

      for (const candidate of availableModels) {
        if (!isRecord(candidate) || typeof candidate.modelId !== 'string') continue;
        const id = candidate.modelId.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        models.push({
          id,
          label:
            typeof candidate.name === 'string' && candidate.name.trim()
              ? candidate.name.trim()
              : id,
        });
      }
    } catch {
      // ACP logs and partial lines are not model catalog responses.
    }
  }

  return models;
}

export async function detectCursorCli(force = false): Promise<CursorCliStatus> {
  if (!force && cachedStatus && Date.now() - cachedStatus.at < STATUS_CACHE_MS) {
    return cachedStatus.status;
  }

  const runtime = await resolveCursorRuntime(undefined, force);
  if (runtime) {
    const acpCatalog = await discoverCursorAcpModels(runtime);
    let { models, error } = acpCatalog;
    if (models.length === 0 && runtime.kind === 'legacy') {
      try {
        const result = await execFileAsync(runtime.executable, ['models'], {
          env: cursorRuntimeEnv(runtime.kind),
          timeout: 15_000,
          maxBuffer: 1024 * 1024,
        });
        models = parseCursorModels(result.stdout);
        if (models.length > 0) error = undefined;
      } catch (caught) {
        error ??= caught instanceof Error ? caught.message : 'Grok Build models unavailable.';
      }
    }
    const status: CursorCliStatus = {
      installed: true,
      runtime: runtime.kind,
      path: runtime.path,
      version: runtime.version,
      models,
      error,
    };
    cachedStatus = { at: Date.now(), status };
    return status;
  } else {
    const status: CursorCliStatus = { installed: false, models: [] };
    cachedStatus = { at: Date.now(), status };
    return status;
  }
}

async function discoverCursorAcpModels(runtime: CursorRuntime): Promise<{
  models: CursorDetectedModel[];
  error?: string;
}> {
  return new Promise((resolve) => {
    const env = cursorRuntimeEnv(runtime.kind);
    const child = spawn(runtime.executable, cursorAcpArgs(runtime.kind), {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let initializeModels: CursorDetectedModel[] = [];
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;

    const finish = (models: CursorDetectedModel[], error?: string) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      child.kill();
      resolve({ models, error });
    };

    const send = (id: number, method: string, params: Record<string, unknown>) => {
      if (!child.stdin) {
        finish([], 'Grok Build ACP unavailable: stdin is not writable.');
        return;
      }
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch (caught) {
        finish(
          [],
          caught instanceof Error ? `Grok Build ACP unavailable: ${caught.message}` : undefined,
        );
      }
    };

    const handleLine = (line: string) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      if (message.id !== 1 && message.id !== 2 && message.id !== 3) return;
      if (message.error) {
        const error = isRecord(message.error) ? message.error : undefined;
        finish(
          [],
          `Grok Build ACP unavailable: ${typeof error?.message === 'string' ? error.message : 'request failed'}`,
        );
        return;
      }

      if (message.id === 1) {
        initializeModels = parseCursorAcpModels(line);
        const auth = cursorAcpAuthentication(runtime.kind, message.result, !!env.XAI_API_KEY);
        if (auth) {
          send(2, 'authenticate', auth);
        } else {
          send(3, 'session/new', { cwd: process.cwd(), mcpServers: [] });
        }
      } else if (message.id === 2) {
        send(3, 'session/new', { cwd: process.cwd(), mcpServers: [] });
      } else if (message.id === 3) {
        const models = parseCursorAcpModels(line);
        finish(models.length > 0 ? models : initializeModels);
      }
    };

    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
      const lines = stdout.split(/\r?\n/);
      stdout = lines.pop() ?? '';
      for (const line of lines) handleLine(line);
    });
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.on('error', (caught) => {
      finish(
        [],
        caught instanceof Error ? `Grok Build ACP unavailable: ${caught.message}` : undefined,
      );
    });
    child.on('exit', () => {
      if (!settled) {
        const finalLine = stdout.trim();
        if (finalLine) handleLine(finalLine);
      }
      if (!settled) {
        finish([], stderr.trim() ? `Grok Build ACP unavailable: ${stderr.trim()}` : undefined);
      }
    });

    timeout = setTimeout(() => {
      finish([], 'Grok Build ACP model discovery timed out.');
    }, ACP_MODEL_DISCOVERY_TIMEOUT_MS);

    send(1, 'initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        elicitation: { form: {} },
      },
      clientInfo: { name: 'mezair', version: 'model-discovery' },
    });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
