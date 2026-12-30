import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { MeshJob } from '../../../cloud/contract/jobs.js';
import type { SyncScope } from '../../shared/sync-mesh.js';
import { allocateAttemptWorktrees, runGit } from './mesh-worktree.service.js';
import { isCheckoutRoot } from './workspace-checkout-git.js';

export interface RemoteSessionCheckout {
  repositoryId: string;
  path: string;
  mappedRepoId: string | null;
  /** Present only on an isolated ordinary device chat. */
  isolated?: { source: string; key: string; base: string; sharedRefs?: boolean };
}

/** A source cannot select a filesystem path or resume a different device's
 * tree. The authenticated job and task session lifetime define the identity. */
export function deviceCheckoutKey(scope: SyncScope, job: MeshJob): string | undefined {
  const { inputs, repositories, workspaceDefinitionRevision, provider } = job.inputManifest;
  if (
    typeof inputs.authMode !== 'string' ||
    !['target-local', 'codex-account', 'codex-host-auth', 'openai-api-key'].includes(
      inputs.authMode,
    ) ||
    inputs.handoffId !== undefined ||
    inputs.checkoutId !== undefined ||
    typeof inputs.authSessionId !== 'string' ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(inputs.authSessionId)
  )
    return undefined;
  return createHash('sha256')
    .update(
      JSON.stringify([
        scope.backendId,
        scope.accountId,
        scope.datasetEpoch,
        job.sourceEnrollmentId,
        job.targetEnrollmentId,
        inputs.workspaceId,
        inputs.authSessionId,
        inputs.authMode,
        provider,
        workspaceDefinitionRevision,
        repositories.map(({ repositoryId, commit }) => [repositoryId, commit]),
      ]),
    )
    .digest('hex')
    .slice(0, 32);
}

export async function checkoutHasEdits(path: string): Promise<boolean> {
  return (
    (
      await runGit(path, [
        '--no-optional-locks',
        'status',
        '--porcelain',
        '--untracked-files=normal',
        '--ignore-submodules=none',
      ])
    ).length > 0
  );
}

function sessionRoot(dataDir: string, key: string): string {
  return join(dataDir, 'mesh-chat-worktrees', key);
}

/** Isolate the whole workspace when one repository is busy. A provider's
 * common working directory must never expand to the user's home or drive. */
export async function isolateDeviceChat(
  dataDir: string,
  key: string,
  sources: Array<{
    repositoryId: string;
    sourcePath: string;
    mappedRepoId: string;
    commit: string;
  }>,
): Promise<RemoteSessionCheckout[]> {
  const parent = join(dataDir, 'mesh-chat-worktrees');
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (!(await lstat(parent)).isDirectory())
    throw new Error('provider-session-checkout-outside-managed-root');
  const rootDir = sessionRoot(dataDir, key);
  // A collision must not silently reuse or reset another session's work.
  const stores =
    sources.length > 1
      ? await Promise.all(sources.map((source) => gitCommonDir(source.sourcePath)))
      : [];
  const repositories = sources.map((source, index) => ({
    ...source,
    repositoryId: 'repo' + index,
    sharedRefs: stores.slice(0, index).some((store) => relative(store, stores[index]) === ''),
  }));
  await mkdir(rootDir, { mode: 0o700 });
  const trees = await allocateAttemptWorktrees({
    rootDir,
    attemptId: key,
    branchPrefix: 'mesh/chat',
    repositories,
  });
  return trees.map((tree, index) => ({
    repositoryId: sources[index].repositoryId,
    mappedRepoId: sources[index].mappedRepoId,
    path: tree.worktreePath,
    isolated: {
      source: tree.sourcePath,
      key,
      base: tree.baseCommit,
      sharedRefs: repositories[index].sharedRefs,
    },
  }));
}

async function gitCommonDir(path: string) {
  return realpath(resolve(path, (await runGit(path, ['rev-parse', '--git-common-dir'])).trim()));
}

export async function verifyDeviceChatTree(
  checkout: RemoteSessionCheckout,
  dataDir: string,
  index: number,
  key?: string,
): Promise<void> {
  const { path, isolated } = checkout;
  if (
    !isolated ||
    !key ||
    key !== isolated.key ||
    path !== join(sessionRoot(dataDir, key), `${index}-repo${index}`) ||
    !(await lstat(join(dataDir, 'mesh-chat-worktrees'))).isDirectory() ||
    !(await lstat(sessionRoot(dataDir, key))).isDirectory() ||
    !(await lstat(path)).isDirectory() ||
    !(await isCheckoutRoot(path)) ||
    !(await isCheckoutRoot(isolated.source)) ||
    relative(await gitCommonDir(path), await gitCommonDir(isolated.source)) !== '' ||
    (await runGit(path, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => '')).trim() !==
      `refs/heads/mesh/chat/${key}${isolated.sharedRefs ? '-' + index : ''}`
  )
    throw new Error('provider-session-checkout-mismatch');
}
