import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, FolderGit2 } from 'lucide-react';
import type { SyncedWorkspaceSetup } from '../../../shared/types';
import { Button } from '../ui/Button';
import { WorkspaceSetupPanel } from '../workspace/WorkspaceSetupPanel';

/** Mounted only after unlocking this account and enabling Sync. The first
 * pull can finish after sign-in. Keep an open review stable across polls. */
export function SyncedWorkspaceCheckouts({ lastPullAt }: { lastPullAt: string | null }) {
  const [workspaces, setWorkspaces] = useState<SyncedWorkspaceSetup[]>();
  const [review, setReview] = useState<string>();
  const [error, setError] = useState(false);
  const version = useRef(0);
  const previous = useRef('');
  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const next = await window.mezair.workspace.syncedSetups();
      if (request !== version.current) return;
      setError(false);
      const signature = JSON.stringify(next);
      if (signature !== previous.current) {
        setWorkspaces(next);
        if (next.length || previous.current)
          window.dispatchEvent(new Event('mezair:workspaces-changed'));
        previous.current = signature;
      }
    } catch {
      if (request === version.current) setError(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    return () => {
      version.current++;
    };
  }, [lastPullAt, refresh]);

  const active = workspaces?.find((row) => row.scopeKey === review);
  if (!error && !workspaces?.length && lastPullAt) return null;
  return (
    <section aria-label="Workspace checkouts" className="space-y-2 border-t border-border pt-3">
      <h3 className="text-sm font-medium text-text-primary">Workspaces on this device</h3>
      {error ? (
        <p role="alert" className="text-xs text-warning">
          Could not load your workspaces.{' '}
          <Button size="sm" variant="secondary" onClick={() => void refresh()}>
            Retry
          </Button>
        </p>
      ) : !workspaces?.length ? (
        <p role="status" className="text-xs text-text-secondary">
          Waiting for the first Sync update. You can return here in Settings → Sync &amp; Mesh.
        </p>
      ) : (
        <>
          <p className="text-xs leading-5 text-text-secondary">
            Choose where each workspace lives. Connect existing repositories or clone new copies.
            You can finish later in Settings → Sync &amp; Mesh.
          </p>
          <ul className="divide-y divide-border">
            {workspaces.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-2 py-2">
                {row.missing ? (
                  <FolderGit2 aria-hidden size={15} className="text-text-secondary" />
                ) : (
                  <Check aria-hidden size={15} className="text-success" />
                )}
                <div className="min-w-24 flex-1">
                  <p className="break-words text-sm font-medium text-text-primary">{row.name}</p>
                  <p className="text-xs text-text-secondary">
                    {row.total - row.missing} of {row.total} connected
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setReview(row.scopeKey)}
                  aria-label={`${row.missing ? 'Set up' : 'Manage'} checkouts for ${row.name}`}
                >
                  {row.missing ? 'Set up' : 'Manage'}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {active && (
        <WorkspaceSetupPanel
          key={active.scopeKey}
          workspaceId={active.id}
          workspaceName={active.name}
          scopeKey={active.scopeKey}
          onChanged={refresh}
          onClose={() => setReview(undefined)}
        />
      )}
    </section>
  );
}
