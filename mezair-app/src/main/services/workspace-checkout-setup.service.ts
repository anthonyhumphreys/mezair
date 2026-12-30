import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { SYNC_ENTITY_WORKSPACE_DEFINITION, type SyncScope } from '../../shared/sync-mesh.js';
import type {
  SyncedWorkspaceSetup,
  WorkspaceCheckoutPreview,
  WorkspaceCheckoutUpdate,
} from '../../shared/types.js';
import { getDb } from '../db/database.js';
import { acquireCheckpointPaths } from './chat-checkpoint-locks.js';
import { applyVerifiedFastForward, inspectVerifiedFastForward } from './mesh-apply.service.js';
import { runGit, withRepoRefLock } from './mesh-worktree.service.js';
import { getBinding } from './sync-persistence.service.js';
import { getWorkspace, listWorkspaceRepoDefinitions, listWorkspaces } from './workspace.service.js';
import { checkoutBaseName, checkoutFolderMissing } from './workspace-materialization.service.js';
import {
  fetchCheckoutRef,
  FULL_COMMIT,
  isCheckoutRoot,
  matchingOrigin,
} from './workspace-checkout-git.js';

export function syncedWorkspaceSetups(scope: SyncScope): SyncedWorkspaceSetup[] {
  return listWorkspaces()
    .flatMap((workspace) => {
      if (!workspace.syncSelected) return [];
      const binding = getBinding(scope, SYNC_ENTITY_WORKSPACE_DEFINITION, workspace.id);
      if (!binding || binding.quarantineJson !== null) return [];
      const defs = listWorkspaceRepoDefinitions(workspace.id);
      if (!defs.length) return [];
      // Do not carry a folder selection over to another account, epoch, or
      // changed remote. Mapping a repo locally need not invalidate its siblings.
      const scopeKey = createHash('sha256')
        .update(
          JSON.stringify([
            binding.id,
            scope.backendId,
            scope.accountId,
            scope.datasetEpoch,
            defs.map((def) => [def.portableId, def.name, def.remoteUrl, def.defaultBranch]),
          ]),
        )
        .digest('hex');
      return [
        {
          id: workspace.id,
          name: workspace.name,
          scopeKey,
          total: defs.length,
          missing: defs.filter((def) => !def.mappedRepoId).length,
        },
      ];
    })
    .sort(missingFirst);
}

function missingFirst(a: SyncedWorkspaceSetup, b: SyncedWorkspaceSetup): number {
  return Number(b.missing > 0) - Number(a.missing > 0) || a.name.localeCompare(b.name);
}

/** Check only the linked .git entries when listing setup choices. Do not
 * block the main thread on a disconnected drive or scan the user's files.
 * This is a hint. Opening setup verifies the actual Git roots separately. */
export async function inspectSetupFolders(
  rows: SyncedWorkspaceSetup[],
): Promise<SyncedWorkspaceSetup[]> {
  const linked = getDb().prepare(
    `SELECT r.path FROM workspace_repo_definitions d LEFT JOIN repos r ON r.id = d.mapped_repo_id
     WHERE d.workspace_id = ? AND d.mapped_repo_id IS NOT NULL`,
  );
  const checked = await Promise.all(
    rows.map(async (row) => {
      const paths = linked.all(row.id) as { path: string | null }[];
      const available = await Promise.all(
        paths.map(async ({ path }) => {
          if (!path) return false;
          const entry = await lstat(join(path, '.git')).catch(() => null);
          return entry?.isFile() || entry?.isDirectory();
        }),
      );
      return { ...row, missing: row.total - available.filter(Boolean).length };
    }),
  );
  return checked.sort(missingFirst);
}

async function headInfo(path: string): Promise<{ branch?: string; head?: string }> {
  const [ref, head] = await Promise.all([
    runGit(path, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => ''),
    runGit(path, ['--no-replace-objects', 'rev-parse', '--verify', 'HEAD^{commit}']).catch(
      () => '',
    ),
  ]);
  return {
    branch: ref.startsWith('refs/heads/') ? ref.trim().slice('refs/heads/'.length) : undefined,
    head: FULL_COMMIT.test(head.trim()) ? head.trim() : undefined,
  };
}

function interruptedUpdate(repoId: string) {
  return getDb()
    .prepare(
      'SELECT branch, base_commit, target_commit FROM workspace_checkout_updates WHERE repo_id = ?',
    )
    .get(repoId) as { branch: string; base_commit: string; target_commit: string } | undefined;
}

/** Inspect only the selected directory and the expected single-level child
 * names. No tree scan, symlink traversal, network, checkout or folder creation. */
export async function previewWorkspaceCheckouts(
  workspaceId: string,
  destinationRoot?: string,
): Promise<WorkspaceCheckoutPreview[]> {
  const workspace = getWorkspace(workspaceId);
  const defs = listWorkspaceRepoDefinitions(workspaceId);
  let root: string | undefined;
  if (destinationRoot !== undefined) {
    if (
      typeof destinationRoot !== 'string' ||
      !isAbsolute(destinationRoot) ||
      !(await lstat(destinationRoot)).isDirectory()
    )
      throw new Error('Choose an existing checkout folder.');
    root = await realpath(destinationRoot);
  }
  const previews: WorkspaceCheckoutPreview[] = [];
  for (const def of defs) {
    const row: WorkspaceCheckoutPreview = {
      ...def,
      folderName: checkoutBaseName(def.remoteUrl ?? null, def.name, def.portableId),
    };
    previews.push(row);
    if (def.mappedRepoId) {
      row.checkoutPath = workspace.repos.find((repo) => repo.id === def.mappedRepoId)?.path;
      if (!row.checkoutPath || !(await isCheckoutRoot(row.checkoutPath))) {
        row.unavailable = true;
        row.missingPath = !!row.checkoutPath && checkoutFolderMissing(row.checkoutPath);
        row.attention =
          row.missingPath && def.remoteUrl
            ? 'Folder missing. Choose its new location to reconnect this workspace. Other workspaces and files stay as they are.'
            : 'The linked folder is unavailable. Check the path on this device.';
        continue;
      }
      Object.assign(row, await headInfo(row.checkoutPath));
      const intent = interruptedUpdate(def.mappedRepoId);
      if (intent)
        row.attention = `Check Git status before continuing. A previous update on ${intent.branch} (${intent.base_commit.slice(0, 8)} → ${intent.target_commit.slice(0, 8)}) was interrupted.`;
      continue;
    }
    if (!root) continue;
    const child = join(root, row.folderName);
    const entry = await lstat(child).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw new Error('Cannot inspect this folder. Choose a folder you can access.');
    });
    const candidates = defs.length === 1 ? [root] : [];
    if (entry?.isDirectory()) candidates.push(child);
    for (const path of candidates) {
      if ((await isCheckoutRoot(path)) && (await matchingOrigin(path, def.remoteUrl))) {
        row.candidatePath = path;
        Object.assign(row, await headInfo(path));
        break;
      }
    }
    if (entry && !row.candidatePath) row.occupied = true;
  }
  return previews;
}

function mappedRepo(workspaceId: string, portableId: string) {
  const def = listWorkspaceRepoDefinitions(workspaceId).find(
    (item) => item.portableId === portableId,
  );
  const repo = getWorkspace(workspaceId).repos.find((item) => item.id === def?.mappedRepoId);
  if (!repo || !def) throw new Error('Connect the checkout on this device first.');
  return { repoId: repo.id, path: repo.path, remote: def.remoteUrl };
}

function attention(reason: string): WorkspaceCheckoutUpdate {
  return { status: 'attention', reason };
}

async function tracksOrigin(path: string, branch: string): Promise<boolean> {
  const upstream = await runGit(path, [
    'for-each-ref',
    '--format=%(refname)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)',
    `refs/heads/${branch}`,
  ]);
  return (
    upstream.trim() ===
    [
      `refs/heads/${branch}`,
      `refs/remotes/origin/${branch}`,
      'origin',
      `refs/heads/${branch}`,
    ].join('\0')
  );
}

async function trackingTip(path: string, branch: string): Promise<string> {
  const oid = (
    await runGit(path, [
      '--no-replace-objects',
      'rev-parse',
      '--verify',
      `refs/remotes/origin/${branch}^{commit}`,
    ])
  ).trim();
  if (!FULL_COMMIT.test(oid)) throw new Error('Cannot verify the upstream commit.');
  return oid;
}

interface UpdatePlan {
  workspaceId: string;
  portableId: string;
  repoId: string;
  path: string;
  origin: string;
  branch: string;
  baseCommit: string;
  targetCommit: string;
  expires: number;
}
const plans = new Map<string, UpdatePlan>();
const changed = 'The checkout or upstream changed. Check for updates again.';

async function matchesCheckout(plan: UpdatePlan): Promise<boolean> {
  const { repoId, path, remote } = mappedRepo(plan.workspaceId, plan.portableId);
  if (repoId !== plan.repoId || path !== plan.path || !(await isCheckoutRoot(path))) return false;
  const { branch, head } = await headInfo(path);
  return (
    branch === plan.branch &&
    head === plan.baseCommit &&
    (await matchingOrigin(path, remote)) === plan.origin &&
    (await tracksOrigin(path, branch)) &&
    (await trackingTip(path, branch)) === plan.targetCommit
  );
}

async function stillMatches(plan: UpdatePlan): Promise<boolean> {
  // A mapping, remote or ref can disappear while the review is open.
  return matchesCheckout(plan).catch(() => false);
}

/** Explicit user request only. Fetch the current branch's verified tracking
 * ref, never a synced branch preference or a renderer-supplied URL. */
export async function checkWorkspaceCheckoutUpdate(
  workspaceId: string,
  portableId: string,
): Promise<WorkspaceCheckoutUpdate> {
  const { repoId, path, remote } = mappedRepo(workspaceId, portableId);
  return withRepoRefLock(path, async () => {
    for (const [id, plan] of plans)
      if (plan.repoId === repoId || plan.expires < Date.now()) plans.delete(id);
    if (!(await isCheckoutRoot(path))) return attention('The linked checkout is unavailable.');
    const origin = await matchingOrigin(path, remote);
    if (!origin) return attention('Verify that origin matches the workspace HTTPS or SSH remote.');
    const { branch, head: baseCommit } = await headInfo(path);
    if (!branch || !baseCommit)
      return attention('Check out a local branch with a commit before updating.');
    if (!(await tracksOrigin(path, branch)))
      return attention(`Set the upstream of ${branch} to origin/${branch} in Git before updating.`);
    const input = { repoPath: path, expectedBranch: branch, baseCommit };
    const clean = await inspectVerifiedFastForward({ ...input, targetCommit: baseCommit });
    if (clean.status === 'attention') return attention(clean.reason);
    const intent = interruptedUpdate(repoId);
    if (intent) {
      if (
        intent.branch !== branch ||
        ![intent.target_commit, intent.base_commit].includes(baseCommit)
      ) {
        return attention(
          `Check the interrupted update on ${intent.branch}. Verify its original or target commit in Git before continuing.`,
        );
      }
      // Only a fresh, explicit check of the clean original or target state
      // reconciles an interrupted update. Never replay the write on startup.
      getDb()
        .prepare(
          'DELETE FROM workspace_checkout_updates WHERE repo_id = ? AND branch = ? AND target_commit = ?',
        )
        .run(repoId, branch, intent.target_commit);
    }
    try {
      await fetchCheckoutRef(path, origin, `refs/heads/${branch}:refs/remotes/origin/${branch}`);
    } catch {
      return attention(
        `Could not fetch origin/${branch}. Check Git access and that the branch still exists.`,
      );
    }
    const targetCommit = await trackingTip(path, branch);
    const plan = {
      workspaceId,
      portableId,
      repoId,
      path,
      origin,
      branch,
      baseCommit,
      targetCommit,
      expires: Date.now() + 10 * 60_000,
    };
    if (!(await stillMatches(plan))) return attention(changed);
    if (baseCommit === targetCommit) {
      return { status: 'current', head: baseCommit, branch };
    }
    const counts = (
      await runGit(path, [
        '--no-replace-objects',
        'rev-list',
        '--left-right',
        '--count',
        `${baseCommit}...${targetCommit}`,
      ])
    )
      .trim()
      .split(/\s+/)
      .map(Number);
    if (counts[0] > 0)
      return attention(
        counts[1] > 0
          ? 'This branch and its upstream have diverged. Reconcile them in Git.'
          : 'This branch has local commits ahead of its upstream. Nothing was pushed.',
      );
    const inspection = await inspectVerifiedFastForward({ ...input, targetCommit });
    if (inspection.status !== 'ready')
      return attention(inspection.status === 'attention' ? inspection.reason : changed);
    const planId = randomUUID();
    plans.set(planId, plan);
    return { status: 'behind', planId, branch, baseCommit, targetCommit, count: counts[1] };
  });
}

/** Consume a short-lived main-issued plan once, and recheck its exact mapping,
 * ref, upstream, base and target while holding the shared Git/checkpoint locks. */
export async function applyWorkspaceCheckoutUpdate(
  workspaceId: string,
  portableId: string,
  planId: string,
  assertCanUpdate: (path: string) => void,
): Promise<WorkspaceCheckoutUpdate> {
  const plan = plans.get(planId);
  if (!plan || plan.workspaceId !== workspaceId || plan.portableId !== portableId)
    return attention(changed);
  plans.delete(planId);
  return withRepoRefLock(plan.path, async () => {
    const release = acquireCheckpointPaths([plan.path]);
    try {
      if (plan.expires < Date.now() || !(await stillMatches(plan))) return attention(changed);
      assertCanUpdate(plan.path);
      await applyVerifiedFastForward({
        repoPath: plan.path,
        expectedBranch: plan.branch,
        baseCommit: plan.baseCommit,
        targetCommit: plan.targetCommit,
        onPrepared: async (intent) => {
          if (!(await stillMatches(plan))) throw new Error(changed);
          assertCanUpdate(plan.path);
          getDb()
            .prepare(
              `INSERT INTO workspace_checkout_updates
            (repo_id, branch, base_commit, target_commit, started_at) VALUES (?, ?, ?, ?, ?)`,
            )
            .run(
              plan.repoId,
              intent.branch,
              intent.baseCommit,
              intent.targetCommit,
              intent.startedAt,
            );
        },
      });
      getDb().prepare('DELETE FROM workspace_checkout_updates WHERE repo_id = ?').run(plan.repoId);
      return { status: 'updated', branch: plan.branch, head: plan.targetCommit };
    } finally {
      release();
    }
  });
}
