import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectAgyCli, getAgyCliStatus, parseAgyModels } from '../agy-bridge.service.js';

const { execVersion } = vi.hoisted(() => ({ execVersion: vi.fn() }));

vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util');
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: execVersion }) };
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe('Antigravity model discovery', () => {
  it('keeps distinct CLI variants and ignores headers, diagnostics and duplicate rows', () => {
    expect(
      parseAgyModels(
        [
          'Fetching available models...',
          'gemini-helium-high\tGemini Helium (High)\r',
          'gemini-helium-high\tDuplicate',
          'gemini-helium-xhigh\tGemini Helium (XHigh)',
          'auto\tCLI default',
          'invalid id\tBad',
          '--flag\tBad',
          'missing-name\t',
          'private\tbad\u001b[31m',
          'secret\textra\tcolumns',
        ].join('\n'),
      ),
    ).toEqual([
      { id: 'gemini-helium-high', label: 'Gemini Helium (High)' },
      { id: 'gemini-helium-xhigh', label: 'Gemini Helium (XHigh)' },
    ]);
  });

  it('shares a bounded, isolated CLI probe and refreshes without leaking errors', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'private');
    execVersion
      .mockResolvedValueOnce({ stdout: '1.5.25', stderr: '' })
      .mockResolvedValueOnce({ stdout: 'model-a\tModel A\n', stderr: 'private' });
    const [first, second] = await Promise.all([getAgyCliStatus(true), getAgyCliStatus()]);
    expect(first).toEqual({
      installed: true,
      version: '1.5.25',
      models: [{ id: 'model-a', label: 'Model A' }],
    });
    expect(second).toEqual(first);
    expect(await getAgyCliStatus()).toEqual(first);
    expect(execVersion).toHaveBeenCalledTimes(2);
    expect(execVersion).toHaveBeenLastCalledWith(
      'agy',
      ['models'],
      expect.objectContaining({
        timeout: expect.any(Number),
        maxBuffer: expect.any(Number),
        cwd: expect.stringContaining('mezair-provider-'),
      }),
    );
    expect(execVersion.mock.calls[1][2].env).not.toHaveProperty('GEMINI_API_KEY');
    execVersion
      .mockResolvedValueOnce({ stdout: '1.5.25', stderr: '' })
      .mockRejectedValueOnce(new Error('private log'));
    expect(await getAgyCliStatus(true)).toEqual({ installed: true, version: '1.5.25', models: [] });
  });

  it('skips model discovery when the CLI is missing', async () => {
    execVersion.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    expect(await getAgyCliStatus(true)).toEqual({ installed: false, models: [] });
    expect(execVersion).toHaveBeenCalledTimes(1);
  });
});

describe('detectAgyCli', () => {
  it('only probes the version with an allowlisted local environment', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'ambient-key');
    vi.stubEnv('HOME', '/local/home');
    execVersion.mockResolvedValue({ stdout: 'Antigravity CLI 1.5.25\n', stderr: '' });

    await expect(detectAgyCli()).resolves.toEqual({ installed: true, version: '1.5.25' });
    expect(execVersion).toHaveBeenCalledExactlyOnceWith(
      'agy',
      ['--version'],
      expect.objectContaining({
        timeout: 5_000,
        env: expect.objectContaining({ HOME: '/local/home' }),
      }),
    );
    expect(execVersion.mock.calls[0][2].env).not.toHaveProperty('GEMINI_API_KEY');
  });

  it('reports failure without attempting another command', async () => {
    execVersion.mockRejectedValue(Object.assign(new Error('Not found'), { code: 'ENOENT' }));
    await expect(detectAgyCli()).resolves.toEqual({ installed: false });
    expect(execVersion).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['EACCES', 'executable permissions'],
    [undefined, 'did not respond'],
  ])('reports a launch error rather than a missing binary (%s)', async (code, message) => {
    execVersion.mockRejectedValue(Object.assign(new Error('Probe failed'), { code }));
    await expect(detectAgyCli()).rejects.toThrow(message);
  });
});
