import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectClaudeCli, startClaudeAuthLogin } from '../claude-bridge.service.js';

describe.skipIf(process.platform === 'win32')('Claude Code executable discovery', () => {
  let home: string;
  let nativeCli: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'mezair-claude-cli-'));
    const bin = join(home, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    nativeCli = join(bin, 'claude');
    vi.stubEnv('HOME', home);
    vi.stubEnv('PATH', '/usr/bin:/bin');
    writeFileSync(
      nativeCli,
      `#!/bin/sh
case "$*" in
  --version) printf '%s\n' '2.1.322 (Claude Code)' ;;
  'auth status') printf '%s\n' '{"loggedIn":false}'; exit 1 ;;
  'auth login') printf '%s\n' "$0" > "$HOME/claude-login" ;;
esac
`,
      { mode: 0o700 },
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('finds the native install from a GUI PATH and reports missing sign-in separately', async () => {
    await expect(detectClaudeCli(true)).resolves.toMatchObject({
      installed: true,
      authenticated: false,
      version: '2.1.322 (Claude Code)',
      path: nativeCli,
    });
    expect(process.env.PATH).toBe('/usr/bin:/bin');
  });

  it('finds the native install when the PATH contains no lookup utilities', async () => {
    vi.stubEnv('PATH', join(home, 'empty bin'));

    await expect(detectClaudeCli(true)).resolves.toMatchObject({
      installed: true,
      authenticated: false,
      path: nativeCli,
    });
  });

  it('starts sign-in with the resolved CLI and preserves PATH precedence', async () => {
    const preferredBin = join(home, 'preferred bin');
    mkdirSync(preferredBin);
    const preferredCli = join(preferredBin, 'claude');
    writeFileSync(preferredCli, readFileSync(nativeCli), { mode: 0o700 });
    vi.stubEnv('PATH', `${preferredBin}:/usr/bin:/bin`);

    await expect(detectClaudeCli(true)).resolves.toMatchObject({ path: preferredCli });
    await expect(startClaudeAuthLogin()).resolves.toEqual({ ok: true });
    await vi.waitFor(() => {
      expect(readFileSync(join(home, 'claude-login'), 'utf8').trim()).toBe(preferredCli);
    });
  });
});
