import { storedThreadAccessLevels } from './components/chat/thread-access';
import { lazy, Suspense, useEffect, useState, useCallback, useRef } from 'react';
import { AppRouter } from './components/layout/AppRouter';
import { ErrorBoundary } from './components/layout/ErrorBoundary';
import { SplashScreen } from './components/brand/SplashScreen';
import { BrandProvider } from './contexts/BrandContext';
import { applyAppTheme } from './utils/app-theme';
import { getBrand, getBuildBrandId } from '../shared/branding';
import { WelcomeOverlay } from './components/onboard/WelcomeOverlay';
import type { UserRole, AppTheme } from '../shared/types';
import { normalizeCustomThemesForRenderer, type CustomTheme } from '../shared/theme-palette';

const WorkspaceRoutes = lazy(() => import('./WorkspaceRoutes'));
type OnboardingPreviewStep = 'welcome';

export function App() {
  return (
    <AppRouter>
      <AppContent />
    </AppRouter>
  );
}

function AppContent() {
  const fallbackBrand = getBrand(getBuildBrandId());
  const resolveSystemTheme = useCallback((): Exclude<AppTheme, 'system'> => {
    if (fallbackBrand.defaultTheme !== 'system') return fallbackBrand.defaultTheme;
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
    return prefersDark ? 'dark' : 'light';
  }, [fallbackBrand.defaultTheme]);

  const [userRole, setUserRole] = useState<UserRole | null>(null);
  const [appTheme, setAppTheme] = useState<AppTheme>(fallbackBrand.defaultTheme);
  const [customThemes, setCustomThemes] = useState<CustomTheme[]>([]);
  const [cloudFeaturesEnabled, setCloudFeaturesEnabled] = useState(false);
  const [roleLoaded, setRoleLoaded] = useState(false);
  // ST8: "Show all tools" — bypasses role hiding for this install.
  const [showAllTools, setShowAllTools] = useState(false);
  const [connectorsConfigured, setConnectorsConfigured] = useState(false);
  const [onboardingPreviewStep, setOnboardingPreviewStep] = useState<OnboardingPreviewStep | null>(
    null,
  );
  const themeEventRevisionRef = useRef(-1);
  const themeStateGenerationRef = useRef(0);

  const loadSettings = useCallback(async () => {
    const themeStateGeneration = themeStateGenerationRef.current;
    try {
      const [settings, brand, pendingLaunchIntent, pendingPickup] = await Promise.all([
        window.mezair.settings.get(),
        window.brand.get(),
        window.mezair.launch.getPendingIntent(),
        window.mezair.shares.pickupPending().catch(() => false),
      ]);

      if (themeStateGenerationRef.current === themeStateGeneration) {
        setAppTheme(settings.theme ?? brand.defaultTheme);
        setCustomThemes(settings.customThemes ?? []);
      }
      setCloudFeaturesEnabled(settings.cloudFeaturesEnabled);
      if (settings.userRole) {
        setUserRole(settings.userRole);
      }
      setShowAllTools(settings.showAllTools === true);
      // Skip the welcome flow for existing users, launch intents, shared
      // thread pickups, and onboarding resumes before a workspace was created.
      if (
        settings.activeWorkspaceId ||
        pendingLaunchIntent ||
        pendingPickup ||
        settings.onboardingStep === 'workspace' ||
        settings.onboardingStep === 'done'
      ) {
        setConnectorsConfigured(true);
      }
      setRoleLoaded(true);

      return settings;
    } catch {
      // If settings aren't accessible yet, leave as null
      setRoleLoaded(true);
    }
  }, []);

  const handleRoleChange = useCallback((role: UserRole) => {
    setUserRole(role);
  }, []);

  const handleThemeChange = useCallback((theme: AppTheme) => {
    setAppTheme(theme);
  }, []);

  // Cover events arriving after the initial pending reads but before the
  // workspace router mounts. It rereads the queued payload when it takes over.
  useEffect(() => {
    if (connectorsConfigured) return;
    const openWorkspace = () => setConnectorsConfigured(true);
    const stopLaunch = window.mezair.launch.onIntent(openWorkspace);
    const stopPickup = window.mezair.shares.onPickupRequested(openWorkspace);
    return () => {
      stopLaunch();
      stopPickup();
    };
  }, [connectorsConfigured]);

  // Other surfaces may resume threads, and only this window knows older access choices.
  useEffect(() => {
    void window.mezair.chat.reportThreadAccess(storedThreadAccessLevels()).catch(console.error);
  }, []);

  // Check on mount
  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    const handleCloudFeatureChanged = (event: Event) => {
      const customEvent = event as CustomEvent<{ enabled: boolean }>;
      setCloudFeaturesEnabled(customEvent.detail.enabled);
    };

    window.addEventListener('mezair:cloud-feature-changed', handleCloudFeatureChanged);
    return () =>
      window.removeEventListener('mezair:cloud-feature-changed', handleCloudFeatureChanged);
  }, []);

  useEffect(() => {
    const handleThemesChanged = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          theme?: AppTheme;
          customThemes?: CustomTheme[];
          revision?: number;
        }>
      ).detail;
      if (!detail) return;
      if (detail.revision !== undefined) {
        if (detail.revision <= themeEventRevisionRef.current) return;
        themeEventRevisionRef.current = detail.revision;
      }
      themeStateGenerationRef.current += 1;
      if (detail.theme !== undefined) setAppTheme(detail.theme);
      if (detail?.customThemes !== undefined) {
        try {
          setCustomThemes(normalizeCustomThemesForRenderer(detail.customThemes));
        } catch (error) {
          console.error('[Theme] Ignoring invalid theme update:', error);
        }
      }
    };

    window.addEventListener('mezair:themes-changed', handleThemesChanged);
    return () => window.removeEventListener('mezair:themes-changed', handleThemesChanged);
  }, []);

  useEffect(() => {
    const unsubscribe = window.mezair.settings.onThemeChanged((detail) => {
      window.dispatchEvent(new CustomEvent('mezair:themes-changed', { detail }));
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const applyTheme = () => {
      const effectiveTheme = appTheme === 'system' ? resolveSystemTheme() : appTheme;
      const result = applyAppTheme(effectiveTheme, customThemes);
      if (result.missingCustomTheme) {
        window.dispatchEvent(
          new CustomEvent('mezair:theme-fallback', {
            detail: { requestedTheme: appTheme, missingCustomTheme: result.missingCustomTheme },
          }),
        );
      }
    };
    applyTheme();

    if (appTheme !== 'system') return undefined;

    const mediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
    mediaQuery?.addEventListener('change', applyTheme);
    return () => mediaQuery?.removeEventListener('change', applyTheme);
  }, [appTheme, customThemes, resolveSystemTheme]);

  if (!roleLoaded) {
    return <SplashScreen label={`Starting ${fallbackBrand.appName}`} />;
  }

  if (onboardingPreviewStep) {
    return (
      <BrandProvider>
        <WelcomeOverlay
          preview
          onRoleSelected={() => undefined}
          onComplete={() => setOnboardingPreviewStep(null)}
          onExitPreview={() => setOnboardingPreviewStep(null)}
        />
      </BrandProvider>
    );
  }

  // O1–O5: first-run welcome covers role, primary agent, and optional Sync.
  // Other integrations are deferred to point of need; onboardingStep records
  // completion before the workspace creator so relaunches resume there.
  if (!userRole || !connectorsConfigured) {
    return (
      <BrandProvider>
        <WelcomeOverlay
          onRoleSelected={handleRoleChange}
          onComplete={() => {
            setConnectorsConfigured(true);
            window.mezair.settings.update({ onboardingStep: 'workspace' }).catch(() => undefined);
          }}
        />
      </BrandProvider>
    );
  }

  return (
    <BrandProvider>
      <ErrorBoundary>
        <Suspense fallback={<SplashScreen label="Loading workspace" />}>
          <WorkspaceRoutes
            userRole={userRole}
            cloudFeaturesEnabled={cloudFeaturesEnabled}
            showAllTools={showAllTools}
            onShowAllTools={() => {
              setShowAllTools(true);
              void window.mezair.settings.update({ showAllTools: true });
            }}
            onSettingsSaved={loadSettings}
            onRoleChange={handleRoleChange}
            onThemeChange={handleThemeChange}
            onPreviewOnboarding={() => setOnboardingPreviewStep('welcome')}
          />
        </Suspense>
      </ErrorBoundary>
    </BrandProvider>
  );
}
