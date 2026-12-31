import { useCallback, useEffect, useRef, useState } from 'react';
import { MESH_CONSISTENCY_MS } from '../utils/mesh-view-refresh';
import { pollWhileVisible } from '../utils/visible-polling';
import { useCredentialStorage, type CredentialStorageController } from './useCredentialStorage';
import { presentSetupError } from '../utils/setup-error';
import type { SyncDeviceSecurityStatus } from '../../shared/sync-device-security';
import type {
  SyncBackendConnectionMode,
  SyncBackendDiscovery,
  SyncBackendStatus,
} from '../../shared/sync-backend';
import type {
  SyncAdoptionPreviewItem,
  SyncConflictView,
  SyncDevice,
  SyncRuntimeStatus,
} from '../../shared/sync-runtime';

// Settings also exposes local-only mode; onboarding simply renders the hosted
// and self-managed modes that can be configured during first run.
export type SyncSetupMode = SyncBackendConnectionMode;
export type SyncSetupBusy =
  | 'loading'
  | 'discovering'
  | 'pinning'
  | 'reviewing'
  | 'signing-in'
  | 'cancelling'
  | 'enrolling'
  | 'enabling'
  | 'mesh'
  | null;

const RUNTIME_POLL_INTERVAL_MS = 5_000;
const SECURITY_REFRESH_INTERVAL_MS = 60_000;

function sessionKey(status: SyncRuntimeStatus) {
  return JSON.stringify([
    status.auth.state,
    status.auth.accountId,
    status.auth.enrollmentId,
    status.datasetEpoch,
    status.sessionExpired,
    status.credentialIssue,
    status.backendIdentityReviewRequired,
  ]);
}

function canReadAccount(status: SyncRuntimeStatus) {
  return (
    status.auth.state === 'signed-in' &&
    !status.credentialIssue &&
    !status.sessionExpired &&
    !status.backendIdentityReviewRequired
  );
}

export interface SyncMeshSetupController {
  credentialStorage: CredentialStorageController;
  mode: SyncSetupMode;
  setMode: (mode: SyncSetupMode) => void;
  endpoint: string;
  setEndpoint: (endpoint: string) => void;
  deviceName: string;
  setDeviceName: (name: string) => void;
  enrollmentCode: string;
  setEnrollmentCode: (code: string) => void;
  status: SyncBackendStatus | null;
  statusLoading: boolean;
  runtime: SyncRuntimeStatus | null;
  security: SyncDeviceSecurityStatus | null;
  recoveryCodePending: boolean;
  setRecoveryCodePending: (pending: boolean) => void;
  adoptionPreview: SyncAdoptionPreviewItem[];
  adoptionPreviewAvailable: boolean;
  conflicts: SyncConflictView[];
  devices: SyncDevice[];
  rosterUnavailable: boolean;
  securityUnavailable: boolean;
  discovery: SyncBackendDiscovery | null;
  busy: SyncSetupBusy;
  error: string | null;
  isBusy: boolean;
  backendPinned: boolean;
  signedIn: boolean;
  authModes: string[];
  canEnableSync: boolean;
  refresh: () => Promise<void>;
  handleDiscover: () => Promise<void>;
  handlePin: () => Promise<void>;
  handleResolveIdentityReview: () => Promise<void>;
  handleSignIn: () => Promise<void>;
  handleConnectHosted: () => Promise<void>;
  handleCancelSignIn: () => Promise<void>;
  handleEnrollWithCode: () => Promise<void>;
  handleEnableSync: () => Promise<void>;
  handleMeshChange: () => Promise<void>;
  refreshHostedEntitlement: () => Promise<void>;
}

function toErrorMessage(error: unknown, fallback: string): string {
  return presentSetupError(error, fallback);
}

/**
 * Shared first-run setup controller. It keeps the onboarding card and any
 * compact settings entry point on the same ordering and security boundaries:
 * discover, pin, enroll, enable Sync, then opt this device into Mesh.
 */
export function useSyncMeshSetup({
  preview = false,
  initialMode = 'local',
}: { preview?: boolean; initialMode?: SyncSetupMode } = {}): SyncMeshSetupController {
  const credentialStorage = useCredentialStorage({ preview });
  const refreshCredentialStorage = credentialStorage.refresh;
  const [mode, setModeState] = useState<SyncSetupMode>(initialMode);
  const [endpoint, setEndpointState] = useState('');
  const [enrollmentCode, setEnrollmentCode] = useState('');
  const [status, setStatus] = useState<SyncBackendStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(!preview);
  const [runtime, setRuntime] = useState<SyncRuntimeStatus | null>(null);
  const [nameDraft, setDeviceName] = useState<string>();
  const deviceName = nameDraft ?? runtime?.suggestedDeviceName ?? '';
  const [security, setSecurity] = useState<SyncDeviceSecurityStatus | null>(null);
  const [recoveryCodePending, setRecoveryCodePending] = useState(false);
  const [adoptionPreview, setAdoptionPreview] = useState<SyncAdoptionPreviewItem[]>([]);
  const [adoptionPreviewAvailable, setAdoptionPreviewAvailable] = useState(false);
  const [conflicts, setConflicts] = useState<SyncConflictView[]>([]);
  const [devices, setDevices] = useState<SyncDevice[]>([]);
  const [rosterUnavailable, setRosterUnavailable] = useState(false);
  const [securityUnavailable, setSecurityUnavailable] = useState(false);
  const activeSession = useRef<string | undefined>(undefined);
  const [discovery, setDiscovery] = useState<SyncBackendDiscovery | null>(null);
  const [busy, setBusy] = useState<SyncSetupBusy>(null);
  const [error, setError] = useState<string | null>(null);
  const runtimeRefreshSequence = useRef(0);
  const fullRefreshSequence = useRef(0);
  const deviceRefreshSequence = useRef(0);
  const securityReady = useRef(false);
  const lastSecurityRefresh = useRef(0);
  const liveViews = useRef(false);
  const rosterDirty = useRef(false);
  const signInSequence = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    if (preview) return;
    const sequence = ++fullRefreshSequence.current;
    runtimeRefreshSequence.current += 1;
    setStatusLoading(true);
    setError(null);
    setBusy((current) => (current === null ? 'loading' : current));
    try {
      const [statusNext, runtimeNext, previewNext, conflictsNext] = await Promise.all([
        window.mezair.syncBackend.status(),
        window.mezair.syncRuntime.status(),
        window.mezair.syncRuntime.preview().catch(() => null),
        window.mezair.syncRuntime.conflicts().catch(() => []),
        refreshCredentialStorage(),
      ]);
      const hosted = canReadAccount(runtimeNext)
        ? await window.mezair.syncRuntime.refreshHostedEntitlement().catch(() => runtimeNext.hosted)
        : runtimeNext.hosted;
      const runtimeWithHosted = { ...runtimeNext, hosted };
      if (sequence !== fullRefreshSequence.current) return;
      setStatus(statusNext);
      setRuntime(runtimeWithHosted);
      if (activeSession.current !== sessionKey(runtimeNext)) {
        setSecurity(null);
        setDevices([]);
        setRosterUnavailable(false);
        setSecurityUnavailable(false);
        securityReady.current = false;
      }
      activeSession.current = sessionKey(runtimeNext);
      setAdoptionPreview(previewNext ?? []);
      setAdoptionPreviewAvailable(previewNext !== null);
      setConflicts(conflictsNext);
      const deviceRequest = ++deviceRefreshSequence.current;
      if (canReadAccount(runtimeNext)) {
        const [devicesNext, securityNext] = await Promise.all([
          window.mezair.syncRuntime.meshDeviceRoster(true).catch(() => null),
          window.mezair.syncRuntime.getDeviceSecurityStatus().catch(() => null),
        ]);
        if (sequence !== fullRefreshSequence.current) return;
        if (deviceRequest === deviceRefreshSequence.current) {
          if (devicesNext) setDevices(devicesNext);
          setRosterUnavailable(!devicesNext);
          const verified = securityNext?.accountId === runtimeNext.auth.accountId;
          if (securityNext) setSecurity(verified ? securityNext : null);
          setSecurityUnavailable(!verified);
          securityReady.current = verified && securityNext?.hasAccountKey === true;
          lastSecurityRefresh.current = Date.now();
        }
      } else {
        setDevices([]);
        setSecurity(null);
        securityReady.current = false;
      }
      if (statusNext.connectionMode !== 'local') setModeState(statusNext.connectionMode);
      setEndpointState((current) => {
        if (statusNext.baseUrl !== null) return statusNext.baseUrl;
        return statusNext.hostedBackendUrl !== null && current.trim() === ''
          ? statusNext.hostedBackendUrl
          : current;
      });
    } catch (err) {
      setError(toErrorMessage(err, 'Could not read Sync & Mesh status.'));
    } finally {
      if (sequence === fullRefreshSequence.current) {
        setStatusLoading(false);
        setBusy((current) => (current === 'loading' ? null : current));
      }
    }
  }, [preview, refreshCredentialStorage]);

  const setMode = useCallback((next: SyncSetupMode): void => {
    setModeState(next);
    setDiscovery(null);
  }, []);

  const setEndpoint = useCallback((next: string): void => {
    setEndpointState(next);
    setDiscovery(null);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (preview || busy !== null) return;
    return window.mezair.syncRuntime.onSessionExpiryChanged(() => void refresh());
  }, [busy, preview, refresh]);

  // Share the visible roster read with chat. Never refresh a hidden Settings view.
  useEffect(() => {
    if (preview || !runtime || !canReadAccount(runtime)) return;
    let current = true;
    const key = sessionKey(runtime);
    const readRoster = async (fresh = false) => {
      rosterDirty.current = true;
      if (document.hidden || activeSession.current !== key) return;
      rosterDirty.current = false;
      const request = ++deviceRefreshSequence.current;
      lastSecurityRefresh.current = Date.now();
      const [rows, view] = await Promise.all([
        window.mezair.syncRuntime.meshDeviceRoster(fresh).catch(() => null),
        window.mezair.syncRuntime.getDeviceSecurityStatus().catch(() => null),
      ]);
      if (!current || request !== deviceRefreshSequence.current || activeSession.current !== key)
        return;
      if (rows) setDevices(rows);
      setRosterUnavailable(!rows);
      const verified = view !== null && view.accountId === runtime.auth.accountId;
      if (view) setSecurity(verified ? view : null);
      setSecurityUnavailable(!verified);
      securityReady.current = verified && view.hasAccountKey;
      lastSecurityRefresh.current = Date.now();
    };
    const companion = window.mezair.mobileCompanion.onEvent((event) => {
      if (event.type === 'settings') void readRoster(true);
    });
    const unsubscribe = window.mezair.syncRuntime.onMeshViewsChanged((change) => {
      liveViews.current = change.live;
      if (change.reset) {
        deviceRefreshSequence.current++;
        runtimeRefreshSequence.current++;
        activeSession.current = undefined;
        setDevices([]);
        setSecurity(null);
        securityReady.current = false;
      } else if (change.areas.includes('devices')) {
        void readRoster();
      }
    });
    const resume = () => {
      if (
        !document.hidden &&
        (rosterDirty.current ||
          Date.now() - lastSecurityRefresh.current >= SECURITY_REFRESH_INTERVAL_MS)
      )
        void readRoster(true);
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    return () => {
      current = false;
      liveViews.current = false;
      companion();
      unsubscribe();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', resume);
    };
  }, [
    preview,
    runtime?.auth.state,
    runtime?.auth.accountId,
    runtime?.auth.enrollmentId,
    runtime?.datasetEpoch,
    runtime?.sessionExpired,
    runtime?.credentialIssue,
    runtime?.backendIdentityReviewRequired,
  ]);

  // Keep connection and worker badges current without re-running the heavier
  // status/preview/entitlement/device load. This is deliberately visibility-
  // aware and best-effort: a stale badge is preferable to turning a transient
  // IPC failure into an onboarding error.
  const refreshRuntime = useCallback(async (): Promise<void> => {
    const sequence = ++runtimeRefreshSequence.current;
    try {
      const readSecurity =
        !securityReady.current ||
        Date.now() - lastSecurityRefresh.current >=
          (liveViews.current ? MESH_CONSISTENCY_MS : SECURITY_REFRESH_INTERVAL_MS);
      const next = await window.mezair.syncRuntime.status();
      if (sequence !== runtimeRefreshSequence.current) return;
      if (sessionKey(next) !== activeSession.current) {
        setRuntime(next);
        setSecurity(null);
        setDevices([]);
        securityReady.current = false;
        await refresh();
        return;
      }
      setRuntime((current) =>
        current === null ? next : { ...next, hosted: current.hosted ?? next.hosted },
      );
      if (!canReadAccount(next)) {
        setSecurity(null);
        securityReady.current = false;
      } else if (readSecurity) {
        const securityNext = await window.mezair.syncRuntime
          .getDeviceSecurityStatus()
          .catch(() => null);
        if (sequence !== runtimeRefreshSequence.current) return;
        const sameAccount = securityNext !== null && securityNext.accountId === next.auth.accountId;
        // A failed poll says nothing about key loss. Keep the last known
        // state only for this exact session and name the connectivity issue.
        if (securityNext) setSecurity(sameAccount ? securityNext : null);
        setSecurityUnavailable(!sameAccount);
        securityReady.current = sameAccount && securityNext?.hasAccountKey === true;
        lastSecurityRefresh.current = Date.now();
      }
    } catch {
      // Full refreshes and the next poll remain authoritative.
    }
  }, [refresh]);

  useEffect(() => {
    const shouldPoll =
      !preview &&
      busy === null &&
      runtime !== null &&
      !runtime.sessionExpired &&
      (runtime.syncEnabled || runtime.auth.state === 'signed-in');
    if (!shouldPoll) return undefined;

    const stop = pollWhileVisible(refreshRuntime, RUNTIME_POLL_INTERVAL_MS);
    return () => {
      runtimeRefreshSequence.current += 1;
      stop();
    };
  }, [busy, preview, refreshRuntime, runtime?.auth.state, runtime?.syncEnabled, runtime?.sessionExpired]);

  const handleDiscover = useCallback(async (): Promise<void> => {
    if (endpoint.trim() === '') return;
    setBusy('discovering');
    setError(null);
    setDiscovery(null);
    try {
      setDiscovery(await window.mezair.syncBackend.discover(endpoint.trim()));
    } catch (err) {
      setError(toErrorMessage(err, 'That backend could not be reached.'));
    } finally {
      setBusy(null);
    }
  }, [endpoint]);

  const handlePin = useCallback(async (): Promise<void> => {
    if (discovery === null) return;
    setBusy('pinning');
    setError(null);
    try {
      await window.mezair.syncBackend.pin({
        baseUrl: discovery.baseUrl,
        descriptor: discovery.descriptor,
        connectionMode: mode,
      });
      setDiscovery(null);
      await refresh();
    } catch (err) {
      setError(toErrorMessage(err, 'Could not save this backend.'));
    } finally {
      setBusy(null);
    }
  }, [discovery, mode, refresh]);

  const handleResolveIdentityReview = useCallback(async (): Promise<void> => {
    if (!status?.backendId) return;
    setBusy('reviewing');
    setError(null);
    try {
      await window.mezair.syncBackend.resolveReview(status.backendId);
      await refresh();
    } catch (err) {
      setError(toErrorMessage(err, 'Could not confirm this backend identity.'));
    } finally {
      setBusy(null);
    }
  }, [refresh, status?.backendId]);

  const handleSignIn = useCallback(async (): Promise<void> => {
    const attempt = ++signInSequence.current;
    setBusy('signing-in');
    setError(null);
    try {
      await window.mezair.syncRuntime.signIn(deviceName);
      if (attempt !== signInSequence.current) return;
      await refresh();
    } catch (err) {
      if (attempt !== signInSequence.current) return;
      await refreshCredentialStorage();
      setError(toErrorMessage(err, 'Sign-in did not complete.'));
    } finally {
      if (attempt === signInSequence.current) setBusy(null);
    }
  }, [deviceName, refresh, refreshCredentialStorage]);

  const handleConnectHosted = useCallback(async (): Promise<void> => {
    if (preview) return;
    const attempt = ++signInSequence.current;
    setBusy('signing-in');
    setError(null);
    try {
      await window.mezair.syncRuntime.connectHosted(deviceName);
      if (attempt !== signInSequence.current) return;
      await refresh();
    } catch (err) {
      if (attempt !== signInSequence.current) return;
      setError(toErrorMessage(err, 'Sign-in did not complete. Try again.'));
      // A changed service identity must be visible even when sign-in stops.
      await refresh().catch(() => undefined);
      if (attempt !== signInSequence.current) return;
      setError(toErrorMessage(err, 'Sign-in did not complete. Try again.'));
    } finally {
      if (attempt === signInSequence.current) setBusy(null);
    }
  }, [deviceName, preview, refresh]);

  const handleCancelSignIn = useCallback(async (): Promise<void> => {
    signInSequence.current += 1;
    setBusy('cancelling');
    setError(null);
    try {
      await window.mezair.syncRuntime.cancelSignIn();
      await refresh();
    } catch (failure) {
      setError(toErrorMessage(failure, 'Could not cancel sign-in. Try again.'));
    } finally {
      setBusy(null);
    }
  }, [refresh]);

  const handleEnrollWithCode = useCallback(async (): Promise<void> => {
    if (enrollmentCode.trim() === '') return;
    setBusy('enrolling');
    setError(null);
    try {
      await window.mezair.syncRuntime.enrollWithCode(enrollmentCode.trim(), deviceName);
      setEnrollmentCode('');
      await refresh();
    } catch (err) {
      setError(toErrorMessage(err, 'That enrollment code could not be redeemed.'));
    } finally {
      setBusy(null);
    }
  }, [deviceName, enrollmentCode, refresh]);

  const handleEnableSync = useCallback(async (): Promise<void> => {
    setBusy('enabling');
    setError(null);
    try {
      await window.mezair.syncRuntime.enable();
      await refresh();
    } catch (err) {
      setError(toErrorMessage(err, 'Sync could not be enabled.'));
    } finally {
      setBusy(null);
    }
  }, [refresh]);

  const handleMeshChange = useCallback(async (): Promise<void> => {
    if (runtime?.syncEnabled !== true) return;
    setBusy('mesh');
    setError(null);
    try {
      await window.mezair.syncRuntime.setMeshWorker(!runtime.meshWorker.enabled);
      await refresh();
    } catch (err) {
      setError(toErrorMessage(err, 'Mesh could not be updated.'));
    } finally {
      setBusy(null);
    }
  }, [refresh, runtime]);

  const refreshHostedEntitlement = useCallback(async (): Promise<void> => {
    try {
      const session = activeSession.current;
      if (!session || document.hidden) return;
      const hosted = await window.mezair.syncRuntime.refreshHostedEntitlement(true);
      if (session === activeSession.current)
        setRuntime((current) => (current === null ? current : { ...current, hosted }));
    } catch {
      // Focus refresh is best-effort; the next full refresh remains authoritative.
    }
  }, []);

  const backendPinned =
    status?.backendId !== null &&
    status?.backendId !== undefined &&
    status.state !== 'disconnected';
  const signedIn = runtime?.auth.state === 'signed-in';
  const authModes = status?.authModes ?? discovery?.descriptor.authModes ?? [];
  // Existing session tokens may still use the vault after switching storage.
  const storageReady = credentialStorage.isReady && !runtime?.credentialIssue;
  const canEnableSync =
    storageReady &&
    backendPinned === true &&
    signedIn &&
    adoptionPreviewAvailable &&
    status?.identityReviewRequired !== true &&
    runtime?.sessionExpired !== true;

  return {
    credentialStorage: { ...credentialStorage, isReady: storageReady },
    mode,
    setMode,
    endpoint,
    setEndpoint,
    deviceName,
    setDeviceName,
    enrollmentCode,
    setEnrollmentCode,
    status,
    statusLoading,
    runtime,
    security,
    recoveryCodePending,
    setRecoveryCodePending,
    adoptionPreview,
    adoptionPreviewAvailable,
    conflicts,
    devices,
    rosterUnavailable,
    securityUnavailable,
    discovery,
    busy,
    error,
    isBusy: credentialStorage.busy || (busy !== null && busy !== 'loading'),
    backendPinned,
    signedIn,
    authModes,
    canEnableSync,
    refresh,
    handleDiscover,
    handlePin,
    handleResolveIdentityReview,
    handleSignIn,
    handleConnectHosted,
    handleCancelSignIn,
    handleEnrollWithCode,
    handleEnableSync,
    handleMeshChange,
    refreshHostedEntitlement,
  };
}
