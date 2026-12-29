import { checkConfiguredConnections, type ConnectionStatus } from '../../utils/connection-status';
import { useShortcuts } from '../../hooks/useShortcuts';
import { formatShortcut, shortcutFor } from '../../utils/shortcuts';
import { pollWhileVisible } from '../../utils/visible-polling';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, GitBranch, RefreshCw, TerminalSquare, XCircle } from 'lucide-react';
import { useBrand } from '../../contexts/BrandContext';
import { useChatNavigation } from '../../contexts/ChatContext';
import { terminalImport } from '../../utils/tool-preloads';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { buildSettingsPath } from '../settings/settings-route';
import type { GitStatusResult, RepoInfo } from '../../../shared/types';
import type { DesktopUpdateState } from '../../../shared/desktop-update';

interface StatusBarProps {
  connectionStatus: ConnectionStatus[];
  onToggleTerminal: () => void;
  terminalOpen: boolean;
}

/** Minimum gap between window-focus connection re-tests (NV4 backoff). */
const FOCUS_RETEST_INTERVAL_MS = 30_000;
/** Cap per-repo git polling so large workspaces don't stampede git. */
const MAX_POLLED_REPOS = 10;

export function StatusBar({ connectionStatus, onToggleTerminal, terminalOpen }: StatusBarProps) {
  const brand = useBrand();
  const { overrides: shortcuts } = useShortcuts();
  const navigate = useNavigate();
  const { repos } = useWorkspace();
  const { activeThread } = useChatNavigation();
  const [appVersion, setAppVersion] = useState<string | null>(null);
  // Local copy of connection status so the status bar can re-test on window
  // focus without the parent (App.tsx owns the startup check) re-rendering.
  const [services, setServices] = useState<ConnectionStatus[]>(connectionStatus);
  const [testing, setTesting] = useState(false);
  const [servicesOpen, setServicesOpen] = useState(false);
  const [reposOpen, setReposOpen] = useState(false);
  const [repoStatuses, setRepoStatuses] = useState<Record<string, GitStatusResult | null>>({});
  const lastFocusTestRef = useRef(Date.now());
  const checkRevision = useRef(0);

  useEffect(() => {
    checkRevision.current++;
    setTesting(false);
    setServices(connectionStatus);
  }, [connectionStatus]);

  useEffect(() => {
    let cancelled = false;

    window.mezair.appWindow
      .getVersion()
      .then((version) => {
        if (!cancelled) setAppVersion(version);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  const retestConnections = useCallback(async () => {
    const revision = ++checkRevision.current;
    setTesting(true);
    try {
      const settings = await window.mezair.settings.get();
      const results = await checkConfiguredConnections(settings, window.mezair.settings);
      if (revision === checkRevision.current) setServices(results);
    } catch {
      // Keep the last known issues when settings are temporarily unreadable.
    } finally {
      if (revision === checkRevision.current) setTesting(false);
    }
  }, []);

  // Re-test on window focus with a fixed-interval backoff (NV4).
  useEffect(() => {
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusTestRef.current < FOCUS_RETEST_INTERVAL_MS) return;
      lastFocusTestRef.current = now;
      void retestConnections();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [retestConnections]);

  // Poll git status for each workspace repo (RM6-lite).
  useEffect(() => {
    const polled = repos.filter((repo) => repo.status !== 'error').slice(0, MAX_POLLED_REPOS);
    if (polled.length === 0) {
      setRepoStatuses({});
      return;
    }

    let cancelled = false;
    const fetchStatuses = () => {
      return Promise.all(
        polled.map((repo) =>
          window.mezair.git
            .status(repo.id)
            .then((status) => [repo.id, status] as const)
            .catch(() => [repo.id, null] as const),
        ),
      ).then((entries) => {
        if (cancelled) return;
        setRepoStatuses(Object.fromEntries(entries));
      });
    };
    const stop = pollWhileVisible(fetchStatuses, 5000);
    return () => {
      cancelled = true;
      stop();
    };
  }, [repos]);

  const issues = services.filter((service) => service.issue !== null);
  useEffect(() => {
    if (!issues.length) setServicesOpen(false);
  }, [issues.length]);

  // Prefer the repo the active chat thread is scoped to; fall back to the only
  // repo, then to a generic "N repos" summary (RM6-lite).
  const threadRepoId = activeThread?.activeRepoId ?? activeThread?.repoIds[0];
  const displayRepo =
    repos.find((repo) => repo.id === threadRepoId) ?? (repos.length === 1 ? repos[0] : null);
  const displayBranch = displayRepo ? repoStatuses[displayRepo.id]?.branch : null;
  const repoButtonLabel =
    repos.length === 0
      ? null
      : displayRepo
        ? displayBranch || displayRepo.name
        : `${repos.length} repos`;

  return (
    <footer className="flex h-8 items-center justify-between border-t border-border-subtle bg-bg-secondary px-4 text-sm text-text-secondary">
      <div className="flex items-center gap-3">
        <span>
          <BrandName name={brand.appName} />
          {appVersion && ` v${appVersion}`}
        </span>
        <DesktopUpdates />
        {repoButtonLabel && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setReposOpen((open) => !open)}
              aria-haspopup="dialog"
              aria-expanded={reposOpen}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 text-accent transition-colors hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
              title="Repository branches"
            >
              <GitBranch size={12} />
              <span className="max-w-[140px] truncate">{repoButtonLabel}</span>
            </button>
            {reposOpen && (
              <StatusPopover
                label="Repository branches"
                align="start"
                onClose={() => setReposOpen(false)}
              >
                {repos.map((repo) => (
                  <RepoStatusRow
                    key={repo.id}
                    repo={repo}
                    status={repoStatuses[repo.id]}
                    onOpen={() => {
                      setReposOpen(false);
                      navigate(`/git?repo=${encodeURIComponent(repo.id)}`);
                    }}
                  />
                ))}
              </StatusPopover>
            )}
          </div>
        )}
        <button
          onClick={onToggleTerminal}
          onPointerEnter={terminalImport.warm}
          onFocus={terminalImport.warm}
          className={`flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-bg-elevated hover:text-text-primary ${
            terminalOpen ? 'text-text-primary' : ''
          }`}
          title={`Toggle terminal (${formatShortcut(shortcutFor('terminal', shortcuts), navigator.platform.includes('Mac'))})`}
        >
          <TerminalSquare size={14} />
          <span>Terminal</span>
        </button>
      </div>
      <div className="relative flex items-center gap-3">
        {issues.length > 0 && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setServicesOpen((open) => !open)}
              aria-haspopup="dialog"
              aria-expanded={servicesOpen}
              className="flex items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors hover:bg-bg-elevated hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
              title="Service connections"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
              {issues.length === 1
                ? `${issues[0].label} needs attention`
                : `${issues.length} connections need attention`}
            </button>
            {servicesOpen && (
              <StatusPopover
                label="Service connections"
                align="end"
                onClose={() => setServicesOpen(false)}
              >
                {services.map((service) => (
                  <div key={service.id} className="flex items-start gap-2 px-3 py-2">
                    {service.issue ? (
                      <XCircle size={14} className="mt-0.5 shrink-0 text-warning" />
                    ) : (
                      <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-success" />
                    )}
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-text-primary">{service.label}</span>
                      <p className="mt-0.5 leading-4 text-text-secondary">
                        {service.issue ?? service.summary}
                      </p>
                    </div>
                    {service.issue && (
                      <button
                        type="button"
                        onClick={() => {
                          setServicesOpen(false);
                          // ST4: deep link into the owning settings panel.
                          const [category, panel] = service.settingsTarget.split('#');
                          navigate(buildSettingsPath(category, panel));
                        }}
                        className="shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-accent transition-colors hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
                      >
                        Open settings
                      </button>
                    )}
                  </div>
                ))}
                <div className="mt-1 border-t border-border-subtle px-3 py-2">
                  <button
                    type="button"
                    disabled={testing}
                    onClick={() => void retestConnections()}
                    className="text-xs font-medium text-accent transition-colors hover:text-accent/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 disabled:opacity-50"
                  >
                    {testing ? 'Checking…' : 'Check again'}
                  </button>
                </div>
              </StatusPopover>
            )}
          </div>
        )}
      </div>
    </footer>
  );
}

function DesktopUpdates() {
  const [state, setState] = useState<DesktopUpdateState>({ phase: 'disabled' });
  useEffect(() => {
    const api = window.mezair.appWindow;
    let acceptInitial = true;
    const unsubscribe = api.onUpdateState((next) => {
      acceptInitial = false;
      setState(next);
    });
    void api.getUpdateState().then((initial) => {
      if (acceptInitial) setState(initial);
    });
    return () => {
      acceptInitial = false;
      unsubscribe();
    };
  }, []);

  if (state.phase === 'disabled') return null;
  const label =
    state.phase === 'ready'
      ? `Quit to install v${state.version}`
      : state.phase === 'downloading'
        ? `Downloading v${state.version}…`
        : state.phase === 'checking'
          ? 'Checking for updates…'
          : state.phase === 'error'
            ? 'Update failed · Retry'
            : state.phase === 'current'
              ? 'Up to date · Check again'
              : 'Check for updates';
  const actionable = ['idle', 'current', 'error'].includes(state.phase);
  return (
    <span role="status" className="shrink-0 text-xs">
      {actionable ? (
        <button
          type="button"
          className="flex items-center gap-1 rounded px-1 py-1 hover:bg-bg-elevated focus-visible:ring-2 focus-visible:ring-accent/50"
          title={label}
          aria-label={label}
          onClick={() => void window.mezair.appWindow.checkForUpdates()}
        >
          {state.phase === 'current' ? <CheckCircle2 size={14} /> : <RefreshCw size={14} />}
          {state.phase === 'error' && label}
        </button>
      ) : (
        label
      )}
    </span>
  );
}

function StatusPopover({
  label,
  align,
  onClose,
  children,
}: {
  label: string;
  align: 'start' | 'end';
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: globalThis.MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      className={`absolute bottom-full z-50 mb-1.5 max-w-[calc(100vw-2rem)] ${align === 'end' ? 'w-80' : 'w-64'} overflow-hidden rounded-xl border border-border bg-bg-elevated py-1 text-xs text-text-secondary shadow-[0_16px_40px_rgba(0,0,0,0.32)] ${
        align === 'end' ? 'right-0' : 'left-0'
      }`}
    >
      <div className="px-3 pb-1 pt-2 text-eyebrow uppercase text-text-tertiary">{label}</div>
      {children}
    </div>
  );
}

function RepoStatusRow({
  repo,
  status,
  onOpen,
}: {
  repo: RepoInfo;
  status: GitStatusResult | null | undefined;
  onOpen: () => void;
}) {
  const changeCount = status?.files.length ?? 0;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-bg-tertiary focus-visible:bg-bg-tertiary focus-visible:outline-none"
    >
      <GitBranch size={12} className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate text-text-primary">{repo.name}</span>
      <span className="max-w-[90px] truncate text-text-tertiary">
        {repo.status === 'error' ? 'error' : (status?.branch ?? '…')}
      </span>
      {changeCount > 0 && (
        <span
          className="shrink-0 rounded-full bg-warning/15 px-1.5 py-0.5 text-eyebrow text-warning"
          title={`${changeCount} uncommitted change${changeCount === 1 ? '' : 's'}`}
        >
          {changeCount}
        </span>
      )}
    </button>
  );
}

function BrandName({ name }: { name: string }) {
  return <>{name}</>;
}
