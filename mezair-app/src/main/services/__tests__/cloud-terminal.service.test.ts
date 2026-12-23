import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { runCloudTerminal } from '../cloud-terminal.service';

describe('isolated interactive worker terminal', () => {
  let root: string;
  beforeEach(() => {
    vi.useFakeTimers();
    root = mkdtempSync(join(tmpdir(), 'terminal-worker-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });
  function start() {
    type Open = NonNullable<Parameters<typeof runCloudTerminal>[1]>;
    let client!: Parameters<Open>[0],
      emit!: (data: string) => void,
      end!: (event: { exitCode: number; signal?: number }) => void;
    let cancelled = false;
    const write = vi.fn(),
      resize = vi.fn(),
      send = vi.fn(() => true),
      close = vi.fn();
    const kill = vi.fn(() => end({ exitCode: 1 }));
    const launch = vi.fn<NonNullable<Parameters<typeof runCloudTerminal>[2]>>(() => ({
      pid: 1,
      kill,
      write,
      resize,
      onExit: (fn) => {
        end = fn;
        return { dispose: vi.fn() };
      },
      onData: (fn) => {
        emit = fn;
        return { dispose: vi.fn() };
      },
    }));
    const result = runCloudTerminal(
      {
        dataDir: root,
        cwd: root,
        context: () => null,
        attempt: { id: 'a', jobId: 'j', fence: 3 },
        cancelled: () => cancelled,
        timeoutMs: 10 * 60_000,
      },
      (input) => {
        client = input;
        return { send, close };
      },
      launch,
    );
    return {
      result,
      client,
      launch,
      send,
      close,
      kill,
      write,
      resize,
      output: (text: string) => emit(text),
      exit: () => end({ exitCode: 0 }),
      cancel: () => {
        cancelled = true;
      },
    };
  }
  it('starts on attachment without credentials, never replays frames and wipes the CLI home', async () => {
    const t = start();
    expect(t.launch).not.toHaveBeenCalled();
    t.client.ready(true);
    const env = t.launch.mock.calls[0][1];
    expect(env.HOME).toContain('/mesh-claude-terminal/session-');
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(env.HOME, '.claude'));
    for (const k of [
      'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'MEZAIR_DATA_DIR',
      'OPENAI_API_KEY',
      'NODE_OPTIONS',
    ])
      expect(env).not.toHaveProperty(k);
    writeFileSync(join(env.HOME, 'auth'), 'private');
    t.client.received({ kind: 'input', data: 'return-code' });
    t.client.received({ kind: 'resize', cols: 83, rows: 45 });
    expect(t.write).toHaveBeenCalledWith('return-code');
    expect(t.resize).toHaveBeenCalledWith(83, 45);
    t.output('login');
    t.client.ready(false);
    t.output('dropped');
    t.client.received({ kind: 'input', data: 'invalid' });
    await vi.advanceTimersByTimeAsync(5000);
    t.client.ready(true);
    expect(t.launch).toHaveBeenCalledOnce();
    expect(t.write).toHaveBeenCalledOnce();
    expect(t.send.mock.calls).toEqual([[{ kind: 'output', data: 'login' }]]);
    t.exit();
    const result = await t.result;
    expect(result.turnStatus).toBe('completed');
    expect(JSON.stringify(result)).not.toMatch(/login|return-code|dropped/);
    expect(t.close).toHaveBeenCalledOnce();
    expect(existsSync(env.HOME)).toBe(false);
  });
  it('expires an unattached sign-in before starting any process', async () => {
    const t = start();
    await vi.advanceTimersByTimeAsync(300000);
    expect((await t.result).turnStatus).toBe('interrupted');
    t.client.ready(true);
    expect(t.launch).not.toHaveBeenCalled();
  });
  it.each(['cancel', 'detach', 'idle'] as const)('stops the CLI on %s', async (reason) => {
    const t = start();
    t.client.ready(true);
    if (reason === 'cancel') t.cancel();
    if (reason === 'detach') t.client.ready(false);
    await vi.advanceTimersByTimeAsync(
      reason === 'cancel' ? 250 : reason === 'detach' ? 60000 : 300000,
    );
    expect(t.kill).toHaveBeenCalledOnce();
    expect((await t.result).turnStatus).toBe(reason === 'cancel' ? 'cancelled' : 'interrupted');
    expect(t.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
