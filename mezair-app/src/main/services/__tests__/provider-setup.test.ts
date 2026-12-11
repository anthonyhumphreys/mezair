import { beforeEach, describe, expect, it, vi } from 'vitest';
import { providerSetupHint, providerTestFailure } from '../../../shared/provider-setup.js';
import { checkProviderSetup, loginStatus } from '../provider-setup.service.js';

const probes = vi.hoisted(() => ({
  exec: vi.fn(),
  remove: vi.fn(),
  claude: vi.fn(),
  cursor: vi.fn(),
  agy: vi.fn(),
}));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const execFile = Object.assign(vi.fn(), {
    [Symbol.for('nodejs.util.promisify.custom')]: probes.exec,
  });
  return { ...actual, execFile };
});
vi.mock('../provider-cloud/cli.js', () => ({
  cloudCliEnv: () => ({ PATH: '/synthetic' }),
  isolatedDirectory: async () => '/isolated',
  removeDirectory: probes.remove,
}));
vi.mock('../claude-bridge.service.js', () => ({ detectClaudeCli: probes.claude }));
vi.mock('../cursor-runtime.js', () => ({ resolveCursorRuntime: probes.cursor }));
vi.mock('../agy-bridge.service.js', () => ({ detectAgyCli: probes.agy }));

describe('local provider setup checks', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses only login status, no project or model request, and cleans up after failures', async () => {
    probes.exec
      .mockResolvedValueOnce({ stdout: '', stderr: 'Logged in using ChatGPT' })
      .mockRejectedValueOnce({ code: 1, stdout: 'Not logged in. Run devin auth login.' })
      .mockRejectedValueOnce({ code: 'ENOENT' })
      .mockRejectedValueOnce(new Error('private authentication details'));
    const check = (id: 'codex' | 'devin') => checkProviderSetup(id, {}, false, () => false);
    expect(await check('codex')).toBe('signed-in');
    expect(await check('devin')).toBe('sign-in');
    expect(await check('codex')).toBe('missing-cli');
    expect(await check('devin')).toBe('unknown');
    for (const [cli, args, options] of probes.exec.mock.calls) {
      expect(args).toEqual([cli === 'codex' ? 'login' : 'auth', 'status']);
      expect(options).toMatchObject({
        cwd: '/isolated',
        env: { PATH: '/synthetic' },
        timeout: 5000,
      });
    }
    expect(probes.remove).toHaveBeenCalledTimes(4);
    expect(probes.remove).toHaveBeenCalledWith('/isolated');
  });

  it('does not infer login from an unfamiliar or negative status', () => {
    expect(loginStatus('codex', 'please check your login')).toBe('unknown');
    expect(loginStatus('devin', 'Unauthenticated')).toBe('sign-in');
    expect(loginStatus('devin', 'Could not read authenticated identity')).toBe('unknown');
    expect(loginStatus('devin', 'Logged in (via Devin).')).toBe('signed-in');
    expect(loginStatus('codex', 'Not logged in')).toBe('sign-in');
    expect(providerSetupHint('codex', 'sign-in')).toContain('codex login');
    expect(providerSetupHint('devin', 'signed-in')).toBeNull();
  });

  it('distinguishes an installation from authentication', async () => {
    probes.claude.mockResolvedValueOnce({ installed: true, authenticated: false });
    probes.cursor.mockResolvedValueOnce({ id: 'grok' });
    probes.agy.mockResolvedValueOnce({ installed: false });
    expect(await checkProviderSetup('claude', {}, true, () => false)).toBe('sign-in');
    expect(await checkProviderSetup('cursor', {}, true, () => false)).toBe('installed');
    expect(await checkProviderSetup('agy', {}, true, () => false)).toBe('missing-cli');
    expect(probes.exec).not.toHaveBeenCalled();
  });

  it('keeps locked, missing, invalid and usable API setups distinct without a request', async () => {
    const s = { openaiApiKey: 'fixture-key', llmGatewayApiKey: 'test', openaiModel: '' };
    expect(await checkProviderSetup('openai', s, false, () => true)).toBe('locked');
    expect(
      await checkProviderSetup('openai', { openaiApiKey: '••••••••' }, true, () => false),
    ).toBe('missing-key');
    expect(await checkProviderSetup('openai', s, true, () => false)).toBe('configured');
    expect(await checkProviderSetup('llmgateway', s, true, () => false)).toBe('needs-model');
    expect(
      await checkProviderSetup('llmgateway', { ...s, openaiModel: 'demo' }, true, () => false),
    ).toBe('configured');
    expect(await checkProviderSetup('azure', s, true, () => false)).toBe('needs-foundry');
    expect(await checkProviderSetup('azure', {}, false, () => true)).toBe('configured');
    expect(probes.exec).not.toHaveBeenCalled();
  });

  it.each([
    ['QUOTA', 'usage limit'],
    ['429', 'Too many requests'],
    ['401', 'sign-in'],
    ['ENOENT', 'CLI'],
    ['network', 'connection'],
    ['unfamiliar', 'model'],
  ])('classifies %s without returning raw provider details', (kind, label) => {
    const message = providerTestFailure(new Error(kind + ' private-path synthetic-secret'));
    expect(message).toContain(label);
    expect(message).not.toMatch(/private-path|synthetic-secret/);
  });
});
