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
  recoveryCodeOwner: string;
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
  // Expiry keeps the issuing panel mounted. A different account, epoch or
  // enrollment can replace it without a reset event from the main process.
  const recoveryCodeOwner = JSON.stringify([
    status?.backendId,
    runtime?.auth.accountId,
    runtime?.auth.enrollmentId,
    runtime?.datasetEpoch,
  ]);
  const [recovery, setRecovery] = useState({ owner: recoveryCodeOwner, pending: false });
  if (recovery.owner !== recoveryCodeOwner)
    setRecovery({ owner: recoveryCodeOwner, pending: false });
  const recoveryCodePending = recovery.owner === recoveryCodeOwner && recovery.pending;
  const setRecoveryCodePending = useCallback(
    (pending: boolean) => {
      setRecovery((current) =>
        current.owner === recoveryCodeOwner ? { ...current, pending } : current,
      );
    },
    [recoveryCodeOwner],
  );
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
  const securityRetries = useRef(0);
  const lastSecurityRefresh = useRef(0);
  const liveViews = useRef(false);
  const rosterDirty = useRef(false);
  const signInSequence = useRef(0);

  const readRoster = useCallback(async (session: SyncRuntimeStatus, fresh = false) => {
    const key = sessionKey(session);
    if (activeSession.current !== key || !canReadAccount(session)) return;
    rosterDirty.current = document.hidden;
    if (document.hidden) return;
    const request = ++deviceRefreshSequence.current;
    lastSecurityRefresh.current = Date.now();
    const [rows, view] = await Promise.all([
      window.mezair.syncRuntime.meshDeviceRoster(fresh).catch(() => null),
      window.mezair.syncRuntime.getDeviceSecurityStatus().catch(() => null),
    ]);
    if (request !== deviceRefreshSequence.current || activeSession.current !== key) return;
    const verified = view !== null && view.accountId === session.auth.accountId;
    if (rows && (!view || verified)) setDevices(rows);
    setRosterUnavailable(!rows || (!!view && !verified));
    if (view) setSecurity(verified ? view : null);
    setSecurityUnavailable(!verified);
    securityRetries.current =
      verified && view.hasAccountKey && rows ? 0 : Math.min(5, securityRetries.current + 1);
    lastSecurityRefresh.current = Date.now();
  }, []);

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
      if (sequence !== fullRefreshSequence.current) return;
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
        securityRetries.current = 0;
      }
      activeSession.current = sessionKey(runtimeNext);
      setAdoptionPreview(previewNext ?? []);
      setAdoptionPreviewAvailable(previewNext !== null);
      setConflicts(conflictsNext);
      if (canReadAccount(runtimeNext)) {
        await readRoster(runtimeNext, true);
        if (sequence !== fullRefreshSequence.current) return;
      } else {
        deviceRefreshSequence.current++;
        setDevices([]);
        setSecurity(null);
        securityRetries.current = 0;
      }
      if (statusNext.connectionMode !== 'local') setModeState(statusNext.connectionMode);
      setEndpointState((current) => {
        if (statusNext.baseUrl !== null) return statusNext.baseUrl;
        return statusNext.hostedBackendUrl !== null && current.trim() === ''
          ? statusNext.hostedBackendUrl
          : current;
      });
    } catch (err) {
      if (sequence === fullRefreshSequence.current)
        setError(toErrorMessage(err, 'Could not read Sync & Mesh status.'));
    } finally {
      if (sequence === fullRefreshSequence.current) {
        setStatusLoading(false);
        setBusy((current) => (current === 'loading' ? null : current));
      }
    }
  }, [preview, refreshCredentialStorage, readRoster]);

  const setMode = useCallback((next: SyncSetupMode): void => {
    setModeState(next);
    setDiscovery(null);
  }, []);

  const setEndpoint = useCallback((next: string): void => {
    setEndpointState(next);
    setDiscovery(null);
  }, []);

  // Fence the initial read as well as later refreshes. A reset can arrive
  // while status or the entitlement read is still awaiting another window.
  useEffect(() => {
    if (preview) return;
    let pending = true;
    const resume = () => {
      if (!pending || document.hidden) return;
      pending = false;
      void refresh();
    };
    const invalidate = () => {
      fullRefreshSequence.current++;
      deviceRefreshSequence.current++;
      runtimeRefreshSequence.current++;
      activeSession.current = undefined;
      securityRetries.current = 0;
    };
    const unsubscribe = window.mezair.syncRuntime.onMeshViewsChanged((change) => {
      liveViews.current = change.live;
      if (!change.reset) return;
      invalidate();
      // Keep the existing security panel mounted while the same account
      // saves its one-time recovery code. Lock, sign-out and account changes
      // must still remove it and discard any previous account's code.
      if (change.sessionExpired) {
        setRuntime((previous) => previous && { ...previous, sessionExpired: true });
      } else {
        setRuntime(null);
        setStatus(null);
        setRecovery((current) => (current.pending ? { ...current, pending: false } : current));
      }
      setSecurity(null);
      setDevices([]);
      setConflicts([]);
      setAdoptionPreview([]);
      setAdoptionPreviewAvailable(false);
      setDiscovery(null);
      setError(null);
      pending = true;
      resume();
    });
    document.addEventListener('visibilitychange', resume);
    resume();
    return () => {
      invalidate();
      unsubscribe();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [preview, refresh]);

  useEffect(() => {
    if (preview || busy !== null) return;
    return window.mezair.syncRuntime.onSessionExpiryChanged(() => void refresh());
  }, [busy, preview, refresh]);

  // Share the visible roster read with chat. Never refresh a hidden Settings view.
  useEffect(() => {
    if (preview || !runtime || !canReadAccount(runtime)) return;
    const companion = window.mezair.mobileCompanion.onEvent((event) => {
      if (event.type === 'settings') void readRoster(runtime, true);
    });
    const unsubscribe = window.mezair.syncRuntime.onMeshViewsChanged((change) => {
      if (!change.reset && change.areas.includes('devices')) void readRoster(runtime);
    });
    const resume = () => {
      if (
        !document.hidden &&
        (rosterDirty.current ||
          Date.now() - lastSecurityRefresh.current >= SECURITY_REFRESH_INTERVAL_MS)
      )
        void readRoster(runtime, true);
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    return () => {
      companion();
      unsubscribe();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', resume);
    };
  }, [
    preview,
    readRoster,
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
      // Keep setup responsive without polling a pending key or failed roster
      // every five seconds indefinitely. A trust hint still refreshes at once.
      const failures = securityRetries.current;
      const delay = failures
        ? Math.min(SECURITY_REFRESH_INTERVAL_MS, RUNTIME_POLL_INTERVAL_MS * 2 ** (failures - 1))
        : liveViews.current
          ? MESH_CONSISTENCY_MS
          : SECURITY_REFRESH_INTERVAL_MS;
      const readSecurity = Date.now() - lastSecurityRefresh.current >= delay;
      const next = await window.mezair.syncRuntime.status();
      if (sequence !== runtimeRefreshSequence.current) return;
      if (sessionKey(next) !== activeSession.current) {
        setRuntime(next);
        setSecurity(null);
        setDevices([]);
        securityRetries.current = 0;
        await refresh();
        return;
      }
      setRuntime((current) =>
        current === null ? next : { ...next, hosted: current.hosted ?? next.hosted },
      );
      if (!canReadAccount(next)) {
        setSecurity(null);
        securityRetries.current = 0;
      } else if (readSecurity) {
        // A lease can expire without another event. Refresh availability with
        // the security check so a stale Ready badge always has a deadline.
        await readRoster(next, true);
      }
    } catch {
      // Full refreshes and the next poll remain authoritative.
    }
  }, [refresh, readRoster]);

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
    recoveryCodeOwner,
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
