import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mkdtempSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  rmSync,
  mkdirSync,
  symlinkSync,
  linkSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AgentOptions, SDKCustomTool } from '@cursor/sdk';
import { runCloudGrok } from '../cloud-grok.service';
import type { RemoteSessionSpec } from '../mesh-session.service';

const sdk = vi.hoisted(() => ({ create: vi.fn(), resume: vi.fn() }));
vi.mock('@cursor/sdk', () => ({
  Agent: sdk,
  JsonlLocalAgentStore: class {
    constructor(readonly root: string) {}
  },
}));

describe('Grok local SDK worker', () => {
  let root: string, spec: RemoteSessionSpec, opts: AgentOptions;
  const hooks = {
    isCancelled: vi.fn(() => false),
    approve: vi.fn(async () => true),
    onThreadStarted: vi.fn(),
    onEvent: vi.fn(),
    emitActivity: vi.fn(),
  };
  const cancel = vi.fn(async () => {}),
    close = vi.fn();
  let work: (tools: Record<string, SDKCustomTool>) => Promise<void>;
  beforeEach(() => {
    vi.clearAllMocks();
    root = realpathSync(mkdtempSync(join(tmpdir(), 'grok-worker-')));
    const cwd = join(root, 'checkout');
    mkdirSync(cwd);
    mkdirSync(join(root, 'private'));
    writeFileSync(join(cwd, 'a'), 'old');
    work = async () => {};
    spec = {
      provider: 'cursor',
      authMode: 'cloud-provider',
      model: 'chosen-model',
      cwd,
      prompt: 'do it',
      permissionMode: 'on-request',
      sandbox: 'workspace-write',
      turnTimeoutMs: 1500,
      extraEnv: { CURSOR_API_KEY: 'not-a-real-key', XDG_DATA_HOME: join(root, 'private') },
    };
    const agent = {
      agentId: 'id-1',
      close,
      send: async () => ({
        id: 'run-1',
        cancel,
        async *stream() {
          await work(opts.local!.customTools!);
          yield { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } };
        },
        wait: async () => ({ status: 'finished' }),
      }),
    };
    sdk.create.mockImplementation(async (options) => {
      opts = options;
      return agent;
    });
    sdk.resume.mockImplementation(async (_id, options) => {
      opts = options;
      return agent;
    });
  });
  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });
  it('uses only approved file callbacks for new and resumed local runs', async () => {
    work = async (tools) => {
      expect(await tools.read_text!.execute({ path: 'a' }, {})).toBe('old');
      expect(await tools.write_text!.execute({ path: 'a', content: 'new' }, {})).toBe('Saved');
    };
    const result = await runCloudGrok(spec, hooks);
    expect(result).toMatchObject({
      turnStatus: 'completed',
      resumeHandle: 'grok-sdk:id-1',
      assistantOutput: 'ok',
    });
    expect(opts.cloud).toBeUndefined();
    expect(opts).toMatchObject({
      tools: ['mcp'],
      model: { id: spec.model },
      mcpServers: {},
      agents: {},
      local: { cwd: spec.cwd, settingSources: [], enableAgentRetries: false },
    });
    expect(Object.keys(opts.local!.customTools!)).toEqual([
      'list_directory',
      'read_text',
      'write_text',
    ]);
    expect(hooks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        approvalKind: 'file_change',
        approvalPermissions: expect.objectContaining({ path: 'a', preview: 'new' }),
      }),
    );
    expect(readFileSync(join(spec.cwd, 'a'), 'utf8')).toBe('new');
    expect(hooks.onEvent).toHaveBeenCalledWith({ type: 'text', text: 'ok' });
    expect(hooks.emitActivity).not.toHaveBeenCalledWith('ok');
    expect(close).toHaveBeenCalledOnce();
    const store = opts.local!.store;
    work = async () => {};
    await runCloudGrok({ ...spec, resumeThreadId: result.resumeHandle! }, hooks);
    expect(sdk.resume).toHaveBeenCalledWith('id-1', expect.objectContaining({ tools: ['mcp'] }));
    expect(opts.local!.store).toEqual(store);
    expect(JSON.stringify(store)).not.toContain('not-a-real-key');
  });
  it('does not expose writes to read-only agents or follow links and traversal', async () => {
    writeFileSync(join(root, 'secret'), 'private');
    symlinkSync(root, join(spec.cwd, 'link'));
    linkSync(join(root, 'secret'), join(spec.cwd, 'hard'));
    work = async (tools) => {
      expect(tools.write_text).toBeUndefined();
      for (const path of ['link/secret', 'hard', '../secret', '/etc/passwd', '.git/config']) {
        expect(await tools.read_text!.execute({ path }, {})).toMatchObject({ isError: true });
      }
    };
    await runCloudGrok({ ...spec, permissionMode: 'read-only' }, hooks);
  });
  it('refuses denied and stale writes', async () => {
    hooks.approve.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
      writeFileSync(join(spec.cwd, 'a'), 'changed');
      return true;
    });
    work = async (tools) => {
      for (let i = 0; i < 2; i++)
        expect(
          await tools.write_text!.execute({ path: 'a', content: 'overwrite' }, {}),
        ).toMatchObject({ isError: true });
    };
    await runCloudGrok(spec, hooks);
    expect(readFileSync(join(spec.cwd, 'a'), 'utf8')).toBe('changed');
  });
  it('cancels an unresponsive stream and closes its agent', async () => {
    let cancelled = false;
    work = () => {
      cancelled = true;
      return new Promise(() => {});
    };
    const result = await runCloudGrok(spec, { ...hooks, isCancelled: () => cancelled });
    expect(result.cancelled).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
  it('never falls back for incompatible history, absent keys or SDK failures', async () => {
    await expect(runCloudGrok({ ...spec, resumeThreadId: 'cursor-old' }, hooks)).rejects.toThrow(
      /different/,
    );
    await expect(runCloudGrok({ ...spec, extraEnv: {} }, hooks)).rejects.toThrow(/Connect/);
    expect(sdk.create).not.toHaveBeenCalled();
    sdk.create.mockRejectedValueOnce(new Error('not-a-real-key'));
    await expect(runCloudGrok(spec, hooks)).rejects.toThrow(
      /^Grok Build SDK failed. Check the connection and selected model.$/,
    );
    expect(sdk.resume).not.toHaveBeenCalled();
  });
});
