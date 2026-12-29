import { mkdtempSync, realpathSync, renameSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmMuseWorkspace } from '../muse-workspace';

const dialog = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showMessageBox: dialog },
}));

describe('Muse workspace trust', () => {
  let cwd: string;
  let checkout: string;
  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'muse-trust-')));
    checkout = join(cwd, 'checkout');
    mkdirSync(checkout);
  });
  afterEach(() => {
    dialog.mockReset();
    rmSync(cwd, { recursive: true, force: true });
  });
  it('defaults to cancel and grants trust only after an explicit choice', async () => {
    dialog.mockResolvedValueOnce({ response: 0, checkboxChecked: true });
    await expect(confirmMuseWorkspace('repo', checkout)).rejects.toThrow('permission');
    expect(dialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultId: 0,
        cancelId: 0,
        checkboxChecked: false,
        detail: expect.stringContaining(checkout),
      }),
    );
    dialog.mockResolvedValue({ response: 1, checkboxChecked: false });
    await confirmMuseWorkspace('repo', checkout);
    await confirmMuseWorkspace('repo', checkout);
    expect(dialog).toHaveBeenCalledTimes(3);
  });

  it('limits remembered trust to the confirmed directory and repository', async () => {
    dialog.mockResolvedValue({ response: 1, checkboxChecked: true });
    const original = await confirmMuseWorkspace('repo', checkout);
    await confirmMuseWorkspace('repo', checkout);
    expect(dialog).toHaveBeenCalledOnce();
    await confirmMuseWorkspace('different', checkout);
    renameSync(checkout, join(cwd, 'previous'));
    mkdirSync(checkout);
    expect(original.assertUnchanged).toThrow('changed');
    await confirmMuseWorkspace('repo', checkout);
    expect(dialog).toHaveBeenCalledTimes(3);
  });
});
