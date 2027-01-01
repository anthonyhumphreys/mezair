import { customerWorkerReceipt } from './cloud-worker-access.service.js';
import { historyResponse, snapshotResponse } from './mesh-companion-reads.js';
import { retireDeferredSyncWork } from './sync-deferred-work.js';
import type { RemoteCodexAccountAuthChoice } from '../../shared/remote-chat.js';
import { assertMezairCloudAgentsEnabled } from './mezair-cloud-agents-availability.service.js';
import {
  configureRemoteChatContext,
  reconcileRemoteChatHostDemand,
  remoteChatOnReady,
  remoteChatOnGone,
  remoteChatOnHostEvent,
  remoteChatOnHostConnectivityChanged,
  remoteChatOnCredentialReady,
} from './remote-chat.service.js';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import {
  assertSecretStorageReady,
  getSecretStorageStatus,
  isSecretStorageAvailable,
} from './auth.service.js';
import { resolveBackendPaths } from '../../../cloud/contract/discovery.js';
import type {
  DeviceListResult,
  DeviceSummary,
  DeviceRenameResult,
  DeviceRevokeResult,
  DeviceSession,
  EnrollmentCodeIssueResult,
  EnrollParams,
  EnrollResult,
  SessionDescribeResult,
  SessionRefreshParams,
  SessionRefreshResult,
  SessionRevokeParams,
  SessionRevokeResult,
} from '../../../cloud/contract/auth.js';
import {
  DATA_EXPORT_FORMAT_VERSION,
  type DataExportBeginResult,
  type DataExportPageResult,
  type DataImportCommitResult,
  type DataImportPreviewResult,
  type ExportedEntity,
} from '../../../cloud/contract/data.js';
import type {
  ApprovalDecision,
  ApprovalDecideResult,
  ApprovalGetResult,
  ApprovalRecord,
  EventPullParams,
  EventPullResult,
  JobCreateParams,
  JobCreateResult,
  JobCancelResult,
  JobGetResult,
  JobListResult,
  JobSummary,
} from '../../../cloud/contract/jobs.js';
import type { ActivityFrame } from '../../../cloud/contract/socket.js';
import type { SyncSnapshotGetResult } from '../../../cloud/contract/sync.js';
import {
  HANDOFF_PAGE_SIZE,
  HANDOFF_TRANSITIONS,
  summarizeHandoff,
  type HandoffGetResult,
  type HandoffListResult,
  type HandoffSummary,
} from '../../../cloud/contract/handoff.js';
import type { MeshViewArea, MeshHandoffPage, MeshJobDetail } from '../../shared/sync-runtime.js';
import { MeshViews } from './mesh-views.js';
import type {
  DashboardRequest,
  DashboardRequestsResult,
  KeyringReportResult,
} from '../../../cloud/contract/dashboard.js';
import type {
  BrowserWorkspaceCommand,
  BrowserWorkspaceCommandEnvelope,
  BrowserWorkspaceExecutionContext,
  DashboardCommandClaimResult,
  DashboardCommandCompleteResult,
} from '../../../cloud/contract/browser-workspace.js';
import {
  BROWSER_WORKSPACE_OPERATION_SCOPE,
  isBrowserWorkspaceOperation,
} from '../../../cloud/contract/browser-workspace.js';
import type { HostedEntitlement } from '../../../cloud/contract/entitlements.js';
import type {
  CloudEnvironment,
  EnvironmentResumeResult,
  EnvironmentListResult,
  EnvironmentLimitsResult,
  EnvironmentReapResult,
  EnvironmentSuspendResult,
} from '../../../cloud/contract/environment.js';
import type {
  ChatAttachmentInput,
  CarPlayNoteRequest,
  MobileSendChatMessageInput,
  MobileChatAnswer,
  MobileStartChatInput,
} from '../../shared/types.js';
import {
  requestEnvironment,
  terminateEnvironment,
  addProviderConnection,
  listLocalEnvironments,
  listProviderConnections,
  removeProviderConnection,
  type ProvisionerScope,
  type ProviderConnectionSummary,
  type RequestEnvironmentInput,
  type RequestEnvironmentResult,
} from './cloud-environment.service.js';
import type {
  DeviceAdvertiseParams,
  DeviceAdvertiseResult,
  DevicePresenceResult,
  MeshWorkerPresenceResult,
  SessionAttestResult,
} from '../../../cloud/contract/companion.js';
import { PROTOCOL } from '../../../cloud/contract/version.js';
import { executeWithMeshHostCommandReceipt } from './mesh-host-command-receipts.service.js';
import {
  SPIKE_DATASET_EPOCH,
  type SyncAdoptionPreviewItem,
  type SyncAuthPublicSnapshot,
  type SyncConflictResolutionChoice,
  type SyncConflictView,
  type SyncDashboardGrantApproval,
  type SyncDashboardGrantDecisionResult,
  type SyncDashboardGrantWorkspace,
  type SessionMeshState,
  type SyncDashboardRequest,
  type SyncDiagnostics,
  type SyncDevice,
  type MeshWorkerStatus,
  type SyncHostedStatus,
  type SyncFairUseStatus,
  type SyncRemoteAccountStats,
  type SyncRuntimeStatus,
  type SyncScopeDiagnostics,
  type SyncSpikeEnrollInput,
} from '../../shared/sync-runtime.js';
import {
  SYNC_ENTITY_SCHEMA_VERSIONS,
  SYNC_ENTITY_SETTINGS,
  SYNC_ENTITY_TYPES,
  SYNC_ENTITY_WORKSPACE_DEFINITION,
  SYNC_SETTINGS_ENTITY_ID,
  type SyncScope,
} from '../../shared/sync-mesh.js';
import {
  buildEntityPayload,
  isWorkspaceSyncPaused,
  listLocalEntityIds,
  materializeRepoDefinitions,
} from './sync-entity-domain.js';
import {
  createSyncAuthService,
  type ListenLoopbackFn,
  type OpenExternalFn,
  type SyncAuthService,
} from './sync-auth.service.js';
import { WORKOS_AUTHKIT_ISSUER, type WorkOSDeviceChallenge } from './workos-device-auth.service.js';
import {
  activateBackend,
  disconnectBackend,
  getActiveBackend,
  getBackendStatus,
  listBackends,
  resolveBackendIdentityReview,
  type SyncBackendRecord,
} from './sync-backend.service.js';
import { requiresDeviceProviderSignIn } from '../../shared/sync-backend.js';
import {
  BackendRpcError,
  computeReconnectDelayMs,
  RECONNECT_MAX_MS,
  openSocket,
  postAuthRoute,
  rpc as backendRpc,
  shouldAllowLoopbackHttp,
  type BackendSocket,
  type WebSocketFactory,
} from './sync-backend-client.service.js';
import {
  applyPausedWorkspaceChanges,
  getSyncEngineSnapshot,
  resolveSyncConflict,
  runSyncCycle,
  SyncEngineError,
  type SyncEngineRpc,
} from './sync-engine.service.js';
import {
  configureMeshWorkerContext,
  getMeshWorkerStatus,
  handleJobAvailable,
  notifyMeshWorkerAttemptEvent,
  meshWorkerOnSyncGone,
  meshWorkerOnSyncReady,
  reconcileMeshAttemptsOnBoot,
  resetMeshWorkerForTests,
  setMeshWorkerEnabled,
} from './mesh-worker.service.js';
import {
  configureMeshObserverContext,
  handleActivityFrame,
  handleGapFrame,
  handleObserverError,
  meshObserverOnGone,
  meshObserverOnLive,
  observeAttempt,
  resetMeshObserverForTests,
  type AttemptObserver,
} from './mesh-observe.service.js';
import {
  configureMeshArtifactContext,
  resetMeshArtifactForTests,
} from './mesh-artifact.service.js';
import { configureArtifactShareContext } from './artifact-share.service.js';
import { configureSkillRecommendationsContext } from './skill-recommendations.service.js';
import {
  CRYPTO_ENTITY_DEVICE_IDENTITY,
  decodePairingPayload,
  isPairingPayloadString,
} from '../../../cloud/contract/sealed.js';
import { clearCompanionAuthCaches } from './companion-auth-cache.service.js';
import {
  taskKeyFor,
  unsealTaskResult,
  deriveSas,
  createDeviceIdentityBindingProof,
  deviceTrustState,
  ensureDeviceIdentity,
  listDeviceIdentities,
  listDeviceTrust,
  markRotationReported,
  mintPairingPayload,
  pendingRotationReports,
  publishDeviceIdentity,
  revocationsNeedingRotation,
  registerPairingRedemption,
  retryPendingKeyringWraps,
  rotateAccountKey,
  canProvisionAccountKey,
  clearAccountCrypto,
  hasAccountKey,
  syncKeysUseVault,
  invalidateRecoverySecret,
  currentRecoveryId,
  provisionAccountKey,
  setAccountKeyBootstrapEligibility,
  setDeviceTrust,
  trustAuthenticatedDeviceIdentity,
  wrapAccountKeyFor,
  type DeviceTrustState,
} from './sync-keyring.service.js';
import {
  getDeviceSecurityStatus as orchestrateDeviceSecurityStatus,
  replaceDeviceRecovery as orchestrateReplaceDeviceRecovery,
  refreshDeviceRecovery as orchestrateRefreshDeviceRecovery,
  setNewDeviceTrustPolicy as orchestrateSetNewDeviceTrustPolicy,
  setupDeviceRecovery as orchestrateSetupDeviceRecovery,
  unlockDeviceRecovery as orchestrateUnlockDeviceRecovery,
  type SyncDeviceSecurityContext,
} from './sync-device-security.service.js';
import type {
  SyncDeviceRecoveryResult,
  SyncDeviceSecurityStatus,
  SyncDeviceTrustSource,
  SyncDeviceTrustPolicy,
  SyncEncryptedSyncAccountResetConfirmation,
} from '../../shared/sync-device-security.js';
import {
  configureMeshHandoffContext,
  initiateHandoff,
  handoffSignInAttempt,
  hasAutomaticHandoffRecovery,
  handoffActivationOutcome,
  VISIBLE_HANDOFF,
  bindLegacyHandoff,
  reconcileHandoffsOnBoot,
  resetMeshHandoffForTests,
  type InitiateHandoffResult,
} from './mesh-handoff.service.js';
import { readSessionOwnership } from './mesh-ownership.service.js';
import { readSessionMeshState } from './session-mesh-state.js';
import {
  configureMeshDispatchContext,
  reconcileDispatchesOnBoot,
  resetMeshDispatchForTests,
} from './mesh-dispatch.service.js';
import {
  approveDashboardRequest,
  configureDashboardGrantContext,
  executeDashboardGrantMachineCommand,
  denyDashboardRequest,
  listDashboardGrantWorkspaces,
  listDashboardGrants,
  pumpBrowserWorkspaceCommands,
  dispatchDashboardGrantCommandQueue,
  revokeDashboardGrant,
  serviceDashboardGrants,
  type DashboardGrantRevalidation,
  type DashboardWorkspaceCommand,
} from './dashboard-grant.service.js';
import {
  configureMeshHostSessionBindings,
  publishMeshHostEvent,
  type MeshHostOperationInput,
} from './mesh-host-session.service.js';
import type { MeshHostAdmissionAuthorization } from './mesh-host-session.service.js';
import { fetchMeshMachineBrokerJson } from './mesh-host-client.service.js';
import { MeshHostRuntimePool, type MeshHostRuntimeContext } from './mesh-host-runtime.service.js';
import {
  configureMeshManagedEndpointLifecycle,
  isMeshManagedEndpointEnabled,
} from './mesh-managed-connector.service.js';
import { isMeshMachineEndpointEnabled } from './mesh-machine-endpoint.service.js';
import { getMeshMachineHostStatus } from './mesh-host-status.service.js';
import { MeshNetworkMonitor } from './mesh-network.service.js';
import type { MeshMachineAdmissionConsumeResponse } from '../../../cloud/contract/machine.js';
import { MESH_MACHINE_OPERATIONS } from '../../../cloud/contract/machine.js';
import {
  disposeBrowserWorkspaceExecutor,
  executeBrowserWorkspaceCommand,
} from './browser-workspace-executor.service.js';
import {
  configureMeshIntegrationContext,
  resetMeshIntegrationForTests,
} from './mesh-integration.service.js';
import {
  clearSyncEntitlement,
  canonicalJson,
  getActiveEnrollment,
  getBinding,
  getOrCreateInstallationId,
  getSyncEntitlement,
  getSyncState,
  listBindings,
  listConflicts,
  listOutboxRows,
  listScanStaging,
  listSyncScopes,
  listSyncScopesForEntity,
  recordLocalChange,
  sweepLocalSyncRetention,
  upsertBinding,
  upsertEnrollment,
  upsertSyncEntitlement,
} from './sync-persistence.service.js';
import { getDb } from '../db/database.js';
import { SCHEMA_VERSION } from '../db/schema.js';

/** Bounded catch-up when push is unavailable; healthy sockets do not poll. */
const FALLBACK_MIN_MS = 25_000;
const FALLBACK_MAX_MS = 35_000;
const SPIKE_ACCESS_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;
/** Refresh this far before the access token's stated expiry. */
const REFRESH_AHEAD_MS = 60_000;
const REFRESH_MIN_DELAY_MS = 5_000;
/** Slow, bounded retry while an authenticated device is waiting for its ADK. */
const KEYRING_ONBOARDING_MIN_MS = 45_000;
const KEYRING_ONBOARDING_MAX_MS = 5 * 60_000;

/**
 * BILL-05: the hosted account page origin is fixed — never derived from user
 * input, a backend descriptor, or a deep-link parameter. Returning from the
 * browser only re-triggers `session.describe`; no payment state is ever
 * accepted back through a URL.
 */
const HOSTED_SITE_ORIGIN = 'https://mezair.dev';
const HOSTED_ACCOUNT_URL = `${HOSTED_SITE_ORIGIN}/account`;
const HOSTED_ACCOUNT_URL_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'http:']);

/**
 * Resolves the hosted account destination without allowing an environment
 * variable to turn the system-browser action into an arbitrary URL opener.
 * HTTPS destinations are valid in all builds; plain HTTP is limited to
 * loopback during unpackaged development.
 */
export function resolveHostedAccountUrl(
  configured: string | undefined,
  isPackaged: boolean,
): string {
  const value = configured?.trim();
  if (!value) return HOSTED_ACCOUNT_URL;
  try {
    const url = new URL(value);
    if (!HOSTED_ACCOUNT_URL_PROTOCOLS.has(url.protocol)) return HOSTED_ACCOUNT_URL;
    if (url.username || url.password) return HOSTED_ACCOUNT_URL;
    if (url.protocol === 'https:') return url.href;
    if (
      !isPackaged &&
      url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
    ) {
      return url.href;
    }
  } catch {
    // Fall through to the production default.
  }
  return HOSTED_ACCOUNT_URL;
}
/** Focus/reconnect refreshes are throttled so focus cycling can't spam it. */
const HOSTED_REFRESH_MIN_INTERVAL_MS = 60_000;
function isHostedWritePaused(row: { restricted: boolean; reason: string } | null): boolean {
  return row?.restricted === true;
}
/** Entitlement states the renderer chip understands; anything else → 'unknown'. */
const HOSTED_STATES: ReadonlySet<string> = new Set([
  'preview',
  'active',
  'grace',
  'restricted',
  'unknown',
]);

export type SyncConnectionState = 'offline' | 'connecting' | 'live';

let auth: SyncAuthService | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let keyringOnboardingTimer: ReturnType<typeof setTimeout> | null = null;
let keyringOnboardingAttempt = 0;
let keyringOnboardingRunning = false;
let lastKeyringOnboardingAttemptAt = 0;
let dashboardCommandPumpTimer: ReturnType<typeof setTimeout> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let sessionRefreshInFlight: { generation: number; promise: Promise<void> } | null = null;
let lastError: string | null = null;
let sessionExpired = false;
// null means a routine refresh. Zero reserves an explicit service delay
// without charging the next lost rotation reply a transport retry.
let refreshRetryMs: number | null = null;
// A null completion time marks the old bearer as rejected. Even background
// callers without an async preparation step must not send it during replay.
let forcedRotation: { generation: number; at: number | null } | null = null;
const sessionExpiryListeners = new Set<(expired: boolean) => void>();

let rpcOverride: SyncEngineRpc | undefined;
/**
 * Live channel state. The socket only accelerates invalidation; the fallback
 * poll and durable cursors recover anything missed, per the socket contract.
 */
let liveSocket: BackendSocket | null = null;
/** The `runtimeGeneration` that dialed `liveSocket`; -1 when none. */
let liveSocketGeneration = -1;
let liveState: SyncConnectionState = 'offline';
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
// Only idempotent triggers can wait here. Runtime resets drop all old
// work even when a credential rotation survives a pause and re-enable.
type RefreshWork = 'dial' | 'resume' | 'wake' | 'focus' | 'network' | 'onboarding' | 'discovery';
const afterRefresh = new Set<RefreshWork>();
let storageRetry: { force: boolean } | null = null;
let reconnectAttempt = 0;
let liveSince: number | null = null;
// A replacement channel normally takes the catch-up pass on hello. Bound
// the wait for a slow or unavailable socket without another polling loop.
let resumeTimer: ReturnType<typeof setTimeout> | null = null;
const RESUME_WINDOW_MS = 2_000;
// Covers just this dial (or the already scheduled dial). A failed read,
// lock, different view revision or replacement socket cannot inherit it.
interface ResumePass {
  socket: BackendSocket | null;
  storageGeneration: number;
  startedAt: number;
  completed: Promise<boolean>;
  workerReady: Promise<boolean>;
}
let offlineResume: ResumePass | null = null;
let createSocketOverride: WebSocketFactory | undefined;
/**
 * Development fixture gate. `spikeEnroll` exists only for tests and
 * unpackaged development; index.ts passes `!app.isPackaged`.
 */
let devSpikeEnabled = false;
let oneShot = false;
/** Test hook: routes ALL backend HTTP (enroll/refresh/revoke/issue + engine rpc). */
let fetchOverride: typeof fetch | undefined;
let runtimeUserDataDir: string | null = null;
let meshHostPool: MeshHostRuntimePool | null = null;
let meshNetworkMonitor: MeshNetworkMonitor | null = null;
let meshNetworkLifecycleRevision = 0;
let meshNetworkBlocked = false;
interface PendingPairingRedemption {
  backendId: string;
  accountId: string;
  pairing: { pairingNonce: string; pairingSecret: string };
}

/**
 * Enrollment can finish while the reviewed backend is still paused. The
 * normal path wraps the one-time pairing secret into sync_pairing immediately;
 * this transient fallback survives only until the next activation retry and
 * is never persisted alongside the session or sent through IPC.
 */
let pendingPairingRedemption: PendingPairingRedemption | null = null;
/**
 * Fences async engine work: bumped on every sign-out, enrollment change, and
 * backend switch. A sync cycle captures the generation (plus its scope and
 * token) and checks both before any durable write that follows an await, so a
 * callback from an old account/backend can never mutate new-scope state.
 */
let runtimeGeneration = 0;
// Pausing or resuming Sync fences engine work but keeps the signed-in
// session, including any rotation replay deadline, alive.
let refreshGeneration = 0;
let expiredSessionGeneration: number | null = null;
let credentialStorageGeneration = 0;
const meshViews = new MeshViews();
let legacyHandoffBatchUntil = 0;

export const onMeshViewsChanged = meshViews.subscribe.bind(meshViews);
export const meshViewsLive = (): boolean => meshViews.live;

export function onMeshCredentialStorageChanged(): void {
  if (!auth?.getSessionScopeFields()) return;
  if (syncCredentialIssue() || !runtimeAccessToken()) {
    credentialStorageGeneration++;
    stopHandoffRecovery();
    meshViews.clearPresentation();
  } else if (!isSyncEnabled()) {
    // Enabled sessions publish once from the credential-ready resume pass.
    // A paused session has no replacement channel to wake its readers.
    meshViews.invalidate(['devices', 'jobs', 'handoffs']);
  }
}

function advanceRuntimeGeneration(reason?: 'session-expired' | 'sync-toggle'): number {
  expiredSessionGeneration = reason === 'session-expired' ? runtimeGeneration : null;
  runtimeGeneration += 1;
  clearResumeTimer();
  offlineResume = null;
  afterRefresh.clear();
  if (reason !== 'sync-toggle') refreshGeneration = runtimeGeneration;
  stopHandoffRecovery();
  handoffReconciliationInFlight = null;
  legacyHandoffBatchUntil = 0;
  hostedRefreshInFlight = null;
  retireDeferredSyncWork();
  meshViews.reset(reason === 'session-expired' ? reason : undefined);
  return runtimeGeneration;
}
interface BrowserSignInAttempt {
  controller: AbortController;
  committed: boolean;
}
let activeBrowserSignInAttempt: BrowserSignInAttempt | null = null;
/** Scope stays read-only until its post-revocation key rotation succeeds. */
let keyRotationBlockedScopeKey: string | null = null;
/** Timestamp of the last attempted session.describe entitlement refresh. */
let lastHostedRefreshAt = 0;
let hostedRefreshInFlight: Promise<SyncHostedStatus | null> | null = null;
const deviceIdentityBindings = new Set<string>();
let lastFairUseStatus: {
  backendId: string;
  accountId: string;
  status: SyncFairUseStatus | null;
} | null = null;

type SyncSessionScopeFields = NonNullable<ReturnType<SyncAuthService['getSessionScopeFields']>>;

/** A saved credential is usable only at the exact backend that issued it. */
function sessionBoundToBackend(
  backend: SyncBackendRecord,
  fields: SyncSessionScopeFields | null = auth?.getSessionScopeFields() ?? null,
): boolean {
  return !backend.identityReviewRequired && fields !== null && fields.backendId === backend.id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMeshMachineOperation(
  value: string,
): value is import('../../../cloud/contract/machine.js').MeshMachineOperation {
  return MESH_MACHINE_OPERATIONS.includes(value as (typeof MESH_MACHINE_OPERATIONS)[number]);
}

export interface SyncRuntimeInitOptions {
  /** CLI commands share credentials and RPCs, never host recovery, listeners or leases. */
  oneShot?: boolean;
  /** Enables the spike enrollment fixture. Pass `!app.isPackaged`. */
  devSpikeEnabled?: boolean;
  /** Test seam: replaces global fetch for every backend HTTP call. */
  fetchFn?: typeof fetch;
  /** Test seams for the OIDC browser/loopback boundary. */
  openExternal?: OpenExternalFn;
  listenLoopback?: ListenLoopbackFn;
  /** Test seam: replaces the `ws`-backed socket factory for the live channel. */
  createSocket?: WebSocketFactory;
}

function syncLocalMeshHostListener(): void {
  if (oneShot || isExecutionWorker()) return;
  void import('./mobile-companion.service.js')
    .then(async ({ syncMobileCompanionServer }) => {
      await syncMobileCompanionServer();
      meshNetworkMonitor?.sampleNow();
    })
    .catch(() => undefined);
}

function refreshMeshNetwork(discover = true): void {
  if (meshNetworkBlocked || deferForRefresh('network')) return;
  const generation = runtimeGeneration;
  meshHostPool?.networkChanged(discover);
  void import('./mobile-companion.service.js')
    .then(({ refreshMobileCompanionAdvertisement }) => {
      if (generation === runtimeGeneration && isSyncEnabled()) {
        return refreshMobileCompanionAdvertisement();
      }
    })
    .catch(() => undefined);
}

function startMeshNetworkMonitoring(): void {
  if (meshNetworkBlocked) return;
  meshNetworkLifecycleRevision += 1;
  meshNetworkMonitor?.start();
}

function stopMeshNetworkMonitoring(): void {
  meshNetworkBlocked = true;
  meshNetworkMonitor?.stop();
  const generation = runtimeGeneration;
  const revision = ++meshNetworkLifecycleRevision;
  void import('./mobile-companion.service.js')
    .then(({ cancelMobileCompanionAdvertisement }) => {
      if (generation === runtimeGeneration && revision === meshNetworkLifecycleRevision) {
        cancelMobileCompanionAdvertisement();
      }
    })
    .catch(() => undefined);
}

export function initSyncRuntime(userDataDir: string, options: SyncRuntimeInitOptions = {}): void {
  oneShot = options.oneShot === true;
  meshNetworkBlocked = false;
  runtimeUserDataDir = userDataDir;
  auth = createSyncAuthService({
    userDataDir,
    installationId: getOrCreateInstallationId(),
    ...(options.openExternal === undefined ? {} : { openExternal: options.openExternal }),
    ...(options.listenLoopback === undefined ? {} : { listenLoopback: options.listenLoopback }),
  });
  devSpikeEnabled = options.devSpikeEnabled === true;
  fetchOverride = options.fetchFn;
  createSocketOverride = options.createSocket;
  // Saved descriptors can predate this build's backend protocol. Validate
  // before configuring consumers that synchronously request backend paths.
  const savedBackend = getActiveBackend();
  if (savedBackend !== null) {
    try {
      apiUrlFor(savedBackend);
    } catch (error) {
      if (!oneShot) disconnectBackend();
      const reason = error instanceof Error ? error.message : String(error);
      lastError = `Saved sync connection is incompatible with this build: ${reason}. Rediscover the backend and reconnect in Settings.`;
    }
  }
  // MESH-02: the worker reads its session/backend context through an
  // injected getter so it never imports this module.
  configureMeshWorkerContext(() => {
    if (meshNetworkBlocked) return null;
    const backend = getActiveBackend();
    if (backend?.identityReviewRequired) return null;
    const fields = auth?.getSessionScopeFields() ?? null;
    const token = runtimeAccessToken();
    const scope = currentScope();
    if (
      backend === null ||
      fields === null ||
      token === null ||
      !sessionBoundToBackend(backend, fields)
    )
      return null;
    return {
      generation: runtimeGeneration,
      storageGeneration: credentialStorageGeneration,
      backendFeatures: backend.descriptor.features ?? [],
      apiUrl: apiUrlFor(backend),
      backendUrl: backend.baseUrl,
      accessToken: token,
      enrollmentId: fields.enrollmentId,
      ...(scope === null ? {} : { scope }),
      ...(runtimeUserDataDir === null ? {} : { userDataDir: runtimeUserDataDir }),
      sendFrame: (frame) => {
        if (isMeshActivityFrame(frame)) {
          const deliveredByHost = publishLocalMeshActivity(frame, scope);
          if (!deliveredByHost) liveSocket?.send(JSON.stringify(frame));
          return;
        }
        liveSocket?.send(JSON.stringify(frame));
      },
      publishAttemptLifecycle: (input) => publishLocalMeshAttemptLifecycle(input, scope),
      isLive: () => liveState === 'live' && liveSocket !== null,
      mintEnvironmentCode: async (options) => {
        const issued = await issueEnrollmentCode({
          enrollmentClass: 'ephemeral',
          provider: options.provider,
          sessionTtlSeconds: options.ttlSeconds,
          displayName: options.displayName,
          environmentId: options.environmentId,
        });
        // Authentication-only: the code is the whole bootstrap secret.
        return issued.code;
      },
    };
  });
  // A separate CLI process can inspect a profile while its owner is running.
  // Boot reconciliation treats active journals as abandoned, so even a brief
  // start followed by immediate shutdown would corrupt the owner's state.
  if (!oneShot) startSyncRuntime();
}

/** Promote the authenticated profile after the daemon has applied its saved preferences. */
export function startSyncRuntime(): void {
  const service = requireAuth();
  oneShot = false;
  meshHostPool?.stop();
  meshHostPool = new MeshHostRuntimePool(getMeshHostRuntimeContext);
  meshNetworkMonitor?.stop();
  meshNetworkMonitor = new MeshNetworkMonitor({
    isActive: () =>
      isSyncEnabled() &&
      (getMeshMachineHostStatus().running || meshHostPool?.hasActiveDemand() === true),
    onChanged: refreshMeshNetwork,
  });
  startMeshNetworkMonitoring();
  configureMeshHostSessionRuntimeBindings();
  configureMeshManagedEndpointLifecycle({
    context: () => {
      const context = currentHostSessionRpcContext();
      return context === null ? null : { apiUrl: context.apiUrl, accessToken: context.accessToken };
    },
    enabled: () => isMeshMachineEndpointEnabled() && isMeshManagedEndpointEnabled(),
    ...(fetchOverride === undefined ? {} : { fetch: fetchOverride }),
  });
  syncLocalMeshHostListener();
  // Compact terminal sync metadata (acknowledged/rejected outbox rows,
  // resolved conflicts) past the local retention window.
  sweepLocalSyncRetention();
  // MESH-03: the observer shares the same session context and live socket.
  configureMeshObserverContext(() => {
    const backend = getActiveBackend();
    const fields = auth?.getSessionScopeFields() ?? null;
    const token = runtimeAccessToken();
    if (
      backend === null ||
      fields === null ||
      token === null ||
      !sessionBoundToBackend(backend, fields)
    )
      return null;
    return {
      apiUrl: apiUrlFor(backend),
      backendUrl: backend.baseUrl,
      accessToken: token,
      enrollmentId: fields.enrollmentId,
      sendFrame: (frame) => liveSocket?.send(JSON.stringify(frame)),
      isLive: () => liveState === 'live',
    };
  });
  configureMeshArtifactContext(() => {
    const backend = getActiveBackend();
    const fields = auth?.getSessionScopeFields() ?? null;
    const token = runtimeAccessToken();
    const scope = currentScope();
    if (backend === null || token === null || !sessionBoundToBackend(backend, fields)) return null;
    return {
      apiUrl: apiUrlFor(backend),
      accessToken: token,
      ...(scope === null ? {} : { scope }),
    };
  });
  // Hosted artifact sharing: same session context; user-actor share.* ops.
  configureArtifactShareContext(() => {
    const backend = getActiveBackend();
    const fields = auth?.getSessionScopeFields() ?? null;
    const token = runtimeAccessToken();
    if (backend === null || token === null || !sessionBoundToBackend(backend, fields)) return null;
    return {
      apiUrl: apiUrlFor(backend),
      accessToken: token,
      scopeKey: JSON.stringify([backend.id, fields?.accountId]),
      features: backend.descriptor.features,
      hosted: backend.connectionMode === 'hosted',
    };
  });
  configureSkillRecommendationsContext(() => {
    const backend = getActiveBackend();
    const fields = auth?.getSessionScopeFields() ?? null;
    const token = runtimeAccessToken();
    if (backend === null || token === null || !sessionBoundToBackend(backend, fields)) return null;
    return {
      apiUrl: apiUrlFor(backend),
      accessToken: token,
      scopeKey: JSON.stringify([backend.id, fields?.accountId]),
      features: backend.descriptor.features ?? [],
    };
  });
  // SESSION-03: handoff orchestration reads the same session context; the
  // local ownership mirror must be reconciled before any session resumes.
  configureMeshHandoffContext(() => {
    if (meshNetworkBlocked || syncCredentialIssue()) return null;
    const backend = getActiveBackend();
    const fields = auth?.getSessionScopeFields() ?? null;
    const token = runtimeAccessToken();
    const scope = currentScope();
    if (
      backend === null ||
      fields === null ||
      token === null ||
      !sessionBoundToBackend(backend, fields)
    )
      return null;
    if (backend.identityReviewRequired) return null;
    return {
      generation: runtimeGeneration,
      storageGeneration: credentialStorageGeneration,
      apiUrl: apiUrlFor(backend),
      backendUrl: backend.baseUrl,
      accessToken: token,
      enrollmentId: fields.enrollmentId,
      ...(scope === null ? {} : { scope }),
      onPreparationChanged: () => meshViews.invalidate(['handoffs']),
    };
  });
  configureRemoteChatContext(() => {
    const backend = getActiveBackend();
    const fields = auth?.getSessionScopeFields() ?? null;
    const token = runtimeAccessToken();
    const scope = currentScope();
    if (
      backend === null ||
      fields === null ||
      token === null ||
      scope === null ||
      !sessionBoundToBackend(backend, fields)
    )
      return null;
    return {
      apiUrl: apiUrlFor(backend),
      accessToken: token,
      enrollmentId: fields.enrollmentId,
      scope,
      onHandoffRetryChanged: () => {
        meshViews.invalidate(['handoffs']);
        startHandoffRecovery(true);
      },
      readHostJob: async (targetEnrollmentId, jobId) => {
        const result = await meshHostPool?.request<JobGetResult>(targetEnrollmentId, 'read.job', {
          jobId,
        });
        return result?.job?.id === jobId ? result : null;
      },
      hasHealthyHostPush: (targetEnrollmentId) =>
        meshHostPool?.hasHealthyPush(targetEnrollmentId) === true,
      retainHost: (targetEnrollmentId) => meshHostPool?.retain(targetEnrollmentId),
      requestHostedEnvironment: async ({
        environmentId,
        displayName,
        route,
        model,
        reviewedTtlSeconds,
      }) => {
        const result = await requestCloudEnvironment(
          {
            provider: 'mezair-managed',
            ttlSeconds: reviewedTtlSeconds,
            cloudAgentRoute: route,
            environmentId,
            displayName,
            hostedRemoteChat: true,
          },
          model,
        );
        return { job: result.job };
      },
      listHostedEnvironments: () => listCloudEnvironments(true),
      reapHostedEnvironment: (environmentId) => reapCloudEnvironment(environmentId),
      suspendHostedEnvironment: (environmentId) => suspendCloudEnvironment(environmentId),
      resumeHostedEnvironment: (environmentId, limit) =>
        resumeCloudEnvironment(environmentId, limit),
    };
  });
  // FLOW-02: node dispatches are source-side; same session context, and
  // boot reconciliation re-adopts persisted jobs (never recreates them).
  configureMeshDispatchContext(() => {
    const backend = getActiveBackend();
    const fields = auth?.getSessionScopeFields() ?? null;
    const token = runtimeAccessToken();
    const scope = currentScope();
    if (
      backend === null ||
      fields === null ||
      token === null ||
      !sessionBoundToBackend(backend, fields)
    )
      return null;
    return {
      apiUrl: apiUrlFor(backend),
      accessToken: token,
      enrollmentId: fields.enrollmentId,
      ...(scope === null ? {} : { scope }),
      mintEnvironmentCode: async (options) => {
        const issued = await issueEnrollmentCode({
          enrollmentClass: 'ephemeral',
          provider: options.provider,
          sessionTtlSeconds: options.ttlSeconds,
          displayName: options.displayName,
          environmentId: options.environmentId,
        });
        return issued.code;
      },
    };
  });
  // DASH-01: the dashboard grant service shares the session context — it
  // is the trusted-device side of browser authorization.
  configureDashboardGrantContext(() => {
    const backend = getActiveBackend();
    const fields = auth?.getSessionScopeFields() ?? null;
    const token = runtimeAccessToken();
    const scope = currentScope();
    if (
      backend === null ||
      fields === null ||
      token === null ||
      scope === null ||
      !sessionBoundToBackend(backend, fields)
    )
      return null;
    const apiUrl = apiUrlFor(backend);
    const rpcOptions = fetchOverride === undefined ? {} : { fetchFn: fetchOverride };
    return {
      apiUrl,
      accessToken: token,
      enrollmentId: fields.enrollmentId,
      pullBrowserWorkspaceCommands: async (
        commandScope,
        enrollmentId,
      ): Promise<DashboardWorkspaceCommand[]> => {
        const grants = listDashboardGrants(commandScope).filter(
          (grant) =>
            grant.state === 'approved' &&
            grant.enrollmentId === enrollmentId &&
            grant.workspace !== null &&
            Date.parse(grant.expiresAt) > Date.now(),
        );
        const claimed: DashboardWorkspaceCommand[] = [];
        let remaining = 8;
        for (const grant of grants) {
          if (remaining <= 0) break;
          try {
            const response = await backendRpc<DashboardCommandClaimResult>(
              { apiUrl },
              'dashboard.command.claim',
              { requestId: grant.requestId, limit: remaining },
              token,
              rpcOptions,
            );
            for (const command of response.result.commands) {
              claimed.push({ ...command.envelope, claimFence: command.claimFence });
            }
            remaining -= response.result.commands.length;
          } catch {
            // The relay is authoritative for revoke/expiry/issuer checks. A
            // stale local mirror must never turn a failed claim into work.
          }
        }
        return claimed;
      },
      revalidateBrowserWorkspaceGrant: async (
        commandScope,
        requestId,
      ): Promise<DashboardGrantRevalidation> => {
        const response = await backendRpc<DashboardRequestsResult & { request?: DashboardRequest }>(
          { apiUrl },
          'dashboard.requests',
          { requestId },
          token,
          rpcOptions,
        );
        // The relay status extension returns `request` for an issuer-bound
        // lookup. Keep the list fallback for deployments that return the
        // matching record in a bounded result instead.
        const request =
          response.result.request ??
          response.result.requests.find((candidate) => candidate.requestId === requestId);
        if (request === undefined) {
          throw new Error('The relay did not return the live dashboard grant state.');
        }
        const binding =
          request.workspaceBindings?.find(
            (candidate) =>
              candidate.workspaceId ===
              listDashboardGrants(commandScope).find((grant) => grant.requestId === requestId)
                ?.workspace?.workspaceId,
          ) ?? request.workspaceBindings?.[0];
        return {
          state: request.state,
          expiresAt: request.expiresAt,
          enrollmentId: request.decidedBy ?? '',
          workspace: {
            workspaceId: binding?.workspaceId ?? '',
            repoIds: binding?.repositoryIds ?? [],
          },
          scopes: request.grantedScopes ?? [],
          ...(request.trustId === undefined ? {} : { trustId: request.trustId }),
        };
      },
      publishBrowserWorkspaceCommandResult: async (
        _commandScope,
        command,
        result,
      ): Promise<void> => {
        if (result.status === 'uncertain' || result.status === 'rejected') return;
        if (command.claimFence === undefined || result.resultEnvelope === undefined) {
          throw new Error('A claimed command result is missing its fence or sealed envelope.');
        }
        await backendRpc<DashboardCommandCompleteResult>(
          { apiUrl },
          'dashboard.command.complete',
          {
            requestId: command.requestId,
            commandId: command.commandId,
            claimFence: command.claimFence,
            outcome: result.status === 'completed' ? 'completed' : 'failed',
            result: result.resultEnvelope,
          },
          token,
          rpcOptions,
        );
      },
      executeBrowserWorkspaceCommand: async (input) => {
        const payload =
          typeof input.payload === 'object' &&
          input.payload !== null &&
          !Array.isArray(input.payload)
            ? (input.payload as Record<string, unknown>)
            : {};
        const command = {
          ...payload,
          operation: input.operation,
          ...(input.repositoryId === null ? {} : { repositoryId: input.repositoryId }),
        } as BrowserWorkspaceCommand;
        const executionContext: BrowserWorkspaceExecutionContext = {
          grantId: input.requestId,
          workspaceId: input.workspaceId,
          repoIds: input.repoIds,
          scopes: input.scopes as BrowserWorkspaceExecutionContext['scopes'],
          ...(input.trustId === undefined ? {} : { trustId: input.trustId }),
          expiresAt: Date.parse(input.expiresAt),
          commandId: input.commandId,
        };
        return executeBrowserWorkspaceCommand(command, executionContext);
      },
    };
  });
  // FLOW-03: integration runs are local-only (merge adopted refs, verify)
  // — they need just the userData dir for worktree roots.
  configureMeshIntegrationContext(() =>
    runtimeUserDataDir === null ? null : { userDataDir: runtimeUserDataDir },
  );
  void reconcileMeshAttemptsOnBoot().catch(() => undefined);
  void reconcileHandoffsWhenReady().catch(() => undefined);
  void reconcileDispatchesOnBoot().catch(() => undefined);
  if (service.getPublicSnapshot().state === 'signed-in') {
    if (syncCredentialIssue()) {
      ensureCurrentEnrollment();
      return;
    }
    scheduleSessionRefresh();
  }
  if (isSyncEnabled()) {
    ensureCurrentEnrollment();
    if (isExecutionWorker()) {
      initializeSyncCrypto();
      void resumeExecutionWorker();
      return;
    }
    meshHostPool.start();
    connectLiveChannel();
    armFallbackPoll();
    armDashboardCommandPump();
    meshWorkerOnSyncReady();
    remoteChatOnReady();
    startHandoffRecovery();
    void reconcileHandoffsWhenReady().catch((error: unknown) => {
      console.warn('[Sync] Handoff recovery will retry on reconnect:', error);
    });
    // BILL-05: pick up any hosted-access change made while the app was off.
    maybeRefreshHostedEntitlement();
    void requestSync().catch(() => {
      // Last error is stored on the runtime snapshot.
    });
  } else if (service.getPublicSnapshot().state === 'signed-in') {
    ensureCurrentEnrollment();
    startKeyringOnboardingPoll();
  }
}

function isExecutionWorker(): boolean {
  return auth?.getSessionScopeFields()?.enrollmentClass === 'ephemeral';
}

// This is an executor, never an account administrator. Do not start peer
// discovery, dashboard control, device recovery, or source-side scheduling.
function resumeExecutionWorker(): Promise<void> {
  stopKeyringOnboardingPoll();
  connectLiveChannel();
  armFallbackPoll();
  meshWorkerOnSyncReady();
  return requestSync().catch(() => undefined);
}

function getMeshHostRuntimeContext(): MeshHostRuntimeContext | null {
  if (meshNetworkBlocked || isExecutionWorker()) return null;
  const backend = getActiveBackend();
  const fields = auth?.getSessionScopeFields() ?? null;
  const rotating = waitingForRefresh();
  const token = rotating ? unexpiredAccessToken() : runtimeAccessToken();
  // A pool reset at actual expiry revokes its leases. Reconcile demand
  // after replay even if the replacement channel never sends a hello.
  if (rotating && token === null && meshHostPool?.hasActiveDemand()) afterRefresh.add('discovery');
  if (
    !isSyncEnabled() ||
    backend === null ||
    fields === null ||
    token === null ||
    (rotating && syncCredentialIssue()) ||
    !sessionBoundToBackend(backend, fields)
  ) {
    return null;
  }
  return {
    apiUrl: apiUrlFor(backend),
    backendId: backend.id,
    datasetEpoch: fields.datasetEpoch,
    accessToken: rotating ? null : token,
    onCredentialNeeded: () => deferForRefresh('discovery'),
    accountId: fields.accountId,
    enrollmentId: fields.enrollmentId,
    ...(fetchOverride === undefined ? {} : { fetchFn: fetchOverride }),
    onEvent: (event) => {
      const payload = event.payload;
      if (event.eventKind === 'activity') {
        const frame = meshActivityFrameFromHostEvent(payload);
        if (frame !== null) {
          notifyMeshWorkerAttemptEvent(frame.attemptId);
          handleActivityFrame(frame);
        }
      }
      remoteChatOnHostEvent(event);
    },
    onResnapshotRequired: () => remoteChatOnHostEvent(),
    onConnectivityChanged: () => {
      remoteChatOnHostConnectivityChanged();
      armDashboardCommandPump();
    },
  };
}

function configureMeshHostSessionRuntimeBindings(): void {
  configureMeshHostSessionBindings({
    consumeAdmissionTicket: async (ticket) => {
      const context = currentHostSessionRpcContext();
      if (context === null) throw new Error('Mesh admission is unavailable.');
      const result = await fetchMeshMachineBrokerJson({
        apiUrl: context.apiUrl,
        accessToken: context.accessToken,
        path: 'mesh/admission-tickets/consume',
        method: 'POST',
        body: { ticket },
        ...(fetchOverride === undefined ? {} : { fetchFn: fetchOverride }),
      });
      if (typeof result !== 'object' || result === null || Array.isArray(result)) {
        throw new Error('Mesh admission response is malformed.');
      }
      return result as MeshMachineAdmissionConsumeResponse;
    },
    authorizeAdmission: async (claims): Promise<MeshHostAdmissionAuthorization> => {
      const context = currentHostSessionRpcContext();
      if (
        context === null ||
        claims.accountId !== context.accountId ||
        claims.hostEnrollmentId !== context.enrollmentId ||
        claims.principal.sourceEnrollmentId === context.enrollmentId
      ) {
        return { state: 'unavailable' };
      }
      try {
        const { ensureMeshCompanionEnrollmentPolicy } =
          await import('./mobile-companion.service.js');
        const policy = ensureMeshCompanionEnrollmentPolicy(
          claims.principal.sourceEnrollmentId,
          context.accountId,
        );
        if (policy.state !== 'authorized') return policy;
        return {
          state: 'authorized',
          principal: {
            kind: 'enrollment',
            accountId: context.accountId,
            sourceEnrollmentId: claims.principal.sourceEnrollmentId,
            tier: policy.tier,
          },
        };
      } catch {
        return { state: 'unavailable' };
      }
    },
    revalidateAdmission: async (claims) => {
      const context = currentHostSessionRpcContext();
      if (
        context === null ||
        claims.accountId !== context.accountId ||
        claims.hostEnrollmentId !== context.enrollmentId
      ) {
        return { authorized: false, validUntil: '' };
      }
      try {
        const result = await fetchMeshMachineBrokerJson({
          apiUrl: context.apiUrl,
          accessToken: context.accessToken,
          path: `mesh/hosts/${encodeURIComponent(claims.hostMachineId)}/sessions/revalidate`,
          method: 'POST',
          body: {
            sourceEnrollmentId: claims.principal.sourceEnrollmentId,
            endpointGeneration: claims.endpointGeneration,
          },
          ...(fetchOverride === undefined ? {} : { fetchFn: fetchOverride }),
        });
        if (
          typeof result !== 'object' ||
          result === null ||
          Array.isArray(result) ||
          typeof (result as Record<string, unknown>)['authorized'] !== 'boolean' ||
          typeof (result as Record<string, unknown>)['validUntil'] !== 'string'
        ) {
          return { authorized: false, validUntil: '' };
        }
        return {
          authorized: (result as { authorized: boolean }).authorized,
          validUntil: (result as { validUntil: string }).validUntil,
        };
      } catch {
        return { authorized: false, validUntil: '' };
      }
    },
    dispatchOperation: dispatchMeshHostOperation,
  });
}

function currentHostSessionRpcContext(): {
  apiUrl: string;
  accessToken: string;
  accountId: string;
  enrollmentId: string;
  scope: SyncScope;
} | null {
  const backend = getActiveBackend();
  const fields = auth?.getSessionScopeFields() ?? null;
  const accessToken = runtimeAccessToken();
  const scope = currentScope();
  if (
    backend === null ||
    fields === null ||
    accessToken === null ||
    scope === null ||
    !sessionBoundToBackend(backend, fields) ||
    scope.accountId !== fields.accountId ||
    scope.backendId !== backend.id
  ) {
    return null;
  }
  return {
    apiUrl: apiUrlFor(backend),
    accessToken,
    accountId: fields.accountId,
    enrollmentId: fields.enrollmentId,
    scope,
  };
}

async function dispatchMeshHostOperation(input: MeshHostOperationInput): Promise<unknown> {
  const context = currentHostSessionRpcContext();
  if (context === null || input.principal.accountId !== context.accountId) {
    throw new Error('Mesh host session is no longer authorized.');
  }
  return dispatchMeshHostOperationIdempotently(input, context.scope);
}

function dispatchMeshHostOperationIdempotently(
  input: MeshHostOperationInput,
  scope: SyncScope,
): Promise<unknown> {
  if (!isNativeMeshMutation(input)) {
    return dispatchMeshHostOperationOnce(input, scope);
  }
  const principalId =
    input.principal.kind === 'enrollment'
      ? input.principal.sourceEnrollmentId
      : input.principal.grantId;
  const digest = createHash('sha256')
    .update(
      canonicalJson({
        operation: input.operation,
        payload: input.payload,
      }),
    )
    .digest('hex');
  return executeWithMeshHostCommandReceipt({
    scope,
    principalId,
    requestId: input.requestId,
    operation: input.operation,
    payloadHash: digest,
    execute: () => dispatchMeshHostOperationOnce(input, scope),
  });
}

function isNativeMeshMutation(input: MeshHostOperationInput): boolean {
  const payload = input.payload;
  if (
    isBrowserWorkspaceOperation(input.operation) ||
    input.operation === 'dashboard.command.wake'
  ) {
    return false;
  }
  if (input.operation === 'command.submit') {
    return (
      isRecord(payload) &&
      !('requestedTarget' in payload) &&
      [
        'actionId',
        'message',
        'title',
        'personaId',
        'workspaceId',
        'repoIds',
        'batchId',
        'attachmentIds',
        'attachments',
        'fileMentions',
      ].some((field) => field in payload)
    );
  }
  if (input.operation === 'command.approve') {
    return isRecord(payload) && typeof payload['sessionId'] === 'string';
  }
  if (input.operation === 'command.cancel') {
    return isRecord(payload) && typeof payload['sessionId'] === 'string';
  }
  return (
    input.operation === 'command.steer' ||
    input.operation === 'command.prepare-attachments' ||
    input.operation === 'command.open-desktop' ||
    input.operation === 'command.attachment.begin' ||
    input.operation === 'command.attachment.chunk' ||
    input.operation === 'command.attachment.finish' ||
    input.operation === 'command.carplay-pause' ||
    input.operation === 'command.carplay-pause-all' ||
    input.operation === 'command.carplay-approval' ||
    input.operation === 'command.carplay-note' ||
    input.operation === 'command.preview-input' ||
    input.operation === 'command.carplay-handover'
  );
}

async function dispatchMeshHostOperationOnce(
  input: MeshHostOperationInput,
  scope: SyncScope,
): Promise<unknown> {
  if (!isMeshMachineOperation(input.operation)) {
    throw new Error('Unsupported Mesh host operation.');
  }
  const payload = input.payload;
  if (input.operation === 'read.preview-frame' || input.operation === 'command.preview-input') {
    requireMeshEnrollmentPrincipal(input, 'steer');
    if (
      !isRecord(payload) ||
      typeof payload['workspaceId'] !== 'string' ||
      input.scope.repositoryIds.length
    )
      throw new Error('Preview requires whole workspace control.');
    assertMeshWorkspaceAccess(input, payload['workspaceId']);
    const { runCompanionPreview } = await import('./companion-preview.service.js');
    return runCompanionPreview(payload, input.operation === 'command.preview-input');
  }

  if (input.operation === 'read.snapshot') {
    const workspaceId =
      isRecord(payload) && typeof payload['workspaceId'] === 'string'
        ? payload['workspaceId']
        : undefined;
    if (input.principal.kind === 'dashboard') {
      if (workspaceId === undefined || !input.scope.workspaceIds.includes(workspaceId)) {
        throw new Error('Dashboard snapshots require one explicitly granted workspace.');
      }
    }
    const { getMeshCompanionOverview } = await import('./mobile-companion.service.js');
    if (
      input.principal.kind !== 'dashboard' &&
      isRecord(payload) &&
      payload['refreshProviders'] === true
    ) {
      const { refreshCompanionProviders } = await import('./local-agent-providers.service.js');
      await refreshCompanionProviders();
    }
    const overview = getMeshCompanionOverview(workspaceId);
    if (input.principal.kind !== 'dashboard') {
      if (input.principal.tier === 'steer') {
        const { listCompanionQuestions } = await import('./companion-questions.js');
        overview.pendingQuestions = listCompanionQuestions(
          overview.activeSessions.filter(
            (session) =>
              (!input.scope.workspaceIds.length ||
                (session.workspaceId && input.scope.workspaceIds.includes(session.workspaceId))) &&
              (!input.scope.repositoryIds.length ||
                (session.repoIds?.length &&
                  session.repoIds.every((id) => input.scope.repositoryIds.includes(id)))),
          ),
        );
      }
      return snapshotResponse(overview, payload);
    }
    const scopedWorkspaceId = workspaceId;
    if (scopedWorkspaceId === undefined) throw new Error('Dashboard workspace is required.');
    if (overview.activeWorkspace?.id !== scopedWorkspaceId) {
      throw new Error('The granted dashboard workspace is no longer available.');
    }
    const allowed = new Set(input.scope.workspaceIds);
    return {
      generatedAt: overview.generatedAt,
      activeWorkspace: overview.activeWorkspace,
      workspaces: overview.workspaces.filter((workspace) => allowed.has(workspace.id)),
      activeSessions: overview.activeSessions.filter(
        (session) => session.workspaceId === scopedWorkspaceId,
      ),
      pendingApprovals: overview.pendingApprovals.filter(
        (approval) => approval.workspaceId !== undefined && allowed.has(approval.workspaceId),
      ),
      threads: overview.threads.filter(
        (thread) => thread.workspaceId !== undefined && allowed.has(thread.workspaceId),
      ),
      recentRuns: overview.recentRuns.filter((run) => run.workspaceId === scopedWorkspaceId),
      workspaceHealth: overview.workspaceHealth,
      workItems: overview.workItems,
      ...(overview.currentIterationPath === undefined
        ? {}
        : { currentIterationPath: overview.currentIterationPath }),
    };
  }
  if (input.operation === 'read.job') {
    if (!isRecord(payload) || typeof payload['jobId'] !== 'string') {
      throw new Error('read.job requires a jobId.');
    }
    const result = await accountRpc<JobGetResult>('job.get', { jobId: payload['jobId'] });
    assertMeshReadWorkspace(input, result.job.inputManifest.inputs['workspaceId']);
    return result;
  }
  if (input.operation === 'read.events') {
    if (!isRecord(payload) || typeof payload['scope'] !== 'string') {
      throw new Error('read.events requires an event scope.');
    }
    const result = await accountRpc<EventPullResult>(
      'event.pull',
      payload as unknown as EventPullParams,
    );
    if (input.principal.kind === 'dashboard') {
      const job = await accountRpc<JobGetResult>('job.get', { jobId: result.jobId });
      assertMeshReadWorkspace(input, job.job.inputManifest.inputs['workspaceId']);
    }
    return result;
  }

  if (input.operation.startsWith('read.')) {
    requireMeshEnrollmentPrincipal(input);
    const companion = await import('./mobile-companion.service.js');
    if (input.operation === 'read.chat-threads') {
      if (
        isRecord(payload) &&
        payload['workspaceId'] !== undefined &&
        typeof payload['workspaceId'] !== 'string'
      ) {
        throw new Error('read.chat-threads workspace id is invalid.');
      }
      const workspaceId =
        isRecord(payload) && typeof payload['workspaceId'] === 'string'
          ? payload['workspaceId']
          : undefined;
      assertMeshWorkspaceAccess(input, workspaceId);
      const threads = companion.listMeshCompanionChatThreads(workspaceId);
      return input.scope.workspaceIds.length === 0 || workspaceId !== undefined
        ? threads
        : threads.filter((thread) => input.scope.workspaceIds.includes(thread.workspaceId ?? ''));
    }
    if (input.operation === 'read.thread-history') {
      if (!isRecord(payload) || typeof payload['threadId'] !== 'string') {
        throw new Error('read.thread-history requires a thread id.');
      }
      const access = companion.getMeshCompanionThreadAccess(payload['threadId']);
      if (access === null) throw new Error('Chat thread is no longer available.');
      assertMeshWorkspaceAccess(input, access.workspaceId);
      if (
        input.scope.repositoryIds.length > 0 &&
        access.repoIds.some((repoId) => !input.scope.repositoryIds.includes(repoId))
      ) {
        throw new Error('Thread history is outside the Mesh repository scope.');
      }
      return historyResponse(
        companion.readMeshCompanionThreadHistory(payload['threadId']),
        payload,
      );
    }
    if (input.operation === 'read.workspace-signal-detail') {
      if (!isRecord(payload) || typeof payload['signalId'] !== 'string') {
        throw new Error('read.workspace-signal-detail requires a signal id.');
      }
      const detail = companion.readMeshCompanionWorkspaceSignal(payload['signalId']);
      if (detail === null) return null;
      const allowedWorkspaceIds = input.scope.workspaceIds;
      if (allowedWorkspaceIds.length > 0) {
        const visible = allowedWorkspaceIds.some((workspaceId) =>
          companion
            .getMobileOverview(workspaceId)
            .workspaceHealth.signals.some((signal) => signal.id === payload['signalId']),
        );
        if (!visible) throw new Error('Workspace signal is outside the Mesh workspace scope.');
      }
      return detail;
    }
    if (input.operation === 'read.chat-skills') {
      const query =
        isRecord(payload) && typeof payload['query'] === 'string' ? payload['query'] : '';
      return companion.getMeshCompanionChatSkills(query);
    }
    if (input.operation === 'read.file-mentions') {
      if (
        !isRecord(payload) ||
        !Array.isArray(payload['repoIds']) ||
        payload['repoIds'].some((repoId) => typeof repoId !== 'string')
      ) {
        throw new Error('read.file-mentions requires repository ids.');
      }
      const repoIds = payload['repoIds'] as string[];
      if (
        input.scope.repositoryIds.length > 0 &&
        repoIds.some((repoId) => !input.scope.repositoryIds.includes(repoId))
      ) {
        throw new Error('File mention search is outside the Mesh repository scope.');
      }
      return companion.searchMeshCompanionFileMentions({
        repoIds,
        ...(typeof payload['query'] === 'string' ? { query: payload['query'] } : {}),
        ...(typeof payload['limit'] === 'number' ? { limit: payload['limit'] } : {}),
      });
    }
    if (input.operation === 'read.attachment') {
      if (
        !isRecord(payload) ||
        typeof payload['attachmentId'] !== 'string' ||
        typeof payload['offset'] !== 'number' ||
        typeof payload['byteLength'] !== 'number'
      ) {
        throw new Error('read.attachment requires an attachment id and bounded byte range.');
      }
      if (input.scope.workspaceIds.length > 0) {
        const accesses = companion.getMeshCompanionAttachmentThreadAccess(payload['attachmentId']);
        const visible = accesses.some(
          (access) =>
            access.workspaceId !== undefined &&
            input.scope.workspaceIds.includes(access.workspaceId) &&
            (input.scope.repositoryIds.length === 0 ||
              access.repoIds.every((repoId) => input.scope.repositoryIds.includes(repoId))),
        );
        if (!visible) throw new Error('Attachment is outside the Mesh workspace scope.');
      }
      return companion.readMeshCompanionAttachmentChunk({
        attachmentId: payload['attachmentId'],
        offset: payload['offset'],
        byteLength: payload['byteLength'],
      });
    }
    if (input.operation === 'read.carplay-snapshot') {
      if (isRecord(payload) && 'voice' in payload) {
        // Version 1 is the counts-only route. Older hosts reject other versions
        // without interpreting a question as a command or exposing a snapshot.
        if (payload['voice'] === 2) {
          requireMeshEnrollmentPrincipal(input, 'steer');
          if (input.scope.repositoryIds.length)
            throw new Error('Voice chat needs whole workspace access.');
          const { voiceBriefing } = await import('./conductor.service.js');
          return voiceBriefing(payload, input.scope.workspaceIds);
        }
        if (
          payload['voice'] !== 1 ||
          typeof payload['workspaceId'] !== 'string' ||
          input.scope.repositoryIds.length
        )
          throw new Error('Drive requires access to a whole workspace.');
        assertMeshWorkspaceAccess(input, payload['workspaceId']);
        return companion.getDriveVoiceStatus(
          payload['workspaceId'],
          requireMeshEnrollmentPrincipal(input).tier === 'steer',
        );
      }
      return companion.getMeshCarPlaySnapshot();
    }
    if (input.operation === 'read.carplay-approval') {
      if (!isRecord(payload) || typeof payload['approvalId'] !== 'string') {
        throw new Error('read.carplay-approval requires an approval id.');
      }
      return companion.getMeshCarPlayApproval(payload['approvalId']);
    }
  }

  if (isBrowserWorkspaceOperation(input.operation)) {
    if (input.principal.kind !== 'dashboard' || !isBrowserWorkspaceCommandEnvelope(payload)) {
      throw new Error('Browser workspace commands require a matching dashboard grant envelope.');
    }
    if (payload.operation !== input.operation || payload.requestId !== input.principal.grantId) {
      throw new Error('Browser workspace command does not match the selected operation or grant.');
    }
    return executeDashboardGrantMachineCommand(scope, input.principal.grantId, payload);
  }
  if (input.operation === 'dashboard.command.wake') {
    if (
      input.principal.kind !== 'dashboard' ||
      !isRecord(payload) ||
      payload['requestId'] !== input.principal.grantId
    ) {
      throw new Error('Dashboard command wake requires its exact grant id.');
    }
    return dispatchDashboardGrantCommandQueue(scope, input.principal.grantId);
  }
  if (input.operation === 'command.submit') {
    if (input.principal.kind === 'dashboard' && isBrowserWorkspaceCommandEnvelope(payload)) {
      assertDashboardCommandScope(input.scope, payload, 'submit-task');
      return executeDashboardGrantMachineCommand(scope, input.principal.grantId, payload);
    }
    if (isRecord(payload) && !('requestedTarget' in payload)) {
      const principal = requireMeshEnrollmentPrincipal(input, 'steer');
      const mobileInput = omitMeshAttachmentClaim(payload) as MobileStartChatInput;
      const companion = await import('./mobile-companion.service.js');
      if (mobileInput.threadId !== undefined) {
        const thread =
          typeof mobileInput.threadId === 'string'
            ? companion.getMeshCompanionThreadAccess(mobileInput.threadId)
            : null;
        assertMobileThreadScope(input, mobileInput, thread);
      }
      assertMobileWorkflowScope(input, mobileInput);
      if (mobileInput.attachments?.some((attachment) => attachment.path !== undefined)) {
        throw new Error('Mesh workflow attachments must use encrypted upload references.');
      }
      let batchId: string | undefined;
      const result = await companion.startMeshCompanionWorkflow(
        mobileInput,
        principal.sourceEnrollmentId,
        async () => {
          const fileAttachments = await resolveMeshFileMentions(
            input,
            payload,
            mobileInput.workspaceId,
          );
          const claim = await claimMeshCompanionAttachments(input, payload);
          batchId = claim.batchId;
          return [...claim.claimedAttachments, ...fileAttachments];
        },
      );
      return { ...result, ...(batchId === undefined ? {} : { batchId }) };
    }
    if (
      !isRecord(payload) ||
      payload['requestId'] !== input.requestId ||
      typeof payload['payloadHash'] !== 'string' ||
      !isRecord(payload['requestedTarget']) ||
      payload['requestedTarget']['kind'] !== 'device' ||
      payload['requestedTarget']['enrollmentId'] !== currentHostSessionRpcContext()?.enrollmentId
    ) {
      throw new Error('command.submit must target this host with its durable request id.');
    }
    requireMeshEnrollmentPrincipal(input, 'steer');
    payload['workspaceId'] = requireMeshWorkspaceForMutation(
      input,
      typeof payload['workspaceId'] === 'string' ? payload['workspaceId'] : undefined,
    );
    return accountRpc<JobCreateResult>('job.create', payload as unknown as JobCreateParams);
  }
  if (input.operation === 'command.approve') {
    if (input.principal.kind === 'dashboard' && isBrowserWorkspaceCommandEnvelope(payload)) {
      assertDashboardCommandScope(input.scope, payload, 'approve-action');
      return executeDashboardGrantMachineCommand(scope, input.principal.grantId, payload);
    }
    if (
      isRecord(payload) &&
      typeof payload['sessionId'] === 'string' &&
      typeof payload['requestKey'] === 'string' &&
      (payload['decision'] === 'accept' ||
        payload['decision'] === 'acceptForSession' ||
        payload['decision'] === 'decline' ||
        payload['decision'] === 'cancel')
    ) {
      requireMeshEnrollmentPrincipal(input, 'approve');
      const { resolveMeshCompanionApproval } = await import('./mobile-companion.service.js');
      await assertCompanionSessionScope(input, payload['sessionId']);
      return resolveMeshCompanionApproval(
        payload['sessionId'],
        payload['requestKey'],
        payload['decision'],
        typeof payload['optionId'] === 'string' ? payload['optionId'] : undefined,
        typeof payload['reviewId'] === 'string' ? payload['reviewId'] : undefined,
      );
    }
    if (
      !isRecord(payload) ||
      typeof payload['approvalId'] !== 'string' ||
      (payload['decision'] !== 'approved' && payload['decision'] !== 'denied')
    ) {
      throw new Error('command.approve requires a decision for one approval.');
    }
    requireMeshEnrollmentPrincipal(input, 'approve');
    const approval = await accountRpc<ApprovalGetResult>('approval.get', {
      approvalId: payload['approvalId'],
    });
    const targetApproval = approval.approvals.find(
      (candidate) => candidate.id === payload['approvalId'],
    );
    if (targetApproval === undefined) throw new Error('Approval is no longer available.');
    await assertMeshJobTargetsThisHost(targetApproval.jobId);
    return accountRpc<ApprovalDecideResult>('approval.decide', {
      approvalId: payload['approvalId'],
      decision: payload['decision'],
      ...(typeof payload['reason'] === 'string' ? { reason: payload['reason'] } : {}),
    });
  }
  if (input.operation === 'command.cancel') {
    if (input.principal.kind === 'dashboard' && isBrowserWorkspaceCommandEnvelope(payload)) {
      assertDashboardCommandScope(input.scope, payload, 'submit-task');
      return executeDashboardGrantMachineCommand(scope, input.principal.grantId, payload);
    }
    if (isRecord(payload) && typeof payload['sessionId'] === 'string') {
      requireMeshEnrollmentPrincipal(input, 'steer');
      const { interruptMeshCompanionSession } = await import('./mobile-companion.service.js');
      await assertCompanionSessionScope(input, payload['sessionId']);
      return interruptMeshCompanionSession(payload['sessionId']);
    }
    if (!isRecord(payload) || typeof payload['jobId'] !== 'string') {
      throw new Error('command.cancel requires a job id.');
    }
    requireMeshEnrollmentPrincipal(input, 'steer');
    await assertMeshJobTargetsThisHost(payload['jobId']);
    return accountRpc<JobCancelResult>('job.cancel', { jobId: payload['jobId'] });
  }
  if (input.operation === 'command.steer') {
    if (input.principal.kind === 'dashboard' && isBrowserWorkspaceCommandEnvelope(payload)) {
      assertDashboardCommandScope(input.scope, payload, 'workspace-write');
      return executeDashboardGrantMachineCommand(scope, input.principal.grantId, payload);
    }
    if (isRecord(payload) && 'questionAnswer' in payload) {
      requireMeshEnrollmentPrincipal(input, 'steer');
      const answer = payload['questionAnswer'];
      if (
        !isRecord(answer) ||
        typeof answer['threadId'] !== 'string' ||
        typeof answer['sessionId'] !== 'string'
      )
        throw new Error('A question response must name its thread and session.');
      const { getMeshCompanionThreadAccess } = await import('./mobile-companion.service.js');
      const { answerCompanionQuestion } = await import('./companion-questions.js');
      assertMobileThreadScope(input, {}, getMeshCompanionThreadAccess(answer['threadId']));
      return answerCompanionQuestion(answer as unknown as MobileChatAnswer);
    }
    if (
      !isRecord(payload) ||
      typeof payload['sessionId'] !== 'string' ||
      typeof payload['message'] !== 'string' ||
      payload['message'].length === 0 ||
      payload['message'].length > 32_000
    ) {
      throw new Error('command.steer requires a bounded message and local session id.');
    }
    requireMeshEnrollmentPrincipal(input, 'steer');
    const mobileInput = omitMeshAttachmentClaim(payload) as MobileSendChatMessageInput;
    if (mobileInput.attachments?.some((attachment) => attachment.path !== undefined)) {
      throw new Error('Mesh message attachments must use encrypted upload references.');
    }
    const companion = await import('./mobile-companion.service.js');
    const thread = companion
      .listMeshCompanionChatThreads()
      .find((candidate) => candidate.activeSessionId === payload['sessionId']);
    if (thread === undefined) throw new Error('This session has no active companion thread.');
    assertMeshWorkspaceAccess(input, thread.workspaceId);
    if (
      input.scope.repositoryIds.length > 0 &&
      (!thread.repoIds.length ||
        thread.repoIds.some((repoId) => !input.scope.repositoryIds.includes(repoId)))
    ) {
      throw new Error('This session is outside the Mesh repository scope.');
    }
    let batchId: string | undefined;
    const result = await companion.sendMeshCompanionMessage(
      payload['sessionId'],
      mobileInput,
      async () => {
        const fileAttachments = await resolveMeshFileMentions(input, payload, thread.workspaceId);
        const claim = await claimMeshCompanionAttachments(input, payload);
        batchId = claim.batchId;
        return [...claim.claimedAttachments, ...fileAttachments];
      },
    );
    return { ...result, ...(batchId === undefined ? {} : { batchId }) };
  }
  if (input.operation === 'command.prepare-attachments') {
    requireMeshEnrollmentPrincipal(input, 'steer');
    if (
      !isRecord(payload) ||
      typeof payload['batchId'] !== 'string' ||
      !Array.isArray(payload['attachments'])
    ) {
      throw new Error('command.prepare-attachments requires a batch id and attachments.');
    }
    const companion = await import('./mobile-companion.service.js');
    const attachments = companion.prepareMeshCompanionAttachments(
      payload['attachments'] as ChatAttachmentInput[],
      companion.getMeshCompanionAttachmentContext(input.sessionId, input.principal),
      payload['batchId'],
    );
    return {
      batchId: payload['batchId'],
      attachments,
    };
  }
  if (
    input.operation === 'command.attachment.begin' ||
    input.operation === 'command.attachment.chunk' ||
    input.operation === 'command.attachment.finish'
  ) {
    requireMeshEnrollmentPrincipal(input, 'steer');
    if (!isRecord(payload)) throw new Error(`${input.operation} requires an object payload.`);
    const companion = await import('./mobile-companion.service.js');
    if (input.operation === 'command.attachment.begin') {
      return companion.beginMeshCompanionAttachmentUploadForSession(
        input.sessionId,
        input.principal,
        {
          batchId: requireString(payload, 'batchId'),
          uploadId: requireString(payload, 'uploadId'),
          name: requireString(payload, 'name'),
          mimeType: requireString(payload, 'mimeType'),
          totalBytes: requireNumber(payload, 'totalBytes'),
        },
      );
    }
    if (input.operation === 'command.attachment.chunk') {
      return companion.writeMeshCompanionAttachmentChunkForSession(
        input.sessionId,
        input.principal,
        {
          uploadId: requireString(payload, 'uploadId'),
          offset: requireNumber(payload, 'offset'),
          bytesBase64: requireString(payload, 'bytesBase64'),
        },
      );
    }
    return companion.finishMeshCompanionAttachmentUploadForSession(
      input.sessionId,
      input.principal,
      {
        uploadId: requireString(payload, 'uploadId'),
        sha256: requireString(payload, 'sha256'),
      },
    );
  }
  if (input.operation === 'command.open-desktop') {
    requireMeshEnrollmentPrincipal(input, 'steer');
    const { openMeshCompanionDesktop } = await import('./mobile-companion.service.js');
    return openMeshCompanionDesktop();
  }
  if (input.operation === 'command.carplay-pause') {
    requireMeshEnrollmentPrincipal(input, 'steer');
    if (!isRecord(payload) || typeof payload['sessionId'] !== 'string') {
      throw new Error('command.carplay-pause requires a session id.');
    }
    const { pauseMeshCarPlaySession } = await import('./mobile-companion.service.js');
    return pauseMeshCarPlaySession(payload['sessionId']);
  }
  if (input.operation === 'command.carplay-pause-all') {
    requireMeshEnrollmentPrincipal(input, 'steer');
    const { pauseAllMeshCarPlaySessions } = await import('./mobile-companion.service.js');
    return pauseAllMeshCarPlaySessions();
  }
  if (input.operation === 'command.carplay-approval') {
    requireMeshEnrollmentPrincipal(input, 'approve');
    if (
      !isRecord(payload) ||
      typeof payload['approvalId'] !== 'string' ||
      (payload['decision'] !== 'approve' &&
        payload['decision'] !== 'decline' &&
        payload['decision'] !== 'later')
    ) {
      throw new Error('command.carplay-approval requires a supported decision.');
    }
    const { resolveMeshCarPlayApproval } = await import('./mobile-companion.service.js');
    return resolveMeshCarPlayApproval({
      approvalId: payload['approvalId'],
      decision: payload['decision'],
    });
  }
  if (input.operation === 'command.carplay-note') {
    requireMeshEnrollmentPrincipal(input, 'steer');
    if (
      !isRecord(payload) ||
      typeof payload['body'] !== 'string' ||
      (payload['source'] !== 'carplay' && payload['source'] !== 'siri')
    ) {
      throw new Error('command.carplay-note requires a valid note.');
    }
    if (
      'voice' in payload &&
      (typeof payload['workspaceId'] !== 'string' || input.scope.repositoryIds.length)
    )
      throw new Error('Drive requires an explicit, unrestricted workspace.');
    payload['workspaceId'] = requireMeshWorkspaceForMutation(
      input,
      typeof payload['workspaceId'] === 'string' ? payload['workspaceId'] : undefined,
    );
    const { createMeshCarPlayNote } = await import('./mobile-companion.service.js');
    return createMeshCarPlayNote(payload as unknown as CarPlayNoteRequest);
  }
  if (input.operation === 'command.carplay-handover') {
    requireMeshEnrollmentPrincipal(input, 'steer');
    if (
      !isRecord(payload) ||
      (payload['workspaceId'] !== undefined && typeof payload['workspaceId'] !== 'string')
    ) {
      throw new Error('command.carplay-handover requires an optional workspace id.');
    }
    const workspaceId = requireMeshWorkspaceForMutation(
      input,
      payload['workspaceId'] as string | undefined,
    );
    const { startMeshCarPlayHandover } = await import('./mobile-companion.service.js');
    return startMeshCarPlayHandover({
      ...(workspaceId === undefined ? {} : { workspaceId }),
    });
  }
  throw new Error(`Unsupported Mesh host operation: ${input.operation}`);
}

function requireMeshEnrollmentPrincipal(
  input: MeshHostOperationInput,
  requiredTier: 'observe' | 'approve' | 'steer' = 'observe',
): Extract<MeshHostOperationInput['principal'], { kind: 'enrollment' }> {
  if (input.principal.kind !== 'enrollment') {
    throw new Error('This companion operation requires an enrolled device session.');
  }
  const tierRank = { observe: 0, approve: 1, steer: 2 } as const;
  if (tierRank[input.principal.tier] < tierRank[requiredTier]) {
    throw new Error('This companion operation requires a higher device trust tier.');
  }
  return input.principal;
}

function assertMeshWorkspaceAccess(input: MeshHostOperationInput, workspaceId?: string): void {
  if (
    workspaceId !== undefined &&
    input.scope.workspaceIds.length > 0 &&
    !input.scope.workspaceIds.includes(workspaceId)
  ) {
    throw new Error('Operation is outside the Mesh workspace scope.');
  }
  if (workspaceId === undefined && input.scope.workspaceIds.length === 1) return;
  if (workspaceId === undefined && input.scope.workspaceIds.length > 1) {
    // Read-list operations can filter to the allowed set; mutations must name a workspace.
    return;
  }
}

function requireMeshWorkspaceForMutation(
  input: MeshHostOperationInput,
  workspaceId?: string,
): string | undefined {
  if (input.scope.workspaceIds.length === 0) return workspaceId;
  if (workspaceId !== undefined) {
    assertMeshWorkspaceAccess(input, workspaceId);
    return workspaceId;
  }
  if (input.scope.workspaceIds.length === 1) return input.scope.workspaceIds[0];
  throw new Error('Choose a workspace within the Mesh scope.');
}

async function assertCompanionSessionScope(input: MeshHostOperationInput, sessionId: string) {
  if (!input.scope.workspaceIds.length && !input.scope.repositoryIds.length) return;
  const { getCodexSession } = await import('./codex-session.service.js');
  const session = getCodexSession(sessionId);
  if (input.scope.repositoryIds.length && !session?.repoIds?.length && !session?.repoId)
    throw new Error('Unknown repository scope for this session.');
  assertMobileThreadScope(
    input,
    {},
    session
      ? {
          workspaceId: session.workspaceId,
          repoIds: session.repoIds ?? (session.repoId ? [session.repoId] : []),
        }
      : null,
  );
}

function assertMobileWorkflowScope(
  input: MeshHostOperationInput,
  workflow: MobileStartChatInput,
): void {
  if (
    (workflow.workspaceId !== undefined && typeof workflow.workspaceId !== 'string') ||
    (workflow.repoIds !== undefined &&
      (!Array.isArray(workflow.repoIds) ||
        workflow.repoIds.some((repoId) => typeof repoId !== 'string')))
  ) {
    throw new Error('Workflow workspace or repository scope is invalid.');
  }
  assertMeshWorkspaceAccess(input, workflow.workspaceId);
  if (
    input.scope.workspaceIds.length > 0 &&
    workflow.workspaceId === undefined &&
    input.scope.workspaceIds.length === 1
  ) {
    workflow.workspaceId = input.scope.workspaceIds[0];
  } else if (input.scope.workspaceIds.length > 0 && workflow.workspaceId === undefined) {
    throw new Error('Choose a workspace within the Mesh grant before starting a workflow.');
  }
  if (
    input.scope.repositoryIds.length > 0 &&
    ((!workflow.threadId && !workflow.repoIds?.length) ||
      workflow.repoIds?.some((repoId) => !input.scope.repositoryIds.includes(repoId)))
  ) {
    throw new Error('Workflow repositories are outside the Mesh scope.');
  }
}

/**
 * A continued thread runs in its own workspace, so authorize that rather than the payload,
 * and fill it in for the checks that follow.
 */
export function assertMobileThreadScope(
  input: Pick<MeshHostOperationInput, 'scope'>,
  workflow: MobileStartChatInput,
  thread: { workspaceId?: string; repoIds: string[] } | null,
): void {
  if (thread === null) throw new Error('This thread is no longer available.');
  if (workflow.workspaceId !== undefined && workflow.workspaceId !== thread.workspaceId)
    throw new Error('This thread belongs to a different workspace.');
  if (
    (input.scope.workspaceIds.length > 0 &&
      (thread.workspaceId === undefined ||
        !input.scope.workspaceIds.includes(thread.workspaceId))) ||
    (input.scope.repositoryIds.length > 0 &&
      (!thread.repoIds.length ||
        thread.repoIds.some((repoId) => !input.scope.repositoryIds.includes(repoId))))
  ) {
    throw new Error('This thread is outside the Mesh scope.');
  }
  workflow.workspaceId = thread.workspaceId;
}

function omitMeshAttachmentClaim(payload: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...payload };
  delete rest['batchId'];
  delete rest['attachmentIds'];
  delete rest['fileMentions'];
  return rest;
}

async function resolveMeshFileMentions(
  input: MeshHostOperationInput,
  payload: Record<string, unknown>,
  sessionWorkspaceId?: string,
): Promise<ChatAttachmentInput[]> {
  const fileMentions = payload['fileMentions'];
  if (fileMentions === undefined) return [];
  if (
    !Array.isArray(fileMentions) ||
    fileMentions.length > 10 ||
    fileMentions.some(
      (item) =>
        !isRecord(item) ||
        typeof item['repoId'] !== 'string' ||
        typeof item['relativePath'] !== 'string',
    )
  ) {
    throw new Error('File mention attachment list is invalid.');
  }
  const workspaceId = requireMeshWorkspaceForMutation(input, sessionWorkspaceId);
  if (workspaceId === undefined) {
    throw new Error('File mention attachments require an explicitly selected workspace.');
  }
  const references = fileMentions as Array<{ repoId: string; relativePath: string }>;
  if (
    input.scope.repositoryIds.length > 0 &&
    references.some((reference) => !input.scope.repositoryIds.includes(reference.repoId))
  ) {
    throw new Error('File mention attachments are outside the Mesh repository scope.');
  }
  const companion = await import('./mobile-companion.service.js');
  return companion.resolveMeshCompanionFileMentions(
    workspaceId,
    input.scope.repositoryIds,
    references,
  );
}

async function claimMeshCompanionAttachments(
  input: MeshHostOperationInput,
  payload: Record<string, unknown>,
): Promise<{ claimedAttachments: ChatAttachmentInput[]; batchId?: string }> {
  const hasBatch = typeof payload['batchId'] === 'string';
  const hasAttachments = Array.isArray(payload['attachmentIds']);
  if (!hasBatch && !hasAttachments) return { claimedAttachments: [] };
  if (
    !hasBatch ||
    !hasAttachments ||
    (payload['attachmentIds'] as unknown[]).some((id) => typeof id !== 'string')
  ) {
    throw new Error('Attachment references require a batch id and attachment id list.');
  }
  const attachmentIds = payload['attachmentIds'] as string[];
  if (attachmentIds.length === 0 || attachmentIds.length > 10) {
    throw new Error('Attachment reference list is empty or too large.');
  }
  const principal = requireMeshEnrollmentPrincipal(input, 'steer');
  const { claimMeshCompanionAttachmentsForSession } = await import('./mobile-companion.service.js');
  const claimedAttachments = await claimMeshCompanionAttachmentsForSession(
    input.sessionId,
    principal,
    { batchId: payload['batchId'] as string, attachmentIds },
  );
  return { claimedAttachments, batchId: payload['batchId'] as string };
}

function requireString(payload: Record<string, unknown>, field: string): string {
  const value = payload[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${field} is required.`);
  }
  return value;
}

function requireNumber(payload: Record<string, unknown>, field: string): number {
  const value = payload[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`${field} must be a safe integer.`);
  }
  return value;
}

async function assertMeshJobTargetsThisHost(jobId: string): Promise<void> {
  const result = await accountRpc<JobGetResult>('job.get', { jobId });
  const hostEnrollmentId = currentHostSessionRpcContext()?.enrollmentId;
  if (
    hostEnrollmentId === undefined ||
    result.job.requestedTarget.kind !== 'device' ||
    result.job.requestedTarget.enrollmentId !== hostEnrollmentId
  ) {
    throw new Error('Job is not assigned to this host.');
  }
}

function assertMeshReadWorkspace(input: MeshHostOperationInput, workspaceId: unknown): void {
  if (
    input.principal.kind === 'dashboard' &&
    (typeof workspaceId !== 'string' || !input.scope.workspaceIds.includes(workspaceId))
  ) {
    throw new Error('Mesh read is outside the dashboard workspace grant.');
  }
}

function assertDashboardCommandScope(
  scope: MeshHostOperationInput['scope'],
  command: BrowserWorkspaceCommandEnvelope,
  expectedScope: string,
): void {
  const operationScope = BROWSER_WORKSPACE_OPERATION_SCOPE[command.operation];
  if (
    operationScope !== expectedScope ||
    !scope.workspaceIds.includes(command.workspaceId) ||
    (command.repositoryId !== undefined && !scope.repositoryIds.includes(command.repositoryId)) ||
    !scope.scopes.includes(expectedScope)
  ) {
    throw new Error('Browser workspace command is outside the approved scope.');
  }
}

function isBrowserWorkspaceCommandEnvelope(
  value: unknown,
): value is BrowserWorkspaceCommandEnvelope {
  return (
    isRecord(value) &&
    value['v'] === 1 &&
    value['enc'] === 'aes-256-gcm' &&
    typeof value['requestId'] === 'string' &&
    typeof value['commandId'] === 'string' &&
    isBrowserWorkspaceOperation(value['operation']) &&
    typeof value['workspaceId'] === 'string' &&
    typeof value['expiresAt'] === 'string' &&
    typeof value['nonce'] === 'string' &&
    typeof value['ct'] === 'string' &&
    (value['repositoryId'] === undefined || typeof value['repositoryId'] === 'string')
  );
}

function isMeshActivityFrame(
  frame: unknown,
): frame is Record<string, unknown> & { type: 'activity'; streamId: string } {
  return (
    isRecord(frame) &&
    frame['type'] === 'activity' &&
    typeof frame['streamId'] === 'string' &&
    frame['streamId'] !== 'control'
  );
}

function meshActivityFrameFromHostEvent(payload: unknown): ActivityFrame | null {
  if (
    !isRecord(payload) ||
    typeof payload['attemptId'] !== 'string' ||
    payload['attemptId'].length === 0 ||
    typeof payload['generation'] !== 'number' ||
    !Number.isSafeInteger(payload['generation']) ||
    typeof payload['streamId'] !== 'string' ||
    payload['streamId'].length === 0 ||
    payload['streamId'] === 'control' ||
    typeof payload['sequence'] !== 'number' ||
    !Number.isSafeInteger(payload['sequence']) ||
    !isRecord(payload['payload'])
  )
    return null;
  const activity = payload['payload'];
  if (
    (activity['kind'] !== 'stdout' &&
      activity['kind'] !== 'stderr' &&
      activity['kind'] !== 'status') ||
    typeof activity['text'] !== 'string' ||
    Buffer.byteLength(activity['text'], 'utf8') > 256 * 1024 ||
    typeof activity['byteLength'] !== 'number' ||
    !Number.isSafeInteger(activity['byteLength']) ||
    activity['byteLength'] < 0 ||
    typeof activity['truncated'] !== 'boolean'
  )
    return null;
  return {
    type: 'activity',
    version: 1,
    id: `mesh-${payload['attemptId']}-${payload['streamId']}-${payload['sequence']}`,
    attemptId: payload['attemptId'],
    generation: payload['generation'],
    streamId: payload['streamId'],
    sequence: payload['sequence'],
    payload: {
      kind: activity['kind'],
      text: activity['text'],
      byteLength: activity['byteLength'],
      truncated: activity['truncated'],
    },
  };
}

function publishLocalMeshActivity(frame: unknown, scope: SyncScope | null): boolean {
  if (
    scope === null ||
    !isRecord(frame) ||
    !isMeshActivityFrame(frame) ||
    typeof frame['attemptId'] !== 'string' ||
    typeof frame['generation'] !== 'number' ||
    typeof frame['streamId'] !== 'string' ||
    typeof frame['sequence'] !== 'number' ||
    !isRecord(frame['payload'])
  ) {
    return false;
  }
  const host = getMeshMachineHostStatus();
  if (!host.enabled || !host.running) return false;
  try {
    const attempt = getDb()
      .prepare('SELECT job_id, manifest_json FROM mesh_attempts WHERE id = ?')
      .get(frame['attemptId']) as { job_id: string; manifest_json: string } | undefined;
    if (attempt === undefined) return false;
    const manifest = JSON.parse(attempt.manifest_json) as unknown;
    if (!isRecord(manifest) || !isRecord(manifest['inputs'])) return false;
    const workspaceId = manifest['inputs']['workspaceId'];
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) return false;
    publishMeshHostEvent(
      {
        workspaceId,
        jobId: attempt.job_id,
        eventKind: 'activity',
        payload: {
          attemptId: frame['attemptId'],
          generation: frame['generation'],
          streamId: frame['streamId'],
          sequence: frame['sequence'],
          payload: frame['payload'],
        },
      },
      scope,
    );
    return true;
  } catch {
    // Activity is durable through event.append; caller falls back to account push if host publish fails.
    return false;
  }
}

function publishLocalMeshAttemptLifecycle(
  input: { attemptId: string; jobId: string; outcome: 'completed' | 'failed'; status: string },
  scope: SyncScope | null,
): void {
  const host = getMeshMachineHostStatus();
  if (scope === null || !host.enabled || !host.running) return;
  try {
    const attempt = getDb()
      .prepare('SELECT job_id, manifest_json FROM mesh_attempts WHERE id = ?')
      .get(input.attemptId) as { job_id: string; manifest_json: string } | undefined;
    if (attempt === undefined || attempt.job_id !== input.jobId) return;
    const manifest = JSON.parse(attempt.manifest_json) as unknown;
    if (!isRecord(manifest) || !isRecord(manifest['inputs'])) return;
    const workspaceId = manifest['inputs']['workspaceId'];
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) return;
    publishMeshHostEvent(
      {
        workspaceId,
        jobId: input.jobId,
        eventKind: 'attempt.reported',
        payload: input,
      },
      scope,
    );
  } catch {
    // Durable job state is already committed remotely; clients recover from their bounded fallback.
  }
}

export function resetSyncRuntimeForTests(): void {
  advanceRuntimeGeneration();
  stopMeshNetworkMonitoring();
  meshNetworkMonitor = null;
  stopPolling();
  deviceIdentityBindings.clear();
  stopDashboardCommandPump();
  clearSessionRefresh();
  teardownLiveChannel();
  resetMeshObserverForTests();
  resetMeshArtifactForTests();
  resetMeshWorkerForTests();
  stopHandoffRecovery();
  resetMeshHandoffForTests();
  resetMeshDispatchForTests();
  resetMeshIntegrationForTests();
  meshHostPool?.stop();
  meshHostPool = null;
  configureMeshManagedEndpointLifecycle(null);
  auth = null;
  lastError = null;
  setSessionExpired(false);
  rpcOverride = undefined;
  devSpikeEnabled = false;
  oneShot = false;
  fetchOverride = undefined;
  createSocketOverride = undefined;
  lastHostedRefreshAt = 0;
  lastFairUseStatus = null;
  keyRotationBlockedScopeKey = null;
  pendingPairingRedemption = null;
  disposeBrowserWorkspaceExecutor();
}

export function setSyncRuntimeRpcForTests(rpc: SyncEngineRpc | undefined): void {
  rpcOverride = rpc;
}

function requireAuth(): SyncAuthService {
  if (!auth) {
    throw new Error('Sync runtime is not initialised.');
  }
  return auth;
}

function pinnedBackend(): SyncBackendRecord | null {
  return getActiveBackend() ?? listBackends()[0] ?? null;
}

/**
 * The current sync scope, or null when the session and active backend do not
 * form a valid pair: session tokens are bound to the backend they were issued
 * against, so a session written under backend A never produces a scope for
 * backend B.
 */
function currentScope(): SyncScope | null {
  const backend = getActiveBackend();
  const fields = auth?.getSessionScopeFields() ?? null;
  if (!backend || fields === null || !sessionBoundToBackend(backend, fields)) return null;
  return {
    backendId: backend.id,
    accountId: fields.accountId,
    datasetEpoch: fields.datasetEpoch,
  };
}

/**
 * Returns the authenticated scope for the reviewed backend without activating
 * it. Enrollment may intentionally leave a backend paused until the user
 * opts into Sync, but the pairing secret still needs to be wrapped into the
 * local keyring before a process restart can discard it from memory.
 */
function reviewedSessionScope(): SyncScope | null {
  const backend = pinnedBackend();
  const fields = auth?.getSessionScopeFields() ?? null;
  if (!backend || fields === null || !sessionBoundToBackend(backend, fields)) return null;
  return {
    backendId: backend.id,
    accountId: fields.accountId,
    datasetEpoch: fields.datasetEpoch,
  };
}

function runtimeScopeKey(scope: SyncScope): string {
  return `${scope.backendId}\u0000${scope.accountId}\u0000${scope.datasetEpoch}`;
}

/** A new sign-in may replace the enrollment while keeping the same sync scope. */
function ensureCurrentEnrollment(): void {
  const scope = currentScope() ?? reviewedSessionScope();
  const fields = auth?.getSessionScopeFields() ?? null;
  if (scope === null || fields === null) return;
  upsertEnrollment({
    id: fields.enrollmentId,
    scope,
    installationId: getOrCreateInstallationId(),
    displayName: hostname() || 'Mezair device',
    state: 'active',
  });
}

function resumeSyncAfterEnrollment(): void {
  meshNetworkBlocked = false;
  ensureCurrentEnrollment();
  if (!isSyncEnabled()) {
    startKeyringOnboardingPoll();
    return;
  }
  void resumeEnabledSyncRuntime();
}

/** Resume an already-enabled account without touching enrollment or key state. */
function resumeEnabledSyncRuntime(networkChanged = false, joinHello = false): Promise<void> {
  if (isExecutionWorker()) return resumeExecutionWorker();
  stopKeyringOnboardingPoll();
  // Discard stale route preferences immediately. Discovery belongs to the
  // same pass as the durable reads, even if wake and unlock both queued it.
  if (networkChanged) meshNetworkMonitor?.stop();
  startMeshNetworkMonitoring();
  if (networkChanged) refreshMeshNetwork(false);
  // A rotation never spends the next scheduled reconnect early.
  const awaitingDial = joinHello && reconnectTimer !== null;
  if (!awaitingDial) connectLiveChannel();
  armFallbackPoll();
  armDashboardCommandPump();
  if (resumeTimer !== null) return Promise.resolve();
  if (joinHello && (awaitingDial || liveState === 'connecting')) {
    // Repeated credential-ready events for this same replacement must
    // neither start a second catch-up nor extend the original deadline.
    if (
      offlineResume?.socket === liveSocket &&
      offlineResume.storageGeneration === credentialStorageGeneration
    )
      return Promise.resolve();
    const startedAt = performance.now();
    resumeTimer = setTimeout(() => {
      resumeTimer = null;
      if (!isSyncEnabled() || sessionExpired || syncCredentialIssue() || deferForRefresh('resume'))
        return;
      const generation = runtimeGeneration;
      const storageGeneration = credentialStorageGeneration;
      const socket = liveSocket;
      const pass = catchUpResumedRuntime();
      if (
        generation === runtimeGeneration &&
        socket === liveSocket &&
        (socket !== null || reconnectTimer !== null)
      )
        offlineResume = { socket, storageGeneration, startedAt, ...pass };
    }, 400);
    resumeTimer.unref?.();
    return Promise.resolve();
  }
  return catchUpResumedRuntime().completed.then(() => undefined);
}

function clearResumeTimer(): boolean {
  if (resumeTimer === null) return false;
  clearTimeout(resumeTimer);
  resumeTimer = null;
  return true;
}

function catchUpResumedRuntime() {
  meshViews.invalidate(['devices', 'jobs', 'handoffs']);
  meshHostPool?.start();
  const workerReady = meshWorkerOnSyncReady();
  remoteChatOnReady();
  syncLocalMeshHostListener();
  startHandoffRecovery();
  void reconcileHandoffsWhenReady().catch((error: unknown) => {
    console.warn('[Sync] Handoff recovery will retry on reconnect:', error);
  });
  const completed = runRequestedSync().catch(() => false);
  return { completed, workerReady };
}

/** Mesh revisions do not cover synced data. Only for a late, matching hello,
 * check the durable cursor instead of repeating every trust and job read.
 * A different cursor or failed check still runs the ordinary fenced cycle. */
async function reconcileLateHello(generation: number, pass: ResumePass): Promise<void> {
  const current = () =>
    liveSocket === pass.socket &&
    runtimeGeneration === generation &&
    credentialStorageGeneration === pass.storageGeneration &&
    isSyncEnabled() &&
    !syncCredentialIssue();
  // Even an unchanged revision cannot cover a failed queue read. Give
  // just the worker a second chance on this socket, independent of Sync.
  void pass.workerReady.then((covered) => {
    if (!covered && current()) void meshWorkerOnSyncReady();
  });
  if ((await pass.completed) && current()) {
    const scope = currentScope();
    const state = scope && getSyncState(scope);
    if (scope && state?.cursor != null && !state.resetRequired) {
      const snapshot = await accountRpc<SyncSnapshotGetResult>('sync.snapshot.get', {}).catch(
        () => null,
      );
      if (snapshot?.datasetEpoch === scope.datasetEpoch && snapshot.currentCursor === state.cursor)
        return;
    }
  }
  if (current()) await requestSync();
}

function syncCredentialIssue(): SyncRuntimeStatus['credentialIssue'] {
  const session = auth?.getSessionScopeFields();
  if (!session) return;
  const storage = getSecretStorageStatus();
  const issue = auth?.credentialIssue(storage);
  if (issue) return issue;
  if (
    storage.vault.configured &&
    storage.vault.state !== 'ready' &&
    session.backendId &&
    syncKeysUseVault({ ...session, backendId: session.backendId }, session.enrollmentId)
  ) {
    return storage.vault.state;
  }
}

/**
 * Credential storage can become ready after startup, when a saved session was
 * loaded but its encrypted tokens could not be read. Re-arm refresh and the
 * existing runtime from that session; never enroll or create account keys here.
 */
export async function resumeSyncAfterCredentialStorageReady(): Promise<void> {
  try {
    if (!isSecretStorageAvailable() || sessionExpired) return;
    const service = auth;
    const snapshot = service?.getPublicSnapshot() ?? null;
    const backend = pinnedBackend();
    const fields = service?.getSessionScopeFields() ?? null;
    if (
      snapshot?.state !== 'signed-in' ||
      backend === null ||
      !sessionBoundToBackend(backend, fields) ||
      service?.getAccessToken() === null
    ) {
      return;
    }

    // A failed pre-unlock refresh deliberately retained the cached ciphertext.
    // Clear only that stale local-storage error once the same session decrypts.
    if (syncCredentialIssue()) return;
    if (lastError && storageBlockedRefresh(lastError)) lastError = null;
    const generation = runtimeGeneration;
    // Unlock can retry a local failure immediately. It cannot shorten a
    // server delay or discard the deadline for a lost rotation response.
    const retry = storageRetry;
    if (retry && refreshRetryScheduled()) {
      clearSessionRefresh();
      afterRefresh.add('resume');
      await runSessionRefresh(retry.force);
      return;
    }
    if (deferForRefresh('resume')) return;
    scheduleSessionRefresh();
    if (snapshot.expiresAt && Date.parse(snapshot.expiresAt) - Date.now() <= REFRESH_AHEAD_MS) {
      if (isSyncEnabled()) {
        afterRefresh.add('resume');
        await runSessionRefresh();
        return;
      }
      await runSessionRefresh();
    }
    if (
      generation !== runtimeGeneration ||
      sessionExpired ||
      syncCredentialIssue() ||
      deferForRefresh('resume')
    )
      return;
    if (isSyncEnabled()) {
      await resumeEnabledSyncRuntime(false, true);
    } else {
      stopKeyringOnboardingPoll();
      await prepareDeviceKeyBeforeConnect();
    }
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
  }
}

/** Give a paused device a bounded key delivery/bootstrap pass. */
async function prepareDeviceKeyBeforeConnect(): Promise<void> {
  if (isSyncEnabled() || reviewedSessionScope() === null) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 12_000);
    timer.unref?.();
  });
  try {
    await Promise.race([runKeyringOnboardingCycle({ scheduleRetry: !oneShot }), deadline]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function isSyncEnabled(): boolean {
  if (sessionExpired) return false;
  const backend = getActiveBackend();
  return (
    backend?.state === 'active' &&
    !backend.identityReviewRequired &&
    auth?.getPublicSnapshot().state === 'signed-in' &&
    currentScope() !== null
  );
}

/**
 * The active sync scope for callers outside the runtime (daemon provider
 * commands, IPC). Null when no valid session/backend pair exists.
 */
export function activeSyncScope(): SyncScope | null {
  return currentScope();
}

/** Authenticated factory service read-only identity. */
export function factorySyncIdentity(): { scope: SyncScope; enrollmentId: string } | null {
  const scope = currentScope();
  const fields = auth?.getSessionScopeFields() ?? null;
  if (!scope || !fields?.enrollmentId || fields.accountId !== scope.accountId) return null;
  return { scope, enrollmentId: fields.enrollmentId };
}

/**
 * Complete the first one-shot sync cycle within a bounded headless budget.
 * The regular runtime has its own transport timeout, while this extra bound
 * also covers injected RPC seams used by daemon integrations and tests.
 */
async function requestSyncWithin(timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Initial sync timed out.')), timeoutMs);
  });
  try {
    await Promise.race([requestSync(), timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function payloadLabel(json: string | null): string | null {
  if (json === null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.name === 'string') return record.name;
    // The settings singleton carries { id, fields } rather than a name.
    if (record.id === SYNC_SETTINGS_ENTITY_ID) return 'App settings';
  } catch {
    return null;
  }
  return null;
}

export function previewAdoption(): SyncAdoptionPreviewItem[] {
  const scope = currentScope() ?? reviewedSessionScope();
  const items: SyncAdoptionPreviewItem[] = [];
  for (const entityType of SYNC_ENTITY_TYPES) {
    for (const entityId of listLocalEntityIds(entityType)) {
      if (!adoptionScopeAllowsEntity(scope, entityType, entityId)) continue;
      const payload = buildEntityPayload(entityType, entityId);
      if (payload === null) continue;
      if (
        entityType === SYNC_ENTITY_WORKSPACE_DEFINITION &&
        scope !== null &&
        getBinding(scope, entityType, entityId)?.basePayloadJson === canonicalJson(payload)
      ) {
        continue;
      }
      const name =
        payload !== null && typeof payload === 'object' && 'name' in payload
          ? ((payload as { name: unknown }).name as string | undefined)
          : undefined;
      items.push({
        entityType,
        entityId,
        name: name ?? (entityType === SYNC_ENTITY_SETTINGS ? 'App settings' : entityId),
      });
    }
  }
  return items;
}

/** Mirrors the account-ownership and workspace-opt-in checks used by binding. */
function adoptionScopeAllowsEntity(
  scope: SyncScope | null,
  entityType: string,
  entityId: string,
): boolean {
  const boundScopes = listSyncScopesForEntity(entityType, entityId);
  if (entityType === SYNC_ENTITY_WORKSPACE_DEFINITION) {
    return (
      !isWorkspaceSyncPaused(entityId) &&
      (scope === null
        ? boundScopes.length === 0
        : boundScopes.every((boundScope) => sameSyncScope(boundScope, scope)))
    );
  }
  return boundScopes.length === 0;
}

/**
 * Adopts local-only entities into the scope. An entity already bound in ANY
 * scope is skipped: at most one hosted association exists per entity in v1,
 * so data owned by another account/backend is never silently re-homed.
 * Cross-account copies need explicit export/adoption (a separate UX flow).
 */
export function bindLocalEntities(scope: SyncScope): number {
  const run = getDb().transaction(() => {
    let bound = 0;
    for (const entityType of SYNC_ENTITY_TYPES) {
      const entityIds = listLocalEntityIds(entityType);
      for (const entityId of entityIds) {
        if (entityType === SYNC_ENTITY_WORKSPACE_DEFINITION) {
          if (!adoptionScopeAllowsEntity(scope, entityType, entityId)) continue;
          if (bindWorkspaceDefinitionInScope(scope, entityId)) bound += 1;
          continue;
        }
        if (!adoptionScopeAllowsEntity(scope, entityType, entityId)) continue;
        const payload = buildEntityPayload(entityType, entityId);
        if (payload === null) continue;
        upsertBinding(scope, entityType, entityId);
        recordLocalChange(scope, {
          entityType,
          entityId,
          schemaVersion: SYNC_ENTITY_SCHEMA_VERSIONS[entityType],
          operation: 'create',
          payload,
        });
        bound += 1;
      }
    }
    return bound;
  });
  const bound = run();
  const enrollment = getActiveEnrollment(scope);
  if (enrollment !== null) applyPausedWorkspaceChanges(scope, enrollment.id);
  return bound;
}

function sameSyncScope(left: SyncScope, right: SyncScope): boolean {
  return (
    left.backendId === right.backendId &&
    left.accountId === right.accountId &&
    left.datasetEpoch === right.datasetEpoch
  );
}

function bindWorkspaceDefinitionInScope(scope: SyncScope, workspaceId: string): boolean {
  if (isWorkspaceSyncPaused(workspaceId)) return false;
  const otherScopes = listSyncScopesForEntity(SYNC_ENTITY_WORKSPACE_DEFINITION, workspaceId).filter(
    (boundScope) => !sameSyncScope(boundScope, scope),
  );
  if (otherScopes.length > 0) return false;
  materializeRepoDefinitions(workspaceId);

  const wasBound = getBinding(scope, SYNC_ENTITY_WORKSPACE_DEFINITION, workspaceId) !== null;
  if (!wasBound) upsertBinding(scope, SYNC_ENTITY_WORKSPACE_DEFINITION, workspaceId);
  const payload = buildEntityPayload(SYNC_ENTITY_WORKSPACE_DEFINITION, workspaceId);
  if (payload === null) return false;
  const binding = getBinding(scope, SYNC_ENTITY_WORKSPACE_DEFINITION, workspaceId);
  if (binding === null) return false;
  if (canonicalJson(payload) !== (binding.basePayloadJson ?? null)) {
    recordLocalChange(scope, {
      entityType: SYNC_ENTITY_WORKSPACE_DEFINITION,
      entityId: workspaceId,
      schemaVersion: SYNC_ENTITY_SCHEMA_VERSIONS[SYNC_ENTITY_WORKSPACE_DEFINITION],
      operation: 'update',
      payload,
    });
  }
  return !wasBound;
}

/** Apply an explicit Local → Sync choice immediately when account Sync is active. */
export function onWorkspaceSyncSelectionChanged(workspaceId: string, selected: boolean): void {
  if (!selected || !isSyncEnabled()) return;
  const scope = currentScope();
  if (scope === null) return;
  const enrollment = getActiveEnrollment(scope);
  if (enrollment === null) return;
  getDb().transaction(() => bindWorkspaceDefinitionInScope(scope, workspaceId))();
  applyPausedWorkspaceChanges(scope, enrollment.id);
  void requestSync().catch(() => undefined);
}

/** Dev/test fixture only — never reachable when `devSpikeEnabled` is false. */
export function spikeEnroll(input: SyncSpikeEnrollInput): SyncAuthPublicSnapshot {
  if (!devSpikeEnabled) {
    throw new Error('Spike enrollment is only available in development builds.');
  }
  const accountId = input.accountId.trim();
  if (accountId.length === 0 || accountId.includes(':')) {
    throw new Error('Account id must be a non-empty string without colons.');
  }
  const enrollmentId = (input.enrollmentId?.trim() || randomUUID()).replace(/:/g, '');
  if (enrollmentId.length === 0) {
    throw new Error('Enrollment id must be a non-empty string without colons.');
  }
  const backend = pinnedBackend();
  if (!backend) {
    throw new Error('Pin a backend before enrolling this device.');
  }
  if (backend.identityReviewRequired) {
    throw new Error('The pinned backend changed identity and must be re-reviewed first.');
  }
  advanceRuntimeGeneration();
  const session: DeviceSession = {
    accessToken: `spike:${accountId}:${enrollmentId}`,
    accessExpiresAt: new Date(Date.now() + SPIKE_ACCESS_TTL_MS).toISOString(),
    refreshToken: `spike-refresh:${enrollmentId}`,
    credentialGeneration: 1,
    enrollmentId,
    accountId,
    datasetEpoch: SPIKE_DATASET_EPOCH,
    displayName: hostname() || 'Mezair device',
  };
  const snapshot = requireAuth().installDeviceSession(session, backend.id);
  meshNetworkBlocked = false;
  setSessionExpired(false);
  return snapshot;
}

function requireReviewedBackend(): SyncBackendRecord {
  const backend = pinnedBackend();
  if (!backend) {
    throw new Error('Pin a backend before signing in.');
  }
  if (backend.identityReviewRequired) {
    throw new Error('The pinned backend changed identity and must be re-reviewed first.');
  }
  return backend;
}

function apiUrlFor(backend: SyncBackendRecord): string {
  const allowLoopbackHttp = shouldAllowLoopbackHttp(backend.baseUrl);
  return resolveBackendPaths(backend.baseUrl, backend.descriptor, { allowLoopbackHttp }).apiUrl;
}

/** Real enroll RPC against the pinned backend's contract auth route. */
function enrollAgainst(
  backend: SyncBackendRecord,
  displayName?: string,
): (params: EnrollParams, signal?: AbortSignal) => Promise<EnrollResult> {
  return (params, signal) =>
    postAuthRoute<EnrollResult>(
      { apiUrl: apiUrlFor(backend) },
      'enroll',
      displayName ? { ...params, displayName } : params,
      { fetchFn: fetchOverride, signal },
    );
}

function refreshAgainst(
  backend: SyncBackendRecord,
  fetchFn: typeof fetch | undefined = fetchOverride,
): (params: SessionRefreshParams) => Promise<SessionRefreshResult> {
  return (params) =>
    postAuthRoute<SessionRefreshResult>(
      { apiUrl: apiUrlFor(backend) },
      'session/refresh',
      params as unknown as Record<string, unknown>,
      { fetchFn },
    );
}

function revokeAgainst(
  backend: SyncBackendRecord,
): (params: SessionRevokeParams) => Promise<SessionRevokeResult> {
  return (params) =>
    postAuthRoute<SessionRevokeResult>(
      { apiUrl: apiUrlFor(backend) },
      'session/revoke',
      params as unknown as Record<string, unknown>,
      { accessToken: requireAuth().getAccessToken() ?? undefined, fetchFn: fetchOverride },
    );
}

/**
 * Browser sign-in against the reviewed backend. WorkOS device authorization
 * needs no loopback redirect. Other OIDC providers use authorization code + PKCE.
 * Secrets stay in the main process; only the public snapshot returns.
 */
export async function signInWithBrowser(displayName?: string): Promise<SyncAuthPublicSnapshot> {
  assertSecretStorageReady();
  if (activeBrowserSignInAttempt !== null) {
    throw new Error('A sign-in attempt is already in progress.');
  }
  const backend = requireReviewedBackend();
  const useWorkOSDevice =
    backend.descriptor.authModes.includes('workos-device') &&
    backend.descriptor.auth.issuer.replace(/\/+$/, '') === WORKOS_AUTHKIT_ISSUER;
  if (!useWorkOSDevice && !backend.descriptor.authModes.includes('oidc-pkce')) {
    throw new Error('This backend does not advertise supported browser sign-in.');
  }
  const service = requireAuth();
  const attempt: BrowserSignInAttempt = { controller: new AbortController(), committed: false };
  activeBrowserSignInAttempt = attempt;
  const assertAttemptActive = () => {
    if (attempt.controller.signal.aborted || activeBrowserSignInAttempt !== attempt) {
      throw new Error('Sign-in cancelled.');
    }
  };
  try {
    let snapshot: SyncAuthPublicSnapshot;
    if (useWorkOSDevice) {
      const generation = runtimeGeneration;
      const canCommit = () =>
        activeBrowserSignInAttempt === attempt &&
        runtimeGeneration === generation &&
        isCurrentWorkOSSignInTarget(backend);
      snapshot = await enrollWithWorkOSDeviceAgainst(
        backend,
        { signal: attempt.controller.signal, launchBrowser: true },
        canCommit,
        displayName,
      );
      if (!canCommit()) throw new Error('Sign-in cancelled.');
    } else {
      await service.createPkceLogin({
        issuer: backend.descriptor.auth.issuer,
        clientId: backend.descriptor.auth.publicClientId,
        scopes: backend.descriptor.auth.scopes,
        launchBrowser: true,
        signal: attempt.controller.signal,
      });
      assertAttemptActive();
      const callback = await service.waitForPkceCallback();
      assertAttemptActive();
      snapshot = await service.completePkceLogin(
        callback,
        enrollAgainst(backend, displayName),
        backend.id,
      );
    }
    assertAttemptActive();
    if (snapshot.state !== 'signed-in') throw new Error('Sign-in cancelled.');
    attempt.committed = true;
    advanceRuntimeGeneration();
    setSessionExpired(false);
    scheduleSessionRefresh();
    ensureCurrentEnrollment();
    pendingPairingRedemption = null;
    // Browser enrollment has no pairing channel; this device publishes its
    // identity and receives the ADK via a keyring wrap from a device that
    // already holds it (or provisions v1 itself on a fresh account).
    initializeSyncCrypto();
    await prepareDeviceKeyBeforeConnect();
    assertAttemptActive();
    // BILL-05: pull hosted access now so a restricted account never gets one
    // free mutating cycle before the first describe lands.
    void refreshHostedEntitlement().catch(() => undefined);
    resumeSyncAfterEnrollment();
    return snapshot;
  } catch (error) {
    const cancelled = attempt.controller.signal.aborted || activeBrowserSignInAttempt !== attempt;
    if (activeBrowserSignInAttempt === attempt) service.cancelPendingLogin();
    if (cancelled) throw new Error('Sign-in cancelled.');
    throw error;
  } finally {
    if (activeBrowserSignInAttempt === attempt) activeBrowserSignInAttempt = null;
  }
}

/** Cancel pending browser sign-in without signing out any saved session. */
export function cancelSyncSignIn(): void {
  const attempt = activeBrowserSignInAttempt;
  if (attempt === null || attempt.committed) return;
  activeBrowserSignInAttempt = null;
  attempt.controller.abort();
  auth?.cancelPendingLogin();
}

export interface SignInWithWorkOSDeviceOptions {
  /** Receives only the public code and safe verification URI. */
  onChallenge?: (challenge: WorkOSDeviceChallenge) => void | Promise<void>;
  /** Cancels the flow without ever writing a local session. */
  signal?: AbortSignal;
  /** Optional bounded override used by headless callers and tests. */
  timeoutMs?: number;
  /**
   * Daemon sign-in is a one-shot authentication command. When false, persist
   * the session but leave sync timers, sockets, and worker activity to `run`.
   */
  startRuntime?: boolean;
}

function isCurrentWorkOSSignInTarget(backend: SyncBackendRecord): boolean {
  const current = pinnedBackend();
  return (
    current?.id === backend.id &&
    !current.identityReviewRequired &&
    apiUrlFor(current) === apiUrlFor(backend) &&
    current.descriptor.auth.issuer === backend.descriptor.auth.issuer &&
    current.descriptor.auth.publicClientId === backend.descriptor.auth.publicClientId
  );
}

function enrollWithWorkOSDeviceAgainst(
  backend: SyncBackendRecord,
  options: Omit<SignInWithWorkOSDeviceOptions, 'startRuntime'> & { launchBrowser?: boolean },
  canCommit: () => boolean,
  displayName?: string,
): Promise<SyncAuthPublicSnapshot> {
  return requireAuth().enrollWithWorkOSDevice(
    { ...options, clientId: backend.descriptor.auth.publicClientId, fetchFn: fetchOverride },
    enrollAgainst(backend, displayName),
    backend.id,
    canCommit,
  );
}

/**
 * Headless production sign-in. WorkOS is contacted directly for its public
 * device authorization response; each poll submits the private code through
 * the reviewed backend's `/enroll` route, which returns only a Mezair session.
 */
export async function signInWithWorkOSDevice(
  options: SignInWithWorkOSDeviceOptions = {},
): Promise<SyncAuthPublicSnapshot> {
  const backend = requireReviewedBackend();
  if (!backend.descriptor.authModes.includes('workos-device')) {
    throw new Error('This backend does not advertise workos-device sign-in.');
  }
  const { startRuntime, ...deviceOptions } = options;
  const generation = runtimeGeneration;
  advanceRuntimeGeneration();
  const canCommit = () =>
    runtimeGeneration === generation + 1 && isCurrentWorkOSSignInTarget(backend);
  const snapshot = await enrollWithWorkOSDeviceAgainst(backend, deviceOptions, canCommit);
  if (!canCommit() || snapshot.state !== 'signed-in') {
    return snapshot;
  }
  setSessionExpired(false);
  pendingPairingRedemption = null;
  if (startRuntime !== false) {
    scheduleSessionRefresh();
    ensureCurrentEnrollment();
    initializeSyncCrypto();
    await prepareDeviceKeyBeforeConnect();
    void refreshHostedEntitlement().catch(() => undefined);
    resumeSyncAfterEnrollment();
  } else {
    // The daemon's one-shot sign-in binds and publishes this device identity,
    // then performs a read-only key-delivery pass. `run` owns Sync opt-in,
    // recurring timers, sockets, and worker leases.
    stopSyncRuntimeForOneShot();
    ensureCurrentEnrollment();
    initializeSyncCrypto();
    try {
      await runKeyringOnboardingCycle({ scheduleRetry: false });
    } catch (error) {
      // Enrollment is already committed at this point. Keep sign-in success
      // truthful and leave the retryable failure for the next `run`.
      lastError = error instanceof Error ? error.message : 'Initial sync failed.';
    }
  }
  return snapshot;
}

export interface DeviceAuthorizationSignInFlow {
  verificationUri: string;
  userCode: string;
  expiresIn: number;
  waitForCompletion: (signal: AbortSignal) => Promise<void>;
  cancel: () => void;
  dispose: () => void;
  /** Exposes commit state without exposing the session or provider tokens. */
  isSessionPersisted: () => boolean;
}

/**
 * Starts the headless flow and resolves as soon as the public challenge is
 * ready to display. The returned handle lets the daemon own SIGINT without
 * exposing the private device code or a WorkOS token.
 */
export async function beginDeviceAuthorizationSignIn(
  signal?: AbortSignal,
  options: { startRuntime?: boolean } = {},
): Promise<DeviceAuthorizationSignInFlow> {
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  if (signal?.aborted) controller.abort();

  let challenge: WorkOSDeviceChallenge | null = null;
  let resolveChallenge: ((value: WorkOSDeviceChallenge) => void) | null = null;
  let rejectChallenge: ((error: unknown) => void) | null = null;
  const challengeReady = new Promise<WorkOSDeviceChallenge>((resolve, reject) => {
    resolveChallenge = resolve;
    rejectChallenge = reject;
  });
  const completion = signInWithWorkOSDevice({
    signal: controller.signal,
    ...(options.startRuntime === undefined ? {} : { startRuntime: options.startRuntime }),
    onChallenge: (next) => {
      challenge = next;
      resolveChallenge?.(next);
    },
  });
  // If the provider/backend rejects before emitting a challenge, wake the
  // start caller and keep the completion promise available to waiters.
  void completion.catch((error: unknown) => {
    rejectChallenge?.(error);
  });
  try {
    await Promise.race([
      challengeReady,
      completion.then(() => {
        if (challenge === null) throw new Error('WorkOS did not return a device challenge.');
        return challenge;
      }),
    ]);
  } catch (error) {
    controller.abort();
    signal?.removeEventListener('abort', onCallerAbort);
    throw error;
  }
  if (challenge === null) {
    controller.abort();
    signal?.removeEventListener('abort', onCallerAbort);
    throw new Error('WorkOS did not return a device challenge.');
  }
  const publicChallenge: WorkOSDeviceChallenge = challenge;
  let disposed = false;
  const cancel = () => {
    controller.abort();
    auth?.cancelPendingLogin();
  };
  return {
    verificationUri: publicChallenge.verificationUri,
    userCode: publicChallenge.userCode,
    expiresIn: Math.max(0, (Date.parse(publicChallenge.expiresAt) - Date.now()) / 1000),
    waitForCompletion: async (waitSignal: AbortSignal): Promise<void> => {
      if (waitSignal.aborted) {
        cancel();
      } else {
        waitSignal.addEventListener('abort', cancel, { once: true });
      }
      try {
        await completion;
      } finally {
        waitSignal.removeEventListener('abort', cancel);
      }
    },
    cancel,
    isSessionPersisted: () => getRuntimeStatus().auth.state === 'signed-in',
    dispose: () => {
      if (disposed) return;
      disposed = true;
      signal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

/**
 * E2E bootstrap after any successful enrollment: publishes this device's
 * device identity and, when the enrollment carried a pairing payload,
 * registers the pairing secret so the issuer's keyring blob can be
 * unwrapped on the next pull. Best-effort — a failure here defers sealing
 * rather than breaking the session.
 */
function initializeSyncCrypto(pairing?: { pairingNonce: string; pairingSecret: string }): boolean {
  // Use the active scope during normal runtime. During enrollment the
  // reviewed backend is still paused, so derive the same authenticated scope
  // without changing backend state or enabling sync.
  const activeScope = currentScope();
  const scope = activeScope ?? reviewedSessionScope();
  const fields = requireAuth().getSessionScopeFields();
  if (scope === null || fields === null) return false;
  const pending = pendingPairingRedemption;
  const deferredPairing =
    pairing === undefined &&
    pending !== null &&
    pending.backendId === scope.backendId &&
    pending.accountId === scope.accountId
      ? pending.pairing
      : undefined;
  const pairingToRegister = pairing ?? deferredPairing;
  try {
    if (pairingToRegister !== undefined) {
      registerPairingRedemption(
        scope,
        pairingToRegister.pairingNonce,
        pairingToRegister.pairingSecret,
      );
    }
    ensureDeviceIdentity(scope, fields.enrollmentId);
    // Identity publication is a sync mutation and therefore waits for the
    // explicit Sync opt-in. Pairing redemption itself is safe to persist while
    // the reviewed backend remains paused because it never leaves this device.
    if (activeScope !== null) {
      publishDeviceIdentity(activeScope, fields.enrollmentId);
    }
    if (pairingToRegister !== undefined && pending !== null) {
      pendingPairingRedemption = null;
    }
    return true;
  } catch (error) {
    console.warn(
      `[sync] E2E crypto bootstrap failed; sealed pushes defer until keys arrive: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return false;
  }
}

/** Redeems a short-lived single-use enrollment code at the pinned backend. */
export async function enrollWithEnrollmentCode(
  code: string,
  displayName?: string,
): Promise<SyncAuthPublicSnapshot> {
  assertSecretStorageReady();
  const backend = requireReviewedBackend();
  if (requiresDeviceProviderSignIn({ ...getBackendStatus(), ...backend })) {
    throw new Error(
      'Sign in with WorkOS to connect this device. Enrollment codes are only for self-hosted services.',
    );
  }
  if (!backend.descriptor.authModes.includes('enrollment-code')) {
    throw new Error('This backend does not advertise enrollment-code sign-in.');
  }
  return redeemEnrollmentCode(backend, code, false, displayName);
}

/** Internal worker bootstrap; never exposed through the desktop IPC bridge. */
export async function enrollEphemeralEnvironment(code: string): Promise<SyncAuthPublicSnapshot> {
  const backend = requireReviewedBackend();
  if (isPairingPayloadString(code)) {
    throw new Error('Temporary environments require a plain, class-bound bootstrap code.');
  }
  return redeemEnrollmentCode(backend, code, true);
}

async function redeemEnrollmentCode(
  backend: SyncBackendRecord,
  code: string,
  ephemeral: boolean,
  displayName?: string,
): Promise<SyncAuthPublicSnapshot> {
  // A pairing payload carries the enrollment code plus the out-of-band
  // keyring secret; the server only ever sees the code portion.
  const pairing = isPairingPayloadString(code) ? decodePairingPayload(code) : null;
  const redeemCode = pairing === null ? code : pairing.enrollmentCode;
  pendingPairingRedemption = null;
  advanceRuntimeGeneration();
  const snapshot = await requireAuth().enrollWithCode(
    redeemCode,
    async (params) => {
      const result = await enrollAgainst(backend, displayName)(params);
      const expectedClass = ephemeral ? 'ephemeral' : 'device';
      if ((result.enrollmentClass ?? 'device') !== expectedClass) {
        throw new Error(
          ephemeral
            ? 'The bootstrap code did not enroll a temporary environment.'
            : 'Temporary environment codes cannot connect a user device.',
        );
      }
      return result;
    },
    backend.id,
  );
  setSessionExpired(false);
  scheduleSessionRefresh();
  ensureCurrentEnrollment();
  if (pairing !== null) {
    if (snapshot.accountId === null) {
      throw new Error('Enrollment succeeded without an account scope.');
    }
    pendingPairingRedemption = {
      backendId: backend.id,
      accountId: snapshot.accountId,
      pairing: { pairingNonce: pairing.pairingNonce, pairingSecret: pairing.pairingSecret },
    };
  }
  if (!ephemeral) {
    initializeSyncCrypto(
      pairing === null
        ? undefined
        : { pairingNonce: pairing.pairingNonce, pairingSecret: pairing.pairingSecret },
    );
    await prepareDeviceKeyBeforeConnect();
    if (!oneShot) {
      void refreshHostedEntitlement().catch(() => undefined);
      resumeSyncAfterEnrollment();
    }
  }
  return snapshot;
}

/**
 * Mints a pairing payload on the signed-in account for enrolling another
 * device. The returned `pairingPayload` is the `mezair-pair-…` string the
 * new device types or scans: it embeds the enrollment code plus the
 * out-of-band keyring secret and is shown once.
 */
export async function issueEnrollmentCode(options?: {
  /** ENV-01: 'ephemeral' mints a class-bound code for a cloud environment. */
  enrollmentClass?: 'device' | 'ephemeral';
  /** Provider id recorded on the enrollment (e.g. 'aws-lambda-microvm'). */
  provider?: string;
  /** Ephemeral session lifetime; the backend clamps to its bounds. */
  sessionTtlSeconds?: number;
  displayName?: string;
  /** ENV-01: environment record the redeemed enrollment is bound to. */
  environmentId?: string;
}): Promise<EnrollmentCodeIssueResult & { pairingPayload: string | null }> {
  const backend = getActiveBackend() ?? pinnedBackend();
  if (!backend) {
    throw new Error('Pin a backend first.');
  }
  if (options?.enrollmentClass !== 'ephemeral') {
    if (requiresDeviceProviderSignIn({ ...getBackendStatus(), ...backend })) {
      throw new Error(
        'Sign in with WorkOS on the other device. Mezair-hosted devices do not use pairing codes.',
      );
    }
    if (!backend.descriptor.authModes.includes('enrollment-code')) {
      throw new Error('This backend does not support device enrollment codes.');
    }
  }
  const fields = requireAuth().getSessionScopeFields();
  if (!sessionBoundToBackend(backend, fields)) {
    if (fields === null) throw new Error('Sign in before issuing a pairing code.');
    if (fields.backendId === null) {
      throw new Error('This saved device session is not bound to this backend. Sign in again.');
    }
    throw new Error('This device session belongs to a different backend. Sign out first.');
  }
  const token = runtimeAccessToken();
  if (token === null) throw new Error('Sign in before issuing a pairing code.');
  const result = await postAuthRoute<EnrollmentCodeIssueResult>(
    { apiUrl: apiUrlFor(backend) },
    'enrollment-codes',
    {
      displayName: (options?.displayName ?? hostname()) || 'Mezair device',
      ...(options?.enrollmentClass === undefined
        ? {}
        : { enrollmentClass: options.enrollmentClass }),
      ...(options?.provider === undefined ? {} : { provider: options.provider }),
      ...(options?.sessionTtlSeconds === undefined
        ? {}
        : { sessionTtlSeconds: options.sessionTtlSeconds }),
      ...(options?.environmentId === undefined ? {} : { environmentId: options.environmentId }),
    },
    { accessToken: token, fetchFn: fetchOverride },
  );
  // Seal the current ADK bundle under a fresh pairing secret and queue it
  // for the redeeming device. No key yet (fresh account, or this device is
  // itself awaiting a wrap) → the caller still gets a usable enrollment
  // code. Ephemeral-class codes never mint a pairing: environments get
  // task-scoped keys via wraps, never account key material.
  const scope = currentScope();
  let pairingPayload: string | null = null;
  if (scope !== null && fields !== null && options?.enrollmentClass !== 'ephemeral') {
    try {
      pairingPayload = mintPairingPayload(scope, fields.enrollmentId, result.code).pairingPayload;
    } catch {
      pairingPayload = null;
    }
  }
  return { ...result, pairingPayload };
}

/**
 * ENV-01/ENV-09: request a cloud environment on the signed-in account —
 * `provision-environment` job with `kind:'auto'` placement. For
 * `mezair-managed` the ephemeral pairing is minted here and staged via
 * `environment.bootstrap` so the backend's internal claimer can boot the
 * environment; BYO jobs wait for a provisioner-capable device to claim
 * them. Daemon `env` and future UI callers share this path.
 */
export async function requestCloudEnvironment(
  input: RequestEnvironmentInput,
  reviewedModel?: string,
): Promise<RequestEnvironmentResult> {
  const backend = getActiveBackend() ?? pinnedBackend();
  const token = runtimeAccessToken();
  const scope = currentScope();
  const fields = requireAuth().getSessionScopeFields();
  if (
    backend === null ||
    token === null ||
    scope === null ||
    fields === null ||
    !sessionBoundToBackend(backend, fields)
  ) {
    throw new Error('Sign in before requesting an environment.');
  }
  const fence = { scope, enrollmentId: fields.enrollmentId, generation: runtimeGeneration };
  const provisionerScope: ProvisionerScope = {
    backendId: scope.backendId,
    accountId: scope.accountId,
    enrollmentId: fields.enrollmentId,
    apiUrl: apiUrlFor(backend),
    backendUrl: backend.baseUrl,
    accessToken: token,
  };
  return requestEnvironment(provisionerScope, input, {
    mintEnvironmentCode: async (options) => {
      // Idempotent job recovery runs before this callback. Its own reservation
      // must never prevent reconnecting to a boot that already went through.
      const limits = await getManagedEnvironmentLimits();
      if (limits.maxTtlSeconds < options.ttlSeconds || limits.availableSlots === 0)
        throw new Error('Worker time changed. Review the available compute before starting again.');
      const route = input.cloudAgentRoute;
      if (!route || !limits.routes?.includes(route))
        throw new Error('This Cloud Agent route is unavailable. Check the worker and account.');
      if (
        route === 'mezair-included' &&
        (limits.allowance?.includedModel !== reviewedModel ||
          !limits.allowance?.includedRequestsRemaining)
      )
        throw new Error(
          'Included inference is unavailable for this model or the allowance has run out.',
        );
      assertSecurityScope(fence);
      const issued = await issueEnrollmentCode({
        enrollmentClass: 'ephemeral',
        provider: options.provider,
        sessionTtlSeconds: options.ttlSeconds,
        displayName: options.displayName,
        environmentId: options.environmentId,
      });
      assertSecurityScope(fence);
      // Ephemeral codes carry authentication only — never a pairing
      // payload: the coordinator must not hold equivalent account keying
      // material for a worker it merely coordinates.
      return issued.code;
    },
  });
}

function currentProvisionerScope(): ProvisionerScope {
  const backend = getActiveBackend() ?? pinnedBackend();
  const token = runtimeAccessToken();
  const scope = currentScope();
  const fields = requireAuth().getSessionScopeFields();
  if (
    backend === null ||
    token === null ||
    scope === null ||
    fields === null ||
    !sessionBoundToBackend(backend, fields)
  ) {
    throw new Error('Sign in before managing cloud environment connections.');
  }
  return {
    backendId: scope.backendId,
    accountId: scope.accountId,
    enrollmentId: fields.enrollmentId,
    apiUrl: apiUrlFor(backend),
    backendUrl: backend.baseUrl,
    accessToken: token,
  };
}

/** Secret-free provider connections stored on this provisioner device. */
export function listCloudProviderConnections(): ProviderConnectionSummary[] {
  return listProviderConnections(currentProvisionerScope());
}

/** Add a provider connection. Secrets are encrypted by the main process and never synced. */
export function addCloudProviderConnection(input: {
  provider: RequestEnvironmentInput['provider'];
  displayName?: string;
  config: Record<string, unknown>;
  secret?: string;
}): ProviderConnectionSummary {
  return addProviderConnection(currentProvisionerScope(), input);
}

export function removeCloudProviderConnection(connectionId: string): boolean {
  return removeProviderConnection(currentProvisionerScope(), connectionId);
}

export function listLocalCloudEnvironments() {
  return listLocalEnvironments(currentProvisionerScope());
}

/** Account-wide environment records (terminal rows only with includeTerminal). */
export async function listCloudEnvironments(
  includeTerminal = false,
): Promise<EnvironmentListResult> {
  return accountRpc<EnvironmentListResult>('environment.list', { includeTerminal });
}

/** Current server-authoritative hosted environment limits for this account. */
export async function getManagedEnvironmentLimits(): Promise<EnvironmentLimitsResult> {
  return accountRpc<EnvironmentLimitsResult>('environment.limits', {});
}

/**
 * Durable teardown intent for any environment on the account — managed
 * envs are deleted by the backend's provisioner, BYO envs by the claiming
 * device's reap sweep. Provider-neutral by design.
 */
export async function reapCloudEnvironment(environmentId: string): Promise<EnvironmentReapResult> {
  const fence = securityScope();
  const receipt = await accountRpc<EnvironmentReapResult>('environment.reap', { environmentId });
  if (
    receipt.environment.provider !== 'mezair-managed' &&
    receipt.environment.environmentId === environmentId
  ) {
    // The issuer may hold the only usable provider handle. Act immediately
    // after the backend records intent. Other devices rely on its heartbeat.
    assertSecurityScope(fence);
    const result = await terminateEnvironment(currentProvisionerScope(), environmentId);
    if (result === 'verified') {
      assertSecurityScope(fence);
      return accountRpc<EnvironmentReapResult>('environment.get', { environmentId });
    }
  }
  return receipt;
}

export async function suspendCloudEnvironment(environmentId: string): Promise<CloudEnvironment> {
  const result = await accountRpc<EnvironmentSuspendResult>('environment.suspend', {
    environmentId,
  });
  return result.environment;
}

/** Restart the same hosted environment from its private filesystem snapshot. */
export async function resumeCloudEnvironment(
  environmentId: string,
  reviewedTtlSeconds = 1800,
): Promise<CloudEnvironment> {
  assertMezairCloudAgentsEnabled();
  const fence = securityScope();
  const { maxTtlSeconds, availableSlots } = await getManagedEnvironmentLimits();
  assertSecurityScope(fence);
  const ttlSeconds = Math.min(maxTtlSeconds, reviewedTtlSeconds);
  if (ttlSeconds < 60 || availableSlots === 0)
    throw new Error('No Cloud Agent capacity is available.');
  const issued = await issueEnrollmentCode({
    enrollmentClass: 'ephemeral',
    provider: 'mezair-managed',
    sessionTtlSeconds: ttlSeconds,
    displayName: 'Mezair hosted chat',
    environmentId,
  });
  assertSecurityScope(fence);
  await accountRpc<{ ok: true }>('environment.bootstrap', {
    environmentId,
    payload: issued.code,
  });
  assertSecurityScope(fence);
  const result = await accountRpc<EnvironmentResumeResult>('environment.resume', {
    environmentId,
    ttlSeconds,
  });
  return result.environment;
}

/**
 * Envelope-RPC call against the pinned backend under the active device
 * session. Device management and data-portability operations ride this —
 * the launch UX surfaces them in the Sync & Mesh settings.
 */
async function accountRpc<R>(operation: string, params: unknown): Promise<R> {
  // A roster, key delivery or approval can span a rotation. Check each
  // outgoing call, including follow-ups after an earlier read completed.
  if (sessionRefreshInFlight?.generation === refreshGeneration) {
    const fence = securityScope();
    await sessionRefreshInFlight.promise;
    assertSessionFence(fence);
  }
  if (refreshRetryScheduled())
    throw new Error('Sync is reconnecting. Check Sync & Mesh and try again.');
  const backend = getActiveBackend() ?? pinnedBackend();
  if (!backend) {
    throw new Error('Pin a backend first.');
  }
  const service = requireAuth();
  const fields = service.getSessionScopeFields();
  if (!sessionBoundToBackend(backend, fields)) {
    if (fields === null) throw new Error('Sign in first.');
    if (fields.backendId === null) {
      throw new Error('This saved device session is not bound to this backend. Sign in again.');
    }
    throw new Error('This device session belongs to a different backend. Sign out first.');
  }
  const token = runtimeAccessToken();
  if (token === null) {
    if (sessionExpired) throw new Error('Sync session expired. Sign in again in Sync & Mesh.');
    if (service.credentialIssue() === 'locked')
      throw new Error('Unlock the device vault in Sync & Mesh to continue.');
    throw new Error('Sync is reconnecting. Check Sync & Mesh and try again.');
  }
  const { result } = await backendRpc<R>({ apiUrl: apiUrlFor(backend) }, operation, params, token, {
    fetchFn: fetchOverride,
  });
  return result;
}

/** Refresh before the first request after sleep. Never retry a submitted write. */
export async function prepareMeshRequest(): Promise<void> {
  const service = requireAuth();
  const fence = securityScope();
  if (sessionExpired) throw new Error('Sync session expired. Sign in again in Sync & Mesh.');
  const issue = syncCredentialIssue();
  if (issue === 'locked') throw new Error('Unlock the device vault in Sync & Mesh to continue.');
  if (issue) throw new Error('Check credential storage in Settings to reconnect Sync.');
  const expiry = Date.parse(service.getPublicSnapshot().expiresAt ?? '');
  if (
    sessionRefreshInFlight?.generation === refreshGeneration ||
    expiry - Date.now() <= REFRESH_AHEAD_MS
  )
    await runSessionRefresh();
  if (sessionExpired) throw new Error('Sync session expired. Sign in again in Sync & Mesh.');
  assertSessionFence(fence);
  if (refreshRetryScheduled() || syncCredentialIssue() || !runtimeAccessToken())
    throw new Error('Sync is reconnecting. Check Sync & Mesh and try again.');
}

/** Factory access operations use the same authenticated device session as Sync. */
export function factoryAccountRpc<R = unknown>(operation: string, params: unknown): Promise<R> {
  return accountRpc<R>(operation, params);
}

interface SecurityView {
  accountId?: unknown;
  policy?: unknown;
  newDeviceTrustPolicy?: unknown;
  canConfigure?: unknown;
  bootstrapEnrollmentId?: unknown;
  enrollments?: unknown;
}

interface SecurityEnrollmentView {
  enrollmentId?: unknown;
  trustState?: unknown;
  trustSource?: unknown;
  trustedAt?: unknown;
  identityPub?: unknown;
  identityBoundAt?: unknown;
  proofMethod?: unknown;
  enrollmentClass?: unknown;
  provider?: unknown;
  expiresAt?: unknown;
  sessionExpiresAt?: unknown;
  enrollmentExpiresAt?: unknown;
}

function securityEnrollment(
  view: SecurityView,
  enrollmentId: string,
): SecurityEnrollmentView | null {
  if (!Array.isArray(view.enrollments)) return null;
  const entry = view.enrollments.find(
    (candidate) =>
      typeof candidate === 'object' &&
      candidate !== null &&
      (candidate as SecurityEnrollmentView).enrollmentId === enrollmentId,
  );
  return entry === undefined ? null : (entry as SecurityEnrollmentView);
}

function securityContext(fence: {
  scope: SyncScope;
  enrollmentId: string;
  generation: number;
}): SyncDeviceSecurityContext {
  const storageGeneration = credentialStorageGeneration;
  return {
    scope: fence.scope,
    enrollmentId: fence.enrollmentId,
    rpc: (operation, params) => accountRpc(operation, params),
    assertCurrent: (completion) => {
      // No further RPC is permitted by this exception. The server has already
      // committed this exact envelope, so finish local custody and delivery
      // only if expiry was the sole change to the issuing session.
      if (storageGeneration !== credentialStorageGeneration || syncCredentialIssue())
        throw new Error('Credential storage changed while device security was updating.');
      const sameExpiredSession =
        completion === 'accepted-recovery' &&
        sessionExpired &&
        expiredSessionGeneration === fence.generation;
      assertSecurityScope(sameExpiredSession ? { ...fence, generation: runtimeGeneration } : fence);
    },
  };
}

async function recordBootstrapEligibility(fence: {
  scope: SyncScope;
  enrollmentId: string;
  generation: number;
}): Promise<SecurityView> {
  assertSecurityScope(fence);
  const view = await accountRpc<SecurityView>('security.get', {});
  assertSecurityScope(fence);
  if (view.accountId !== fence.scope.accountId) throw new Error('Mismatched security account.');
  // `canConfigure` is intentionally broader than first-key minting: an
  // already keyed trusted device may configure/replace recovery. Only the
  // server-selected bootstrap enrollment may create the account's first ADK.
  const eligible = view.canConfigure === true && view.bootstrapEnrollmentId === fence.enrollmentId;
  setAccountKeyBootstrapEligibility(fence.scope, fence.enrollmentId, eligible);
  return view;
}

function emptyDeviceSecurityStatus(): SyncDeviceSecurityStatus {
  return {
    accountId: null,
    configured: false,
    policy: 'require-approval',
    revision: 1,
    trustState: 'unknown',
    trustSource: 'unknown',
    hasAccountKey: false,
    hasRecoverySecret: false,
    canConfigure: false,
    requiresRecovery: false,
    recentEvents: [],
  };
}

/**
 * Before first-device provisioning, pull with all writes disabled so an
 * enrollment cannot mint a divergent key for a populated account. Paused
 * onboarding may opt into publishing its identity and scanning for keys.
 */
/** A pull can page across a rotation. Only a still-current cycle may send
 * another request. Already submitted operations are never replayed here. */
function syncCycleTransport(current: () => boolean): SyncEngineRpc {
  const fetchFn = fetchOverride;
  const send: SyncEngineRpc =
    rpcOverride ??
    ((connection, operation, params, token) =>
      backendRpc(connection, operation, params, token, { fetchFn }));
  return async (connection, operation, params, original) => {
    const pending = sessionRefreshInFlight;
    if (pending?.generation === refreshGeneration) await pending.promise;
    const token = runtimeAccessToken();
    if ((pending || token !== original) && !current())
      throw new SyncEngineError('Sync session changed before sending', {
        retryable: false,
        code: 'superseded',
      });
    if (refreshRetryScheduled() || token === null)
      throw new SyncEngineError('Sync is reconnecting.', { retryable: true, code: 'unavailable' });
    return send(connection, operation, params, token);
  };
}

async function readOnlySyncPull(
  fence: {
    scope: SyncScope;
    enrollmentId: string;
    generation: number;
  },
  options: { identityOnlyWrite?: boolean } = {},
): Promise<void> {
  const backend = getActiveBackend() ?? pinnedBackend();
  const service = requireAuth();
  const fields = service.getSessionScopeFields();
  const token = runtimeAccessToken();
  if (
    backend === null ||
    token === null ||
    fields === null ||
    !sessionBoundToBackend(backend, fields)
  ) {
    throw new Error('Sign in before reading account state on this backend.');
  }
  const paths = resolveBackendPaths(backend.baseUrl, backend.descriptor, {
    allowLoopbackHttp: shouldAllowLoopbackHttp(backend.baseUrl),
  });
  await runSyncCycle({
    scope: fence.scope,
    enrollmentId: fence.enrollmentId,
    connection: { apiUrl: paths.apiUrl, limits: backend.descriptor.limits },
    accessToken: token,
    // Only device onboarding may request a recovery scan after compaction.
    writeGate: () => ({
      allowed:
        options.identityOnlyWrite === true &&
        !isHostedWritePaused(getSyncEntitlement(fence.scope.backendId, fence.scope.accountId)),
    }),
    ...(options.identityOnlyWrite === true ? { writeMode: 'device-identity-only' as const } : {}),
    rpc: syncCycleTransport(() => sessionFenceIsCurrent(fence)),
    guard: () => sessionFenceIsCurrent(fence),
  });
  assertSessionFence(fence);
}

/** Queue only this enrollment's public identity before a paused-account pull. */
function queueOwnDeviceIdentityForOnboarding(fence: {
  scope: SyncScope;
  enrollmentId: string;
  generation: number;
}): void {
  assertSessionFence(fence);
  ensureDeviceIdentity(fence.scope, fence.enrollmentId);
  const binding = getBinding(fence.scope, CRYPTO_ENTITY_DEVICE_IDENTITY, fence.enrollmentId);
  const hasOutstandingIdentity = listOutboxRows(fence.scope).some(
    (row) =>
      row.entityType === CRYPTO_ENTITY_DEVICE_IDENTITY &&
      row.entityId === fence.enrollmentId &&
      (row.state === 'pending' || row.state === 'dispatched'),
  );
  if (binding !== null && binding.baseRevision !== null) return;
  if (!hasOutstandingIdentity) publishDeviceIdentity(fence.scope, fence.enrollmentId);
}

/** Returns security metadata only; recovery envelopes remain in the main process. */
export async function getDeviceSecurityStatus(): Promise<SyncDeviceSecurityStatus> {
  const scope = reviewedSessionScope();
  const fields = auth?.getSessionScopeFields() ?? null;
  if (scope === null || fields === null) return emptyDeviceSecurityStatus();
  const fence = {
    scope,
    enrollmentId: fields.enrollmentId,
    generation: runtimeGeneration,
  };
  await prepareMeshRequest();
  assertSessionFence(fence);
  const view = hasAccountKey(scope)
    ? await displaySecurityView()
    : await recordBootstrapEligibility(fence);
  return orchestrateDeviceSecurityStatus(securityContext(fence), view);
}

/**
 * First-device setup. The server authorizes the bootstrap enrollment and the
 * pull-only pass establishes enough local state to safely mint the first ADK.
 */
export async function setupDeviceRecovery(
  policy: SyncDeviceTrustPolicy,
): Promise<SyncDeviceRecoveryResult> {
  const fence = securityScope();
  const view = await recordBootstrapEligibility(fence);
  if (view.canConfigure !== true) {
    throw new Error('This account is not eligible for initial recovery setup.');
  }
  if (!hasAccountKey(fence.scope)) {
    await readOnlySyncPull(fence);
    if (!canProvisionAccountKey(fence.scope, fence.enrollmentId)) {
      throw new Error('This enrollment is not authorized to create the first account key.');
    }
    provisionAccountKey(fence.scope);
  }
  return orchestrateSetupDeviceRecovery(securityContext(fence), policy);
}

function securityScope(): {
  scope: SyncScope;
  enrollmentId: string;
  generation: number;
} {
  const scope = reviewedSessionScope();
  const fields = requireAuth().getSessionScopeFields();
  if (scope === null || fields === null) {
    throw new Error('Sign in before changing device security.');
  }
  return { scope, enrollmentId: fields.enrollmentId, generation: runtimeGeneration };
}

function assertSecurityScope(fence: {
  scope: SyncScope;
  enrollmentId: string;
  generation: number;
}): void {
  if (!sessionFenceIsCurrent(fence)) {
    throw new Error('The sign-in session changed while device security was updating.');
  }
}

function sessionFenceIsCurrent(fence: {
  scope: SyncScope;
  enrollmentId: string;
  generation: number;
}): boolean {
  if (fence.generation !== runtimeGeneration) return false;
  const backend = getActiveBackend() ?? pinnedBackend();
  const fields = auth?.getSessionScopeFields() ?? null;
  return (
    backend !== null &&
    !backend.identityReviewRequired &&
    fields !== null &&
    sessionBoundToBackend(backend, fields) &&
    backend.id === fence.scope.backendId &&
    fields.accountId === fence.scope.accountId &&
    fields.datasetEpoch === fence.scope.datasetEpoch &&
    fields.enrollmentId === fence.enrollmentId
  );
}

function assertSessionFence(fence: {
  scope: SyncScope;
  enrollmentId: string;
  generation: number;
}): void {
  if (!sessionFenceIsCurrent(fence)) {
    throw new Error('The sign-in session changed while device key delivery was updating.');
  }
}

function deviceIdentityBindingCacheKey(
  scope: SyncScope,
  enrollmentId: string,
  identityPub: string,
): string {
  return `${runtimeScopeKey(scope)}\u0000${enrollmentId}\u0000${identityPub}`;
}

type DeviceIdentityCheck =
  { bound: true; unboundRoster?: never } | { bound: false; unboundRoster: DeviceListResult };

/** Binds the current session to its own stored device identity, never caller data. */
async function bindCurrentDeviceIdentity(fence: {
  scope: SyncScope;
  enrollmentId: string;
  generation: number;
}): Promise<DeviceIdentityCheck> {
  const identityPub = ensureDeviceIdentity(fence.scope, fence.enrollmentId).pub;
  const cacheKey = deviceIdentityBindingCacheKey(fence.scope, fence.enrollmentId, identityPub);
  if (deviceIdentityBindings.has(cacheKey)) return { bound: true };

  assertSessionFence(fence);
  const existingRoster = await accountRpc<DeviceListResult>('device.list', {});
  assertSessionFence(fence);
  const existingOwn = existingRoster.devices.find(
    (device) => device.enrollmentId === fence.enrollmentId,
  );
  if (existingOwn === undefined || existingOwn.revoked) {
    throw new Error('The authenticated enrollment is missing or revoked in the device roster.');
  }
  // Only a trusted, durable provider sign-in can answer this challenge.
  // No write took place, so this same live roster can check revocations.
  // Never cache a denial. A pending device can be approved between cycles.
  if (
    existingOwn.proofMethod === 'enrollment-code' ||
    existingOwn.trustState === 'pending' ||
    existingOwn.trustState === 'revoked' ||
    existingOwn.enrollmentClass === 'ephemeral' ||
    existingOwn.enrollmentExpiresAt != null
  ) {
    return { bound: false, unboundRoster: existingRoster };
  }
  if (existingOwn.identityPub !== undefined && existingOwn.identityPub !== null) {
    if (existingOwn.identityPub !== identityPub) {
      throw new Error('The backend identity binding does not match this local device key.');
    }
    if (
      existingOwn.identityBoundAt === undefined ||
      existingOwn.identityBoundAt === null ||
      !Number.isFinite(Date.parse(existingOwn.identityBoundAt))
    ) {
      throw new Error('The backend returned an incomplete device identity binding.');
    }
    deviceIdentityBindings.add(cacheKey);
    return { bound: true };
  }

  const challenge = await accountRpc<unknown>('security.identityChallenge', { identityPub });
  assertSessionFence(fence);
  if (
    !isRecord(challenge) ||
    typeof challenge['challengeId'] !== 'string' ||
    typeof challenge['challenge'] !== 'string' ||
    challenge['accountId'] !== fence.scope.accountId ||
    challenge['enrollmentId'] !== fence.enrollmentId ||
    challenge['identityPub'] !== identityPub ||
    typeof challenge['serverPublicKey'] !== 'string' ||
    typeof challenge['expiresAt'] !== 'string' ||
    !Number.isFinite(Date.parse(challenge['expiresAt'])) ||
    Date.parse(challenge['expiresAt']) <= Date.now()
  ) {
    throw new Error('Backend returned an invalid device identity challenge.');
  }
  const proof = createDeviceIdentityBindingProof(fence.scope, fence.enrollmentId, {
    challengeId: challenge['challengeId'],
    challenge: challenge['challenge'],
    accountId: challenge['accountId'],
    enrollmentId: challenge['enrollmentId'],
    identityPub: challenge['identityPub'],
    serverPublicKey: challenge['serverPublicKey'],
  });
  assertSessionFence(fence);
  const bound = await accountRpc<unknown>('security.bindIdentity', {
    challengeId: challenge['challengeId'],
    identityPub,
    proof,
  });
  assertSessionFence(fence);
  if (
    !isRecord(bound) ||
    bound['accountId'] !== fence.scope.accountId ||
    bound['enrollmentId'] !== fence.enrollmentId ||
    bound['identityPub'] !== identityPub ||
    typeof bound['identityBoundAt'] !== 'string' ||
    !Number.isFinite(Date.parse(bound['identityBoundAt']))
  ) {
    throw new Error('Backend did not confirm this device identity binding.');
  }
  deviceIdentityBindings.add(cacheKey);
  return { bound: true };
}

export async function unlockDeviceRecovery(code: string): Promise<SyncDeviceSecurityStatus> {
  const fence = securityScope();
  return orchestrateUnlockDeviceRecovery(securityContext(fence), code);
}

export async function setNewDeviceTrustPolicy(
  policy: SyncDeviceTrustPolicy,
): Promise<SyncDeviceSecurityStatus> {
  const fence = securityScope();
  return orchestrateSetNewDeviceTrustPolicy(securityContext(fence), policy);
}

export async function replaceDeviceRecovery(): Promise<SyncDeviceRecoveryResult> {
  const fence = securityScope();
  return orchestrateReplaceDeviceRecovery(securityContext(fence));
}

export async function refreshDeviceRecovery(): Promise<SyncDeviceSecurityStatus> {
  const fence = securityScope();
  return orchestrateRefreshDeviceRecovery(securityContext(fence));
}

export async function resetEncryptedSyncAccount(
  confirmation: SyncEncryptedSyncAccountResetConfirmation,
): Promise<void> {
  if (confirmation !== 'RESET ENCRYPTED DATA') {
    throw new Error('Explicit reset confirmation required.');
  }
  const fence = securityScope();
  const resumeSyncAfterRejectedReset = isSyncEnabled();
  advanceRuntimeGeneration();
  stopPolling();
  clearSessionRefresh();
  teardownLiveChannel();
  meshWorkerOnSyncGone();
  remoteChatOnGone();
  stopHandoffRecovery();
  meshObserverOnGone();
  try {
    await accountRpc('security.reset', { confirmation });
  } catch (error) {
    // A non-retryable RPC response is a definitive rejection. Restore the
    // prior runtime only while the captured sign-in is still current. Network
    // and retryable failures remain fenced because the server may have
    // accepted the reset before the response was lost.
    const active = currentScope();
    const fields = requireAuth().getSessionScopeFields();
    const sameSession =
      active !== null &&
      fields !== null &&
      active.backendId === fence.scope.backendId &&
      active.accountId === fence.scope.accountId &&
      active.datasetEpoch === fence.scope.datasetEpoch &&
      fields.enrollmentId === fence.enrollmentId;
    if (
      sameSession &&
      resumeSyncAfterRejectedReset &&
      error instanceof BackendRpcError &&
      !error.retryable &&
      error.code !== 'unauthenticated'
    ) {
      resumeSyncAfterEnrollment();
    }
    if (sameSession && error instanceof BackendRpcError && error.code === 'unauthenticated') {
      await runSessionRefresh(true);
    } else {
      scheduleSessionRefresh();
    }
    throw error;
  }
  const active = currentScope();
  const fields = requireAuth().getSessionScopeFields();
  if (
    active === null ||
    fields === null ||
    active.backendId !== fence.scope.backendId ||
    active.accountId !== fence.scope.accountId ||
    active.datasetEpoch !== fence.scope.datasetEpoch ||
    fields.enrollmentId !== fence.enrollmentId
  ) {
    scheduleSessionRefresh();
    throw new Error('The sign-in session changed before encrypted data reset completed.');
  }
  clearAccountCrypto(fence.scope);
  keyRotationBlockedScopeKey = null;
  clearCompanionAuthCaches();
  requireAuth().signOutLocal();
  disconnectBackend();
  syncLocalMeshHostListener();
  setSessionExpired(false);
  lastError = null;
}

/** Presentation reads share work across windows, fenced before and after every await. */
async function readMeshView<T>(
  area: MeshViewArea,
  name: string,
  load: (fence: ReturnType<typeof securityScope>) => Promise<T>,
  maxAgeMs = 0,
  retain?: (value: T) => boolean,
  fresh = false,
): Promise<T> {
  const fence = securityScope();
  await prepareMeshRequest();
  const check = () => {
    assertSecurityScope(fence);
    if (sessionExpired || syncCredentialIssue() || !runtimeAccessToken())
      throw new Error('The Mesh session is no longer available.');
  };
  check();
  const key = JSON.stringify([
    runtimeScopeKey(fence.scope),
    fence.enrollmentId,
    fence.generation,
    area,
    name,
  ]);
  const value = await meshViews.read(
    area,
    key,
    async () => {
      check();
      const result = await load(fence);
      check();
      return result;
    },
    maxAgeMs,
    retain,
    fresh,
  );
  check();
  return value;
}

// Share an outstanding display read only. Never reuse this view for trust decisions.
function displaySecurityView(): Promise<SecurityView> {
  return readMeshView('devices', 'security', () => accountRpc<SecurityView>('security.get', {}));
}

export async function meshDeviceRoster(fresh = false): Promise<SyncDevice[]> {
  return readMeshView(
    'devices',
    'roster',
    async (fence) => {
      const [result, security] = await Promise.all([
        accountRpc<DeviceListResult>('device.list', {}),
        currentScope() ? displaySecurityView() : null,
      ]);
      assertSecurityScope(fence);
      return (await joinDeviceRoster(fence, result, true, security)).devices;
    },
    15_000,
    undefined,
    fresh,
  );
}

/** All device enrollments on the account, including revoked rows and self. */
export async function listDevices(
  includeWorkers = false,
): Promise<{ devices: (DeviceSummary & SyncDevice)[] }> {
  const fence = securityScope();
  await prepareMeshRequest();
  assertSecurityScope(fence);
  const result = await accountRpc<DeviceListResult>('device.list', {});
  assertSecurityScope(fence);
  return joinDeviceRoster(fence, result, includeWorkers);
}

async function joinDeviceRoster(
  fence: ReturnType<typeof securityScope>,
  result: DeviceListResult,
  includeWorkers: boolean,
  displaySecurity?: SecurityView | null,
): Promise<{ devices: (DeviceSummary & SyncDevice)[] }> {
  const scope = currentScope();
  const [security, presence] = await Promise.all([
    scope === null ? null : (displaySecurity ?? accountRpc<SecurityView>('security.get', {})),
    scope &&
    includeWorkers &&
    result.devices.some(
      (device) => !device.self && !device.revoked && device.enrollmentClass !== 'ephemeral',
    )
      ? accountRpc<MeshWorkerPresenceResult>('device.presence', { workersOnly: true }).catch(
          () => null,
        )
      : null,
  ]);
  assertSecurityScope(fence);
  if (security && security.accountId !== fence.scope.accountId)
    throw new Error('Mismatched security account.');
  const workers = Array.isArray(presence?.workers)
    ? new Map(presence.workers.map(({ enrollmentId, ...worker }) => [enrollmentId, worker]))
    : null;
  // Key verification can precede Sync activation. Only an active host reports access.
  const local = new Map(
    listDeviceTrust(fence.scope).map((entry) => [entry.enrollmentId, entry.state]),
  );
  const identities = new Set(listDeviceIdentities(fence.scope).map((entry) => entry.enrollmentId));
  // Read only existing requests. Listing an enrollment must never request or grant access.
  const policies = scope
    ? (getDb()
        .prepare(
          'SELECT enrollment_id, tier FROM companion_enrollment_policies WHERE account_id = ?',
        )
        .all(scope.accountId) as { enrollment_id: string; tier: SyncDevice['hostAccess'] }[])
    : [];
  const access = new Map(policies.map((row) => [row.enrollment_id, row.tier]));
  const trustSources = new Set<SyncDeviceTrustSource>([
    'first-device',
    'manual-approval',
    'pairing',
    'recovery',
    'automatic-auth',
    'recovery-code',
    'local-device',
  ]);
  const asSource = (value: unknown): SyncDeviceTrustSource | undefined =>
    typeof value === 'string' && trustSources.has(value as SyncDeviceTrustSource)
      ? (value as SyncDeviceTrustSource)
      : undefined;
  return {
    ...result,
    devices: result.devices.map((device) => {
      const remote = security && securityEnrollment(security, device.enrollmentId);
      const revoked =
        device.revoked || remote?.trustState === 'revoked' || device.trustState === 'revoked';
      const accountTrustState = revoked
        ? 'revoked'
        : remote?.trustState === 'trusted' || remote?.trustState === 'pending'
          ? remote.trustState
          : device.trustState;
      return {
        ...device,
        revoked,
        worker:
          workers && !revoked && device.enrollmentClass !== 'ephemeral'
            ? (workers.get(device.enrollmentId) ?? { state: 'disabled' as const })
            : undefined,
        // The daemon and target pickers read trustState as local keyring trust.
        // Do not copy the account's approval source onto an unverified identity.
        trustState: revoked ? 'revoked' : local.get(device.enrollmentId),
        trustSource: undefined,
        trustedAt: undefined,
        hasSyncIdentity: identities.has(device.enrollmentId),
        ...(scope &&
        !revoked &&
        local.get(device.enrollmentId) !== 'revoked' &&
        identities.has(device.enrollmentId) &&
        customerWorkerReceipt(scope, device)
          ? { customerWorker: true }
          : {}),
        accountTrustState,
        accountTrustSource:
          accountTrustState === 'trusted'
            ? asSource(remote?.trustSource ?? device.trustSource)
            : undefined,
        hostAccess:
          device.self || revoked || !scope ? undefined : (access.get(device.enrollmentId) ?? null),
      };
    }),
  };
}

/** Rename another enrollment on the same account; empty string clears. */
export async function renameDevice(
  enrollmentId: string,
  displayName: string,
): Promise<DeviceRenameResult> {
  const result = await accountRpc<DeviceRenameResult>('device.rename', {
    enrollmentId,
    displayName,
  });
  meshViews.invalidate(['devices']);
  return result;
}

/**
 * Revoke a sibling enrollment; idempotent and severs its live sessions.
 * On success the ADK rotates: every surviving known device gets a
 * keyring-wrap of v(N+1) and new writes seal under it, so the revoked
 * device cannot decrypt anything written after this point. It retains
 * what it already decrypted — that bound is inherent.
 */
export async function revokeDevice(enrollmentId: string): Promise<DeviceRevokeResult> {
  const scope = currentScope();
  const generation = runtimeGeneration;
  const result = await accountRpc<DeviceRevokeResult>('device.revoke', { enrollmentId });
  meshViews.invalidate(['devices']);
  clearCompanionAuthCaches();
  if (
    scope !== null &&
    generation === runtimeGeneration &&
    currentScope()?.accountId === scope.accountId
  ) {
    try {
      rotateAccountKey(scope, [enrollmentId]);
    } catch (error) {
      // A revoked device must not remain able to decrypt new writes. Pause
      // this runtime until key rotation succeeds on the next explicit cycle.
      keyRotationBlockedScopeKey = runtimeScopeKey(scope);
      stopPolling();
      teardownLiveChannel();
      throw new Error(
        `Device revoked, but account-key rotation failed; Sync is paused: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    keyRotationBlockedScopeKey = null;
    // The previous recovery root is deliberately invalidated by revocation;
    // require an explicit replacement before refreshing future key versions.
    invalidateRecoverySecret(scope);
  }
  return result;
}

/**
 * Trust states for every enrollment known to this device — joined with
 * the account roster by the caller when it wants display names.
 */
export function deviceTrustStates(): Array<{
  enrollmentId: string;
  state: DeviceTrustState;
  decidedAt: string | null;
}> {
  const scope = currentScope();
  if (scope === null) return [];
  return listDeviceTrust(scope);
}

/**
 * Promotes a pending enrollment after the user has compared the SAS. This is
 * intentionally local: the server's authenticated roster is not a crypto
 * approval. A revoked enrollment can never be reopened by this path.
 */
export async function approveDeviceTrust(
  enrollmentId: string,
  verificationCode: string,
): Promise<void> {
  const fence = securityScope();
  const localTrust = deviceTrustState(fence.scope, enrollmentId);
  if (localTrust === 'revoked') {
    throw new Error('A revoked device requires a fresh enrollment before it can be trusted.');
  }
  const holdsAccountKey = hasAccountKey(fence.scope);
  if (localTrust !== 'pending' && (holdsAccountKey || localTrust !== 'trusted')) {
    throw new Error('Only a device waiting for approval can be approved.');
  }
  const ownPub = ensureDeviceIdentity(fence.scope, fence.enrollmentId).pub;
  const peer = listDeviceIdentities(fence.scope).find(
    (device) => device.enrollmentId === enrollmentId,
  );
  if (peer === undefined) throw new Error('Device identity not seen yet — sync, then try again.');
  const peerPub = peer.pub;
  const expected = deriveSas(fence.scope.accountId, ownPub, peerPub);
  if (verificationCode !== expected)
    throw new Error('The device verification code does not match.');
  const roster = await accountRpc<DeviceListResult>('device.list', {});
  assertSecurityScope(fence);
  if (
    ensureDeviceIdentity(fence.scope, fence.enrollmentId).pub !== ownPub ||
    listDeviceIdentities(fence.scope).find((device) => device.enrollmentId === enrollmentId)
      ?.pub !== peerPub
  ) {
    throw new Error('The device identity changed while approval was in progress.');
  }
  const remote = roster.devices.find((device) => device.enrollmentId === enrollmentId);
  if (remote === undefined || remote.revoked)
    throw new Error('That device is revoked or no longer enrolled.');

  if (!holdsAccountKey) {
    // A newly enrolled/keyless device can verify the identity of an already
    // trusted source. This changes only the local membership used to accept
    // that source's authenticated wrap; it never creates or grants an ADK.
    const security = await accountRpc<SecurityView>('security.get', {});
    assertSecurityScope(fence);
    const source = securityEnrollment(security, enrollmentId);
    if (source?.trustState !== 'trusted') {
      throw new Error('That device is not trusted by the account yet.');
    }
    setDeviceTrust(fence.scope, enrollmentId, 'trusted');
    meshViews.invalidate(['devices']);
    retryPendingKeyringWraps(fence.scope);
    await requestSync();
    return;
  }

  // This is an audit/roster acknowledgement only. The server response never
  // authorizes key delivery; local SAS verification above remains the crypto
  // gate. Read the authoritative security row after the fresh roster check:
  // another already-trusted device may have completed approval concurrently,
  // in which case repeating security.approve is a conflict. A server roster
  // row alone is deliberately insufficient for this decision.
  const security = await accountRpc<SecurityView>('security.get', {});
  assertSecurityScope(fence);
  if (securityEnrollment(security, enrollmentId)?.trustState !== 'trusted') {
    await accountRpc('security.approve', {
      enrollmentId,
      source: 'manual-approval',
    });
    assertSecurityScope(fence);
  }
  setDeviceTrust(fence.scope, enrollmentId, 'trusted');
  meshViews.invalidate(['devices']);
  wrapAccountKeyFor(fence.scope, enrollmentId, peer.pub);
  await requestSync();
}

/**
 * Reconciles local trust with the authoritative roster after
 * `device.list`: remote revocations become sticky local 'revoked' rows,
 * unseen enrollments arrive 'pending', and a newly-revoked set triggers
 * exactly one rotation. Called from the sync loop — a device that was
 * offline when the web revoked a sibling learns it here and rotates so
 * post-revocation writes are unreadable to the revoked device.
 */
interface DeviceTrustReconciliationSnapshot {
  roster: DeviceListResult;
  security: SecurityView | null;
}

async function reconcileDeviceTrust(
  scope: SyncScope,
  guard: () => boolean = () => true,
  unboundRoster?: DeviceListResult,
): Promise<DeviceTrustReconciliationSnapshot | null> {
  const [roster, security] = await Promise.all([
    unboundRoster ?? accountRpc<DeviceListResult>('device.list', {}),
    accountRpc<SecurityView>('security.get', {}).catch(() => null),
  ]);
  if (!guard()) return null;
  const remoteRevoked = new Set(
    roster.devices.filter((device) => device.revoked).map((device) => device.enrollmentId),
  );
  const remoteKnown = new Set(roster.devices.map((device) => device.enrollmentId));
  let trustChanged = false;
  for (const enrollmentId of remoteRevoked) {
    const state = deviceTrustState(scope, enrollmentId);
    if (state !== 'revoked') {
      setDeviceTrust(scope, enrollmentId, 'revoked');
      trustChanged = true;
    }
  }
  // Enrollments known to the account but never seen via identity entities
  // arrive pending — metadata only, no deliveries.
  for (const enrollmentId of remoteKnown) {
    if (deviceTrustState(scope, enrollmentId) === null) {
      setDeviceTrust(scope, enrollmentId, 'pending');
      trustChanged = true;
    }
  }
  if (trustChanged) meshViews.invalidate(['devices']);
  // Only the local completion fence written atomically by rotateAccountKey is
  // evidence this device handled a revoke. Pulled rotation metadata is
  // backend-controlled and may arrive without a usable key wrap.
  const rotationTargets = revocationsNeedingRotation(scope, [...remoteRevoked]);
  const rotationNeeded =
    rotationTargets.length > 0 || keyRotationBlockedScopeKey === runtimeScopeKey(scope);
  if (rotationNeeded && remoteRevoked.size > 0) {
    if (hasAccountKey(scope)) {
      try {
        rotateAccountKey(scope, rotationTargets.length > 0 ? rotationTargets : [...remoteRevoked]);
        keyRotationBlockedScopeKey = null;
      } catch (error) {
        keyRotationBlockedScopeKey = runtimeScopeKey(scope);
        throw error;
      }
    }
    invalidateRecoverySecret(scope);
  }
  return { roster, security };
}

const TRUSTED_DEVICE_SOURCES = new Set([
  'first-device',
  'manual-approval',
  'pairing',
  'recovery',
  'automatic-auth',
  'recovery-code',
]);

function isProviderAuthenticatedDurableDevice(
  enrollment: SecurityEnrollmentView | null,
  rosterDevice: unknown,
): enrollment is SecurityEnrollmentView & { identityPub: string } {
  if (enrollment === null || !isRecord(rosterDevice)) return false;
  const rosterPub = rosterDevice['identityPub'];
  const rosterTrustSource = rosterDevice['trustSource'];
  const expiry =
    enrollment.enrollmentExpiresAt ?? enrollment.expiresAt ?? enrollment.sessionExpiresAt;
  const rosterExpiry =
    rosterDevice['enrollmentExpiresAt'] ??
    rosterDevice['expiresAt'] ??
    rosterDevice['sessionExpiresAt'];
  const boundAt = enrollment.identityBoundAt;
  const rosterBoundAt = rosterDevice['identityBoundAt'];
  const proofMethod = enrollment.proofMethod;
  const provider = enrollment.provider;
  return (
    enrollment.trustState === 'trusted' &&
    typeof enrollment.trustSource === 'string' &&
    TRUSTED_DEVICE_SOURCES.has(enrollment.trustSource) &&
    rosterDevice['trustState'] === 'trusted' &&
    rosterTrustSource === enrollment.trustSource &&
    typeof rosterTrustSource === 'string' &&
    TRUSTED_DEVICE_SOURCES.has(rosterTrustSource) &&
    rosterDevice['revoked'] === false &&
    (proofMethod === 'oidc-pkce' || proofMethod === 'workos-device') &&
    rosterDevice['proofMethod'] === proofMethod &&
    enrollment.enrollmentClass === 'device' &&
    (rosterDevice['enrollmentClass'] === undefined ||
      rosterDevice['enrollmentClass'] === 'device') &&
    typeof boundAt === 'string' &&
    Number.isFinite(Date.parse(boundAt)) &&
    rosterBoundAt === boundAt &&
    typeof enrollment.identityPub === 'string' &&
    typeof rosterPub === 'string' &&
    rosterPub === enrollment.identityPub &&
    (expiry === undefined || expiry === null) &&
    (rosterExpiry === undefined || rosterExpiry === null) &&
    (provider === undefined ||
      provider === null ||
      (typeof provider === 'string' && provider.length > 0)) &&
    (rosterDevice['provider'] === undefined ||
      rosterDevice['provider'] === null ||
      rosterDevice['provider'] === provider)
  );
}

/**
 * Applies the explicit account opt-in only after a provider-authenticated,
 * durable enrollment's backend-bound identity matches the independently
 * synced device identity. This grants local keyring membership, not backend
 * access to the ADK.
 */
function applyAutomaticAuthenticatedTrust(
  scope: SyncScope,
  ownEnrollmentId: string,
  snapshot: DeviceTrustReconciliationSnapshot | null,
  guard: () => boolean,
): boolean {
  const security = snapshot?.security;
  if (
    snapshot === null ||
    security == null ||
    !guard() ||
    security.accountId !== scope.accountId ||
    (security.newDeviceTrustPolicy ?? security.policy) !== 'auto-trust-authenticated'
  ) {
    return false;
  }
  let changed = false;
  for (const remoteDevice of snapshot.roster.devices) {
    if (!guard()) return changed;
    if (remoteDevice.enrollmentId === ownEnrollmentId || remoteDevice.revoked) continue;
    const enrollment = securityEnrollment(security, remoteDevice.enrollmentId);
    if (!isProviderAuthenticatedDurableDevice(enrollment, remoteDevice)) continue;
    const localTrustBefore = deviceTrustState(scope, remoteDevice.enrollmentId);
    const keyBeforeDevice = hasAccountKey(scope);
    const matched = trustAuthenticatedDeviceIdentity(
      scope,
      remoteDevice.enrollmentId,
      enrollment.identityPub,
    );
    if (!matched) continue;
    if (localTrustBefore !== 'trusted') meshViews.invalidate(['devices']);

    if (!keyBeforeDevice) retryPendingKeyringWraps(scope);
    let wrapped = false;
    if (hasAccountKey(scope)) {
      wrapped = wrapAccountKeyFor(scope, remoteDevice.enrollmentId, enrollment.identityPub);
    }
    changed =
      changed ||
      localTrustBefore !== 'trusted' ||
      (!keyBeforeDevice && hasAccountKey(scope)) ||
      wrapped;
  }
  return changed;
}

function keyringOnboardingPolicyEnabled(security: SecurityView | null | undefined): boolean | null {
  if (security === null || security === undefined) return null;
  const policy = security.newDeviceTrustPolicy ?? security.policy;
  if (policy === 'auto-trust-authenticated') return true;
  if (policy === 'require-approval' || policy === 'require-code') return false;
  return null;
}

async function runKeyringOnboardingCycle(options: { scheduleRetry?: boolean } = {}): Promise<void> {
  if (
    sessionExpired ||
    isExecutionWorker() ||
    keyringOnboardingRunning ||
    !isSecretStorageAvailable()
  ) {
    return;
  }
  if (!isSyncEnabled() && deferForRefresh('onboarding')) return;
  keyringOnboardingRunning = true;
  const attemptAt = Date.now();
  let shouldRetry = false;
  let fence: { scope: SyncScope; enrollmentId: string; generation: number } | null = null;
  try {
    if (isSyncEnabled()) return;
    const backend = pinnedBackend();
    const fields = auth?.getSessionScopeFields() ?? null;
    const scope = reviewedSessionScope();
    if (
      backend === null ||
      backend.identityReviewRequired ||
      fields === null ||
      scope === null ||
      auth?.getPublicSnapshot().state !== 'signed-in'
    ) {
      shouldRetry = false;
      return;
    }
    const onboardingFence = {
      scope,
      enrollmentId: fields.enrollmentId,
      generation: runtimeGeneration,
    };
    fence = onboardingFence;
    shouldRetry = true;
    ensureCurrentEnrollment();
    ensureDeviceIdentity(scope, fields.enrollmentId);

    let identity: DeviceIdentityCheck | undefined;
    try {
      identity = await bindCurrentDeviceIdentity(onboardingFence);
    } catch {
      // Automatic delivery stays closed until the server confirms this exact
      // local key. First-device bootstrap uses its separate authority gate.
    }

    const current = (): boolean => sessionFenceIsCurrent(onboardingFence);
    if (!current()) return;
    const initial = await reconcileDeviceTrust(scope, current, identity?.unboundRoster);
    if (!current()) return;
    const initialSecurity = initial?.security ?? null;
    setAccountKeyBootstrapEligibility(
      scope,
      fields.enrollmentId,
      initialSecurity?.canConfigure === true &&
        initialSecurity.bootstrapEnrollmentId === fields.enrollmentId,
    );

    // Publish only our identity. A compacted journal may require a scan
    // for wrapped keys, but onboarding cannot upload application changes.
    queueOwnDeviceIdentityForOnboarding(onboardingFence);
    await readOnlySyncPull(onboardingFence, { identityOnlyWrite: true });
    assertSessionFence(onboardingFence);

    const refreshed = await reconcileDeviceTrust(scope, current);
    if (!current()) return;
    const security = refreshed?.security ?? initialSecurity;
    const policyEnabled = keyringOnboardingPolicyEnabled(security);
    if (identity?.bound) {
      applyAutomaticAuthenticatedTrust(scope, fields.enrollmentId, refreshed, current);
    }

    if (!hasAccountKey(scope) && security?.canConfigure === true) {
      const bootstrapAuthorized = security.bootstrapEnrollmentId === fields.enrollmentId;
      setAccountKeyBootstrapEligibility(scope, fields.enrollmentId, bootstrapAuthorized);
      if (bootstrapAuthorized && canProvisionAccountKey(scope, fields.enrollmentId)) {
        // Only the server-selected first enrollment may mint, and the keyring
        // repeats its pull/peer/quarantine gates before creating ADK v1.
        provisionAccountKey(scope);
      }
    }
    shouldRetry = !hasAccountKey(scope) && (policyEnabled === true || policyEnabled === null);
  } catch {
    if (
      fence &&
      sessionFenceIsCurrent(fence) &&
      !isSyncEnabled() &&
      deferForRefresh('onboarding')
    ) {
      shouldRetry = false;
    } else {
      shouldRetry = fence !== null && !isSyncEnabled() && !hasAccountKey(fence.scope);
    }
  } finally {
    keyringOnboardingRunning = false;
    lastKeyringOnboardingAttemptAt = attemptAt;
    if (
      options.scheduleRetry !== false &&
      shouldRetry &&
      fence !== null &&
      !isSyncEnabled() &&
      sessionFenceIsCurrent(fence)
    ) {
      scheduleKeyringOnboardingPoll();
    } else if (!shouldRetry || (fence !== null && hasAccountKey(fence.scope))) {
      stopKeyringOnboardingPoll();
    }
  }
}

/** Reports this device's completed rotations to the account object. */
async function flushRotationReports(scope: SyncScope): Promise<void> {
  for (const rotation of pendingRotationReports(scope)) {
    try {
      await accountRpc<KeyringReportResult>('keyring.report', {
        rotationId: rotation.rotationId,
        revokedEnrollmentIds: rotation.revokedEnrollmentIds,
        toVersion: rotation.toVersion,
      });
      markRotationReported(scope, rotation.rotationId);
    } catch {
      // A transient backend failure is retried on the next sync cycle.
    }
  }
}

/**
 * Short authentication string for verifying a sibling device: both
 * devices derive the same 9-digit code from the account id and their
 * full device public identities, so matching codes on both screens prove
 * neither enrollment's identity was substituted. Throws when the peer's
 * identity has not been seen yet (arrives via sync).
 */
export function deviceVerificationCode(targetEnrollmentId: string): { code: string } {
  // Comparing identities may be required to unlock Sync before activation.
  const fence = securityScope();
  assertSecurityScope(fence);
  const { scope } = fence;
  const peer = listDeviceIdentities(scope).find(
    (device) => device.enrollmentId === targetEnrollmentId,
  );
  if (peer === undefined) {
    throw new Error('Device identity not seen yet — sync, then try again.');
  }
  const own = ensureDeviceIdentity(scope, fence.enrollmentId);
  return { code: deriveSas(scope.accountId, own.pub, peer.pub) };
}

/**
 * MOB-01: verifies a companion's presented device access token through the
 * backend (`session.attest`). Returns the verified identity claims, or null
 * when the token is invalid/expired/revoked — or when this desktop is not
 * signed in and so cannot attest at all.
 */
export async function attestDeviceAccessToken(
  accessToken: string,
): Promise<SessionAttestResult | null> {
  try {
    return await accountRpc<SessionAttestResult>('session.attest', { accessToken });
  } catch {
    return null;
  }
}

/** Drop discovery results that crossed a lock, sign-out or backend change. */
export function meshDiscoveryScopeKey(): string | null {
  if (syncCredentialIssue()) return null;
  const session = companionAdvertisementScopeKey();
  return session === null ? null : JSON.stringify([session, credentialStorageGeneration]);
}

/**
 * MOB-01: publishes this host's companion endpoints/capabilities to the
 * account object. Best-effort presence metadata; callers tolerate failure
 * (offline, unsigned) by simply not advertising.
 */
export function companionAdvertisementScopeKey(): string | null {
  if (meshNetworkBlocked) return null;
  const backend = getActiveBackend() ?? pinnedBackend();
  const fields = auth?.getSessionScopeFields() ?? null;
  if (
    backend === null ||
    fields === null ||
    runtimeAccessToken() === null ||
    !sessionBoundToBackend(backend, fields)
  )
    return null;
  return JSON.stringify([
    backend.id,
    fields.accountId,
    fields.enrollmentId,
    fields.datasetEpoch,
    runtimeGeneration,
  ]);
}

export async function publishCompanionAdvertisement(
  params: DeviceAdvertiseParams,
  expectedScope?: string,
): Promise<DeviceAdvertiseResult> {
  const scope = companionAdvertisementScopeKey();
  if (scope === null || (expectedScope !== undefined && expectedScope !== scope)) {
    throw new Error('Companion advertisement scope changed.');
  }
  return accountRpc<DeviceAdvertiseResult>('device.advertise', params);
}

/** MOB-01: the account's companion presence roster. */
export async function getDevicePresence(): Promise<DevicePresenceResult> {
  return accountRpc<DevicePresenceResult>('device.presence', {});
}

/** Begin a durable, resumable export of the account's synced entities. */
export async function beginDataExport(): Promise<DataExportBeginResult> {
  return accountRpc<DataExportBeginResult>('data.export.begin', {});
}

/** One bounded page of an export; the client-held cursor survives restarts. */
export async function pageDataExport(
  operationId: string,
  cursor: string | null,
): Promise<DataExportPageResult> {
  return accountRpc<DataExportPageResult>('data.export.page', { operationId, cursor });
}

/**
 * Gathers every export page and writes a portable document to a
 * user-chosen file. The document is `{ formatVersion, epoch, exportedAt,
 * entities }` — the shape `data.import.preview` accepts.
 */
export async function exportAccountDataToFile(): Promise<{
  saved: boolean;
  filePath: string | null;
  entityCount: number;
}> {
  const begin = await beginDataExport();
  const entities: ExportedEntity[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await pageDataExport(begin.operationId, cursor);
    entities.push(...page.entities);
    if (page.done || page.nextCursor === null) break;
    cursor = page.nextCursor;
  }
  const { BrowserWindow, dialog } = await import('electron');
  const win = BrowserWindow.getAllWindows()[0];
  const { canceled, filePath } = await dialog.showSaveDialog(win!, {
    title: 'Export account data',
    defaultPath: `mezair-export-${new Date().toISOString().slice(0, 10)}.json`,
    filters: [{ name: 'Mezair data export', extensions: ['json'] }],
  });
  if (canceled || !filePath) {
    return { saved: false, filePath: null, entityCount: entities.length };
  }
  const { writeFileSync } = await import('node:fs');
  writeFileSync(
    filePath,
    JSON.stringify(
      {
        formatVersion: DATA_EXPORT_FORMAT_VERSION,
        epoch: begin.epoch,
        exportedAt: new Date().toISOString(),
        entities,
      },
      null,
      2,
    ),
    'utf-8',
  );
  return { saved: true, filePath, entityCount: entities.length };
}

/**
 * Reads a user-chosen export file and stages an import plan. The returned
 * `operationId` commits via `commitDataImport`; nothing applies at preview.
 */
export async function previewDataImportFromFile(): Promise<
  { canceled: true } | ({ canceled: false; fileName: string } & DataImportPreviewResult)
> {
  const { BrowserWindow, dialog } = await import('electron');
  const win = BrowserWindow.getAllWindows()[0];
  const picked = await dialog.showOpenDialog(win!, {
    title: 'Import account data',
    properties: ['openFile'],
    filters: [{ name: 'Mezair data export', extensions: ['json'] }],
  });
  const filePath = picked.filePaths[0];
  if (picked.canceled || !filePath) {
    return { canceled: true };
  }
  const { readFileSync } = await import('node:fs');
  const { basename } = await import('node:path');
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  const record = parsed as Record<string, unknown>;
  if (
    typeof record !== 'object' ||
    record === null ||
    record['formatVersion'] !== DATA_EXPORT_FORMAT_VERSION ||
    !Array.isArray(record['entities'])
  ) {
    throw new Error('That file is not a Mezair data export (unsupported format).');
  }
  const preview = await accountRpc<DataImportPreviewResult>('data.import.preview', {
    formatVersion: DATA_EXPORT_FORMAT_VERSION,
    entities: record['entities'],
  });
  return { canceled: false, fileName: basename(filePath), ...preview };
}

/** Applies a staged import plan from `data.import.preview`. */
export async function commitDataImport(operationId: string): Promise<DataImportCommitResult> {
  return accountRpc<DataImportCommitResult>('data.import.commit', { operationId });
}

// ---- Mesh session view (spec §18) -----------------------------------------
// Read/control surface for remote executions. All ops go through the same
// account-authenticated RPC path as device management; the observe channel
// delegates to mesh-observe's socket + durable-replay machinery.

export async function listMeshJobs(): Promise<JobSummary[]> {
  return readMeshView(
    'jobs',
    'list',
    async () => (await accountRpc<JobListResult>('job.list', { limit: 100, view: 'status' })).jobs,
  );
}

export async function getMeshJob(jobId: string): Promise<JobGetResult> {
  return accountRpc<JobGetResult>('job.get', { jobId });
}

export async function cancelMeshJob(jobId: string): Promise<JobSummary> {
  const result = await accountRpc<JobCancelResult>('job.cancel', { jobId });
  return result.job;
}

export async function getMeshJobDetail(jobId: string): Promise<MeshJobDetail> {
  return readMeshView('jobs', 'detail:' + jobId, async (fence) => {
    const { job, attempts, approvals } = await accountRpc<JobGetResult>('job.get', {
      jobId,
      view: 'status',
    });
    assertSecurityScope(fence);
    // Older servers ignore the optional projection. Reuse the fetched job in either case.
    const rows =
      approvals ?? (await accountRpc<ApprovalGetResult>('approval.get', { jobId })).approvals;
    assertSecurityScope(fence);
    return { job, attempts, approvals: openMeshApprovals(fence.scope, job, rows) };
  });
}

export async function getMeshApprovals(jobId: string): Promise<ApprovalRecord[]> {
  const result = await accountRpc<ApprovalGetResult>('approval.get', { jobId });
  const scope = currentScope();
  if (scope === null || result.approvals.every((approval) => approval.sealedDetails === undefined))
    return result.approvals;
  const { job } = await accountRpc<JobGetResult>('job.get', { jobId });
  return openMeshApprovals(scope, job, result.approvals);
}

function openMeshApprovals(
  scope: SyncScope,
  job: JobSummary,
  rows: ApprovalRecord[],
): ApprovalRecord[] {
  if (rows.every((approval) => !approval.sealedDetails)) return rows;
  const key = taskKeyFor(scope, job.id) ?? taskKeyFor(scope, `req:${job.requestId}`);
  return rows.map((approval) => {
    if (approval.sealedDetails === undefined || key === null) return approval;
    try {
      const value = unsealTaskResult(
        scope,
        job.id,
        approval.attemptId,
        key,
        approval.sealedDetails,
      ) as { actionDigest?: unknown; details?: unknown };
      return value.actionDigest === approval.actionDigest && typeof value.details === 'string'
        ? { ...approval, details: value.details }
        : approval;
    } catch {
      return approval;
    }
  });
}

export async function decideMeshApproval(
  approvalId: string,
  decision: ApprovalDecision,
  reason?: string,
): Promise<ApprovalDecideResult> {
  return accountRpc<ApprovalDecideResult>('approval.decide', {
    approvalId,
    decision,
    ...(reason === undefined ? {} : { reason }),
  });
}

// ---- Browser dashboard grants (DASH-01) ------------------------------------
// Approval surface for browser authorization requests. The local mirror in
// mesh_dashboard_grants is refreshed by the sync loop; decisions go through
// dashboard-grant.service which seals the DSK grant + snapshot.

function requireDashboardScope(): SyncScope {
  const scope = currentScope();
  if (scope === null) {
    throw new Error('Sign in before managing dashboard access.');
  }
  return scope;
}

export function listDashboardRequests(): SyncDashboardRequest[] {
  return listDashboardGrants(requireDashboardScope()).map((row) => ({
    requestId: row.requestId,
    ...(row.request?.targetEnrollmentId === undefined
      ? {}
      : { targetEnrollmentId: row.request.targetEnrollmentId }),
    ...(row.request === null
      ? {}
      : {
          firstMachinePairing:
            row.request.targetEnrollmentId !== undefined &&
            row.request.scopes.length === 0 &&
            (row.request.workspaceBindings?.length ?? 0) === 0,
        }),
    browserPub: row.browserPub,
    ...(row.request?.challenge === undefined
      ? {}
      : {
          verificationCode: createHash('sha256')
            .update(`${row.browserPub}|${row.request.challenge}`)
            .digest('hex')
            .slice(0, 12)
            .toUpperCase()
            .match(/.{1,4}/g)
            ?.join('-'),
        }),
    scopes: row.scopes,
    expiresAt: row.expiresAt,
    seq: row.seq,
    state: row.state,
    ...(row.request?.origin === undefined ? {} : { origin: row.request.origin }),
    ...(row.request?.userAgent === undefined ? {} : { userAgent: row.request.userAgent }),
    ...(row.workspace === null ? {} : { workspace: row.workspace }),
    ...(row.enrollmentId === null ? {} : { enrollmentId: row.enrollmentId }),
  }));
}

export function listDashboardWorkspaces(): SyncDashboardGrantWorkspace[] {
  requireDashboardScope();
  return listDashboardGrantWorkspaces();
}

export async function approveDashboardGrant(
  requestId: string,
  approval?: SyncDashboardGrantApproval,
): Promise<SyncDashboardGrantDecisionResult> {
  if (approval === undefined) {
    throw new Error('Choose a workspace, repository, and action permissions before approving.');
  }
  return approveDashboardRequest(requireDashboardScope(), requestId, {
    workspace: {
      workspaceId: approval.workspaceId,
      repoIds: approval.repoIds,
    },
    scopes: approval.actionScopes,
    rememberBrowser: approval.rememberBrowser,
  });
}

export async function denyDashboardGrant(
  requestId: string,
): Promise<SyncDashboardGrantDecisionResult> {
  await denyDashboardRequest(requireDashboardScope(), requestId);
  return { decision: 'denied', rememberedBrowser: false, sessionOnly: false };
}

export async function revokeDashboardAccess(requestId: string): Promise<void> {
  await revokeDashboardGrant(requireDashboardScope(), requestId);
}

/**
 * Subscribes to an attempt's live + journaled activity. Returns the
 * unsubscribe — callers must pair it (the IPC layer scopes it per sender).
 */
export function observeAttemptActivity(
  attemptId: string,
  listener: AttemptObserver,
  replayOnly = false,
): () => void {
  return observeAttempt(attemptId, listener, replayOnly);
}

interface JournalCandidate {
  handoff_id: string;
  legacy: number;
  state: string;
}

/** Ask a legacy backend only for the requested page, and never forward its checkpoint to the UI. */
async function readHandoffSummaries(
  rows: JournalCandidate[],
  fence: ReturnType<typeof securityScope>,
  fresh = false,
): Promise<HandoffSummary[]> {
  if (!rows.length) return [];
  const candidates = new Map(rows.map((row) => [row.handoff_id, row]));
  const ids = [...candidates.keys()];
  const visible = (row: HandoffSummary) => {
    const candidate = candidates.get(row.id);
    if (!candidate) return false;
    if (!candidate.legacy) return true;
    assertSecurityScope(fence);
    return bindLegacyHandoff(row, fence.scope, fence.enrollmentId);
  };
  if (performance.now() >= legacyHandoffBatchUntil) {
    try {
      const page = await accountRpc<HandoffListResult>('handoff.list', { ids });
      assertSecurityScope(fence);
      return page.handoffs.filter(visible);
    } catch (error) {
      if (!(error instanceof BackendRpcError) || error.code !== 'unsupported-operation')
        throw error;
      assertSecurityScope(fence);
      legacyHandoffBatchUntil = performance.now() + 5 * 60_000;
    }
  }
  const result: HandoffSummary[] = [];
  for (const handoffId of ids) {
    assertSecurityScope(fence);
    try {
      const row = await readMeshView(
        'handoffs',
        'legacy:' + handoffId,
        async () => {
          assertSecurityScope(fence);
          const { handoff } = await accountRpc<HandoffGetResult>('handoff.get', { handoffId });
          if (
            handoff.id !== handoffId ||
            ![handoff.sourceEnrollmentId, handoff.targetEnrollmentId].includes(fence.enrollmentId)
          )
            return null;
          return summarizeHandoff(handoff);
        },
        30 * 60_000,
        (item) =>
          !!item &&
          (HANDOFF_TRANSITIONS[item.state]?.length === 0 ||
            (item.state === 'target-activating' &&
              handoffActivationOutcome(fence.scope, fence.enrollmentId, item.id) === 'retry')),
        fresh,
      );
      if (row && visible(row)) result.push(row);
    } catch (error) {
      if (!(error instanceof BackendRpcError) || error.code !== 'not-found') throw error;
    }
  }
  return result;
}

export async function listMeshHandoffs(before?: number, fresh = false): Promise<MeshHandoffPage> {
  return readMeshView(
    'handoffs',
    'page:' + (before ?? 'first'),
    async (fence) => {
      const { backendId, accountId, datasetEpoch } = fence.scope;
      // Immutable insertion order keeps later recovery writes from moving the page boundary.
      const rows = getDb()
        .prepare(
          `SELECT j.rowid AS cursor, j.handoff_id, j.state, j.backend_id IS NULL AS legacy
      FROM mesh_handoff_journal j WHERE ${VISIBLE_HANDOFF} AND j.rowid < ?
      ORDER BY j.rowid DESC LIMIT ?`,
        )
        .all(
          backendId,
          accountId,
          datasetEpoch,
          fence.enrollmentId,
          before ?? Number.MAX_SAFE_INTEGER,
          HANDOFF_PAGE_SIZE + 1,
        ) as (JournalCandidate & { cursor: number })[];
      const summaries = await readHandoffSummaries(rows.slice(0, HANDOFF_PAGE_SIZE), fence, fresh);
      const handoffs = summaries.map((row) => {
        const activationOutcome =
          row.state === 'target-activating'
            ? handoffActivationOutcome(fence.scope, fence.enrollmentId, row.id)
            : undefined;
        return activationOutcome ? { ...row, activationOutcome } : row;
      });
      const more = rows.length > HANDOFF_PAGE_SIZE;
      return { handoffs, ...(more ? { before: rows[HANDOFF_PAGE_SIZE - 1]!.cursor } : {}) };
    },
    15_000,
    (page) =>
      page.handoffs.length > 0 &&
      page.handoffs.every((row) => HANDOFF_TRANSITIONS[row.state]?.length === 0),
    fresh,
  );
}

export async function getSessionMeshState(sessionId: string): Promise<SessionMeshState> {
  const fence = securityScope();
  if (syncCredentialIssue() || sessionExpired) throw new Error('The Mesh session is unavailable.');
  const { backendId, accountId, datasetEpoch } = fence.scope;
  const snapshot = () => {
    assertSecurityScope(fence);
    const ownership = readSessionOwnership(sessionId);
    const latest = getDb()
      .prepare(
        `SELECT j.handoff_id, j.state, j.backend_id IS NULL AS legacy FROM mesh_handoff_journal j
        WHERE j.session_id = ? AND ${VISIBLE_HANDOFF}
        ORDER BY j.rowid DESC LIMIT 1`,
      )
      .get(sessionId, backendId, accountId, datasetEpoch, fence.enrollmentId) as
      JournalCandidate | undefined;
    return {
      latest,
      latestId: latest?.handoff_id ?? null,
      state: latest?.state,
      ownership: ownership && {
        state: ownership.state,
        generation: ownership.generation,
        ownerEnrollmentId: ownership.owner_enrollment_id,
      },
    };
  };
  const outcome = (id: string) => handoffActivationOutcome(fence.scope, fence.enrollmentId, id);
  const state = await readSessionMeshState(sessionId, snapshot, async (id) => {
    const latest = snapshot();
    const stable =
      ['completed', 'cancelled', 'failed'].includes(latest.state ?? '') || !!outcome(id);
    return readMeshView(
      'handoffs',
      'session:' + id,
      async (current) => {
        if (latest.latest?.handoff_id !== id) throw new Error('Handoff changed.');
        const [row] = await readHandoffSummaries([latest.latest], current);
        if (!row) throw new Error('Handoff is no longer accessible.');
        return { ...row, checkpoint: null };
      },
      stable ? 15 * 60_000 : 0,
      (row) => row.state === latest.state,
    );
  });
  assertSecurityScope(fence);
  if (syncCredentialIssue() || sessionExpired) throw new Error('The Mesh session is unavailable.');
  // A failed create can leave an empty reservation with no server record.
  // Don't poll it indefinitely. A relinquished owner always fails closed.
  if (
    state.handoff === 'unavailable' &&
    state.ownership?.state !== 'relinquished' &&
    snapshot().state === 'cancelled'
  )
    return { ...state, handoff: null };
  const handoff = state.handoff;
  const activationOutcome =
    handoff &&
    handoff !== 'unavailable' &&
    handoff.state === 'target-activating' &&
    handoff.targetGeneration !== null &&
    state.ownership?.state === 'relinquished' &&
    outcome(handoff.id);
  return {
    ...state,
    ...(activationOutcome ? { activationOutcome } : {}),
    signInAttemptId: handoffSignInAttempt(sessionId),
  };
}

/**
 * Session handoff initiation (SESSION-03): readiness gate → durable reject →
 * quiesce → checkpoint → ownership CAS. Blockers surface for remediation.
 */
export async function initiateSessionHandoff(
  sessionId: string,
  targetEnrollmentId: string,
  cloudAuthChoice?: RemoteCodexAccountAuthChoice,
  grantApproved?: boolean,
): Promise<InitiateHandoffResult> {
  try {
    return await initiateHandoff({ sessionId, targetEnrollmentId, cloudAuthChoice, grantApproved });
  } finally {
    meshViews.invalidate(['handoffs']);
    startHandoffRecovery(true);
  }
}

export function onSessionExpiryChanged(listener: (expired: boolean) => void): () => void {
  sessionExpiryListeners.add(listener);
  return () => sessionExpiryListeners.delete(listener);
}

function setSessionExpired(expired: boolean): void {
  refreshRetryMs = null;
  if (sessionExpired === expired) return;
  sessionExpired = expired;
  if (!expired) lastError = null;
  for (const listener of sessionExpiryListeners) listener(expired);
}

/** Keep the local account and queued edits intact while fencing authenticated work. */
function pauseForSignIn(confirmedExpiry = false): void {
  if (sessionExpired) return;
  setSessionExpired(true);
  // Revocation invalidates the recovery root. An older server's generic
  // denial cannot prove that a delayed code is still usable.
  advanceRuntimeGeneration(confirmedExpiry ? 'session-expired' : undefined);
  stopPolling();
  clearSessionRefresh();
  if (oneShot) return;
  teardownLiveChannel();
  stopMeshNetworkMonitoring();
  meshHostPool?.stop();
  meshWorkerOnSyncGone();
  remoteChatOnGone();
  stopHandoffRecovery();
  meshObserverOnGone();
  syncLocalMeshHostListener();
}

// Cached credentials are retained for rotation and sign-out. Never give a
// background worker a token that has expired or whose refresh was rejected.
function runtimeAccessToken(): string | null {
  if (forcedRotation?.generation === refreshGeneration && forcedRotation.at === null) return null;
  return unexpiredAccessToken();
}

function unexpiredAccessToken(): string | null {
  if (sessionExpired || !auth) return null;
  const expiry = Date.parse(auth.getPublicSnapshot().expiresAt ?? '');
  if (!Number.isFinite(expiry) || expiry <= Date.now()) return null;
  return auth.getAccessToken();
}

/**
 * Schedules the next credential rotation shortly before the stored access
 * expiry. The refresh itself is serialized inside the auth service, and a
 * stale response is fenced by the session epoch there.
 */
function scheduleSessionRefresh(): void {
  if (oneShot) return;
  clearSessionRefresh();
  refreshRetryMs = null;
  if (sessionExpired) return;
  const snapshot = auth?.getPublicSnapshot() ?? null;
  if (snapshot?.state !== 'signed-in' || snapshot.expiresAt === null) {
    return;
  }
  const expiresAt = Date.parse(snapshot.expiresAt);
  if (!Number.isFinite(expiresAt)) {
    return;
  }
  const delay = Math.max(expiresAt - Date.now() - REFRESH_AHEAD_MS, REFRESH_MIN_DELAY_MS);
  refreshTimer = setTimeout(() => {
    void runSessionRefresh();
  }, delay);
}

function clearSessionRefresh(): void {
  storageRetry = null;
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function refreshRetryScheduled(): boolean {
  return refreshRetryMs !== null && refreshTimer !== null;
}

function waitingForRefresh(): boolean {
  return sessionRefreshInFlight?.generation === refreshGeneration || refreshRetryScheduled();
}

function storageBlockedRefresh(message: string): boolean {
  return (
    message.includes('Saved sync credentials are locked or unavailable') ||
    message.startsWith('Encrypted vault is locked or unavailable')
  );
}

function deferForRefresh(work: RefreshWork): boolean {
  if (!waitingForRefresh()) return false;
  afterRefresh.add(work);
  return true;
}

function resumeAfterRefresh(): void {
  if (!afterRefresh.size) return;
  const work = new Set(afterRefresh);
  afterRefresh.clear();
  if (sessionExpired || syncCredentialIssue()) return;
  // Starting the runtime already dials, discovers hosts and runs catch-up.
  // A wake also subsumes a queued dial and network sample.
  const networkChanged = work.has('wake') || work.has('network');
  // A reconnect timer can still own the dial. A wake must share the
  // replacement hello in either ordering, including a wake that caused the refresh.
  const replacement = work.has('dial') && (work.has('network') || work.has('discovery'));
  if (isSyncEnabled() && (work.has('resume') || work.has('wake') || replacement)) {
    void resumeEnabledSyncRuntime(networkChanged, true);
  } else if (work.has('resume')) {
    void prepareDeviceKeyBeforeConnect();
  } else if (work.has('wake')) {
    onSystemResume();
  } else {
    if (work.has('dial')) connectLiveChannel();
    if (work.has('network')) refreshMeshNetwork();
    else if (work.has('discovery')) meshHostPool?.start();
    // Restore expired leases against the in-flight discovery without
    // changing reconnect backoff or rereading all active chats.
    if (work.has('discovery') && isSyncEnabled()) reconcileRemoteChatHostDemand();
    if (work.has('onboarding')) void runKeyringOnboardingCycle();
  }
  if (work.has('focus')) onAppFocus();
}

function runSessionRefresh(force = false): Promise<void> {
  if (sessionExpired) return Promise.resolve();
  const generation = refreshGeneration;
  if (sessionRefreshInFlight?.generation === generation) return sessionRefreshInFlight.promise;
  // Poll, focus and socket events must not bypass a scheduled retry.
  if (refreshRetryScheduled()) return Promise.resolve();
  // A newly rotated credential can also be rejected by a misconfigured
  // backend. Bound the 401 -> refresh -> socket hello -> sync loop.
  if (
    force &&
    forcedRotation?.generation === generation &&
    forcedRotation.at !== null &&
    Date.now() - forcedRotation.at < REFRESH_AHEAD_MS
  )
    return Promise.resolve();
  const promise = refreshRuntimeSession(generation, force).finally(() => {
    if (sessionRefreshInFlight?.promise !== promise) return;
    sessionRefreshInFlight = null;
    if (generation !== refreshGeneration || refreshRetryScheduled()) return;
    remoteChatOnCredentialReady();
    resumeAfterRefresh();
  });
  sessionRefreshInFlight = { generation, promise };
  return promise;
}

async function refreshRuntimeSession(generation: number, force: boolean): Promise<void> {
  const backend = pinnedBackend();
  const service = auth;
  if (!backend || !service || backend.identityReviewRequired) {
    return;
  }
  const fields = service.getSessionScopeFields();
  if (!sessionBoundToBackend(backend, fields)) {
    return;
  }
  const previous = service.getPublicSnapshot();
  if (force) forcedRotation = { generation, at: null };
  try {
    const snapshot = await service.refreshSession(
      refreshAgainst(backend, fetchOverride),
      force ? Number.POSITIVE_INFINITY : REFRESH_AHEAD_MS,
    );
    if (generation !== refreshGeneration) {
      return;
    }
    if (snapshot.state === 'signed-in') {
      if (force || (forcedRotation?.generation === generation && forcedRotation.at === null))
        forcedRotation = { generation, at: Date.now() };
      if (force || refreshRetryMs !== null) lastError = null;
      setSessionExpired(false);
      scheduleSessionRefresh();
      // A forced rotation can replace a rejected bearer even when the
      // server reports the same expiry. The socket authenticates on dial.
      if (
        force ||
        snapshot.expiresAt !== previous.expiresAt ||
        snapshot.enrollmentId !== previous.enrollmentId
      ) {
        reconnectLiveChannel();
      }
    } else if (snapshot.state === 'signed-out') {
      // The service wiped the session (e.g. refresh-reuse detection).
      pauseForSignIn();
    }
  } catch (error) {
    if (generation !== refreshGeneration) {
      return;
    }
    lastError = error instanceof Error ? error.message : String(error);
    if (
      error instanceof BackendRpcError &&
      !error.retryable &&
      ['invalid-proof', 'refresh-reuse-detected', 'unauthenticated', 'forbidden'].includes(
        error.code,
      )
    ) {
      pauseForSignIn(error.code === 'invalid-proof' && error.details?.reason === 'session-expired');
      return;
    }
    if (oneShot) return;
    // The socket can stay live (no fallback poll). Retry even then, starting
    // inside the broker's 30s replay grace if a rotation response was lost.
    clearSessionRefresh();
    // A throttle did not rotate the credential. Give the first ambiguous
    // response after it the same short replay window as a new request.
    const delay = error instanceof BackendRpcError ? error.retryAfterMs : undefined;
    let wait: number;
    if (delay && delay > 0) {
      refreshRetryMs = 0;
      wait =
        Math.max(REFRESH_MIN_DELAY_MS, Math.min(delay, 15 * 60_000)) +
        Math.floor(Math.random() * 5_000);
    } else {
      if (!(error instanceof BackendRpcError) && storageBlockedRefresh(lastError))
        storageRetry = { force };
      refreshRetryMs = Math.min(refreshRetryMs ? refreshRetryMs * 2 : REFRESH_MIN_DELAY_MS, 60_000);
      wait = refreshRetryMs;
    }
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      if (generation === refreshGeneration) void runSessionRefresh(force);
    }, wait);
    refreshTimer.unref?.();
  }
}

export function enableSync(): SyncRuntimeStatus {
  if (sessionExpired) throw new Error('Sync session expired; sign in again.');
  const backend = pinnedBackend();
  if (!backend) {
    throw new Error('Pin a backend before enabling Sync.');
  }
  if (backend.identityReviewRequired) {
    throw new Error('The pinned backend changed identity and must be re-reviewed first.');
  }
  const fields = requireAuth().getSessionScopeFields();
  if (!fields) {
    throw new Error('Enroll this device before enabling Sync.');
  }
  if (fields.backendId !== backend.id) {
    if (fields.backendId === null) {
      throw new Error('This saved device session is not bound to this backend. Sign in again.');
    }
    throw new Error('This device session belongs to a different backend. Sign out first.');
  }
  advanceRuntimeGeneration('sync-toggle');
  stopKeyringOnboardingPoll();
  activateBackend(backend.id);
  meshNetworkBlocked = false;
  const scope: SyncScope = {
    backendId: backend.id,
    accountId: fields.accountId,
    datasetEpoch: fields.datasetEpoch,
  };
  ensureCurrentEnrollment();
  if (!isExecutionWorker()) bindLocalEntities(scope);
  // Enrollment may have completed while the backend was paused. Publish
  // local identity now, but don't restart discovery with a retired bearer.
  initializeSyncCrypto();
  if (!oneShot && !deferForRefresh('resume')) void resumeEnabledSyncRuntime();
  return getRuntimeStatus();
}

export async function signOutSync(): Promise<SyncRuntimeStatus> {
  // Fence first: any in-flight engine work from the old session fails its
  // generation check at the next durable write.
  const generation = advanceRuntimeGeneration();
  stopMeshNetworkMonitoring();
  meshHostPool?.stop();
  deviceIdentityBindings.clear();
  clearCompanionAuthCaches();
  stopPolling();
  clearSessionRefresh();
  teardownLiveChannel();
  const backend = pinnedBackend();
  const service = requireAuth();
  const fields = service.getSessionScopeFields();
  service.cancelPendingLogin();
  if (backend !== null && sessionBoundToBackend(backend, fields)) {
    try {
      await service.revokeSession(revokeAgainst(backend));
    } catch {
      // Best effort: the local session is wiped regardless.
    }
  }
  if (generation !== runtimeGeneration || service.signOutLocal(fields).state === 'signed-in') {
    return getRuntimeStatus();
  }
  disconnectBackend();
  syncLocalMeshHostListener();
  configureMeshManagedEndpointLifecycle(null);
  keyRotationBlockedScopeKey = null;
  meshWorkerOnSyncGone();
  remoteChatOnGone();
  meshObserverOnGone();
  lastError = null;
  setSessionExpired(false);
  pendingPairingRedemption = null;
  return getRuntimeStatus();
}

export function listConflictViews(): SyncConflictView[] {
  const scope = currentScope();
  if (!scope) return [];
  return listConflicts(scope).map((conflict) => ({
    id: conflict.id,
    entityType: conflict.entityType,
    entityId: conflict.entityId,
    kind: conflict.kind,
    localLabel: payloadLabel(conflict.localPayloadJson),
    remoteLabel: payloadLabel(conflict.remotePayloadJson),
    localPayloadJson: conflict.localPayloadJson,
    remotePayloadJson: conflict.remotePayloadJson,
  }));
}

export function resolveRuntimeConflict(
  conflictId: string,
  resolution: SyncConflictResolutionChoice,
): SyncRuntimeStatus {
  const scope = currentScope();
  if (!scope) {
    throw new Error('No active sync scope; conflicts resolve only inside their account.');
  }
  resolveSyncConflict({ conflictId, resolution, scope });
  void requestSync().catch(() => undefined);
  return getRuntimeStatus();
}

export function reviewBackendIdentity(): SyncRuntimeStatus {
  const backend = pinnedBackend();
  if (!backend) {
    throw new Error('No backend is pinned.');
  }
  resolveBackendIdentityReview(backend.id);
  return getRuntimeStatus();
}

export function getRuntimeStatus(): SyncRuntimeStatus {
  const scope = currentScope();
  const snapshot = scope ? getSyncEngineSnapshot(scope) : null;
  const backend = getActiveBackend() ?? pinnedBackend();
  return {
    auth: auth?.getPublicSnapshot() ?? {
      state: 'signed-out',
      accountId: null,
      enrollmentId: null,
      expiresAt: null,
    },
    datasetEpoch: scope?.datasetEpoch ?? null,
    syncEnabled: isSyncEnabled(),
    devSpikeAvailable: devSpikeEnabled,
    connectionState: liveState,
    backendIdentityReviewRequired: backend?.identityReviewRequired ?? false,
    pendingCount: snapshot?.pendingCount ?? 0,
    conflictCount: scope ? listConflicts(scope).length : 0,
    rejectedCount: snapshot?.rejectedCount ?? 0,
    quotaExceeded: snapshot?.quotaExceeded ?? false,
    recovering: snapshot?.recovering ?? false,
    sessionExpired,
    credentialIssue: syncCredentialIssue(),
    meshWorker: getMeshWorkerStatus(),
    meshHost: getMeshMachineHostStatus(),
    meshHosts: meshHostPool?.statuses() ?? [],
    hosted: scope === null ? null : hostedStatusFor(scope.backendId, scope.accountId),
    lastError,
    lastPushAt: snapshot?.lastPushAt ?? null,
    lastPullAt: snapshot?.lastPullAt ?? null,
  };
}

/**
 * Stop long-lived runtime activity for a one-shot daemon command while
 * keeping the reviewed backend and signed-in session available for the
 * command's final RPC. This is deliberately different from sign-out: the
 * persisted session and account binding remain intact for the next `run`.
 */
export function stopSyncRuntimeForOneShot(): void {
  advanceRuntimeGeneration();
  stopMeshNetworkMonitoring();
  stopPolling();
  clearSessionRefresh();
  // A CLI process owns no worker lease to clear in the shared database.
  if (oneShot) return;
  teardownLiveChannel();
  meshHostPool?.stop();
  // Keep the signed-in broker context for the companion's final endpoint release.
  meshWorkerOnSyncGone();
  remoteChatOnGone();
  stopHandoffRecovery();
  meshObserverOnGone();
}

/** Online CLI commands have no background rotation timer. Local inspection stays offline. */
export async function refreshSessionForOneShot(): Promise<void> {
  if (!oneShot || requireAuth().getPublicSnapshot().state !== 'signed-in') return;
  if (lastError) throw new Error(lastError);
  if (runtimeAccessToken() !== null) return;
  await runSessionRefresh();
  if (sessionExpired) throw new Error('Sync session expired; sign in again.');
  if (runtimeAccessToken() === null)
    throw new Error(lastError ?? 'Unable to refresh Sync session.');
}

/**
 * Refresh the authoritative device roster before a one-shot security
 * command. Device verification and approval must use the current published
 * identities, rather than whatever roster a previous sync happened to cache.
 * The sync cycle is bounded and all timers/sockets are stopped before and
 * after it so the daemon process can return to its shell prompt.
 */
export async function refreshDeviceIdentitiesForOneShot(): Promise<void> {
  if (!isSyncEnabled()) {
    const backend = requireReviewedBackend();
    const fields = requireAuth().getSessionScopeFields();
    if (fields === null) throw new Error('Enroll this device before refreshing identities.');
    if (fields.backendId !== backend.id) {
      if (fields.backendId === null) {
        throw new Error('This saved device session is not bound to this backend. Sign in again.');
      }
      throw new Error('This device session belongs to a different backend. Sign out first.');
    }
    // `enableSync()` starts the socket, fallback poll, worker lease, and a
    // fire-and-forget cycle. Security commands need the same local bootstrap
    // without any of those long-lived activities.
    advanceRuntimeGeneration();
    activateBackend(backend.id);
    ensureCurrentEnrollment();
    initializeSyncCrypto();
  }
  stopSyncRuntimeForOneShot();
  await requestSyncWithin(15_000);
}

// ---- BILL-05 hosted entitlement ------------------------------------------
// The hosted backend reports access through `session.describe`; self-host
// backends omit the field entirely. The persisted row gates sync *writes*
// only — pulls, conflicts, cursors, the outbox, and all control ops keep
// working — so a restricted account pauses resumably rather than losing work.

function hostedStatusFor(backendId: string, accountId: string): SyncHostedStatus | null {
  const row = getSyncEntitlement(backendId, accountId);
  if (row === null) return null;
  return {
    state: HOSTED_STATES.has(row.state) ? (row.state as SyncHostedStatus['state']) : 'unknown',
    source: row.source,
    planKey: row.planKey,
    fundedBy: row.fundedBy,
    organizationId: row.organizationId,
    deviceLimit: row.deviceLimit,
    previewEndsAt: row.previewEndsAt,
    accessUntil: row.accessUntil,
    graceUntil: row.graceUntil,
    checkedAt: row.checkedAt,
    reason: row.reason,
    restricted: isHostedWritePaused(row),
    fairUse: fairUseStatusFor(backendId, accountId),
  };
}

function fairUseStatusFor(backendId: string, accountId: string): SyncFairUseStatus | null {
  return lastFairUseStatus?.backendId === backendId && lastFairUseStatus.accountId === accountId
    ? lastFairUseStatus.status
    : null;
}

function normalizeFairUseStatus(value: unknown): SyncFairUseStatus | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const status = record['status'];
  const usage = record['usage'];
  if (
    (status !== 'clear' && status !== 'notice' && status !== 'restricted') ||
    typeof usage !== 'object' ||
    usage === null ||
    Array.isArray(usage)
  ) {
    return null;
  }
  const usageRecord = usage as Record<string, unknown>;
  if (
    !Number.isSafeInteger(usageRecord['historyBytes']) ||
    (usageRecord['historyBytes'] as number) < 0 ||
    !Number.isSafeInteger(usageRecord['artifactBytes']) ||
    (usageRecord['artifactBytes'] as number) < 0
  ) {
    return null;
  }
  const rawNotice = record['notice'];
  if (rawNotice === undefined) {
    return {
      status,
      usage: {
        historyBytes: usageRecord['historyBytes'] as number,
        artifactBytes: usageRecord['artifactBytes'] as number,
      },
    };
  }
  if (typeof rawNotice !== 'object' || rawNotice === null || Array.isArray(rawNotice)) return null;
  const notice = rawNotice as Record<string, unknown>;
  const code = notice['code'];
  const message = notice['message'];
  const noticeAt = notice['noticeAt'];
  const restrictAt = notice['restrictAt'];
  const emergency = notice['emergency'];
  if (
    (code !== 'storage-usage' &&
      code !== 'sustained-excessive-usage' &&
      code !== 'service-protection') ||
    typeof message !== 'string' ||
    message.trim().length === 0 ||
    message.length > 500 ||
    typeof noticeAt !== 'string' ||
    !Number.isFinite(Date.parse(noticeAt)) ||
    typeof restrictAt !== 'string' ||
    !Number.isFinite(Date.parse(restrictAt)) ||
    typeof emergency !== 'boolean'
  ) {
    return null;
  }
  return {
    status,
    usage: {
      historyBytes: usageRecord['historyBytes'] as number,
      artifactBytes: usageRecord['artifactBytes'] as number,
    },
    notice: { code, message, noticeAt, restrictAt, emergency },
  };
}

function recordFairUseStatus(pair: { backendId: string; accountId: string }, value: unknown): void {
  lastFairUseStatus = {
    ...pair,
    status: value === undefined || value === null ? null : normalizeFairUseStatus(value),
  };
}

/** The hosted view for the current scope; null when signed out or self-host. */
function currentHostedStatus(): SyncHostedStatus | null {
  const scope = currentScope();
  return scope === null ? null : hostedStatusFor(scope.backendId, scope.accountId);
}

/**
 * Persists the backend's reported entitlement. `entitlement === null` means
 * `session.describe` omitted the field — a self-host backend — so any stale
 * row is deleted rather than left gating.
 */
function recordEntitlement(
  pair: { backendId: string; accountId: string },
  entitlement: HostedEntitlement | null,
): void {
  if (entitlement === null) {
    clearSyncEntitlement(pair.backendId, pair.accountId);
    return;
  }
  upsertSyncEntitlement({
    backendId: pair.backendId,
    accountId: pair.accountId,
    state: entitlement.state,
    source: entitlement.source,
    planKey: entitlement.planKey,
    fundedBy: entitlement.fundedBy,
    organizationId: entitlement.organizationId,
    deviceLimit: entitlement.limits.devices,
    previewEndsAt: entitlement.previewEndsAt,
    accessUntil: entitlement.accessUntil,
    graceUntil: entitlement.graceUntil,
    checkedAt: entitlement.checkedAt,
    revision: entitlement.revision,
    reason: entitlement.reason,
    restricted: entitlement.state === 'restricted' || entitlement.state === 'unknown',
  });
}

/**
 * Re-reads hosted access from `session.describe` and persists it. Self-host
 * backends omit the field → the row is cleared. Failures keep the last-known
 * row: a status outage must not look like either paid access or lost access.
 * Returns the current renderer-safe view either way.
 */
export async function refreshHostedEntitlement(focus = false): Promise<SyncHostedStatus | null> {
  if (hostedRefreshInFlight) return hostedRefreshInFlight;
  if (focus && Date.now() - lastHostedRefreshAt < HOSTED_REFRESH_MIN_INTERVAL_MS)
    return currentHostedStatus();
  const request = readHostedEntitlement().finally(() => {
    if (hostedRefreshInFlight === request) hostedRefreshInFlight = null;
  });
  hostedRefreshInFlight = request;
  return request;
}

async function readHostedEntitlement(): Promise<SyncHostedStatus | null> {
  const generation = runtimeGeneration;
  if (sessionRefreshInFlight?.generation === refreshGeneration)
    await sessionRefreshInFlight.promise;
  if (generation !== runtimeGeneration) return null;
  if (refreshRetryScheduled()) return currentHostedStatus();
  const backend = getActiveBackend() ?? pinnedBackend();
  const fields = auth?.getSessionScopeFields() ?? null;
  const token = runtimeAccessToken();
  if (
    backend === null ||
    fields === null ||
    token === null ||
    !sessionBoundToBackend(backend, fields)
  ) {
    return currentHostedStatus();
  }
  lastHostedRefreshAt = Date.now();
  try {
    const { result } = await backendRpc<SessionDescribeResult>(
      { apiUrl: apiUrlFor(backend) },
      'session.describe',
      {},
      token,
      { fetchFn: fetchOverride },
    );
    if (generation === runtimeGeneration) {
      recordFairUseStatus(
        { backendId: backend.id, accountId: fields.accountId },
        result.accountStats?.fairUse,
      );
      recordEntitlement(
        { backendId: backend.id, accountId: fields.accountId },
        result.entitlement ?? null,
      );
    }
  } catch {
    // Keep the last-known row; the next trigger retries.
  }
  return generation === runtimeGeneration ? hostedStatusFor(backend.id, fields.accountId) : null;
}

/** Throttled refresh for focus/reconnect triggers; skips when signed out. */
function maybeRefreshHostedEntitlement(): void {
  if (!isSyncEnabled()) return;
  if (Date.now() - lastHostedRefreshAt < HOSTED_REFRESH_MIN_INTERVAL_MS) return;
  void refreshHostedEntitlement().catch(() => undefined);
}

/**
 * Window-focus hook (index.ts wires every BrowserWindow 'focus' here):
 * returning from account settings re-checks `session.describe`. No access
 * state is accepted from a URL; the backend remains the source of truth.
 */
export function onAppFocus(): void {
  if (sessionExpired || deferForRefresh('focus')) return;
  maybeRefreshHostedEntitlement();
  kickKeyringOnboardingPoll();
  meshNetworkMonitor?.sampleNow();
}

/** Opens the fixed hosted account page in the system browser. */
export async function openHostedAccountPage(): Promise<void> {
  const { app, shell } = await import('electron');
  await shell.openExternal(
    resolveHostedAccountUrl(process.env.MEZAIR_HOSTED_ACCOUNT_URL, app.isPackaged),
  );
}

/**
 * The daemon can save its device-local preference after sign-in while still
 * paused. Only an enabled Sync runtime may publish policy and claim a lease.
 */
export async function setMeshWorkerOptIn(enabled: boolean): Promise<MeshWorkerStatus> {
  if (enabled && !isSyncEnabled() && !(oneShot && reviewedSessionScope() !== null)) {
    throw new Error('Enable sync before opting this device in as a worker.');
  }
  return setMeshWorkerEnabled(enabled, { deferConnect: oneShot });
}

function countBy<T>(items: T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

/**
 * Redacted diagnostics bundle for operator inspection (OPS-01). Only
 * identifiers, counts, cursors, and error strings — never payloads, file
 * paths, tokens, or enrollment codes. Remote account stats are merged
 * best-effort; the bundle stays complete when the backend is unreachable.
 */
export async function exportSyncDiagnostics(): Promise<SyncDiagnostics> {
  const scopes: SyncScopeDiagnostics[] = listSyncScopes().map((scope) => {
    const state = getSyncState(scope);
    const conflicts = listConflicts(scope);
    return {
      backendId: scope.backendId,
      accountId: scope.accountId,
      datasetEpoch: scope.datasetEpoch,
      bindingsByEntityType: countBy(listBindings(scope), (b) => b.entityType),
      outboxByState: countBy(listOutboxRows(scope), (r) => r.state),
      openConflicts: conflicts.filter((c) => c.resolvedAt === null).length,
      resolvedConflicts: conflicts.filter((c) => c.resolvedAt !== null).length,
      pullCursor: state?.cursor ?? null,
      consumedSequenceHighWater: state?.consumedSequenceHighWater ?? 0,
      retentionFloorSequence: state?.retentionFloorSequence ?? null,
      resetRequired: state?.resetRequired ?? false,
      stagedScanRows: listScanStaging(scope).length,
      lastPushAt: state?.lastPushAt ?? null,
      lastPullAt: state?.lastPullAt ?? null,
    };
  });
  let remote: SyncRemoteAccountStats | null = null;
  const backend = getActiveBackend() ?? pinnedBackend();
  const token = runtimeAccessToken();
  const fields = auth?.getSessionScopeFields() ?? null;
  if (
    backend !== null &&
    token !== null &&
    fields !== null &&
    sessionBoundToBackend(backend, fields)
  ) {
    try {
      const allowLoopbackHttp = shouldAllowLoopbackHttp(backend.baseUrl);
      const paths = resolveBackendPaths(backend.baseUrl, backend.descriptor, {
        allowLoopbackHttp,
      });
      const result = await backendRpc<SessionDescribeResult>(
        { apiUrl: paths.apiUrl },
        'session.describe',
        {},
        token,
        fetchOverride === undefined ? {} : { fetchFn: fetchOverride },
      );
      remote = result.result.accountStats ?? null;
      recordFairUseStatus({ backendId: backend.id, accountId: fields.accountId }, remote?.fairUse);
      // Same describe payload keeps the hosted row fresh without an extra
      // call; an omitted field (self-host) clears it.
      recordEntitlement(
        { backendId: backend.id, accountId: fields.accountId },
        result.result.entitlement ?? null,
      );
    } catch {
      remote = null;
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    protocol: PROTOCOL,
    schemaVersion: SCHEMA_VERSION,
    installationId: getOrCreateInstallationId(),
    status: getRuntimeStatus(),
    scopes,
    remote,
  };
}

function sessionRefreshDue(): boolean {
  const session = auth?.getPublicSnapshot();
  return (
    session?.state === 'signed-in' &&
    session.expiresAt !== null &&
    Date.parse(session.expiresAt) - Date.now() <= REFRESH_AHEAD_MS
  );
}

export async function requestSync(): Promise<void> {
  await runRequestedSync();
}

/** Skipped or superseded work cannot cover a replacement socket's catch-up. */
async function runRequestedSync(): Promise<boolean> {
  if (sessionExpired) throw new Error('Sync session expired; sign in again.');
  if (!isSyncEnabled() || syncCredentialIssue()) return false;
  const generation = runtimeGeneration;
  // A forced rotation may already have invalidated a bearer with plenty
  // of local lifetime left. Join its replay before reading any credential.
  if (sessionRefreshInFlight?.generation === refreshGeneration || sessionRefreshDue()) {
    await runSessionRefresh();
    if (sessionExpired) throw new Error('Sync session expired; sign in again.');
    if (generation !== runtimeGeneration || !isSyncEnabled() || syncCredentialIssue()) return false;
  }
  if (refreshRetryScheduled()) return false;
  const backend = getActiveBackend();
  const fields = auth?.getSessionScopeFields() ?? null;
  const token = runtimeAccessToken();
  if (!backend || !fields || token === null || !sessionBoundToBackend(backend, fields))
    return false;
  const allowLoopbackHttp = shouldAllowLoopbackHttp(backend.baseUrl);
  const paths = resolveBackendPaths(backend.baseUrl, backend.descriptor, { allowLoopbackHttp });
  const scope: SyncScope = {
    backendId: backend.id,
    accountId: fields.accountId,
    datasetEpoch: fields.datasetEpoch,
  };
  const guard = (): boolean => {
    if (generation !== runtimeGeneration) return false;
    const active = getActiveBackend();
    const sessionFields = auth?.getSessionScopeFields() ?? null;
    const activeToken = runtimeAccessToken();
    return (
      active !== null &&
      !active.identityReviewRequired &&
      sessionFields !== null &&
      sessionFields.backendId === scope.backendId &&
      sessionFields.enrollmentId === fields.enrollmentId &&
      activeToken === token &&
      active.id === scope.backendId &&
      sessionFields.accountId === scope.accountId &&
      sessionFields.datasetEpoch === scope.datasetEpoch
    );
  };
  const cycleRpc = syncCycleTransport(guard);
  try {
    if (fields.enrollmentClass === 'ephemeral') {
      // Never ask for the account roster, recovery key, or security settings
      // with a temporary enrollment. The sealed task supplies the workspace.
      await runSyncCycle({
        scope,
        enrollmentId: fields.enrollmentId,
        connection: { apiUrl: paths.apiUrl, limits: backend.descriptor.limits },
        accessToken: token,
        rpc: cycleRpc,
        guard,
        writeMode: 'ephemeral-identity',
      });
      if (!guard()) return false;
      lastError = null;
      return true;
    }
    const fence = { scope, enrollmentId: fields.enrollmentId, generation };
    let identity: DeviceIdentityCheck | undefined;
    try {
      identity = await bindCurrentDeviceIdentity(fence);
    } catch {
      // Manual verification remains available if automatic identity binding
      // cannot complete, including during a transient connection failure.
    }
    // Reconcile the authoritative device roster before pushing anything. A
    // remote revoke must rotate the local account key first; a roster failure
    // therefore fails closed instead of allowing another encrypted write.
    if (!guard()) return false;
    const trustSnapshot = await reconcileDeviceTrust(scope, guard, identity?.unboundRoster);
    if (!guard()) return false;
    // A first device may choose to continue without setting up recovery yet.
    // Refresh the server-authorized bootstrap decision before the engine can
    // mint its first local account key; local absence of peers is insufficient.
    if (!hasAccountKey(scope)) {
      const security = await accountRpc<SecurityView>('security.get', {});
      if (!guard()) return false;
      setAccountKeyBootstrapEligibility(
        scope,
        fields.enrollmentId,
        security.canConfigure === true && security.bootstrapEnrollmentId === fields.enrollmentId,
      );
    }
    await runSyncCycle({
      scope,
      enrollmentId: fields.enrollmentId,
      connection: { apiUrl: paths.apiUrl, limits: backend.descriptor.limits },
      accessToken: token,
      // Pause account/security restrictions while reads and control stay
      // available.
      writeGate: () => ({
        allowed:
          !isHostedWritePaused(getSyncEntitlement(scope.backendId, scope.accountId)) &&
          keyRotationBlockedScopeKey !== runtimeScopeKey(scope),
      }),
      rpc: cycleRpc,
      guard,
    });
    if (!guard()) return false;
    const automaticTrustChanged = identity?.bound
      ? applyAutomaticAuthenticatedTrust(scope, fields.enrollmentId, trustSnapshot, guard)
      : false;
    lastError = null;
    if (guard()) {
      // Rotation reports ride the same cadence — a finished rotation is
      // never left to a manual refresh.
      await flushRotationReports(scope).catch(() => undefined);
      // Only a local recovery root can refresh the opaque bundle. Devices
      // with a root still verify the live envelope after pairing or rotation.
      if (guard() && currentRecoveryId(scope) !== null)
        await refreshDeviceRecovery().catch(() => undefined);
      if (!oneShot && guard()) await serviceDashboardGrants(scope, guard).catch(() => undefined);
    }
    if (automaticTrustChanged && guard()) {
      // Trust was recorded after this cycle's push phase. Kick one bounded
      // follow-up so a newly-created recipient wrap reaches the backend now.
      const followupGeneration = generation;
      setTimeout(() => {
        if (followupGeneration === runtimeGeneration && isSyncEnabled()) {
          void requestSync().catch(() => undefined);
        }
      }, 0).unref?.();
    }
    return guard();
  } catch (error) {
    if (!guard()) return false;
    lastError = error instanceof Error ? error.message : String(error);
    if (
      (error instanceof SyncEngineError || error instanceof BackendRpcError) &&
      error.code === 'unauthenticated' &&
      !error.retryable
    ) {
      // An access-token rejection alone is not evidence the device was revoked.
      // Rotation reconnects the live channel, whose hello drives catch-up.
      await runSessionRefresh(true);
      const renewed = runtimeAccessToken();
      if (generation === runtimeGeneration && renewed !== null && renewed !== token) return false;
    }
    throw error;
  }
}

export function onBackendDisconnected(): void {
  advanceRuntimeGeneration('sync-toggle');
  stopMeshNetworkMonitoring();
  stopPolling();
  teardownLiveChannel();
  meshHostPool?.stop();
  configureMeshManagedEndpointLifecycle(null);
  meshWorkerOnSyncGone();
  remoteChatOnGone();
  stopHandoffRecovery();
  meshObserverOnGone();
  syncLocalMeshHostListener();
}

/**
 * OS sleep/wake hook (index.ts wires `powerMonitor.on('resume')` here): the
 * socket may have died silently while suspended, so reconnect and kick a
 * catch-up cycle. Generation-fenced inside like any other trigger.
 */
export function onSystemResume(): void {
  if (sessionExpired || deferForRefresh('wake')) return;
  if (
    resumeTimer !== null ||
    (offlineResume !== null &&
      offlineResume.storageGeneration === credentialStorageGeneration &&
      (reconnectTimer !== null || performance.now() - offlineResume.startedAt < RESUME_WINDOW_MS))
  ) {
    // Unlock and wake can arrive again during the replacement handshake.
    // Check for a newly changed interface without repeating the same pass.
    meshNetworkMonitor?.sampleNow();
    return;
  }
  if (isSyncEnabled()) {
    if (syncCredentialIssue()) return;
    if (sessionRefreshDue()) {
      // After sleep the wake event may beat the refresh timer. Let the
      // rotation own catch-up instead of also awaiting it in requestSync.
      afterRefresh.add('wake');
      void runSessionRefresh();
      return;
    }
    startMeshNetworkMonitoring();
    meshNetworkMonitor?.sampleNow(true);
    connectLiveChannel();
    void requestSync().catch(() => undefined);
  } else {
    kickKeyringOnboardingPoll();
  }
}

function startKeyringOnboardingPoll(): void {
  if (sessionExpired || isExecutionWorker()) return;
  if (isSyncEnabled()) {
    stopKeyringOnboardingPoll();
    return;
  }
  if (keyringOnboardingTimer !== null || keyringOnboardingRunning) return;
  keyringOnboardingAttempt = 0;
  void runKeyringOnboardingCycle();
}

function kickKeyringOnboardingPoll(): void {
  if (sessionExpired || isSyncEnabled() || keyringOnboardingRunning) return;
  if (Date.now() - lastKeyringOnboardingAttemptAt < 30_000) return;
  if (keyringOnboardingTimer !== null) {
    clearTimeout(keyringOnboardingTimer);
    keyringOnboardingTimer = null;
  }
  void runKeyringOnboardingCycle();
}

function scheduleKeyringOnboardingPoll(): void {
  if (
    sessionExpired ||
    isSyncEnabled() ||
    keyringOnboardingTimer !== null ||
    auth?.getPublicSnapshot().state !== 'signed-in'
  ) {
    return;
  }
  const delay = Math.min(
    KEYRING_ONBOARDING_MAX_MS,
    KEYRING_ONBOARDING_MIN_MS * 2 ** Math.min(keyringOnboardingAttempt, 4),
  );
  keyringOnboardingAttempt += 1;
  keyringOnboardingTimer = setTimeout(() => {
    keyringOnboardingTimer = null;
    void runKeyringOnboardingCycle();
  }, delay);
  keyringOnboardingTimer.unref?.();
}

function stopKeyringOnboardingPoll(): void {
  if (keyringOnboardingTimer !== null) {
    clearTimeout(keyringOnboardingTimer);
    keyringOnboardingTimer = null;
  }
  keyringOnboardingAttempt = 0;
}

/**
 * Bounded fallback: the live channel drives prompt sync; this timer only
 * guarantees eventual progress (and reconnect attempts) when the socket is
 * down, dropping to a slow safety-net cadence while it is live.
 */
function armFallbackPoll(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (liveState === 'live' || !isSyncEnabled()) return;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    if (!isSyncEnabled()) return;
    if (reconnectTimer === null) connectLiveChannel();
    void requestSync()
      .catch(() => {
        // lastError is recorded inside requestSync.
      })
      .finally(armFallbackPoll);
  }, boundedFallbackDelay());
  pollTimer.unref?.();
}

function armDashboardCommandPump(): void {
  stopDashboardCommandPump();
  if (!isSyncEnabled() || meshHostPool?.statuses().some((host) => host.state === 'live')) return;
  dashboardCommandPumpTimer = setTimeout(() => {
    dashboardCommandPumpTimer = null;
    if (!isSyncEnabled() || meshHostPool?.statuses().some((host) => host.state === 'live')) return;
    const scope = currentScope();
    if (scope === null) {
      armDashboardCommandPump();
      return;
    }
    const generation = runtimeGeneration;
    void pumpBrowserWorkspaceCommands(
      scope,
      () => generation === runtimeGeneration && isSyncEnabled(),
    )
      .catch(() => undefined)
      .finally(armDashboardCommandPump);
  }, boundedFallbackDelay());
  dashboardCommandPumpTimer.unref?.();
}

function boundedFallbackDelay(): number {
  return FALLBACK_MIN_MS + Math.floor(Math.random() * (FALLBACK_MAX_MS - FALLBACK_MIN_MS + 1));
}

function stopDashboardCommandPump(): void {
  if (dashboardCommandPumpTimer === null) return;
  clearTimeout(dashboardCommandPumpTimer);
  dashboardCommandPumpTimer = null;
}

function stopPolling(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  stopDashboardCommandPump();
  stopKeyringOnboardingPoll();
}

/**
 * Opens the live socket for the current backend+session. The socket carries
 * only acceleration hints (`sync.invalidate`, `auth.expiring`, `gap`); any
 * frame triggers a generation-fenced `requestSync`, and loss of the channel
 * schedules a full-jitter reconnect while the fallback poll keeps progress.
 */
function connectLiveChannel(): void {
  if (oneShot || !isSyncEnabled()) {
    return;
  }
  if (liveSocket !== null) {
    if (liveSocketGeneration === runtimeGeneration) {
      return;
    }
    // A generation bump (re-enable, sign-out race) superseded this socket
    // mid-handshake — its hello would be fenced out at the frame handler,
    // stranding the channel in 'connecting' forever. Retire and redial.
    const stale = liveSocket;
    liveSocket = null;
    liveSocketGeneration = -1;
    stale.close(1000, 'superseded generation');
  }
  // A response lost after rotation leaves the old bearer unusable. Keep
  // one dial reserved through the existing retry, including wake events.
  if (waitingForRefresh()) {
    clearLiveReconnect();
    afterRefresh.add('dial');
    return;
  }
  const backend = getActiveBackend();
  const fields = auth?.getSessionScopeFields() ?? null;
  const token = runtimeAccessToken();
  if (!backend || token === null || !sessionBoundToBackend(backend, fields)) {
    liveState = 'offline';
    return;
  }
  const paths = resolveBackendPaths(backend.baseUrl, backend.descriptor, {
    allowLoopbackHttp: shouldAllowLoopbackHttp(backend.baseUrl),
  });
  // An explicit resume or re-enable supersedes a pending reconnect.
  clearLiveReconnect();
  const generation = runtimeGeneration;
  liveState = 'connecting';
  let socket: BackendSocket;
  try {
    socket = openSocket({ socketUrl: paths.socketUrl }, token, {
      liveFrameBytes: backend.descriptor.limits?.liveFrameBytes,
      ...(createSocketOverride === undefined ? {} : { createSocket: createSocketOverride }),
    });
  } catch {
    liveState = 'offline';
    scheduleLiveReconnect(generation);
    return;
  }
  liveSocket = socket;
  if (offlineResume?.socket === null) offlineResume.socket = socket;
  liveSocketGeneration = generation;
  liveSince = null;
  socket.onFrame((frame) => {
    if (generation !== runtimeGeneration || socket !== liveSocket) {
      return;
    }
    switch (frame.type) {
      case 'hello': {
        liveState = 'live';
        liveSince ??= Date.now();
        // Limit reuse to the brief reauthentication window. A long outage
        // still deserves a complete read even if a server coalesced hints.
        const fallback =
          offlineResume?.socket === socket &&
          offlineResume.storageGeneration === credentialStorageGeneration &&
          performance.now() - offlineResume.startedAt < RESUME_WINDOW_MS
            ? offlineResume
            : null;
        offlineResume = null;
        const unchanged = meshViews.connected(frame.meshViews, fallback !== null);
        armFallbackPoll();
        if (isExecutionWorker()) {
          meshWorkerOnSyncReady();
          void requestSync().catch(() => undefined);
          break;
        }
        const resumed = clearResumeTimer();
        if (unchanged && fallback !== null) {
          // Observers still need the new socket, even when the views are current.
          meshNetworkMonitor?.sampleNow();
          meshObserverOnLive();
          maybeRefreshHostedEntitlement();
          void reconcileLateHello(generation, fallback).catch(() => undefined);
          break;
        }
        if (resumed && unchanged) meshViews.invalidate(['devices', 'jobs', 'handoffs']);
        if (resumed || !unchanged || meshHostPool?.hasActiveDemand()) meshHostPool?.start();
        startMeshNetworkMonitoring();
        // Discovery already ran for this reconnect. Only a changed interface
        // set should trigger another pass; system resume still forces one.
        meshNetworkMonitor?.sampleNow();
        syncLocalMeshHostListener();
        // Catch up anything missed while the channel was down.
        meshWorkerOnSyncReady();
        remoteChatOnReady();
        startHandoffRecovery(resumed || !unchanged);
        if (resumed || !unchanged)
          void reconcileHandoffsWhenReady().catch((error: unknown) => {
            console.warn('[Sync] Handoff recovery will retry on reconnect:', error);
          });
        meshObserverOnLive();
        maybeRefreshHostedEntitlement();
        void requestSync().catch(() => undefined);
        break;
      }
      case 'sync.invalidate':
        if (isExecutionWorker()) break;
        // Data watermarks and job deliveries carry no host routing changes.
        // Discovery has dedicated hints and a periodic refresh while in use.
        void requestSync().catch(() => undefined);
        break;
      case 'job.available':
        void handleJobAvailable(frame.jobId).catch(() => undefined);
        break;
      case 'mesh.views-changed':
        meshViews.changed(frame);
        if (frame.areas.includes('handoffs')) startHandoffRecovery(true);
        break;
      case 'worker.available':
      case 'machine.routes-changed':
        meshViews.invalidate(['devices']);
        void meshHostPool?.refresh().catch(() => undefined);
        break;
      case 'activity':
        notifyMeshWorkerAttemptEvent(frame.attemptId);
        handleActivityFrame(frame);
        break;
      case 'gap':
        // Attempt-stream gap — the observer replays the durable journal.
        notifyMeshWorkerAttemptEvent(frame.attemptId);
        handleGapFrame(frame);
        break;
      case 'auth.expiring':
        void runSessionRefresh();
        break;
      case 'error':
        if (handleObserverError(frame)) break;
        lastError = frame.message;
        if (frame.retryable) {
          socket.close();
        } else {
          socket.close(1008, 'backend error frame');
        }
        break;
      default:
        break;
    }
  });
  socket.onClose(() => {
    onLiveClosed(generation, socket);
  });
  socket.onError(() => {
    // The close event that follows drives the reconnect path.
  });
  socket.onProtocolError(() => {
    // openSocket already closed the transport; the close event drives it.
  });
}

function retireLiveSocket(): void {
  offlineResume = null;
  // A hello immediately followed by a close must not repeat the entire
  // account catch-up every second. Rotation retires a healthy socket too.
  if (liveSince !== null && Date.now() - liveSince >= RECONNECT_MAX_MS) reconnectAttempt = 0;
  liveSince = null;
  liveSocket = null;
  liveSocketGeneration = -1;
  liveState = 'offline';
}

function onLiveClosed(generation: number, socket: BackendSocket): void {
  if (liveSocket !== socket) {
    return; // stale close event from a replaced socket
  }
  retireLiveSocket();
  meshViews.disconnected();
  if (generation !== runtimeGeneration) {
    return;
  }
  armFallbackPoll();
  scheduleLiveReconnect(generation);
}

function scheduleLiveReconnect(generation: number): void {
  if (reconnectTimer !== null || !isSyncEnabled()) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (generation !== runtimeGeneration) {
      return;
    }
    connectLiveChannel();
  }, computeReconnectDelayMs(reconnectAttempt));
  reconnectAttempt += 1;
}

/** Re-auth the socket after a credential rotation. */
function reconnectLiveChannel(): void {
  const socket = liveSocket;
  // The pending dial reads the current token when it fires. There is no
  // live session to rotate and no reason to bypass its backoff.
  if (socket === null && (reconnectTimer !== null || afterRefresh.has('dial'))) return;
  retireLiveSocket();
  meshViews.rotating();
  socket?.close(1000, 'credential rotation');
  connectLiveChannel();
}

function clearLiveReconnect(): void {
  afterRefresh.delete('dial');
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function teardownLiveChannel(): void {
  clearResumeTimer();
  clearLiveReconnect();
  reconnectAttempt = 0;
  const socket = liveSocket;
  retireLiveSocket();
  meshViews.disconnected();
  // onLiveClosed ignores this close: liveSocket is already null.
  socket?.close(1000, 'sync disabled');
}

let handoffReconciliationInFlight: Promise<boolean> | null = null;
function reconcileHandoffsWhenReady(reason: 'ready' | 'timer' = 'ready'): Promise<boolean> {
  if (handoffReconciliationInFlight !== null) return handoffReconciliationInFlight;
  const generation = runtimeGeneration;
  const pass = reconcileHandoffsOnBoot(reason)
    .then((progressed) => {
      // A hint can supersede a timer while the read is pending. Ownership may
      // still have changed after the view last read its local mirror.
      if (progressed && generation === runtimeGeneration) meshViews.invalidate(['handoffs']);
      return progressed;
    })
    .finally(() => {
      if (handoffReconciliationInFlight === pass) handoffReconciliationInFlight = null;
    });
  handoffReconciliationInFlight = pass;
  return pass;
}

let handoffRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let idleHandoffPasses = 0;
let handoffRecoveryDue = 0;
let handoffRecoveryGeneration = 0;
function startHandoffRecovery(changed = false): void {
  if (meshNetworkBlocked || sessionExpired) return;
  if (!changed && handoffRecoveryTimer !== null) return;
  const delay = Math.min(
    15 * 60_000,
    boundedFallbackDelay() * 2 ** (changed ? 0 : idleHandoffPasses),
  );
  const due = performance.now() + delay;
  // Hints can wake a backed-off transfer, but a busy account must never keep
  // moving the first pending check later.
  if (changed) {
    idleHandoffPasses = 0;
    if (handoffRecoveryTimer !== null && handoffRecoveryDue <= due) return;
    stopHandoffRecovery();
  }
  if (!hasPendingHandoffRecovery()) return;
  const generation = handoffRecoveryGeneration;
  handoffRecoveryDue = due;
  handoffRecoveryTimer = setTimeout(() => {
    handoffRecoveryTimer = null;
    void reconcileHandoffsWhenReady('timer')
      .catch((error: unknown) => {
        console.warn('[Sync] Handoff recovery will retry:', error);
        return false;
      })
      .then((progressed) => {
        if (generation !== handoffRecoveryGeneration) return;
        idleHandoffPasses = progressed ? 0 : Math.min(6, idleHandoffPasses + 1);
        startHandoffRecovery();
      });
  }, delay);
  handoffRecoveryTimer.unref?.();
}

function hasPendingHandoffRecovery(): boolean {
  const scope = currentScope();
  const enrollmentId = auth?.getSessionScopeFields()?.enrollmentId;
  return !!scope && !!enrollmentId && hasAutomaticHandoffRecovery(scope, enrollmentId);
}

function stopHandoffRecovery(): void {
  handoffRecoveryGeneration++;
  idleHandoffPasses = 0;
  if (handoffRecoveryTimer === null) return;
  clearTimeout(handoffRecoveryTimer);
  handoffRecoveryTimer = null;
}
