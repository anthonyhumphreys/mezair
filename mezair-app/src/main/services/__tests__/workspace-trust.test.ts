import { mkdtempSync, realpathSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authorizeCompanionWorkspace,
  confirmCodexWorkspace,
  WorkspaceTrustRequired,
} from '../workspace-trust';

const dialog = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showMessageBox: dialog },
}));

describe('interactive workspace trust', () => {
  let home: string;
  let cwd: string;
  const options = {
    workspaceId: 'workspace',
    threadId: 'thread',
    repoIds: ['r'],
    workspaceTrust: { version: 1 as const },
  };
  const target = () => ({ provider: 'codex' as const, repoId: 'r', cwd, readOnly: false });
  function challenge() {
    try {
      authorizeCompanionWorkspace(target(), 'phone', options);
    } catch (error) {
      if (error instanceof WorkspaceTrustRequired) return error.challenge;
      throw error;
    }
    throw new Error('Expected a challenge.');
  }
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'chat-trust-')));
    cwd = join(home, 'repo');
    mkdirSync(cwd);
    mkdirSync(join(cwd, '.git'));
    vi.stubEnv('CODEX_HOME', home);
  });
  afterEach(() => {
    dialog.mockReset();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  it('asks before writable startup with Cancel as default and never edits the config', async () => {
    dialog.mockResolvedValueOnce({ response: 0 });
    await expect(confirmCodexWorkspace(target())).rejects.toThrow('Cancelled');
    expect(dialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultId: 0, cancelId: 0, detail: expect.stringContaining(cwd) }),
    );
    expect(challenge().checkout).toBe('repo');
    await confirmCodexWorkspace({ ...target(), readOnly: true });
    expect(dialog).toHaveBeenCalledOnce();
  });
  it.each(['trusted', 'untrusted'])(
    'honours the existing %s setting in the active Codex home',
    async (level) => {
      const config = join(home, 'config.toml');
      writeFileSync(config, `[projects.${JSON.stringify(cwd)}]\ntrust_level = "${level}"`);
      const grant = await confirmCodexWorkspace(target());
      expect(authorizeCompanionWorkspace(target(), 'phone', options)(target())?.root).toBe(cwd);
      expect(dialog).not.toHaveBeenCalled();
      rmSync(config);
      expect(() => grant?.assertUnchanged()).toThrow('changed');
    },
  );
  it('identifies the parent project without sending host paths for a linked worktree', () => {
    const git = join(cwd, '.git', 'worktrees', 'other');
    mkdirSync(git, { recursive: true });
    writeFileSync(join(git, 'commondir'), '../..\n');
    cwd = join(home, 'other');
    mkdirSync(cwd);
    writeFileSync(join(cwd, '.git'), `gitdir: ${git}\n`);
    const result = challenge();
    expect(result).toMatchObject({ checkout: 'other', project: 'repo' });
    expect(JSON.stringify(result)).not.toContain(home);
  });
  it('requires a current one-use token bound to device, repository, provider, workspace and thread', () => {
    const receipt = {
      ...options,
      workspaceTrust: { version: 1 as const, token: challenge().token },
    };
    const confirm = () => authorizeCompanionWorkspace(target(), 'phone', receipt);
    expect(() => authorizeCompanionWorkspace(target(), 'another', receipt)).toThrow('expired');
    expect(() =>
      authorizeCompanionWorkspace({ ...target(), provider: 'muse' }, 'phone', receipt),
    ).toThrow('expired');
    for (const changes of [
      { workspaceId: 'other' },
      { threadId: 'other' },
      { repoIds: ['r', 'other'] },
    ])
      expect(() =>
        authorizeCompanionWorkspace(target(), 'phone', { ...receipt, ...changes }),
      ).toThrow('expired');
    const authorized = confirm();
    expect(authorized(target())?.root).toBe(cwd);
    expect(confirm).toThrow('expired');
    const replaced = {
      ...options,
      workspaceTrust: { version: 1 as const, token: challenge().token },
    };
    renameSync(cwd, join(home, 'previous'));
    mkdirSync(cwd);
    expect(() => authorized(target())).toThrow('changed');
    expect(() => authorizeCompanionWorkspace(target(), 'phone', replaced)).toThrow('changed');
    expect(dialog).not.toHaveBeenCalled();
  });
  it('expires a confirmation and fails closed for a legacy client', () => {
    vi.useFakeTimers();
    const { token } = challenge();
    vi.advanceTimersByTime(301000);
    expect(() =>
      authorizeCompanionWorkspace(target(), 'phone', {
        ...options,
        workspaceTrust: { version: 1, token },
      }),
    ).toThrow('expired');
    expect(() => authorizeCompanionWorkspace(target(), 'phone', {})).toThrow('Update Companion');
  });
});
