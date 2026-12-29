import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useBlocker, useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle, Loader2, Save, Settings } from 'lucide-react';
import type { AppSettings, AppTheme, UserRole } from '../../../shared/types';
import { ROLE_FEATURES } from '../../../shared/types';
import { InlineNotice } from '../layout/ViewScaffold';
import { RoleHiddenNotice } from '../shared/RoleHiddenNotice';
import { Button, ConfirmDialog, cx } from '../ui';
import { SettingsContextProvider, type PendingSettingsEdit } from './SettingsContext';
import { useSettingsDraft } from './useSettingsDraft';
import { SETTINGS_CATEGORIES, SETTINGS_GROUPS, getSettingsCategory } from './settings-registry';
import { CODEX_SELECTION_CHANGED_EVENT } from '../../utils/codex-selection';
import { buildSettingsPath, parseSettingsLocation, settingsPanelDomId } from './settings-route';
import { SettingsSearch } from './SettingsSearch';
import { DeviceRequestShortcut } from './DeviceRequestShortcut';

/**
 * Settings shell (ST3/ST4/ST6/ST7).
 *
 * - One lazily-mounted component per category from `settings-registry`; hidden
 *   categories no longer mount at all.
 * - Deep links and search results use the same `/settings/:category#panel` route.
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
  const route = parseSettingsLocation(location.pathname, location.search, location.hash);
  const activeCategory = categoryProp ?? route.category ?? 'profile';
  const activeMeta = getSettingsCategory(activeCategory) ?? SETTINGS_CATEGORIES[0];
  const fieldKey = (location.state as { settingsField?: string } | null)?.settingsField;
  const targetField = activeMeta.panels
    .find((panel) => panel.id === route.panel)
    ?.fields?.find((field) => field.key === fieldKey);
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
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const container = scrollRef.current;
    const header = headerRef.current;
    if (!container || !header) return;
    const measure = () => {
      container.style.setProperty('--settings-header', `${header.offsetHeight}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [activeCategory]);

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

  // Focus once per completed navigation, even for a repeat search on the same panel.
  // A blocked navigation must never move focus or leave a field for the next search.
  useEffect(() => {
    const panel = route.panel;
    if (!panel) return;
    let frame = 0;
    const deadline = Date.now() + 2000;
    const tryScroll = () => {
      const element = document.getElementById(settingsPanelDomId(panel));
      if (element) {
        let details = element.closest('details');
        while (details) {
          details.open = true;
          details = details.parentElement?.closest('details') ?? null;
        }
        const field = targetField
          ? element.querySelector<HTMLElement>(`[data-setting="${targetField.key}"]`)
          : null;
        (field ?? element).scrollIntoView({ block: field ? 'center' : 'start' });
        if (!field && !element.hasAttribute('tabindex')) element.tabIndex = -1;
        (field ?? element).focus({ preventScroll: true });
        return;
      }
      if (Date.now() < deadline) frame = requestAnimationFrame(tryScroll);
    };
    frame = requestAnimationFrame(tryScroll);
    return () => cancelAnimationFrame(frame);
  }, [route.panel, targetField, activeCategory, location.key]);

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

  const selectCategory = (id: string, panel?: string, settingsField?: keyof AppSettings) => {
    navigate(buildSettingsPath(id, panel), { state: settingsField ? { settingsField } : null });
  };

  const previewOnboarding = () => {
    if (hasPendingChanges) setPreviewPending(true);
    else onPreviewOnboarding?.();
  };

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
        className="@container h-full overflow-auto scroll-pt-[calc(var(--settings-header)+0.75rem)] px-4 [scrollbar-gutter:stable] md:px-6"
      >
        <div className="mx-auto max-w-7xl space-y-5 pb-6">
          <header
            ref={headerRef}
            className="sticky top-0 z-20 border-b border-border bg-bg-primary py-3"
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 @min-[54rem]:gap-x-6">
              <div className="flex min-w-0 grow basis-64 items-center gap-2 @min-[54rem]:w-56 @min-[54rem]:flex-none">
                <Settings
                  size={17}
                  className="hidden shrink-0 text-text-secondary @min-[24rem]:block"
                  aria-hidden="true"
                />
                <h1 className="text-base font-semibold text-text-primary">Settings</h1>
                <select
                  aria-label="Settings section"
                  value={activeMeta.id}
                  onChange={(event) => selectCategory(event.target.value)}
                  className="min-w-0 grow max-w-56 rounded-lg border border-border bg-bg-secondary px-2 py-1.5 text-sm text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent @min-[54rem]:hidden"
                >
                  {SETTINGS_GROUPS.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.categories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              <SettingsSearch
                onSelect={({ category, panel, field }) =>
                  selectCategory(category.id, panel?.id, field?.key)
                }
              />
              <div className="ml-auto flex min-w-0 flex-wrap items-center gap-3">
                {activeMeta.id !== 'devices' && activeMeta.id !== 'sync' && (
                  <DeviceRequestShortcut />
                )}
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
                  <span
                    className={cx(
                      allSaved && 'sr-only @min-[42rem]:not-sr-only',
                      dirtyCount > 0 && '@min-[54rem]:@max-[64rem]:sr-only',
                    )}
                  >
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

          <div className="grid gap-6 @min-[54rem]:grid-cols-[14rem_minmax(0,1fr)]">
            <aside className="hidden @min-[54rem]:block">
              <nav
                className="sticky top-[calc(var(--settings-header)+1.25rem)] max-h-[calc(100vh-var(--settings-header)-6rem)] space-y-1 overflow-y-auto pr-1"
                aria-label="Settings sections"
              >
                {SETTINGS_GROUPS.map((group) => (
                  <div key={group.label} role="group" aria-label={group.label} className="pb-3">
                    <p aria-hidden="true" className="px-3 pb-1 text-xs text-text-tertiary">
                      {group.label}
                    </p>
                    {group.categories.map((category) => {
                      const Icon = category.icon;
                      const selected = activeMeta.id === category.id;
                      return (
                        <button
                          key={category.id}
                          type="button"
                          title={category.description}
                          onClick={() => selectCategory(category.id)}
                          aria-current={selected ? 'page' : undefined}
                          className={cx(
                            'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline-offset-[-2px]',
                            selected
                              ? 'bg-accent/10 font-semibold text-text-primary'
                              : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
                          )}
                        >
                          <Icon
                            size={16}
                            aria-hidden="true"
                            className={cx('shrink-0', selected && 'text-accent')}
                          />
                          {category.label}
                        </button>
                      );
                    })}
                  </div>
                ))}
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
                  <div className="hidden @min-[54rem]:block">
                    <h2 className="text-lg font-semibold text-text-primary">{activeMeta.label}</h2>
                    <p className="mt-0.5 text-sm text-text-secondary">
                      {categoryDescription(activeMeta.id)}
                    </p>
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
