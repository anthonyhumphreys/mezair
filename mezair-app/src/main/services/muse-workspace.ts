import { BrowserWindow, dialog } from 'electron';
import { realpathSync, statSync } from 'node:fs';

/** Trust is opt-in and may only be remembered for this checkout until Desktop exits. */
const trusted = new Set<string>();

function identity(repoId: string, path: string) {
  const root = realpathSync(path);
  const { dev, ino } = statSync(root);
  return { root, key: JSON.stringify([repoId, root, dev, ino]) };
}

export async function confirmMuseWorkspace(repoId: string, path: string) {
  const { root, key } = identity(repoId, path);
  const assertUnchanged = () => {
    if (identity(repoId, path).key !== key)
      throw new Error('The Muse Code checkout changed. Reopen this chat to confirm trust.');
  };
  if (!trusted.has(key)) {
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      title: 'Muse Code',
      message: 'Trust this repository for Muse Code?',
      detail:
        root +
        '\n\nMuse Code can load project rules, skills, hooks and MCP servers. Hooks can run code. Only continue if you trust this checkout. Mezair will connect its tools and use your Muse subscription with contributor mode off.',
      buttons: ['Cancel', 'Trust and continue'],
      defaultId: 0,
      cancelId: 0,
      checkboxLabel: 'Remember this checkout until Mezair quits',
      checkboxChecked: false,
    };
    const parent = BrowserWindow.getFocusedWindow();
    const result = await (parent
      ? dialog.showMessageBox(parent, options)
      : dialog.showMessageBox(options));
    if (result.response !== 1)
      throw new Error(
        'Muse Code needs your permission to trust this checkout and connect Mezair tools.',
      );
    assertUnchanged();
    if (result.checkboxChecked) trusted.add(key);
  }
  return { root, assertUnchanged };
}
