import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, FolderGit2, FolderOpen, GitBranch, Loader2, X } from 'lucide-react';
import type {
  WorkspaceCheckoutPreview,
  WorkspaceCheckoutUpdate,
  WorkspaceMaterializationOpSummary,
} from '../../../shared/types';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';

interface WorkspaceSetupPanelProps {
  workspaceId: string;
  workspaceName: string;
  scopeKey?: string;
  onClose: () => void;
  onChanged?: () => void;
}

export function checkoutFailure(reason?: string): string {
  switch (reason) {
    case 'auth-failed':
      return 'Git could not sign in. Check your Git credentials on this device and retry.';
    case 'remote-divergence':
      return 'The origin differs from this workspace. Choose a matching checkout or clone a separate copy.';
    case 'not-a-git-repo':
      return 'Choose the top level of an existing Git checkout.';
    case 'definition-changed':
      return 'The workspace mapping changed. Review the current folders and try again.';
    case 'unsupported-lfs':
    case 'unsupported-submodules':
    case 'unsupported-shallow':
      return 'Set up this repository in Git, then connect its existing folder.';
    case 'embedded-credentials-rejected':
    case 'local-remote-rejected':
    case 'transport-not-approved':
    case 'remote-helper-rejected':
      return 'Use an HTTPS or SSH remote without embedded credentials.';
    default:
      return reason
        ? `Setup stopped (${reason.replaceAll('-', ' ')}).`
        : 'Setup stopped. Check Git access and try again.';
  }
}

function UpdateResult({ update }: { update: WorkspaceCheckoutUpdate }) {
  if (update.status === 'attention') return <p className="text-warning">{update.reason}</p>;
  if (update.status === 'behind') {
    return (
      <p className="break-words text-text-primary">
        {update.count} {update.count === 1 ? 'commit' : 'commits'} behind origin/{update.branch}
        <span className="ml-2 whitespace-nowrap font-mono text-text-secondary">
          {update.baseCommit.slice(0, 8)} → {update.targetCommit.slice(0, 8)}
        </span>
      </p>
    );
  }
  return (
    <p className="text-success">
      {update.status === 'updated' ? 'Updated' : 'Up to date'} with origin/{update.branch}
    </p>
  );
}

function notifyWorkspacesChanged() {
  window.dispatchEvent(new Event('mezair:workspaces-changed'));
}

/** The same local-only review is used during sign-in and from workspace or chat. */
export function WorkspaceSetupPanel({
  workspaceId,
  workspaceName,
  scopeKey,
  onClose,
  onChanged = notifyWorkspacesChanged,
}: WorkspaceSetupPanelProps) {
  const [root, setRoot] = useState<string>();
  const [rows, setRows] = useState<WorkspaceCheckoutPreview[]>();
  const [ops, setOps] = useState<WorkspaceMaterializationOpSummary[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [updates, setUpdates] = useState<Record<string, WorkspaceCheckoutUpdate>>({});
  const sequence = useRef(0);

  const refresh = useCallback(
    async (folder?: string) => {
      const request = ++sequence.current;
      const [preview, materialization] = await Promise.all([
        window.mezair.workspace.previewCheckouts(workspaceId, folder, scopeKey),
        window.mezair.workspace.materializationOps(workspaceId),
      ]);
      if (request !== sequence.current) return;
      setRoot(folder);
      setRows(preview);
      setUpdates((previous) =>
        Object.fromEntries(
          preview.flatMap((row) => {
            const update = previous[row.portableId];
            if (!update || !row.mappedRepoId || row.unavailable) return [];
            if (
              update.status !== 'attention' &&
              (update.branch !== row.branch ||
                (update.status === 'behind' ? update.baseCommit : update.head) !== row.head)
            )
              return [];
            return [[row.portableId, update]];
          }),
        ),
      );
      setOps(materialization);
    },
    [workspaceId, scopeKey],
  );

  function report(err: unknown) {
    setError(err instanceof Error ? err.message : 'Could not read the checkout. Try again.');
  }

  useEffect(() => {
    void refresh().catch(report);
    return () => {
      sequence.current++;
    };
  }, [refresh]);

  const running = ops.some((op) => op.state === 'running');
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => void refresh(root).then(onChanged).catch(report), 1500);
    return () => clearTimeout(timer);
  }, [ops, running, root, refresh, onChanged]);

  const missing = rows?.filter((row) => !row.mappedRepoId) ?? [];
  const mapped = rows?.filter((row) => row.mappedRepoId && !row.unavailable) ?? [];
  const matches = missing.filter((row) => row.candidatePath);
  const fresh = missing.filter((row) => row.remoteUrl && !row.candidatePath);
  const disabled = !!busy || running;
  const perform = async (label: string, work: () => Promise<void>) => {
    if (disabled) return;
    setBusy(label);
    setError(undefined);
    try {
      await work();
    } catch (err) {
      report(err);
    } finally {
      setBusy(undefined);
    }
  };
  const chooseRoot = () =>
    perform('Looking for matching checkouts…', async () => {
      const folder = await window.mezair.repo.selectDirectory();
      if (folder) await refresh(folder);
    });

  const connect = (selected: WorkspaceCheckoutPreview[], pick = false) =>
    perform('Connecting checkouts…', async () => {
      const failures: string[] = [];
      try {
        for (const row of selected) {
          const path = pick ? await window.mezair.repo.selectDirectory() : row.candidatePath;
          if (!path) continue;
          const replace =
            row.missingPath && row.mappedRepoId
              ? { replaceMissingRepoId: row.mappedRepoId }
              : undefined;
          const result = await window.mezair.workspace.linkRepo(
            workspaceId,
            row.portableId,
            path,
            replace,
            scopeKey,
          );
          if (result.status !== 'linked') {
            const reason = result.status === 'divergence' ? 'remote-divergence' : result.error;
            failures.push(`${row.name} — ${checkoutFailure(reason)}`);
          } else if (replace && scopeKey) {
            notifyWorkspacesChanged();
          }
        }
        if (failures.length) setError(failures.join('\n'));
      } finally {
        onChanged();
        await refresh(root);
      }
    });

  const clone = (selected: WorkspaceCheckoutPreview[]) =>
    perform('Cloning repositories…', async () => {
      if (!root) return;
      const result = await window.mezair.workspace.startClone(
        {
          workspaceId,
          destinationRoot: root,
          repos: selected.map(({ portableId }) => ({ portableId })),
        },
        scopeKey,
      );
      const failures = result.repos
        .filter((repo) => repo.reason)
        .map(
          (repo) =>
            `${selected.find((row) => row.portableId === repo.portableId)?.name ?? 'Repository'} — ${checkoutFailure(repo.reason)}`,
        );
      if (failures.length) setError(failures.join('\n'));
      onChanged();
      await refresh(root);
    });

  const check = (selected: WorkspaceCheckoutPreview[]) =>
    perform('Checking upstream branches…', async () => {
      for (const { portableId } of selected) {
        const result = await window.mezair.workspace.checkUpdate(workspaceId, portableId, scopeKey);
        setUpdates((prev) => ({ ...prev, [portableId]: result }));
      }
      await refresh(root);
    });

  const apply = (portableId: string, planId: string) =>
    perform('Updating the reviewed branch…', async () => {
      try {
        const result = await window.mezair.workspace.applyUpdate(
          workspaceId,
          portableId,
          planId,
          scopeKey,
        );
        setUpdates((prev) => ({ ...prev, [portableId]: result }));
        onChanged();
      } catch (err) {
        setUpdates((prev) => ({
          ...prev,
          [portableId]: {
            status: 'attention',
            reason: 'Check Git status and check for updates again.',
          },
        }));
        throw err;
      } finally {
        await refresh(root);
      }
    });

  return (
    <Dialog
      open
      size="xl"
      className="relative"
      title={<span className="block break-all pr-10">{workspaceName}</span>}
      description="Checkouts on this device"
      onClose={onClose}
      closeOnOverlayClick={!disabled}
      footer={
        <Button variant="secondary" size="sm" onClick={onClose}>
          {rows && mapped.length === rows.length ? 'Done' : 'Finish later'}
        </Button>
      }
    >
      <Button
        variant="ghost"
        size="sm"
        className="absolute right-4 top-4"
        aria-label="Close checkout setup"
        onClick={onClose}
      >
        <X size={16} />
      </Button>
      {!rows && !error && (
        <p className="mt-4 text-sm text-text-secondary" role="status">
          Loading repositories…
        </p>
      )}
      {rows?.length === 0 && (
        <p className="mt-4 text-sm text-text-secondary">
          No repository definitions yet. Check Sync and return when the workspace is ready.
        </p>
      )}
      {missing.length > 0 && (
        <div className="mt-5 space-y-2">
          <p className="text-sm text-text-secondary">
            Choose a folder for this workspace. Mezair checks for matching Git repositories before
            you decide what to connect or clone.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={root ? 'secondary' : 'primary'}
              size="sm"
              onClick={() => void chooseRoot()}
              disabled={disabled}
            >
              <FolderOpen size={14} aria-hidden /> {root ? 'Change folder' : 'Choose folder'}
            </Button>
            {root && (
              <span
                className="min-w-0 flex-1 break-all font-mono text-xs text-text-secondary"
                dir="auto"
              >
                {root}
              </span>
            )}
          </div>
          {root && (matches.length > 1 || fresh.length > 1) && (
            <div className="flex flex-wrap gap-2">
              {matches.length > 1 && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => void connect(matches)}
                >
                  Connect {matches.length} matches
                </Button>
              )}
              {fresh.length > 1 && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => void clone(fresh)}
                >
                  Clone {fresh.length} repositories
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {mapped.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p className="min-w-48 flex-1 text-xs leading-5 text-text-secondary">
            Checking fetches the current branch from origin. You review each fast-forward. Local
            changes and other branches stay in place.
          </p>
          {mapped.length > 1 && (
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled}
              onClick={() => void check(mapped)}
            >
              Check all
            </Button>
          )}
        </div>
      )}
      {disabled && (
        <div className="mt-4 flex items-center gap-2 text-xs text-text-secondary" role="status">
          <Loader2 size={14} className="animate-spin" aria-hidden />
          {busy ?? 'Finishing checkout setup…'}
        </div>
      )}
      {error && (
        <div className="mt-3 whitespace-pre-line break-words text-sm text-error" role="alert">
          {error}
        </div>
      )}
      <ul className="mt-4 divide-y divide-border border-y border-border">
        {rows?.map((row) => {
          const path = row.checkoutPath ?? row.candidatePath;
          const update = updates[row.portableId];
          const stage = ops[0]?.repos.find((repo) => repo.portableId === row.portableId);
          return (
            <li key={row.portableId} className="space-y-2 py-3 text-xs text-text-secondary">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {row.mappedRepoId && !row.unavailable ? (
                  <Check aria-hidden size={15} className="text-success" />
                ) : (
                  <FolderGit2 aria-hidden size={15} />
                )}
                <span className="min-w-0 break-all text-sm font-medium text-text-primary">
                  {row.name}
                </span>
                <span className="ml-auto">
                  {row.missingPath
                    ? 'Folder missing'
                    : row.unavailable
                      ? 'Unavailable'
                      : row.mappedRepoId
                        ? 'Connected'
                        : row.candidatePath
                          ? 'Matching origin'
                          : 'Needs checkout'}
                </span>
              </div>
              <p className="break-all font-mono">
                {path ?? row.remoteUrl ?? 'Choose a local checkout'}
              </p>
              {path ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <GitBranch aria-hidden size={13} />
                  <span className="break-all">
                    {row.branch ?? (row.head ? 'Detached HEAD' : 'Branch unavailable')}
                  </span>
                  {row.head && <span className="font-mono">{row.head.slice(0, 8)}</span>}
                  {row.defaultBranch && row.defaultBranch !== row.branch && (
                    <span className="break-all text-text-tertiary">
                      Workspace default · {row.defaultBranch}
                    </span>
                  )}
                </div>
              ) : root && row.remoteUrl ? (
                <p className="break-all">
                  {row.occupied
                    ? 'Folder in use. A new copy will get a separate name.'
                    : `New folder · ${row.folderName}`}
                  {row.defaultBranch ? ` · ${row.defaultBranch}` : ''}
                </p>
              ) : null}
              {row.attention && <p className="text-warning">{row.attention}</p>}
              {update && (
                <div role="status" className="break-words">
                  <UpdateResult update={update} />
                </div>
              )}
              {!row.mappedRepoId && stage?.reason && !error && (
                <p className="text-warning">{checkoutFailure(stage.reason)}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {row.missingPath ? (
                  row.remoteUrl && (
                    <Button size="sm" disabled={disabled} onClick={() => void connect([row], true)}>
                      Locate moved checkout
                    </Button>
                  )
                ) : row.unavailable ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={disabled}
                    onClick={() => void refresh(root).catch(report)}
                  >
                    Check folder again
                  </Button>
                ) : row.mappedRepoId ? (
                  <>
                    {update?.status === 'behind' && (
                      <Button
                        size="sm"
                        disabled={disabled}
                        onClick={() => void apply(row.portableId, update.planId)}
                      >
                        Fast-forward {update.branch}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={disabled}
                      onClick={() => void check([row])}
                    >
                      Check for updates
                    </Button>
                  </>
                ) : (
                  <>
                    {row.candidatePath && (
                      <Button size="sm" disabled={disabled} onClick={() => void connect([row])}>
                        Connect existing
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={disabled}
                      onClick={() => void connect([row], true)}
                    >
                      {row.candidatePath ? 'Choose another checkout' : 'Link existing folder'}
                    </Button>
                    {root && row.remoteUrl && (
                      <Button
                        size="sm"
                        variant={row.candidatePath ? 'ghost' : 'secondary'}
                        disabled={disabled}
                        onClick={() => void clone([row])}
                      >
                        {row.candidatePath || row.occupied ? 'Clone separately' : 'Clone here'}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
