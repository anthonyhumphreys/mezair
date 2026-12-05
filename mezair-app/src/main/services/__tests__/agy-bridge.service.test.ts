import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectAgyCli } from '../agy-bridge.service.js';

const { execVersion } = vi.hoisted(() => ({ execVersion: vi.fn() }));

vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util');
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: execVersion }) };
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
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
    execVersion.mockRejectedValue(new Error('ENOENT'));
    await expect(detectAgyCli()).resolves.toEqual({ installed: false });
    expect(execVersion).toHaveBeenCalledTimes(1);
  });
});
