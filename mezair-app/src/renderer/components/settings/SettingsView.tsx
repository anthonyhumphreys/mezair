import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker, useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle, Loader2, Save, Search, Settings, X } from 'lucide-react';
import type { AppSettings, AppTheme, UserRole } from '../../../shared/types';
import { ROLE_FEATURES } from '../../../shared/types';
import { InlineNotice } from '../layout/ViewScaffold';
import { RoleHiddenNotice } from '../shared/RoleHiddenNotice';
import { Button, ConfirmDialog, cx } from '../ui';
import { SettingsContextProvider, type PendingSettingsEdit } from './SettingsContext';
import { useSettingsDraft } from './useSettingsDraft';
import { SETTINGS_CATEGORIES, getSettingsCategory } from './settings-registry';
import { CODEX_SELECTION_CHANGED_EVENT } from '../../utils/codex-selection';
import { parseSettingsLocation, settingsPanelDomId } from './settings-route';
import { searchSettings } from './settings-search';

/**
 * Settings shell (ST3/ST4/ST6/ST7).
 *
 * - One lazily-mounted component per category from `settings-registry`; hidden
 *   categories no longer mount at all.
 * - Deep-linkable: `/settings/:category#panel` (route param lands via the
 *   integration pass; `?category=` works today) — see `settings-route.ts`.
 * - Save state derives from the draft's per-field `dirtyKeys`; the badge can
 *   never claim "Saved" while unrelated edits are pending (ST1/ST3).
 * - Switching away from a category with unsaved credential edits asks first
 *   (ST5); simple fields autosave so there is nothing to lose.
 */

interface SettingsViewProps {
  onSettingsSaved?: () => void;
  onRoleChange?: (role: UserRole) => void;
  onThemeChange?: (theme: AppTheme) => void;
  onPreviewOnboarding?: () => void;
  userRole?: UserRole;
  /** Controlled category override (e.g. a route param passed down by App.tsx). */
  category?: string;
}

export function SettingsView({
  onSettingsSaved,
  onRoleChange,
  onThemeChange,
  onPreviewOnboarding,
  userRole,
  category: categoryProp,
}: SettingsViewProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [activeCategory, setActiveCategory] = useState<string>(() => {
    const fromLocation = parseSettingsLocation(
      location.pathname,
      location.search,
      location.hash,
    ).category;
    return categoryProp ?? fromLocation ?? 'profile';
  });
  const pendingField = useRef<{ panel: string; key: string } | null>(null);
  const [pendingPanel, setPendingPanel] = useState<string | null>(
    () => parseSettingsLocation(location.pathname, location.search, location.hash).panel ?? null,
  );
  const [statusError, setStatusError] = useState<string | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const [pendingEdits, setPendingEdits] = useState<Record<string, PendingSettingsEdit>>({});
  const themeEventRevisionRef = useRef(-1);
  const registerPendingEdit = useCallback((id: string, edit: PendingSettingsEdit | null) => {
    setPendingEdits((current) => {
      if (current[id] === edit || (!current[id] && !edit)) return current;
      const next = { ...current };
      if (edit) next[id] = edit;
      else delete next[id];
      return next;
    });
  }, []);
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const container = scrollRef.current;
    const header = headerRef.current;
    if (!container || !header) return;
    const measure = () => {
      container.style.scrollPaddingTop = `${header.offsetHeight + 12}px`;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [activeCategory, searchQuery]);

  const draft = useSettingsDraft({
    onSaved: (keys) => {
      setStatusError(null);
      if (
        keys.some((key) =>
          [
            'llmProvider',
            'enabledLlmProviders',
            'openaiModel',
            'reasoningLevel',
            'modelPicker',
          ].includes(key),
        )
      ) {
        window.dispatchEvent(new Event(CODEX_SELECTION_CHANGED_EVENT));
      }
      onSettingsSaved?.();
    },
    onError: (message) => setStatusError(message),
  });

  useEffect(() => {
    const handleThemeChange = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          theme?: AppSettings['theme'];
          customThemes?: AppSettings['customThemes'];
          revision?: number;
        }>
      ).detail;
      if (!detail) return;
      if (detail.revision !== undefined) {
        if (detail.revision <= themeEventRevisionRef.current) return;
        themeEventRevisionRef.current = detail.revision;
      }
      const patch: Partial<AppSettings> = {};
      if (detail.theme !== undefined) patch.theme = detail.theme;
      if (detail.customThemes !== undefined) patch.customThemes = detail.customThemes;
      if (Object.keys(patch).length) draft.applyPersisted(patch, { notifySaved: false });
    };
    window.addEventListener('mezair:themes-changed', handleThemeChange);
    return () => window.removeEventListener('mezair:themes-changed', handleThemeChange);
  }, [draft.applyPersisted]);

  // React to deep links: `/settings/:category#panel` (or `?category=` until
  // the param route lands in App.tsx).
  useEffect(() => {
    const parsed = parseSettingsLocation(location.pathname, location.search, location.hash);
    const target = categoryProp ?? parsed.category;
    if (target && target !== activeCategory) setActiveCategory(target);
    if (parsed.panel) setPendingPanel(parsed.panel);
  }, [location.pathname, location.search, location.hash, categoryProp, activeCategory]);

  // Scroll to a deep-linked panel once its (lazy) category has mounted —
  // retry on frames for a short window since Suspense resolves async.
  useEffect(() => {
    if (!pendingPanel) return;
    let frame = 0;
    const deadline = Date.now() + 2000;
    const tryScroll = () => {
      const element = document.getElementById(settingsPanelDomId(pendingPanel));
      if (element) {
        let details = element.closest('details');
        while (details) {
          details.open = true;
          details = details.parentElement?.closest('details') ?? null;
        }
        const target = pendingField.current;
        pendingField.current = null;
        const field =
          target?.panel === pendingPanel
            ? element.querySelector<HTMLElement>(`[data-setting="${target.key}"]`)
            : null;
        (field ?? element).scrollIntoView({ block: field ? 'center' : 'start' });
        field?.focus({ preventScroll: true });
        setPendingPanel(null);
        return;
      }
      if (Date.now() < deadline) frame = requestAnimationFrame(tryScroll);
    };
    frame = requestAnimationFrame(tryScroll);
    return () => cancelAnimationFrame(frame);
  }, [pendingPanel, activeCategory]);

  // ⌘F / Ctrl+F focuses the settings search (ST7).
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const settingsSaving = draft.saving || Object.values(pendingEdits).some((edit) => edit.saving);
  const saveChanges = async () => {
    if (settingsSaving || !(await draft.saveAllDirty())) return;
    for (const edit of Object.values(pendingEdits)) if (!(await edit.save())) return;
  };
  const hasPendingChanges =
    draft.dirtyKeys.size > 0 || Object.keys(pendingEdits).length > 0 || draft.saving;
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      hasPendingChanges &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );
  useEffect(() => {
    if (!hasPendingChanges) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasPendingChanges]);

  const discardChanges = () => {
    draft.discardKeys([...draft.dirtyKeys] as Array<keyof AppSettings>);
    Object.values(pendingEdits).forEach((edit) => edit.discard());
    setStatusError(null);
  };

  const selectCategory = useCallback(
    (id: string, panel?: string) => {
      navigate(`/settings/${id}${panel ? `#${panel}` : ''}`);
      if (panel && id === activeCategory) setPendingPanel(panel);
    },
    [navigate, activeCategory],
  );

  const previewOnboarding = () => {
    if (hasPendingChanges) setPreviewPending(true);
    else onPreviewOnboarding?.();
  };

  const searchResults = useMemo(() => searchSettings(searchQuery), [searchQuery]);

  const activeMeta = getSettingsCategory(activeCategory) ?? SETTINGS_CATEGORIES[0];
  const ActiveComponent = activeMeta.component;
  // ST8: a category wholly backed by a role-gated feature shows an explanatory
  // notice instead of its panels — "Show anyway" enables the Show all tools
  // setting; "Change role" deep-links to the profile panel.
  const categoryHiddenByRole =
    activeMeta.feature !== undefined &&
    !draft.settings.showAllTools &&
    (!userRole || !ROLE_FEATURES[userRole].includes(activeMeta.feature));
  const dirtyCount = draft.dirtyKeys.size + Object.keys(pendingEdits).length;
  const allSaved = draft.loaded && dirtyCount === 0;
  const saveStateLabel = settingsSaving
    ? 'Saving…'
    : !draft.loaded
      ? 'Loading…'
      : dirtyCount === 0
        ? 'Preferences saved'
        : `${dirtyCount} unsaved ${dirtyCount === 1 ? 'change' : 'changes'}`;

  const categoryDescription = (id: string): string => {
    // Keep the live delivery summary from the old layout.
    if (id === 'delivery') {
      const active = (draft.settings.workItemConnections ?? []).find(
        (connection) => connection.id === draft.settings.activeWorkItemConnectionId,
      );
      return [
        active?.name ?? 'No work items',
        (draft.settings.docsProvider ?? 'confluence') === 'none'
          ? 'No docs'
          : (draft.settings.docsProvider ?? 'confluence'),
        draft.settings.adoPat || draft.settings.adoOrganizationUrl ? 'ADO Git' : 'GitHub',
      ].join(' / ');
    }
    return activeMeta.description;
  };

  return (
    <SettingsContextProvider
      value={{
        draft,
        userRole,
        onSettingsSaved,
        onRoleChange,
        onThemeChange,
        onPreviewOnboarding: onPreviewOnboarding ? previewOnboarding : undefined,
        registerPendingEdit,
        reportError: setStatusError,
      }}
    >
      <div
        ref={scrollRef}
        className="@container h-full overflow-auto px-4 [scrollbar-gutter:stable] md:px-6"
      >
        <div className="mx-auto max-w-7xl space-y-5 pb-6">
          <header
            ref={headerRef}
            className="sticky top-0 z-20 border-b border-border bg-bg-primary py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <Settings size={17} className="shrink-0 text-accent" aria-hidden="true" />
                <h1 className="text-base font-semibold text-text-primary">Settings</h1>
                <select
                  aria-label="Settings section"
                  value={activeMeta.id}
                  onChange={(event) => {
                    selectCategory(event.target.value);
                    setSearchQuery('');
                  }}
                  className="ml-1 min-w-0 max-w-56 rounded-md border border-border bg-bg-secondary px-2 py-1.5 text-sm text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent @min-[64rem]:hidden"
                >
                  {SETTINGS_CATEGORIES.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <div className="relative">
                  <Search
                    size={13}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary"
                  />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setSearchQuery('');
                    }}
                    placeholder="Search settings"
                    title={`Search settings (${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl+'}F)`}
                    aria-keyshortcuts="Meta+f Control+f"
                    aria-label="Search settings"
                    className="w-44 @min-[64rem]:w-56 rounded-md border border-border bg-bg-secondary py-1.5 pl-8 pr-7 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Clear settings search"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
                <span
                  role="status"
                  className="inline-flex items-center gap-1.5 text-xs text-text-secondary"
                >
                  {settingsSaving ? (
                    <Loader2 size={12} className="animate-spin motion-reduce:animate-none" />
                  ) : allSaved ? (
                    <CheckCircle size={13} className="text-success" aria-hidden="true" />
                  ) : (
                    <Save size={12} />
                  )}
                  <span className={allSaved ? 'sr-only @min-[42rem]:not-sr-only' : undefined}>
                    {saveStateLabel}
                  </span>
                </span>
                {dirtyCount > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={settingsSaving}
                    onClick={() => void saveChanges()}
                  >
                    Save changes
                  </Button>
                )}
                {dirtyCount > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={settingsSaving}
                    onClick={discardChanges}
                  >
                    Discard
                  </Button>
                )}
              </div>
            </div>

            {statusError && (
              <InlineNotice tone="error" className="mt-4">
                {statusError}
              </InlineNotice>
            )}
          </header>

          {searchQuery.trim() !== '' && (
            <div
              className="rounded-lg border border-border bg-bg-secondary p-2"
              role="listbox"
              aria-label="Settings search results"
            >
              {searchResults.length === 0 ? (
                <p className="px-3 py-2 text-sm text-text-tertiary">
                  No settings match &ldquo;{searchQuery.trim()}&rdquo;.
                </p>
              ) : (
                searchResults.map((result) => (
                  <button
                    key={`${result.category.id}:${result.panel?.id ?? 'category'}:${result.field?.key ?? ''}`}
                    type="button"
                    role="option"
                    aria-selected={false}
                    onClick={() => {
                      pendingField.current =
                        result.field && result.panel
                          ? { panel: result.panel.id, key: result.field.key }
                          : null;
                      selectCategory(result.category.id, result.panel?.id);
                      setSearchQuery('');
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-bg-tertiary"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-text-primary">
                        {result.field?.label ?? result.panel?.title ?? result.category.label}
                      </span>
                      {result.panel?.description && (
                        <span className="block truncate text-xs text-text-tertiary">
                          {result.panel.description}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-xs text-text-tertiary">{result.breadcrumb}</span>
                  </button>
                ))
              )}
            </div>
          )}

          <div className="grid gap-6 @min-[64rem]:grid-cols-[16rem_minmax(0,1fr)]">
            <aside className="hidden @min-[64rem]:block">
              <nav
                className="sticky top-20 max-h-[calc(100vh-9rem)] space-y-1 overflow-y-auto"
                aria-label="Settings sections"
              >
                {SETTINGS_CATEGORIES.map((category) => {
                  const Icon = category.icon;
                  return (
                    <button
                      key={category.id}
                      title={category.description}
                      onClick={() => selectCategory(category.id)}
                      aria-current={activeCategory === category.id ? 'page' : undefined}
                      className={cx(
                        'flex w-full items-start gap-3 rounded-md px-3 py-2 text-left transition-colors',
                        activeCategory === category.id ? 'bg-accent/10' : 'hover:bg-bg-tertiary',
                      )}
                    >
                      <Icon size={16} className="mt-0.5 shrink-0 text-accent" />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-text-primary">
                          {category.label}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </nav>
            </aside>

            <main className="min-w-0 space-y-6">
              {activeMeta.id !== 'privacy' &&
                draft.settings.credentialStorage &&
                (activeMeta.credentialKeys?.length ||
                  activeMeta.id === 'sync' ||
                  activeMeta.id === 'agents' ||
                  draft.settings.credentialStorage.state === 'invalid') &&
                (activeMeta.id !== 'sync' ||
                  draft.settings.credentialStorage.state === 'ready' ||
                  draft.settings.credentialStorage.state === 'invalid') &&
                (draft.settings.credentialStorage.state !== 'ready' ||
                  Object.values(draft.settings.credentialStorage.credentials).some(
                    (state) => !['available', 'not-configured'].includes(state),
                  )) && (
                  <div className="text-sm leading-5 text-text-secondary" role="status">
                    {draft.settings.credentialStorage.state === 'ready'
                      ? 'Some saved credentials need attention.'
                      : 'Unlock or set up credential storage to use saved connections.'}
                    <button
                      className="ml-2 text-accent underline"
                      onClick={() => selectCategory('privacy', 'credential-storage')}
                    >
                      Open credential storage
                    </button>
                  </div>
                )}
              <Suspense
                fallback={
                  <div className="flex items-center gap-2 rounded-lg border border-border bg-bg-secondary p-5 text-sm text-text-secondary">
                    <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />
                    Loading {activeMeta.label}…
                  </div>
                }
              >
                <section
                  id={`settings-${activeMeta.id}`}
                  className="space-y-3"
                  aria-label={activeMeta.label}
                >
                  <div className="hidden items-start gap-3 @min-[64rem]:flex">
                    <div className="pt-1 text-accent">
                      <activeMeta.icon size={18} />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-lg font-semibold text-text-primary">
                        {activeMeta.label}
                      </h2>
                      <p className="text-sm text-text-secondary">
                        {categoryDescription(activeMeta.id)}
                      </p>
                    </div>
                  </div>
                  <div className="space-y-3">
                    {categoryHiddenByRole && activeMeta.feature ? (
                      <RoleHiddenNotice
                        feature={activeMeta.feature}
                        userRole={userRole}
                        onShowAnyway={() => draft.update('showAllTools', true)}
                      />
                    ) : (
                      <ActiveComponent />
                    )}
                  </div>
                </section>
              </Suspense>
            </main>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={blocker.state === 'blocked' || previewPending}
        title="Discard changes?"
        description="Settings, personal instructions or agent limits have pending changes. Discard restores their last saved values."
        confirmLabel="Discard and continue"
        cancelLabel="Keep editing"
        tone="danger"
        loading={settingsSaving}
        onConfirm={() => {
          discardChanges();
          if (blocker.state === 'blocked') blocker.proceed();
          if (previewPending) {
            setPreviewPending(false);
            onPreviewOnboarding?.();
          }
        }}
        onCancel={() => {
          if (blocker.state === 'blocked') blocker.reset();
          setPreviewPending(false);
        }}
      />
    </SettingsContextProvider>
  );
}
