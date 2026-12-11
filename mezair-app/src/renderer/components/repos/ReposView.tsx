import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Code, Plus } from 'lucide-react';
import type {
  RepoInfo,
  RepoMapRefreshMode,
  RepoMapStatus,
  RepoSummary,
} from '../../../shared/types';
import { RepoList } from './RepoList';
import { RepoDetail } from './RepoDetail';
import { useWorkspace, repoIsMapped } from '../../contexts/WorkspaceContext';
import { useRepoIndex } from '../../contexts/RepoIndexContext';
import { AddRepositoriesDialog } from '../shared/AddRepositoriesDialog';
import { WorkspaceReadinessStrip } from '../workspace/WorkspaceReadinessStrip';
import { Button } from '../ui';
import { EmptyState, InlineNotice, ViewHeader } from '../layout/ViewScaffold';
import { ViewTabs } from '../library/ViewTabs';
import { RepoHealthPanel } from './RepoHealthPanel';
import { RepoSetupPanel } from './RepoSetupPanel';
import {
  HEALTH_HINT_LABELS,
  REPO_SECTIONS,
  resolveRepoSection,
  resolveRepoSelection,
} from './repo-sections';
import { repoDetailPath, type RepoDetailSection } from '../../utils/sidebar-navigation';

/**
 * Repository management surface — mounted under `/workspace` (as the
 * repositories section) and kept on `/repos` for compatibility (WS2).
 *
 * Indexing state comes from `RepoIndexContext` (1.3): no local polling, no
 * `indexingRepoIds`, no `indexProgressMap`, no Force Re-index.
 */
export function ReposView() {
  const { repos, refreshWorkspaces } = useWorkspace();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const {
    repoId: routeRepoId,
    section: routeSection,
    tab: routeTab,
  } = useParams<{ repoId?: string; section?: string; tab?: string }>();
  const selectedRepoId = routeRepoId ?? searchParams.get('repo');
  const selectedRepo = resolveRepoSelection(repos, selectedRepoId);
  const destination = resolveRepoSection(routeSection, routeTab, searchParams);
  const { hint } = destination;
  const { section, tab } = selectedRepo && !selectedRepoId && hint ? hint : destination;
  const [showAddDialog, setShowAddDialog] = useState(false);

  const handleRepoSelection = (repo: RepoInfo) => {
    if (selectedRepoId === repo.id) return;
    // Keep the open section (or the redirect hint) when switching repos.
    if (section !== 'overview') {
      navigate(repoDetailPath(repo.id, section, tab));
      return;
    }
    if (hint) {
      navigate(repoDetailPath(repo.id, hint.section, hint.tab));
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.set('repo', repo.id);
    setSearchParams(next);
  };

  const selectSection = (next: RepoDetailSection) => {
    if (!selectedRepo || next === section) return;
    navigate(repoDetailPath(selectedRepo.id, next, tab));
  };

  return (
    <>
      <div className="flex h-full min-h-0 flex-col">
        <ViewHeader
          icon={Code}
          title="Repositories"
          meta={
            <span className="rounded-md bg-bg-tertiary px-2 py-0.5 text-xs tabular-nums text-text-tertiary">
              {repos.length}
            </span>
          }
          actions={
            <Button variant="primary" size="sm" onClick={() => setShowAddDialog(true)}>
              <Plus size={14} aria-hidden="true" />
              Add repositories
            </Button>
          }
        />

        {/* 1.4: persistent readiness strip — tier dots, combined progress,
            Stop/Retry, expandable history. Mounted under the header. */}
        <WorkspaceReadinessStrip />

        <div className="flex min-h-0 flex-1">
          {/* Left panel — repo list */}
          {repos.length > 0 && (
            <div className="w-48 shrink-0 overflow-auto border-r border-border-subtle bg-bg-secondary/35 p-2 lg:w-56 lg:p-3 xl:w-72">
              <RepoList
                repos={repos}
                selectedRepoId={selectedRepo?.id ?? null}
                onSelect={handleRepoSelection}
              />
            </div>
          )}

          {/* Right panel — repo detail: Overview | Health | Setup (spec §12). */}
          <div className="flex min-w-0 flex-1 flex-col">
            {selectedRepo ? (
              <>
                <div className="flex shrink-0 flex-wrap items-center gap-x-4 border-b border-border-subtle px-4">
                  <span
                    className={
                      section === 'overview'
                        ? 'sr-only'
                        : 'max-w-[40%] truncate py-2 text-sm font-semibold text-text-primary'
                    }
                    title={selectedRepo.path}
                  >
                    {selectedRepo.name}
                  </span>
                  <ViewTabs
                    tabs={REPO_SECTIONS}
                    value={section}
                    onChange={selectSection}
                    label={`${selectedRepo.name} sections`}
                    idPrefix="repo-section-tab"
                    size="sm"
                  />
                </div>
                <div
                  role="tabpanel"
                  aria-labelledby={`repo-section-tab-${section}`}
                  className="flex min-h-0 flex-1 flex-col"
                >
                  {section === 'health' ? (
                    <RepoHealthPanel key={selectedRepo.id} repo={selectedRepo} tab={tab} />
                  ) : section === 'setup' ? (
                    <RepoSetupPanel key={selectedRepo.id} repo={selectedRepo} />
                  ) : (
                    <div className="min-h-0 flex-1 overflow-auto p-4">
                      <SelectedRepoOverview key={selectedRepo.id} repo={selectedRepo} />
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto p-4">
                <EmptyState
                  icon={Code}
                  title={
                    repos.length === 0
                      ? 'Add a repository'
                      : selectedRepoId
                        ? 'Repository unavailable in this workspace'
                        : 'Choose a repository'
                  }
                  description={
                    repos.length === 0
                      ? 'Connect a local folder, clone a remote repository or create a new project.'
                      : hint?.section === 'setup'
                        ? 'Choose a repository to review its agent instructions, dev container and environment.'
                        : hint?.section === 'health'
                          ? `Select a repository to see its ${HEALTH_HINT_LABELS[hint.tab ?? 'security']}.`
                          : 'Select a repository to inspect its structure, health, and setup.'
                  }
                />
              </div>
            )}
          </div>
        </div>
      </div>

      <AddRepositoriesDialog
        open={showAddDialog}
        onClose={() => setShowAddDialog(false)}
        onReposAdded={() => void refreshWorkspaces()}
      />
    </>
  );
}

/** A keyed component keeps each map and late IPC response with its own repo. */
function SelectedRepoOverview({ repo }: { repo: RepoInfo }) {
  const repoIndex = useRepoIndex();
  const mapped = repoIsMapped(repo);
  const [loading, setLoading] = useState(mapped);
  const [summary, setSummary] = useState<RepoSummary | null>(null);
  const [mapStatus, setMapStatus] = useState<RepoMapStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!mapped) {
      setSummary(null);
      setMapStatus(null);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setError(null);
    void Promise.all([
      window.mezair.repo.getSummary(repo.id),
      window.mezair.repo.getMapStatus(repo.id),
    ])
      .then(([nextSummary, nextStatus]) => {
        if (cancelled) return;
        setSummary(nextSummary);
        setMapStatus(nextStatus);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load this repository’s map and summary.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repo.id, mapped, repoIndex.settledJobsVersion, revision]);

  // On-commit map freshness check — re-polls mapStatus while the detail panel
  // shows an on_commit policy so the "changes since map" hint stays current.
  useEffect(() => {
    const repoId = repo.id;
    if (mapStatus?.refreshMode !== 'on_commit') return;

    let cancelled = false;
    const checkForCommit = async () => {
      try {
        const nextStatus = await window.mezair.repo.getMapStatus(repoId);
        if (cancelled) return;
        setMapStatus(nextStatus);
      } catch (err) {
        if (!cancelled) {
          console.error('Failed to check repository map freshness:', err);
        }
      }
    };

    const interval = window.setInterval(checkForCommit, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [mapStatus?.refreshMode, repo.id]);

  const handleMapRefreshModeChange = async (refreshMode: RepoMapRefreshMode) => {
    try {
      setError(null);
      const nextStatus = await window.mezair.repo.setMapRefreshMode(repo.id, refreshMode);
      setMapStatus(nextStatus);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update the map refresh policy');
    }
  };

  if (loading)
    return (
      <p role="status" className="text-sm text-text-secondary">
        Loading repository…
      </p>
    );
  return (
    <>
      {error && (
        <InlineNotice tone="error" className="mb-3">
          {error}{' '}
          <button
            className="font-medium underline"
            onClick={() => setRevision((value) => value + 1)}
          >
            Try again
          </button>
        </InlineNotice>
      )}
      {(!error || summary) && (
        <RepoDetail
          repo={repo}
          summary={summary}
          mapStatus={mapStatus}
          onRefreshMap={() => void repoIndex.startIndex(repo.id)}
          onMapRefreshModeChange={(mode) => void handleMapRefreshModeChange(mode)}
        />
      )}
    </>
  );
}
