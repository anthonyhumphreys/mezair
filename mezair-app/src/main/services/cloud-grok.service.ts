import { createHash, randomUUID } from 'node:crypto';
import {
  constants as fs,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { AgentOptions, SDKCustomTool, SDKAgent, Run } from '@cursor/sdk';
import type {
  RemoteSessionSpec,
  RemoteSessionHooks,
  RemoteSessionResult,
} from './mesh-session.service.js';

// Pinned in both Desktop and the worker. A legacy ACP session is not an SDK checkpoint.
export const GROK_SDK_VERSION = '1.0.40';
const PREFIX = 'grok-sdk:';
const MAX_FILE = 64 * 1024;
const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

function file(root: string, input: unknown): string {
  if (typeof input !== 'string' || !input || input.length > 1024 || /[\\:\p{Cc}]/u.test(input))
    throw new Error();
  let path = root;
  for (const part of input.split('/')) {
    if (!part || part === '..' || part === '.' || part.toLowerCase() === '.git') throw new Error();
    path = join(path, part);
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error();
  }
  return path;
}

function read(path: string): Buffer {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE) throw new Error();
  const fd = openSync(path, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
  try {
    const current = fstatSync(fd);
    if (current.ino !== stat.ino || current.dev !== stat.dev || current.size > MAX_FILE)
      throw new Error();
    const data = readFileSync(fd);
    if (data.includes(0)) throw new Error();
    return data;
  } finally {
    closeSync(fd);
  }
}

// The SDK's native shell/file/task tools have no per-action Mesh approval
// callback. Expose only these local callbacks, with no ambient MCP servers,
// repository settings, team plugins or subagents. Never spawn a tool process.
function workspaceTools(
  spec: RemoteSessionSpec,
  hooks: RemoteSessionHooks,
  stopped: () => boolean,
): Record<string, SDKCustomTool> {
  const root = realpathSync(spec.cwd);
  const denied = {
    isError: true,
    content: [{ type: 'text' as const, text: 'Unavailable or outside the approved workspace.' }],
  };
  const base = {
    type: 'object',
    additionalProperties: false,
    properties: { path: { type: 'string' } },
  };
  const tools: Record<string, SDKCustomTool> = {
    list_directory: {
      description: 'List a checkout directory. Omit path for the checkout root.',
      inputSchema: base,
      annotations: { readOnlyHint: true },
      execute: ({ path }) => {
        if (stopped()) return denied;
        try {
          const folder = path === undefined || path === '.' ? root : file(root, path);
          return readdirSync(folder, { withFileTypes: true })
            .filter((entry) => entry.name !== '.git' && !entry.isSymbolicLink())
            .slice(0, 512)
            .map((entry) => entry.name + (entry.isDirectory() ? '/' : ''))
            .join('\n')
            .slice(0, MAX_FILE);
        } catch {
          return denied;
        }
      },
    },
    read_text: {
      description: 'Read a small text file relative to the checkout.',
      inputSchema: { ...base, required: ['path'] },
      annotations: { readOnlyHint: true },
      execute: ({ path }) => {
        if (stopped()) return denied;
        try {
          return read(file(root, path)).toString('utf8');
        } catch {
          return denied;
        }
      },
    },
  };
  if (spec.permissionMode === 'read-only' || spec.sandbox === 'read-only') return tools;
  tools.write_text = {
    description:
      'Create or replace a text file in an existing checkout directory. Provide the entire file.',
    inputSchema: {
      ...base,
      properties: { ...base.properties, content: { type: 'string' } },
      required: ['path', 'content'],
    },
    execute: async ({ path, content }) => {
      if (
        stopped() ||
        typeof path !== 'string' ||
        typeof content !== 'string' ||
        content.includes('\0') ||
        Buffer.byteLength(content) > MAX_FILE
      )
        return denied;
      try {
        const target = file(root, path);
        const previous = () =>
          lstatSync(target, { throwIfNoEntry: false }) ? digest(read(target)) : null;
        const before = previous();
        if (!spec.permissionMode || spec.permissionMode === 'on-request') {
          const approved = await hooks.approve?.({
            type: 'approval_request',
            approvalKind: 'file_change',
            approvalRequestId: randomUUID(),
            approvalCwd: root,
            approvalCommand: (before ? 'Replace ' : 'Create ') + path,
            approvalReason: 'Grok Build requests one file write.',
            approvalPermissions: {
              path,
              before,
              after: digest(content),
              preview: content.slice(0, 2000),
              truncated: content.length > 2000,
            },
          });
          if (!approved) return denied;
        }
        // An approval is for exactly one destination and the reviewed preimage.
        if (stopped() || file(root, path) !== target || previous() !== before) return denied;
        const tmp = target + '.mezair-' + randomUUID();
        writeFileSync(tmp, content, {
          flag: 'wx',
          mode: before === null ? 0o644 : lstatSync(target).mode & 0o777,
        });
        try {
          renameSync(tmp, target);
        } finally {
          rmSync(tmp, { force: true });
        }
        hooks.emitActivity('Grok Build updated a checkout file.');
        return 'Saved';
      } catch {
        return denied;
      }
    },
  };
  return tools;
}

export async function runCloudGrok(
  spec: RemoteSessionSpec,
  hooks: RemoteSessionHooks,
): Promise<RemoteSessionResult> {
  const apiKey = spec.extraEnv?.CURSOR_API_KEY?.trim();
  const home = spec.extraEnv?.XDG_DATA_HOME;
  if (
    !apiKey ||
    !home ||
    resolve(home) !== home ||
    realpathSync(home) !== home ||
    !spec.model?.trim()
  )
    throw new Error('Connect Grok Build SDK and choose a model for this worker.');
  const previous = spec.resumeThreadId;
  if (previous && !/^grok-sdk:[a-zA-Z0-9._-]{1,180}$/.test(previous))
    throw new Error(
      'This session used a different Grok runtime. Start a new session from the workspace.',
    );
  // Keep checkpoints inside the session and bind them to this key. Never
  // open the SDK's global store or pass the credential to the environment.
  const dir = join(home, 'sdk-' + digest(apiKey));
  mkdirSync(dir, { mode: 0o700, recursive: true });
  if (lstatSync(dir).isSymbolicLink()) throw new Error('Invalid Grok session storage.');
  const { Agent, JsonlLocalAgentStore } = await import('@cursor/sdk');
  const store = new JsonlLocalAgentStore(dir);
  let closed = false;
  let agent: SDKAgent | undefined, run: Run | undefined;
  let thread: string | null = null,
    text = '';
  const deadline = Date.now() + spec.turnTimeoutMs;
  const stopped = () => closed || hooks.isCancelled() || Date.now() >= deadline;
  const result = (status: RemoteSessionResult['turnStatus']): RemoteSessionResult => ({
    providerThreadId: thread,
    resumeHandle: thread,
    turnId: run?.id ?? null,
    turnStatus: status,
    cliVersion: GROK_SDK_VERSION,
    cancelled: status === 'cancelled',
    assistantOutput: text,
  });
  const opts: AgentOptions = {
    apiKey,
    model: { id: spec.model },
    tools: ['mcp'],
    mcpServers: {},
    agents: {},
    local: {
      cwd: spec.cwd,
      store,
      settingSources: [],
      autoReview: false,
      enableAgentRetries: false,
      customTools: workspaceTools(spec, hooks, stopped),
    },
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const execute = async () => {
    if (stopped()) return result('cancelled');
    agent = previous
      ? await Agent.resume(previous.slice(PREFIX.length), opts)
      : await Agent.create(opts);
    if (stopped()) {
      agent.close();
      return result('cancelled');
    }
    if (
      !/^[a-zA-Z0-9._-]{1,180}$/.test(agent.agentId) ||
      (previous && previous !== PREFIX + agent.agentId)
    )
      throw new Error();
    thread = PREFIX + agent.agentId;
    hooks.onThreadStarted(thread);
    run = await agent.send(spec.prompt);
    if (stopped()) {
      await run.cancel();
      return result('cancelled');
    }
    for await (const message of run.stream()) {
      if (stopped()) break;
      if (message.type !== 'assistant') continue;
      for (const block of message.message.content) {
        if (block.type !== 'text') continue;
        const part = block.text.replaceAll(apiKey, '[redacted]');
        text = (text + part).slice(-MAX_FILE);
        hooks.onEvent?.({ type: 'text', text: part });
      }
    }
    const done = await run.wait();
    if (!text && done.result) text = done.result.replaceAll(apiKey, '[redacted]').slice(-MAX_FILE);
    return result(
      done.status === 'finished'
        ? 'completed'
        : done.status === 'cancelled'
          ? 'cancelled'
          : 'failed',
    );
  };
  try {
    return await Promise.race([
      execute(),
      new Promise<RemoteSessionResult>((resolve) => {
        timer = setInterval(() => {
          if (!stopped()) return;
          closed = true;
          void run?.cancel().catch(() => {});
          resolve(result(hooks.isCancelled() ? 'cancelled' : 'interrupted'));
        }, 250);
      }),
    ]);
  } catch {
    // SDK errors can contain request material. Do not persist them.
    if (hooks.isCancelled()) return result('cancelled');
    throw new Error(
      previous
        ? 'Grok Build could not resume this checkpoint. Reconnect or start a new session.'
        : 'Grok Build SDK failed. Check the connection and selected model.',
    );
  } finally {
    closed = true;
    clearInterval(timer);
    agent?.close();
  }
}
