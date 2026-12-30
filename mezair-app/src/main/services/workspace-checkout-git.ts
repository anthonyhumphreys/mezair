import { realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { runGit, withRepoRefLock } from './mesh-worktree.service.js';
import { normalizeRemoteUrl, transportRejection } from './workspace-materialization.service.js';

export const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/** A missing nested directory must not turn into a checkout of its parent. */
export async function isCheckoutRoot(path: string): Promise<boolean> {
  try {
    const top = (await runGit(path, ['rev-parse', '--show-toplevel'])).trim();
    return !!top && relative(await realpath(path), await realpath(top)) === '';
  } catch {
    return false;
  }
}

/** A synced URL can verify the local origin. It cannot select a different
 * remote or transport for a fetch, even through Git's insteadOf rewriting. */
export async function matchingOrigin(
  path: string,
  remote: string | null | undefined,
): Promise<string | null> {
  if (!remote || transportRejection(remote, { fromSyncedDefinition: true })) return null;
  try {
    const raw = (await runGit(path, ['config', '--get-all', 'remote.origin.url'])).trim();
    if (!raw || /[\r\n?#]/.test(raw) || transportRejection(raw, { fromSyncedDefinition: true }))
      return null;
    const actual = (await runGit(path, ['remote', 'get-url', 'origin'])).trim();
    return actual === raw && normalizeRemoteUrl(raw) === normalizeRemoteUrl(remote) ? raw : null;
  } catch {
    return null;
  }
}

/** Only the requested object or tracking ref may change. Skip tags, submodules,
 * configured refspecs and FETCH_HEAD so an unrelated Git operation is untouched. */
export async function fetchCheckoutRef(path: string, origin: string, ref: string): Promise<void> {
  if (transportRejection(origin, { fromSyncedDefinition: true }))
    throw new Error('Unsupported checkout origin.');
  await runGit(path, [
    '-c',
    'protocol.allow=never',
    '-c',
    'protocol.https.allow=always',
    '-c',
    'protocol.ssh.allow=always',
    '-c',
    'core.sshCommand=ssh -o BatchMode=yes',
    '-c',
    'http.followRedirects=false',
    'fetch',
    '--quiet',
    '--no-tags',
    '--no-prune',
    '--no-recurse-submodules',
    '--no-write-fetch-head',
    '--no-auto-maintenance',
    '--refmap=',
    '--',
    origin,
    ref,
  ]);
}

async function containsCommit(path: string, commit: string): Promise<boolean> {
  try {
    return (
      (
        await runGit(path, ['--no-replace-objects', 'rev-parse', '--verify', `${commit}^{commit}`])
      ).trim() === commit
    );
  } catch {
    return false;
  }
}

/** A worktree needs the approved object, never a switch/reset of the user's
 * current branch. Fetch only a missing exact pin from a verified origin. */
export async function ensureWorktreeCommit(
  path: string,
  commit: string,
  remote?: string | null,
): Promise<void> {
  if (!FULL_COMMIT.test(commit) || !(await isCheckoutRoot(path)))
    throw new Error('workspace-not-prepared: verify the mapped Git checkout and source commit.');
  if (await containsCommit(path, commit)) return;
  const origin = await matchingOrigin(path, remote);
  if (origin) {
    await withRepoRefLock(path, async () => {
      if (await containsCommit(path, commit)) return;
      // Never surface a private remote, helper output or path in a job report.
      await fetchCheckoutRef(path, origin, commit).catch(() => undefined);
    });
    if (await containsCommit(path, commit)) return;
  }
  throw new Error(
    `workspace-not-prepared: commit ${commit.slice(0, 12)} is missing on the worker. Check its origin and Git access, then make the selected commit available there.`,
  );
}
