import {
  HOSTED_CHAT_TARGET,
  invalidateDestination,
  LOST_CHAT_TARGET,
  remoteDestinationError,
  workerCredential,
  type HostedAvailability,
} from './remote-launch';
import type { CloudLaunchReview, RemoteChatSelection } from '../../../shared/remote-chat';
import {
  remoteLaunchError,
  sharesSourceCredential,
  OPEN_CLAUDE_TERMINAL,
} from '../../../shared/remote-chat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentProvider,
  ChatAttachment,
  CodexMode,
  CodexSession,
  ReasoningEffort,
} from '../../../shared/types';
import type { RemoteChatRecord, RemoteCredentialChoice } from '../../../shared/remote-chat';
import type { CloudAgentProviderStatus } from '../../../shared/cloud-agent';
import type {
  ApprovalRecord,
  SyncAttemptActivity,
  SyncDevice,
  SyncRuntimeStatus,
} from '../../../shared/sync-runtime';
import type { PermissionProfile } from '../../../shared/agent-access';
import {
  remoteThreadAccessError,
  readThreadAccessStore,
  resolveThreadAccessSelection,
  awaitThreadAccessChange,
  assertThreadAccessReady,
} from './thread-access';
import { useApprovalDeadlines } from '../../hooks/useApprovalDeadlines';
import { watchMeshView, type MeshViewWatch } from '../../utils/mesh-view-refresh';
import { sharedPollingCache } from '../../utils/shared-polling-cache';

export { HOSTED_CHAT_TARGET };
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'paused', 'ended']);
const TERMINAL_MESH_JOBS = new Set(['completed', 'failed', 'cancelled', 'unknown-outcome']);
const CHAT_RECORDS_POLL_MS = 5_000;
const CHAT_RECORDS_MAX_STALE_MS = 20_000;
const DEVICE_ROSTER_POLL_MS = 15_000;
const AGENT_SETTINGS_POLL_MS = 15_000;
const AGENT_SETTINGS_MAX_STALE_MS = 30_000;
const MESH_JOB_POLL_MS = 5_000;
const MESH_JOB_LIVE_CHECK_MS = 30_000;
const MESH_STATUS_PUSH_MIN_INTERVAL_MS = 2_000;
const SYNC_SCOPE_POLL_MS = 5_000;
const SYNC_SCOPE_MAX_STALE_MS = 10_000;

type ChatDestination = SyncDevice & { workerExpiresAt?: string };

interface ChatTargetSyncScope {
  credentialIssue?: SyncRuntimeStatus['credentialIssue'];
  backendId: string | null;
  accountId: string | null;
  datasetEpoch: string | null;
  enrollmentId: string | null;
  authState: string;
  needsIdentityReview: boolean;
  recovering: boolean;
  meshHosts: SyncRuntimeStatus['meshHosts'];
}

interface MeshJobView {
  attemptId: string | null;
  approvals: ApprovalRecord[];
  terminal: boolean;
}

let activeSyncScopeFingerprint: string | null = null;
let activeSyncScopeRevision = 0;

function cacheKeyForSyncScope(scope: ChatTargetSyncScope | undefined): string | null {
  if (scope === undefined) {
    if (activeSyncScopeFingerprint !== null) {
      activeSyncScopeFingerprint = null;
      activeSyncScopeRevision += 1;
    }
    return null;
  }

  const fingerprint = JSON.stringify([
    scope.backendId,
    scope.accountId,
    scope.datasetEpoch,
    scope.enrollmentId,
    scope.authState,
    scope.credentialIssue,
    scope.needsIdentityReview,
    scope.recovering,
  ]);
  if (activeSyncScopeFingerprint !== fingerprint) {
    activeSyncScopeFingerprint = fingerprint;
    activeSyncScopeRevision += 1;
  }
  const authenticated =
    scope.backendId !== null &&
    scope.accountId !== null &&
    scope.datasetEpoch !== null &&
    scope.enrollmentId !== null &&
    scope.authState === 'signed-in' &&
    !scope.credentialIssue &&
    !scope.recovering &&
    !scope.needsIdentityReview;
  return authenticated ? `${fingerprint}:${activeSyncScopeRevision}` : null;
}

export function useChatRunTarget(input: {
  workspaceId?: string;
  needsSetup?: boolean;
  threadId: string | null;
  sourceSessionId?: string;
  provider: AgentProvider;
  model: string;
  permissionMode: CodexMode;
  workspaceDefault?: CodexMode | null;
  permissionProfile?: PermissionProfile;
  accessError?: string;
  accessChanging?: boolean;
  reasoningEffort: ReasoningEffort;
  ensureThread: (firstPrompt?: string) => Promise<string>;
}) {
  const latestInput = useRef(input);
  latestInput.current = input;
  const [selectedTarget, updateTarget] = useState('local');
  const [devices, setDevices] = useState<ChatDestination[]>([]);
  const deviceWatch = useRef<MeshViewWatch | null>(null);
  const liveViews = useRef(false);
  const jobWatch = useRef<MeshViewWatch | null>(null);
  const freshRoster = useRef(false);
  const [scopeGeneration, setScopeGeneration] = useState(0);
  const [credentialIssue, setCredentialIssue] = useState<SyncRuntimeStatus['credentialIssue']>();
  const [sessionIssue, setSessionIssue] = useState<string | null>(null);
  const [rosterError, setRosterError] = useState(false);
  const [unmapped, setUnmapped] = useState<string>();
  const [meshHosts, setMeshHosts] = useState<SyncRuntimeStatus['meshHosts']>([]);
  const [providers, setProviders] = useState<CloudAgentProviderStatus[]>([]);
  const [records, setRecords] = useState<RemoteChatRecord[]>([]);
  const [meshJobView, setMeshJobView] = useState<{ jobId: string; value: MeshJobView } | null>(
    null,
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [credentialChoice, setCredentialChoice] = useState<RemoteCredentialChoice>('codex-account');
  const [activity, setActivity] = useState<SyncAttemptActivity[]>([]);
  const [legacyId, setLegacyId] = useState<string | null>(null);
  const [limits, setLimits] = useState<HostedAvailability | 'unavailable'>();
  const [grantConsent, setGrantConsent] = useState<string>();
  const expected = useRef<RemoteChatSelection['expectedScope'] | undefined>(undefined);
  const submitting = useRef(false);
  const [hostedAgentsEnabled, setHostedAgentsEnabled] = useState(false);
  const [dismissedApprovalIds, setDismissedApprovalIds] = useState<string[]>([]);
  const [cacheScopeKey, setCacheScopeKey] = useState<string | null>(null);
  const pending = useRef<{ key: string; id: string } | null>(null);
  const workspaceScope = useRef(input.workspaceId);
  workspaceScope.current = input.workspaceId;
  const activeCacheScopeKey = useRef(cacheScopeKey);
  activeCacheScopeKey.current = cacheScopeKey;
  const record = records.find(
    (row) =>
      row.workspaceId === input.workspaceId &&
      ((input.threadId && row.sourceThreadId === input.threadId) ||
        (input.sourceSessionId && row.sourceSessionId === input.sourceSessionId) ||
        row.id === legacyId),
  );
  const [binding, setBinding] = useState<{ key: string; remote: boolean }>();
  const bindingKey = JSON.stringify([input.workspaceId, input.threadId, input.sourceSessionId]);
  const knownRemote = !!record;
  useEffect(() => {
    if (knownRemote) {
      setBinding({ key: bindingKey, remote: true });
      return;
    }
    if (!input.workspaceId || (!input.threadId && !input.sourceSessionId)) return;
    let active = true;
    void window.mezair.syncRuntime
      .hasRemoteChatBinding(input.workspaceId, input.threadId ?? undefined, input.sourceSessionId)
      .then((bound) => {
        if (active) setBinding({ key: bindingKey, remote: bound });
      })
      .catch(() => {
        // Main rechecks the durable binding before sending any local message.
      });
    return () => {
      active = false;
    };
  }, [bindingKey, input.workspaceId, input.threadId, input.sourceSessionId, knownRemote]);
  const missingRecord = !record && binding?.key === bindingKey && binding.remote;
  const target = missingRecord ? LOST_CHAT_TARGET : selectedTarget;
  const remote = target !== 'local' || record !== undefined || sending;
  const busy = sending || (record !== undefined && !TERMINAL.has(record.state));
  const hosted = target === HOSTED_CHAT_TARGET || record?.environmentId !== undefined;
  const selectedDevice = devices.find((device) => device.enrollmentId === target);
  const selectedWorker =
    selectedDevice?.enrollmentClass === 'ephemeral' ? selectedDevice : undefined;
  const customerWorker = !!selectedWorker;
  const cloud = hosted || customerWorker;
  const [review, setReview] = useState<CloudLaunchReview>();
  const [reviewError, setReviewError] = useState<string>();
  useEffect(() => {
    setReview(undefined);
    setReviewError(undefined);
    setGrantConsent(undefined);
    const workspaceId = input.workspaceId;
    const expectedScope = expected.current;
    if (!cloud || record || !cacheScopeKey || !workspaceId || !expectedScope) return;
    let active = true;
    const refresh = async () => {
      try {
        const result = await window.mezair.syncRuntime.reviewCloudLaunch({
          workspaceId,
          expectedScope,
        });
        if (active) {
          setReview(result);
          setReviewError(undefined);
        }
      } catch (error) {
        if (active) {
          setReview(undefined);
          setReviewError(
            error instanceof Error ? error.message : 'Check the repository remotes and commits.',
          );
        }
      }
    };
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [cloud, record?.id, cacheScopeKey, input.workspaceId, target]);
  const provider = providers.find((item) => item.provider === input.provider);
  const providerReady =
    provider?.enabled === true &&
    (input.provider === 'codex' || input.provider === 'claude' || provider.connected);
  const codexAuth = providers.find((row) => row.provider === 'codex')?.codexAuth;
  const credential =
    record?.credentialChoice ?? workerCredential(cloud, input.provider, credentialChoice);
  const terminal = credential === 'claude-terminal';
  const requiresGrant =
    remote &&
    !record &&
    target !== LOST_CHAT_TARGET &&
    (cloud || sharesSourceCredential(credential));
  const grantKey = JSON.stringify([
    cacheScopeKey,
    input.workspaceId,
    input.threadId,
    target,
    input.provider,
    input.model,
    input.permissionMode,
    input.reasoningEffort,
    credential,
    review?.digest,
    selectedWorker?.workerExpiresAt,
    typeof limits === 'object' ? limits.allowance?.resetsAt : null,
    hosted && typeof limits === 'object' ? limits.maxTtlSeconds : null,
  ]);
  const grantApproved = grantConsent === grantKey;
  const approveGrant = (approved: boolean) => setGrantConsent(approved ? grantKey : undefined);
  const setTarget = useCallback(
    (next: string) => {
      if (submitting.current || missingRecord || next === LOST_CHAT_TARGET) return;
      setGrantConsent(undefined);
      if (next === HOSTED_CHAT_TARGET && !hostedAgentsEnabled) return;
      setError(null);
      updateTarget(next);
      const worker = devices.some(
        (device) => device.enrollmentId === next && device.enrollmentClass === 'ephemeral',
      );
      setCredentialChoice(next === HOSTED_CHAT_TARGET || worker ? 'codex-account' : 'target-local');
    },
    [hostedAgentsEnabled, missingRecord, devices],
  );

  useEffect(
    () =>
      window.mezair.syncRuntime.onMeshViewsChanged((change) => {
        liveViews.current = change.live;
        if (!change.reset) return;
        // Retire both local state and old IPC results, including a same-account sign-in.
        expected.current = undefined;
        activeCacheScopeKey.current = null;
        setCacheScopeKey(null);
        setRecords([]);
        setDevices([]);
        setMeshHosts([]);
        setProviders([]);
        setHostedAgentsEnabled(false);
        setMeshJobView(null);
        setDismissedApprovalIds([]);
        setActivity([]);
        setGrantConsent(undefined);
        setError(null);
        pending.current = null;
        updateTarget(invalidateDestination);
        setScopeGeneration((value) => value + 1);
      }),
    [],
  );

  const scopeQuery = 'chat-run-target:sync-scope:' + scopeGeneration;
  useEffect(
    () =>
      sharedPollingCache.subscribe(
        scopeQuery,
        async (): Promise<ChatTargetSyncScope> => {
          const [runtime, backend] = await Promise.all([
            window.mezair.syncRuntime.status(),
            window.mezair.syncBackend.status(),
          ]);
          return {
            credentialIssue: runtime.credentialIssue,
            backendId: backend.backendId,
            accountId: runtime.auth.accountId,
            datasetEpoch: runtime.datasetEpoch,
            enrollmentId: runtime.auth.enrollmentId,
            authState: runtime.sessionExpired ? 'expired' : runtime.auth.state,
            needsIdentityReview: runtime.backendIdentityReviewRequired,
            recovering: runtime.recovering,
            meshHosts: runtime.meshHosts,
          };
        },
        (snapshot) => {
          const current = snapshot.value;
          setCredentialIssue(current?.credentialIssue);
          setSessionIssue(
            current?.authState === 'expired'
              ? 'Sign in again to reconnect Mesh.'
              : current?.needsIdentityReview
                ? 'Review your Sync service before reconnecting Mesh.'
                : current?.recovering
                  ? 'Sync is recovering. Your draft stays here.'
                  : !current && snapshot.error
                    ? 'Could not check your Sync session.'
                    : null,
          );
          const scope = cacheKeyForSyncScope(current);
          const nextKey = scope && scope + ':' + scopeGeneration;
          expected.current =
            nextKey &&
            current &&
            current.backendId &&
            current.accountId &&
            current.datasetEpoch &&
            current.enrollmentId
              ? {
                  backendId: current.backendId,
                  accountId: current.accountId,
                  datasetEpoch: current.datasetEpoch,
                  enrollmentId: current.enrollmentId,
                }
              : undefined;
          if (activeCacheScopeKey.current !== nextKey) {
            setRecords([]);
            setDevices([]);
            setProviders([]);
            setHostedAgentsEnabled(false);
            setMeshJobView(null);
            setDismissedApprovalIds([]);
            setActivity([]);
            updateTarget(invalidateDestination);
            setGrantConsent(undefined);
            pending.current = null;
            setError(null);
          }
          setMeshHosts(nextKey && current ? current.meshHosts : []);
          activeCacheScopeKey.current = nextKey;
          setCacheScopeKey(nextKey);
        },
        {
          pollIntervalMs: SYNC_SCOPE_POLL_MS,
          maxAgeMs: SYNC_SCOPE_POLL_MS,
          maxStaleMs: SYNC_SCOPE_MAX_STALE_MS,
        },
      ),
    [scopeQuery, scopeGeneration],
  );

  useEffect(() => {
    setLimits(undefined);
    if (!hosted || !hostedAgentsEnabled || record || !cacheScopeKey) return;
    return sharedPollingCache.subscribe(
      'chat-run-target:' + cacheScopeKey + ':hosted-limits',
      () => window.mezair.syncRuntime.getManagedEnvironmentLimits(),
      (snapshot) => {
        if (activeCacheScopeKey.current !== cacheScopeKey) return;
        const value = snapshot.value;
        if (value && value.maxTtlSeconds >= 0 && value.maxConcurrent > 0) setLimits(value);
        else if (snapshot.error || value) setLimits('unavailable');
      },
      { pollIntervalMs: 15_000, maxAgeMs: 5_000, maxStaleMs: 20_000 },
    );
  }, [hosted, hostedAgentsEnabled, record, cacheScopeKey]);

  useEffect(() => {
    updateTarget('local');
    setGrantConsent(undefined);
  }, [input.workspaceId]);

  useEffect(() => {
    setRecords([]);
    setDevices([]);
    setRosterError(false);
    setProviders([]);
    setHostedAgentsEnabled(false);
    setError(null);
    pending.current = null;
    setLegacyId(null);
    if (!input.workspaceId || !cacheScopeKey) return;
    let disposed = false;
    const workspaceId = input.workspaceId;
    const cacheKeyPrefix = `chat-run-target:${cacheScopeKey}`;
    const stopRecords = sharedPollingCache.subscribe(
      `${cacheKeyPrefix}:records:${workspaceId}`,
      () => window.mezair.syncRuntime.listRemoteChats(workspaceId),
      (snapshot) => {
        if (disposed || activeCacheScopeKey.current !== cacheScopeKey) return;
        setRecords(snapshot.value ?? []);
      },
      {
        pollIntervalMs: CHAT_RECORDS_POLL_MS,
        maxAgeMs: CHAT_RECORDS_POLL_MS,
        maxStaleMs: CHAT_RECORDS_MAX_STALE_MS,
      },
    );
    const stopAgentSettings = sharedPollingCache.subscribe(
      `${cacheKeyPrefix}:agent-settings`,
      () => window.mezair.cloudAgentSettings.get(),
      (snapshot) => {
        if (disposed || activeCacheScopeKey.current !== cacheScopeKey) return;
        if (snapshot.value === undefined) {
          setProviders([]);
          setHostedAgentsEnabled(false);
          return;
        }
        setProviders(snapshot.value.providers);
        // Hosted chat access is separately default-off. Provider settings do
        // not grant or turn on this target.
        setHostedAgentsEnabled(snapshot.value.mezairCloudAgentsEnabled === true);
      },
      {
        pollIntervalMs: AGENT_SETTINGS_POLL_MS,
        maxAgeMs: AGENT_SETTINGS_POLL_MS,
        maxStaleMs: AGENT_SETTINGS_MAX_STALE_MS,
      },
    );
    return () => {
      disposed = true;
      stopRecords();
      stopAgentSettings();
    };
  }, [input.workspaceId, cacheScopeKey]);

  useEffect(() => setLegacyId(null), [input.threadId]);

  // Preserve remote intent through expired cache entries and account changes.
  // Never silently convert a disconnected remote chat into a local send.
  const previousDestination = useRef<
    | { threadId: string | null; workspaceId?: string; recordId?: string; legacyId: string | null }
    | undefined
  >(undefined);
  useEffect(() => {
    const previous = previousDestination.current;
    previousDestination.current = {
      threadId: input.threadId,
      workspaceId: input.workspaceId,
      recordId: record?.id,
      legacyId,
    };
    if (record) {
      updateTarget(record.environmentId ? HOSTED_CHAT_TARGET : record.targetEnrollmentId);
      setGrantConsent(undefined);
      if (previous?.recordId !== record.id) setError(null);
    } else if (
      previous?.recordId &&
      previous.threadId === input.threadId &&
      previous.workspaceId === input.workspaceId &&
      previous.legacyId === legacyId
    ) {
      updateTarget(LOST_CHAT_TARGET);
      setGrantConsent(undefined);
    } else if (
      !sending &&
      previous &&
      (previous.threadId !== input.threadId || previous.legacyId !== legacyId)
    ) {
      setError(null);
      setGrantConsent(undefined);
      updateTarget('local');
    }
  }, [
    input.workspaceId,
    input.threadId,
    record?.id,
    record?.environmentId,
    record?.targetEnrollmentId,
    legacyId,
    sending,
  ]);

  // The selected remote destination needs current availability before dispatch.
  // A local chat and an established remote chat use change notices at rest.
  const choosingRemote = remote && !record && !hosted;
  useEffect(() => {
    if (!cacheScopeKey || !input.workspaceId) return;
    const watch = watchMeshView({
      area: 'devices',
      read: async () => {
        const api = window.mezair.syncRuntime;
        const fresh = freshRoster.current;
        freshRoster.current = false;
        const rows = (await api.meshDeviceRoster(fresh)).filter(
          (device) =>
            !device.self &&
            !device.revoked &&
            (device.enrollmentClass === 'ephemeral'
              ? device.customerWorker === true
              : device.trustState === 'trusted'),
        );
        if (activeCacheScopeKey.current !== cacheScopeKey) return [];
        if (!rows.some((row) => row.enrollmentClass === 'ephemeral')) return rows;
        const list = await api.listCloudEnvironments(false).catch(() => ({ environments: [] }));
        return rows.flatMap<ChatDestination>((row) => {
          if (row.enrollmentClass !== 'ephemeral') return [row];
          const worker = list.environments.find(
            (e) =>
              e.enrollmentId === row.enrollmentId &&
              e.provider === row.provider &&
              !e.reapRequestedAt &&
              !e.reapedAt &&
              (e.state === 'enrolled' || e.state === 'running') &&
              Date.parse(e.expiresAt ?? '') > Date.now(),
          );
          return worker ? [{ ...row, workerExpiresAt: worker.expiresAt }] : [];
        });
      },
      accept: (rows) => {
        if (activeCacheScopeKey.current !== cacheScopeKey) return;
        setRosterError(false);
        setDevices(rows);
      },
      reset: () => setDevices([]),
      fail: () => {
        if (activeCacheScopeKey.current !== cacheScopeKey) return;
        setRosterError(true);
        setDevices([]);
      },
      interval: (_, live) => (live && !choosingRemote ? null : DEVICE_ROSTER_POLL_MS),
    });
    deviceWatch.current = watch;
    return () => {
      deviceWatch.current = null;
      watch.dispose();
    };
  }, [cacheScopeKey, input.workspaceId, choosingRemote]);

  const checkDestinations = useCallback(() => {
    void deviceWatch.current?.refresh();
  }, []);

  const refreshDestinations = useCallback(async () => {
    await sharedPollingCache.refresh(scopeQuery);
    if (!activeCacheScopeKey.current || !deviceWatch.current) return;
    freshRoster.current = true;
    await deviceWatch.current.refresh();
  }, [scopeQuery]);

  useEffect(() => {
    const id = input.workspaceId;
    setUnmapped(undefined);
    if (!id || !input.needsSetup || !remote || record) return;
    // A persona or workflow preference can keep needs-setup true after the
    // last repository connects. Recheck mappings without resetting Run on.
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void window.mezair.workspace
        .repoDefinitions(id)
        .then((defs) => {
          if (request === revision)
            setUnmapped(defs.some((def) => !def.mappedRepoId) ? id : undefined);
        })
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener('mezair:workspaces-changed', refresh);
    return () => {
      revision++;
      window.removeEventListener('mezair:workspaces-changed', refresh);
    };
  }, [input.workspaceId, input.needsSetup, remote, record]);
  const needsCheckout =
    !!input.workspaceId &&
    input.needsSetup &&
    unmapped === input.workspaceId &&
    remote &&
    !record &&
    !!selectedDevice &&
    !pending.current;
  const connectionError =
    credentialIssue === 'locked'
      ? 'Unlock the vault on this device to reconnect Mesh.'
      : credentialIssue
        ? 'Check credential storage on this device to reconnect Mesh.'
        : (sessionIssue ??
          (rosterError
            ? 'Could not refresh your devices. Check Sync & Mesh and try again.'
            : null));
  const launchError =
    remote && (credentialIssue || sessionIssue || (!record && rosterError && !hosted))
      ? connectionError
      : missingRecord
        ? 'This remote chat is disconnected. Reconnect Sync or start a new chat to run locally. Your draft is still here.'
        : needsCheckout
          ? 'Connect your workspace repositories on this device so Mezair can send the exact commits to your worker.'
          : !record && remote
            ? (remoteDestinationError({
                target,
                trusted: !!selectedDevice,
                worker: selectedDevice?.worker,
                hostedEnabled: hostedAgentsEnabled,
                limits,
                provider: input.provider,
                model: input.model,
                customerWorker,
                codexAuth,
                credential,
                retry: !!pending.current,
              }) ??
              remoteLaunchError(input.provider, input.permissionMode, credential, cloud) ??
              (cloud && !review
                ? (reviewError ?? 'Checking workspace commits…')
                : cloud && review?.hasBootstrap && credential !== 'codex-account'
                  ? 'This workspace has a bootstrap recipe. Choose worker sign-in or remove the recipe before launch.'
                  : null))
            : record
              ? remoteLaunchError(
                  record.provider,
                  input.permissionMode,
                  record.credentialChoice,
                  cloud,
                )
              : null;
  const selection = useRef({
    target,
    credential,
    grantApproved,
    recordId: record?.id,
    launchError,
    providerReady,
  });
  selection.current = {
    target,
    credential,
    grantApproved,
    recordId: record?.id,
    launchError,
    providerReady,
  };

  const jobId = record?.jobId ?? record?.prepareJobId;
  useEffect(() => {
    setMeshJobView(null);
    setDismissedApprovalIds([]);
    if (!jobId || !cacheScopeKey) return;
    const watch = watchMeshView({
      area: 'jobs',
      read: async (): Promise<MeshJobView> => {
        const job = await window.mezair.syncRuntime.getMeshJobDetail(jobId);
        return {
          attemptId: job.attempts.at(-1)?.id ?? null,
          approvals: job.approvals.filter((item) => item.state === 'pending'),
          terminal: TERMINAL_MESH_JOBS.has(job.job.state),
        };
      },
      accept: (value) => {
        if (activeCacheScopeKey.current === cacheScopeKey) setMeshJobView({ jobId, value });
      },
      reset: () => setMeshJobView(null),
      fail: (error) => {
        if (activeCacheScopeKey.current === cacheScopeKey) setError(String(error));
      },
      final: (value) => value.terminal,
      interval: (value, live) =>
        live && !value.approvals.length ? MESH_JOB_LIVE_CHECK_MS : MESH_JOB_POLL_MS,
      focusAgeMs: MESH_JOB_POLL_MS,
    });
    jobWatch.current = watch;
    return () => {
      jobWatch.current = null;
      watch.dispose();
    };
  }, [jobId, cacheScopeKey]);

  const meshJobViewForJob =
    meshJobView !== null && meshJobView.jobId === jobId ? meshJobView.value : null;
  const attemptId = meshJobViewForJob?.attemptId ?? null;
  const replayOnly = meshJobViewForJob?.terminal === true;
  const approvals = useApprovalDeadlines(meshJobViewForJob?.approvals ?? []).filter(
    (approval) => approval.state === 'pending' && !dismissedApprovalIds.includes(approval.id),
  );

  useEffect(() => {
    if (record?.state === 'awaiting-approval' && !replayOnly) {
      void jobWatch.current?.refresh(MESH_STATUS_PUSH_MIN_INTERVAL_MS);
    }
  }, [record?.state, jobId, replayOnly]);

  useEffect(() => {
    setActivity([]);
    if (!attemptId) return;
    return window.mezair.syncRuntime.observeAttemptActivity(
      attemptId,
      (item) => {
        if (activeCacheScopeKey.current !== cacheScopeKey) return;
        setActivity((items) => [...items, item].slice(-80));
        if (
          !replayOnly &&
          item.kind === 'status' &&
          (!liveViews.current || item.text.startsWith('[approval.'))
        ) {
          void jobWatch.current?.refresh(MESH_STATUS_PUSH_MIN_INTERVAL_MS);
        }
      },
      replayOnly,
    );
  }, [attemptId, cacheScopeKey, replayOnly]);

  const send = useCallback(
    async (prompt: string, attachments: ChatAttachment[] = []) => {
      const workspaceId = input.workspaceId;
      const expectedScope = expected.current;
      if (
        !workspaceId ||
        !cacheScopeKey ||
        !expectedScope ||
        busy ||
        submitting.current ||
        !prompt.trim()
      )
        return false;
      if (terminal && (prompt !== OPEN_CLAUDE_TERMINAL || record)) return false;
      if (launchError || (!record && cloud && !providerReady) || (requiresGrant && !grantApproved))
        return false;
      if (
        !hostedAgentsEnabled &&
        (target === HOSTED_CHAT_TARGET || record?.environmentId !== undefined)
      ) {
        setError(
          'Mezair Cloud Agents are unavailable. You can still stop or end this existing chat.',
        );
        return false;
      }
      if (attachments.length) {
        setError('Remote chats cannot send attachments yet. Your draft has been kept.');
        return false;
      }
      submitting.current = true;
      setSending(true);
      setError(null);
      try {
        const accessError = remoteThreadAccessError(input);
        if (accessError) throw new Error(accessError);
        const checkCurrentSelection = (threadId: string | null) => {
          const current = latestInput.current;
          const live = resolveThreadAccessSelection(
            readThreadAccessStore(workspaceId),
            threadId,
            current.workspaceDefault,
            current.provider,
          );
          const profileError = remoteThreadAccessError({
            permissionProfile: live.permissionProfile,
            permissionMode: input.permissionMode,
          });
          if (profileError) throw new Error(profileError);
          if (input.permissionMode !== 'read-only' && live.mode !== input.permissionMode)
            throw new Error('Thread access changed. Send again with the current access.');
        };
        checkCurrentSelection(input.threadId);
        const threadId = record
          ? (input.threadId ?? record.sourceThreadId ?? record.id)
          : await input.ensureThread(prompt);
        if (workspaceScope.current !== workspaceId || activeCacheScopeKey.current !== cacheScopeKey)
          return false;
        await awaitThreadAccessChange(workspaceId, threadId);
        assertThreadAccessReady(workspaceId, threadId);
        checkCurrentSelection(threadId);
        const current = latestInput.current;
        const live = selection.current;
        if (
          workspaceScope.current !== workspaceId ||
          activeCacheScopeKey.current !== cacheScopeKey ||
          (current.threadId !== input.threadId && current.threadId !== threadId) ||
          current.model !== input.model ||
          current.reasoningEffort !== input.reasoningEffort ||
          live.target !== target ||
          live.credential !== credential ||
          live.recordId !== record?.id ||
          live.launchError ||
          (requiresGrant && !live.grantApproved && current.threadId === input.threadId) ||
          (cloud && !record && !live.providerReady)
        )
          throw new Error(
            'The chat or destination changed. Review Chat setup before sending again.',
          );
        const currentAccessError = remoteThreadAccessError(current);
        if (currentAccessError) throw new Error(currentAccessError);
        if (
          current.permissionMode !== input.permissionMode ||
          current.permissionProfile !== input.permissionProfile ||
          current.provider !== input.provider
        )
          throw new Error(
            'Thread access changed while preparing this remote chat. Send again with the current access.',
          );
        const key = JSON.stringify([
          threadId,
          record?.id,
          target,
          input.provider,
          input.model,
          input.permissionMode,
          input.reasoningEffort,
          credential,
          prompt,
        ]);
        if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
        const requestId = pending.current.id;
        const next = record
          ? await window.mezair.syncRuntime.sendRemoteChat({
              expectedScope,
              sessionId: record.id,
              requestId,
              prompt,
              permissionMode: input.permissionMode,
              reasoningEffort: input.reasoningEffort,
            })
          : await window.mezair.syncRuntime.createRemoteChat({
              expectedScope,
              workspaceId,
              sourceThreadId: threadId,
              target: hosted ? HOSTED_CHAT_TARGET : 'device',
              ...(hosted ? {} : { targetEnrollmentId: target }),
              provider: input.provider,
              model: input.model,
              permissionMode: input.permissionMode,
              reasoningEffort: input.reasoningEffort,
              credentialChoice: credential,
              grantApproved,
              ...(cloud && review ? { reviewedPin: review.digest } : {}),
              ...(hosted && typeof limits === 'object'
                ? { reviewedTtlSeconds: limits.maxTtlSeconds }
                : {}),
              prompt,
              requestId,
            });
        if (workspaceScope.current === workspaceId && activeCacheScopeKey.current === cacheScopeKey)
          setRecords((rows) => [next, ...rows.filter((row) => row.id !== next.id)]);
        if (cacheScopeKey)
          void sharedPollingCache.refresh(
            `chat-run-target:${cacheScopeKey}:records:${workspaceId}`,
          );
        pending.current = null;
        return true;
      } catch (cause) {
        if (workspaceScope.current === workspaceId && activeCacheScopeKey.current === cacheScopeKey)
          setError(String(cause));
        return false;
      } finally {
        submitting.current = false;
        setSending(false);
      }
    },
    [
      input,
      busy,
      record,
      target,
      hosted,
      cloud,
      review,
      terminal,
      limits,
      hostedAgentsEnabled,
      credential,
      requiresGrant,
      grantApproved,
      providerReady,
      cacheScopeKey,
      launchError,
    ],
  );

  const stop = useCallback(async () => {
    if (!record || !cacheScopeKey) return;
    const workspaceId = input.workspaceId;
    try {
      const next = await window.mezair.syncRuntime.cancelRemoteChat(record.id);
      if (workspaceScope.current === workspaceId && activeCacheScopeKey.current === cacheScopeKey)
        setRecords((rows) => rows.map((row) => (row.id === next.id ? next : row)));
      if (
        workspaceId &&
        workspaceScope.current === workspaceId &&
        activeCacheScopeKey.current === cacheScopeKey
      )
        void sharedPollingCache.refresh(`chat-run-target:${cacheScopeKey}:records:${workspaceId}`);
    } catch (cause) {
      if (activeCacheScopeKey.current === cacheScopeKey) setError(String(cause));
    }
  }, [record, cacheScopeKey, input.workspaceId]);
  const endSession = async () => {
    if (!record?.environmentId || busy || !cacheScopeKey) return;
    const workspaceId = input.workspaceId;
    setSending(true);
    try {
      const next = await window.mezair.syncRuntime.endRemoteChat(record.id);
      if (workspaceScope.current === workspaceId && activeCacheScopeKey.current === cacheScopeKey)
        setRecords((rows) => rows.map((row) => (row.id === next.id ? next : row)));
      if (
        workspaceId &&
        workspaceScope.current === workspaceId &&
        activeCacheScopeKey.current === cacheScopeKey
      )
        void sharedPollingCache.refresh(`chat-run-target:${cacheScopeKey}:records:${workspaceId}`);
    } catch (cause) {
      if (activeCacheScopeKey.current === cacheScopeKey) setError(String(cause));
    } finally {
      setSending(false);
    }
  };
  const decide = async (id: string, decision: 'approved' | 'denied') => {
    if (!cacheScopeKey) return;
    try {
      const watch = jobWatch.current;
      await window.mezair.syncRuntime.decideMeshApproval(id, decision);
      if (activeCacheScopeKey.current !== cacheScopeKey) return;
      setDismissedApprovalIds((ids) => [...ids, id]);
      if (jobId) watch?.afterDecision();
    } catch (cause) {
      if (activeCacheScopeKey.current === cacheScopeKey) setError(String(cause));
    }
  };
  const threadStatuses = useMemo(() => {
    const result: Record<string, CodexSession['status']> = {};
    for (const chat of records) {
      if (!chat.sourceThreadId) continue;
      result[chat.sourceThreadId] =
        chat.state === 'failed' ? 'error' : TERMINAL.has(chat.state) ? 'ready' : 'busy';
    }
    return result;
  }, [records]);
  return {
    target,
    credentialIssue,
    connectionError,
    workerState: selectedDevice?.worker?.state,
    needsCheckout,
    refreshDestinations,
    checkDestinations,
    missingRecord,
    setTarget,
    devices,
    meshHosts,
    providerReady,
    launchError,
    hostedAgentsEnabled,
    attemptId,
    review,
    cloud,
    terminal,
    customerWorker,
    selectedWorker,
    terminalEnabled: providers.some((row) => row.provider === 'claude' && row.enabled),
    routes: typeof limits === 'object' ? limits.routes : undefined,
    allowance: typeof limits === 'object' ? limits.allowance : undefined,
    sessionLimitSeconds: typeof limits === 'object' ? limits.maxTtlSeconds : null,
    availableSlots: typeof limits === 'object' ? limits.availableSlots : undefined,
    codexAuth,
    credential,
    requiresGrant,
    grantApproved,
    approveGrant,
    record,
    legacyRecords: records.filter((chat) => !chat.sourceThreadId && !chat.sourceSessionId),
    legacyId,
    setLegacyId,
    remote,
    hosted,
    busy,
    sending,
    error,
    credentialChoice,
    setCredentialChoice,
    approvals,
    activity,
    threadStatuses,
    send,
    stop,
    endSession,
    decide,
  };
}
