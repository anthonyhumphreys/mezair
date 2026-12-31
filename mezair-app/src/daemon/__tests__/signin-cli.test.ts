import { describe, expect, it } from 'vitest';
import type { SecretStorageStatus } from '../../shared/secret-storage.js';
import {
  parseSignInCommand,
  runSignIn,
  signInStorageProblem,
  type SignInCliIo,
  type SignInDeviceFlow,
  type SignInSignalSource,
} from '../signin-cli.js';

function fakeSignals(): SignInSignalSource & { trigger: () => void } {
  let listener: (() => void) | null = null;
  return {
    on: (_signal, next) => {
      listener = next;
    },
    removeListener: (_signal, next) => {
      if (listener === next) listener = null;
    },
    trigger: () => listener?.(),
  };
}

function output(): SignInCliIo & { stdoutLines: string[]; stderrLines: string[] } {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  return {
    stdoutLines,
    stderrLines,
    stdout: (text) => stdoutLines.push(text),
    stderr: (text) => stderrLines.push(text),
  };
}

function flow(overrides: Partial<SignInDeviceFlow> = {}): SignInDeviceFlow {
  return {
    verificationUri: 'https://example.authkit.app/device',
    userCode: 'RRGQ-BJVS',
    expiresIn: 300,
    waitForCompletion: async () => undefined,
    ...overrides,
  };
}

describe('daemon sign-in command parsing', () => {
  const hosted = 'https://hosted.example';

  it('uses the hosted backend by default and keeps worker execution opt-in', () => {
    expect(parseSignInCommand([], hosted)).toEqual({ apiUrl: hosted, worker: false });
    expect(parseSignInCommand(['--worker'], hosted)).toEqual({ apiUrl: hosted, worker: true });
  });

  it('uses an explicit API URL instead of the hosted backend in either flag order', () => {
    expect(parseSignInCommand(['--api-url', 'https://sync.example', '--worker'], hosted)).toEqual({
      apiUrl: 'https://sync.example',
      worker: true,
    });
    expect(parseSignInCommand(['--worker', '--api-url', 'https://sync.example'], hosted)).toEqual({
      apiUrl: 'https://sync.example',
      worker: true,
    });
  });

  it('rejects missing values, duplicate flags, positional values, and secret-like options', () => {
    expect(() => parseSignInCommand(['--api-url'], hosted)).toThrow('requires a URL');
    expect(() => parseSignInCommand(['--api-url', ''], hosted)).toThrow('requires a URL');
    expect(() => parseSignInCommand(['--api-url', '--worker'], hosted)).toThrow('requires a URL');
    expect(() =>
      parseSignInCommand(['--api-url', 'https://sync.example', '--api-url', 'x'], hosted),
    ).toThrow('one --api-url');
    expect(() =>
      parseSignInCommand(['--api-url', 'https://sync.example', 'DEVICE-CODE'], hosted),
    ).toThrow('unknown sign-in option');
    expect(() =>
      parseSignInCommand(['--api-url', 'https://sync.example', '--device-code', 'secret'], hosted),
    ).toThrow('unknown sign-in option');
    expect(() =>
      parseSignInCommand(['--api-url', 'https://sync.example/?token=private'], hosted),
    ).toThrow('must not embed credentials, a query, or a fragment');
    expect(() =>
      parseSignInCommand(['--api-url', 'https://sync.example/?token=private'], hosted),
    ).not.toThrowError(expect.stringContaining('private'));
  });
});

describe('sign-in credential storage guidance', () => {
  const unavailable: SecretStorageStatus = {
    provider: 'keychain',
    state: 'unavailable',
    keychainAvailable: false,
    keyFileSupported: false,
    vault: { configured: false, state: 'unavailable' },
  };

  it('offers only supported setup methods and accepts ready legacy storage', () => {
    expect(signInStorageProblem(unavailable)).toContain('vault setup --passphrase-stdin');
    expect(signInStorageProblem(unavailable)).not.toContain('--key-file');
    expect(signInStorageProblem({ ...unavailable, keyFileSupported: true })).toContain(
      '--key-file',
    );
    expect(
      signInStorageProblem({ ...unavailable, state: 'ready', legacyFileStorage: true }),
    ).toBeNull();
  });

  it('directs users to recover existing storage without exposing paths or suggesting setup', () => {
    const vault = {
      configured: true,
      state: 'unavailable',
      mode: 'key-file',
      keyFilePath: '/private-key',
    } as const;
    const missing = signInStorageProblem({ ...unavailable, provider: 'vault', vault });
    expect(missing).toContain('restore the original key');
    expect(missing).not.toMatch(/vault setup|private-key/);
    expect(signInStorageProblem({ ...unavailable, vault })).toContain('vault use vault');
    expect(signInStorageProblem({ ...unavailable, state: 'invalid' })).toContain(
      'restore the original configuration',
    );
  });
});

describe('daemon sign-in orchestration', () => {
  it('labels the WorkOS login code separately and prints security-aware next steps', async () => {
    const io = output();
    let completed = false;
    const result = await runSignIn({
      io,
      signals: fakeSignals(),
      start: async () =>
        flow({
          // This private value must never be owned or printed by the CLI.
          waitForCompletion: async () => {
            completed = true;
          },
        }),
      onSuccess: () => {
        completed = true;
      },
      nextSteps: () => [
        'This device is waiting for approval.',
        'Run `mezair-daemon security devices` to choose a device.',
      ],
    });

    expect(result).toEqual({ exitCode: 0, cancelled: false });
    expect(completed).toBe(true);
    expect(io.stdoutLines.join('\n')).toContain('https://example.authkit.app/device');
    expect(io.stdoutLines.join('\n')).toContain('RRGQ-BJVS');
    expect(io.stdoutLines.join('\n')).toContain('WorkOS sign-in code: RRGQ-BJVS');
    expect(io.stdoutLines.join('\n')).toContain('not a device-verification code');
    expect(io.stdoutLines.join('\n')).toContain('This device is waiting for approval.');
    expect(io.stdoutLines.join('\n')).toContain('mezair-daemon security devices');
    expect(io.stdoutLines.join('\n')).not.toContain('device_code');
    expect(io.stdoutLines.join('\n')).not.toContain('private');
  });

  it('keeps sign-in success truthful when a follow-up status lookup fails', async () => {
    const io = output();
    const result = await runSignIn({
      io,
      signals: fakeSignals(),
      start: async () => flow(),
      nextSteps: () => {
        throw new Error('untrusted provider response');
      },
    });

    expect(result).toEqual({ exitCode: 0, cancelled: false });
    expect(io.stdoutLines.join('\n')).toContain('Sign-in succeeded. Check device readiness');
    expect(io.stdoutLines.join('\n')).not.toContain('untrusted provider response');
  });

  it('reports a persisted session when post-sign-in setup fails', async () => {
    const io = output();
    const result = await runSignIn({
      io,
      signals: fakeSignals(),
      start: async () => flow({ isSessionPersisted: () => true }),
      onSuccess: () => {
        throw new Error('local config failure');
      },
    });

    expect(result).toEqual({ exitCode: 1, cancelled: false });
    expect(io.stderrLines.join('\n')).toContain('signed in, but post-sign-in setup failed');
    expect(io.stderrLines.join('\n')).not.toContain('local config failure');
  });

  it('cancels polling on SIGINT, leaves the session untouched, and returns 130', async () => {
    const io = output();
    const signals = fakeSignals();
    let resolveWait: (() => void) | undefined;
    let cancelled = false;
    let completed = false;
    const resultPromise = runSignIn({
      io,
      signals,
      start: async () =>
        flow({
          cancel: () => {
            cancelled = true;
          },
          waitForCompletion: () =>
            new Promise<void>((resolve) => {
              resolveWait = resolve;
            }),
        }),
      onSuccess: () => {
        completed = true;
      },
    });

    // Let start() resolve and the CLI enter the injected wait.
    await Promise.resolve();
    await Promise.resolve();
    signals.trigger();
    resolveWait?.();

    const result = await resultPromise;
    expect(result).toEqual({ exitCode: 130, cancelled: true });
    expect(cancelled).toBe(true);
    expect(completed).toBe(false);
    expect(io.stderrLines.join('\n')).toContain('cancelled');
    expect(io.stderrLines.join('\n')).not.toContain('RRGQ-BJVS');
  });

  it('does not report cancellation after the runtime has committed a session', async () => {
    const io = output();
    const signals = fakeSignals();
    const result = await runSignIn({
      io,
      signals,
      start: async () =>
        flow({
          isSessionPersisted: () => true,
          waitForCompletion: async () => signals.trigger(),
        }),
    });

    expect(result).toEqual({ exitCode: 0, cancelled: false });
    expect(io.stderrLines).toHaveLength(0);
  });

  it('does not echo malformed public values or runtime error text', async () => {
    const io = output();
    const result = await runSignIn({
      io,
      signals: fakeSignals(),
      start: async () =>
        flow({
          waitForCompletion: async () => {
            throw new Error('device_code=private-token');
          },
        }),
    });

    expect(result.exitCode).toBe(1);
    const text = [...io.stdoutLines, ...io.stderrLines].join('\n');
    expect(text).not.toContain('private-token');
  });

  it('explains known sign-in failures without exposing runtime details', async () => {
    for (const [code, expected] of [
      ['access_denied', 'sign-in denied'],
      ['expired_token', 'sign-in expired'],
      ['account-not-admitted', 'approved account'],
      ['device-limit', 'device limit'],
      ['invalid-proof', 'verify this sign-in'],
      ['invalid_client', 'device sign-in configuration'],
      ['http-error', 'connection'],
      ['malformed-response', 'invalid response'],
      ['session-storage', 'only the new enrollment'],
      ['untrusted-private-code', 'sign-in failed'],
    ] as const) {
      const io = output();
      const result = await runSignIn({
        io,
        signals: fakeSignals(),
        start: async () =>
          flow({
            waitForCompletion: async () => {
              throw Object.assign(new Error('private runtime detail'), { code });
            },
          }),
      });

      expect(result).toEqual({ exitCode: 1, cancelled: false });
      expect(io.stderrLines.join('\n')).toContain(expected);
      expect(io.stderrLines.join('\n')).not.toContain('private runtime detail');
      expect(io.stderrLines.join('\n')).not.toContain('untrusted-private-code');
    }
  });
});
