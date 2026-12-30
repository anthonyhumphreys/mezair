import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FolderSearch, LayoutDashboard } from 'lucide-react';
import { WorkspaceSetupPanel } from './WorkspaceSetupPanel';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { ReposView } from '../repos/ReposView';
import { Button } from '../ui';
import { InlineNotice, ViewHeader } from '../layout/ViewScaffold';
import {
  OverviewBoard,
  OverviewHeaderActions,
  overviewLayoutLabel,
} from '../overview/OverviewBoard';
import { plural } from '../overview/overview-format';
import { useOverviewBoard } from '../overview/useOverviewBoard';
import { LibraryView } from '../library/LibraryView';
import { ViewTabs } from '../library/ViewTabs';
import { resolveWorkspaceTab, WORKSPACE_TABS as TABS, type WorkspaceTab } from './workspace-tabs';
import {
  WORKSPACE_LIBRARY_PATH,
  WORKSPACE_REPOSITORIES_PATH,
} from '../../utils/sidebar-navigation';

/**
 * WS2: workspace home at `/workspace`.
 *
 * ANV-51: Overview (default), Repositories and Library are sibling tabs.
 * The repositories management surface (list, detail, readiness strip,
 * add/remove) keeps its behaviour under `?view=repositories`; a `repo`
 * query param also opens it so Activity links land on the right detail,
 * and `/workspace/repos/:repoId/health|setup/…` opens a repo's Health or
 * Setup section (spec §12). The Library (`?view=library`) lists artifacts,
 * reports and repo knowledge across the workspace (spec §10).
 * The workspace-scoped header carries the workspace name, the truthful
 * status label, and (WS3) a needs-checkout banner when synced repo
 * definitions haven't been mapped to local checkouts on this device.
 *
 * `/repos` keeps rendering `ReposView` standalone for compatibility.
 */
export function WorkspaceView() {
  const { activeWorkspace, featureAvailability, refreshWorkspaces, repos } = useWorkspace();
  const [searchParams] = useSearchParams();
  const { repoId: routeRepoId } = useParams<{ repoId?: string }>();
  const navigate = useNavigate();
  const tab = resolveWorkspaceTab(searchParams, routeRepoId);

  const selectTab = (next: WorkspaceTab) => {
    if (next === tab) return;
    navigate(
      next === 'repositories'
        ? WORKSPACE_REPOSITORIES_PATH
        : next === 'library'
          ? WORKSPACE_LIBRARY_PATH
          : '/workspace',
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {tab === 'overview' && activeWorkspace ? (
        <WorkspaceOverview
          key={activeWorkspace.id}
          workspaceId={activeWorkspace.id}
          title={activeWorkspace.name}
          repoCount={repos.length}
          statusLabel={featureAvailability.statusLabel}
          tabs={<WorkspaceTabs tab={tab} onSelect={selectTab} />}
          onChanged={() => void refreshWorkspaces()}
        />
      ) : (
        <>
          <ViewHeader
            icon={LayoutDashboard}
            eyebrow={<WorkspaceBreadcrumb />}
            title={activeWorkspace?.name ?? 'Workspace'}
            meta={<StatusChip label={featureAvailability.statusLabel} />}
            className="border-b-0 pb-0"
          />
          <WorkspaceTabs tab={tab} onSelect={selectTab} />
          <NeedsCheckoutBanner onChanged={() => void refreshWorkspaces()} />
          {tab === 'library' ? (
            <div
              role="tabpanel"
              aria-labelledby="workspace-tab-library"
              className="flex min-h-0 flex-1 flex-col"
            >
              <LibraryView />
            </div>
          ) : (
            /* Repositories section — the workspace's management surface. */
            <div
              role="tabpanel"
              aria-labelledby="workspace-tab-repositories"
              className="min-h-0 flex-1"
            >
              <ReposView />
            </div>
          )}
        </>
      )}
    </div>
  );
}

function WorkspaceOverview({
  workspaceId,
  title,
  repoCount,
  statusLabel,
  tabs,
  onChanged,
}: {
  workspaceId: string;
  title: string;
  repoCount: number;
  statusLabel: string;
  tabs: React.ReactNode;
  onChanged: () => void;
}) {
  const board = useOverviewBoard({ kind: 'workspace', workspaceId });
  return (
    <>
      <ViewHeader
        icon={LayoutDashboard}
        eyebrow={<WorkspaceBreadcrumb />}
        title={board.editing ? 'Customise overview' : title}
        meta={board.editing ? undefined : <StatusChip label={statusLabel} />}
        description={
          board.editing
            ? `${title} · ${overviewLayoutLabel(board)}`
            : `Overview of ${plural(repoCount, 'repository', 'repositories')} · ${overviewLayoutLabel(board)}`
        }
        actions={<OverviewHeaderActions board={board} />}
        className="border-b-0 pb-0"
      />
      {tabs}
      <NeedsCheckoutBanner onChanged={onChanged} />
      <OverviewBoard board={board} />
    </>
  );
}

/** Every workspace page sits under Home (all workspaces); say so and link back. */
function WorkspaceBreadcrumb() {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex items-center gap-1.5">
        <li>
          <Link
            to="/overview"
            className="rounded-sm hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
          >
            Home
          </Link>
        </li>
        <li aria-hidden="true">/</li>
        <li aria-current="page">Workspace</li>
      </ol>
    </nav>
  );
}

function StatusChip({ label }: { label: string }) {
  return (
    <span className="rounded-md bg-bg-tertiary px-2 py-0.5 text-xs capitalize text-text-tertiary">
      {label.replace('-', ' ')}
    </span>
  );
}

function WorkspaceTabs({
  tab,
  onSelect,
}: {
  tab: WorkspaceTab;
  onSelect: (tab: WorkspaceTab) => void;
}) {
  return (
    <div className="shrink-0 border-b border-border bg-bg-secondary/45 px-5">
      <ViewTabs
        tabs={TABS}
        value={tab}
        onChange={onSelect}
        label="Workspace views"
        idPrefix="workspace-tab"
      />
    </div>
  );
}

function NeedsCheckoutBanner({ onChanged }: { onChanged: () => void }) {
  const { activeWorkspace } = useWorkspace();
  const [missing, setMissing] = useState(0);
  const [review, setReview] = useState(false);
  useEffect(() => {
    let current = true;
    setMissing(0);
    if (activeWorkspace?.definitionState === 'needs-setup') {
      void window.mezair.workspace
        .repoDefinitions(activeWorkspace.id)
        .then((defs) => {
          if (current) setMissing(defs.filter((def) => !def.mappedRepoId).length);
        })
        .catch(() => undefined);
    }
    return () => {
      current = false;
    };
  }, [activeWorkspace]);
  if (!activeWorkspace) return null;
  return (
    <>
      {missing > 0 && (
        <div className="border-b border-warning/25 bg-warning/5 px-4 py-3">
          <InlineNotice tone="warning" className="border-0 bg-transparent p-0">
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-medium text-text-primary">
                {missing}{' '}
                {missing === 1 ? 'repository needs a checkout' : 'repositories need checkouts'} on
                this device.
              </p>
              <Button variant="secondary" size="sm" onClick={() => setReview(true)}>
                <FolderSearch size={14} aria-hidden /> Set up checkouts
              </Button>
            </div>
          </InlineNotice>
        </div>
      )}
      {review && (
        <WorkspaceSetupPanel
          key={activeWorkspace.id}
          workspaceId={activeWorkspace.id}
          workspaceName={activeWorkspace.name}
          onClose={() => setReview(false)}
          onChanged={onChanged}
        />
      )}
    </>
  );
}
