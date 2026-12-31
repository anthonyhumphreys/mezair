import { recentPickups } from './companion-pickups.js';
import { sendJson } from './companion-json.js';
import { conditionalQuery, historyResponse, snapshotResponse } from './mesh-companion-reads.js';
import { cachedWorkItemRows } from './workitem-context.service.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  createReadStream,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import QRCode from 'qrcode';
import type {
  AgentProvider,
  CarPlayApprovalRequest,
  CarPlayDriveSnapshot,
  DriveVoiceStatus,
  CarPlayNoteRequest,
  CarPlaySessionSummary,
  ChatAttachment,
  ChatAttachmentInput,
  Citation,
  ChatFileMentionSearchResult,
  ChatMessage,
  CodexEvent,
  ChatThread,
  CodexMode,
  CodexRegisteredSkill,
  CodexSession,
  CompanionEnrollmentPolicy,
  CompanionPolicyState,
  CompanionPolicyTier,
  MobileChatAnswer,
  MobileChatThreadSummary,
  MobileCompanionAdvertisedAddress,
  MobileCompanionClientType,
  MobileCompanionDevice,
  MobileCompanionNotification,
  MobileCompanionStatus,
  MobileQuickAction,
  MobileOverview,
  MobilePairingPayload,
  MobilePairingTicket,
  MobileSendChatMessageInput,
  MobileStartChatInput,
  MobileStartChatResult,
  MobileWorkQueueItem,
  MobileWorkItemSummary,
  MobileWorkspaceChallenge,
  MobileWorkspaceHealth,
  MobileWorkspaceSignal,
  MobileWorkspaceSignalDetail,
  MobileWorkflowDigest,
  RaycastCompanionToken,
} from '../../shared/types.js';
import {
  buildApprovalPolicy,
  isCarPlayActionAllowed,
  isCarPlayApprovable,
} from '../../shared/companion-policy.js';
import { getDb } from '../db/database.js';
import { AntigravityModelError } from './acp-models.js';
import {
  clearCompanionAuthCaches,
  registerCompanionAuthCacheInvalidator,
} from './companion-auth-cache.service.js';
import { getSettings } from './settings.service.js';
import { getWorkspace, listWorkspaces } from './workspace.service.js';
import { emitCompanionEvent, onCompanionEvent } from './companion-events.service.js';
import {
  assertCodexSessionScope,
  resolvePersonaCodexPolicy,
  followUpTurn,
  getCodexSession,
  getCodexSessionModel,
  hasActiveThreadSession,
  interruptTurn,
  listActiveCodexSessions,
  listPendingApprovalRequests,
  resolveApproval,
  sendMessage,
  startSession,
  stopSessionAndWait,
} from './codex-session.service.js';
import {
  listCompanionProviders,
  refreshCompanionProviders,
  resolveCompanionProvider,
} from './local-agent-providers.service.js';
import { listCompanionQuestions, answerCompanionQuestion } from './companion-questions.js';
import { authorizeCompanionWorkspace, WorkspaceTrustRequired } from './workspace-trust.js';
import { resolveReviewRepairPaths } from './change-review.service.js';
import { constrainPermissionMode } from '../../../cloud/contract/permissions.js';
import {
  isAcpAgentProvider,
  isAgentProvider,
  isLocalChatOnlyProvider,
  agentProviderLabel,
} from '../../shared/agent-providers.js';
import {
  defaultModelForProvider,
  parseThreadModelSelection,
  type ThreadModelSelection,
} from '../../shared/model-selection.js';
import { prepareChatAttachments } from './chat-attachment.service.js';
import { searchChatFileMentions } from './chat-file-mention.service.js';
import {
  createChatSession,
  createChatThread,
  deleteChatThread,
  findChatAttachment,
  findChatAttachmentThreadIds,
  getChatThread,
  getChatThreadAccessCeiling,
  getChatThreadAccessLimit,
  getWorkspaceAccessLimit,
  hasDesktopReportedAccess,
  getChatThreadProviderBinding,
  loadConversationHistory,
  saveChatEntry,
  updateChatThread,
} from './chat-persistence.service.js';
import { getCodexRegistrySnapshot } from './codex-registry.service.js';
import {
  createWorkspaceNote,
  listWorkspaceNotes,
  saveConfirmedDriveNote,
} from './workspace-notes.service.js';
import { listAgentRuns } from './agent-run.service.js';
import { isAutomationDaemonMode } from './automation-daemon.service.js';
import {
  getItem as getLifecycleItem,
  listItems as listLifecycleItems,
} from './lifecycle.service.js';
import {
  attestDeviceAccessToken,
  activeSyncScope,
  getRuntimeStatus,
  companionAdvertisementScopeKey,
  publishCompanionAdvertisement,
} from './sync-runtime.service.js';
import {
  getDashboardGrantMachineSessionContext,
  isDashboardGrantMachineOriginApproved,
  createDashboardMachineBootstrapHostProof,
  refreshDashboardGrantMachineSession,
  verifyDashboardMachineBootstrapProof,
} from './dashboard-grant.service.js';
import { isMeshMachineEndpointEnabled } from './mesh-machine-endpoint.service.js';
import { BackendRpcError } from './sync-backend-client.service.js';
import {
  getMeshManagedConnectorStatus,
  startManagedEndpointForHost,
  stopManagedEndpointForHost,
  type ManagedHostEndpointResult,
} from './mesh-managed-connector.service.js';
import {
  createMeshHostSessionService,
  registerMeshHostSessionService,
  type MeshHostDashboardContext,
  type MeshHostSessionService,
} from './mesh-host-session.service.js';
import { MeshHostSessionServer } from './mesh-host-session-server.service.js';
import { buildCompanionAdvertisementPayload } from './mobile-companion-advertisement.js';
import {
  LatestMeshAdvertisementPublisher,
  meshAdvertisedInterfaces,
} from './mesh-network.service.js';
import { setMeshMachineHostStatus } from './mesh-host-status.service.js';
import {
  beginMeshCompanionAttachmentUpload,
  claimMeshCompanionAttachmentReferences,
  cleanupMeshCompanionAttachmentUploads,
  expireMeshCompanionAttachmentUploads,
  finishMeshCompanionAttachmentUpload,
  registerMeshCompanionPreparedAttachments,
  writeMeshCompanionAttachmentChunk,
  MESH_COMPANION_ATTACHMENT_CHUNK_BYTES,
  type MeshCompanionAttachmentContext,
  type MeshCompanionAttachmentReference,
} from './mesh-companion-attachment-upload.service.js';
import type { CompanionEndpoint } from '../../../cloud/contract/companion.js';
import {
  MESH_MACHINE_CAPABILITIES,
  MESH_MACHINE_OPERATIONS,
  MESH_MACHINE_PROTOCOL_VERSION,
  MESH_MACHINE_ROUTE_PATHS,
  type MeshMachineAdvertisedEndpoint,
  type MeshMachineSessionPrincipal,
} from '../../../cloud/contract/machine.js';
import type { SyncScope } from '../../shared/sync-mesh.js';

export { MESH_COMPANION_ATTACHMENT_CHUNK_BYTES };

interface MobileCompanionSettingsRow {
  enabled: number;
  host: string;
  port: number;
  instance_id: string;
}

interface MobileCompanionDeviceRow {
  id: string;
  name: string;
  client_type?: MobileCompanionClientType;
  token_hash: string;
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
}

// ---- MOB-01 enrollment attestation + per-enrollment policy -------------
// Two credential kinds reach this server: legacy paired-device bearer
// tokens (mobile_companion_devices) and account device-session access
// tokens. The latter are attested through the backend (`session.attest`)
// and authorized by the per-enrollment policy table — enrollment proves
// identity, the host decides authority (auto-authenticate ≠
// auto-authorize).

interface CompanionEnrollmentPolicyRow {
  enrollment_id: string;
  account_id: string;
  display_name: string | null;
  tier: CompanionPolicyState;
  first_seen_at: string;
  decided_at: string | null;
  updated_at: string;
}

type CompanionRequestAuth =
  | { kind: 'paired'; device: MobileCompanionDeviceRow }
  | { kind: 'enrollment'; enrollmentId: string; accountId: string; tier: CompanionPolicyTier };

type CompanionAuthResult =
  | { ok: true; auth: CompanionRequestAuth }
  | { ok: false; status: number; error: string; enrollmentId?: string };

const TIER_RANK: Record<CompanionPolicyTier, number> = { observe: 1, approve: 2, steer: 3 };
const ATTEST_POSITIVE_TTL_MS = 60_000;
const ATTEST_NEGATIVE_TTL_MS = 15_000;
const EVENT_STREAM_TICKET_TTL_MS = 15_000;
const EVENT_STREAM_TICKET_MAX = 256;
const MESH_ATTACHMENT_READ_CHUNK_MAX_BYTES = 256 * 1024;
const MESH_ATTACHMENT_PREPARE_MAX_DATA_URL_CHARS = 350 * 1024;
const MESH_ATTACHMENT_MAX_COUNT = 10;
const MESH_FILE_MENTION_MAX_BYTES = 25 * 1024 * 1024;
const MESH_FILE_MENTION_MAX_TOTAL_BYTES = 75 * 1024 * 1024;
const MESH_FILE_MENTION_COPY_CHUNK_BYTES = 256 * 1024;
const MESH_FILE_MENTION_DIRECTORY = '.mesh-file-mentions';
const EXPO_WEB_PORT = '8081';
const attestCache = new Map<
  string,
  {
    enrollmentId: string | null;
    accountId: string;
    authExpiresAt: string | null;
    expiresAt: number;
  }
>();
const eventStreamTickets = new Map<
  string,
  { auth: CompanionRequestAuth; authExpiresAt: string | null; expiresAt: number }
>();
registerCompanionAuthCacheInvalidator(() => {
  attestCache.clear();
  eventStreamTickets.clear();
});

interface ChatThreadRow {
  attention_state: MobileChatThreadSummary['attentionState'];
  attention_updated_at: string | null;
  model_selection_json: string | null;
  id: string;
  workspace_id: string | null;
  persona_id: string;
  title: string;
  repo_ids_json: string | null;
  updated_at: string;
  last_message_at: string | null;
  preview: string | null;
  message_count: number;
  provider: string | null;
  external: number;
}

interface CompanionReviewItemRow {
  id: string;
  workspace_id: string | null;
  session_id: string | null;
  request_key: string | null;
  title: string;
  summary: string;
  requested_action: string;
  risk: CarPlayApprovalRequest['risk'];
  surface: string;
  status: string;
  created_at: string;
  updated_at: string;
}

interface MobileReviewFindingRow {
  id: string;
  review_id: string;
  repo_id: string;
  repo_name: string | null;
  severity: string;
  category: string;
  file_path: string | null;
  description: string;
  started_at: string;
}

interface MobileReviewFindingDetailRow extends MobileReviewFindingRow {
  line_start: number | null;
  line_end: number | null;
  suggestion: string | null;
  work_item_id: string | null;
  pr_comment_url: string | null;
  pr_commented_at: string | null;
  review_mode: string;
  review_scope_type: string;
  review_scope_ref: string | null;
  review_status: string;
  review_summary: string | null;
  verification_status: string | null;
  verification_summary: string | null;
  completed_at: string | null;
}

interface MobileSecurityFindingRow {
  id: string;
  audit_id: string;
  repo_id: string;
  repo_name: string | null;
  severity: string;
  category: string;
  affected_files: string | null;
  description: string;
  started_at: string;
}

interface MobileSecurityFindingDetailRow extends MobileSecurityFindingRow {
  owasp_ref: string | null;
  cwe_ref: string | null;
  remediation: string | null;
  work_item_id: string | null;
  audit_scope: string;
  audit_status: string;
  audit_summary: string | null;
  model_version: string | null;
  completed_at: string | null;
}

interface PairingTicketState {
  ticket: string;
  expiresAt: string;
}

const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_PORT = 47631;
const PAIRING_TTL_MS = 5 * 60 * 1000;

const QUICK_ACTIONS: MobileQuickAction[] = [
  {
    id: 'status-sweep',
    title: 'Status sweep',
    subtitle: 'Summarise active work, blockers, approvals, and the next best move.',
    personaId: 'coder',
    tone: 'blue',
    requiresActiveWorkspace: true,
    prompt:
      'Give me a concise status sweep for this workspace. Cover active work, likely blockers, pending approvals, test/build risk, and the next best action. Be specific and avoid generic advice.',
  },
  {
    id: 'review-diff',
    title: 'Code review',
    subtitle: 'Look for correctness, regressions, security, accessibility, and missing tests.',
    personaId: 'reviewer',
    tone: 'amber',
    requiresActiveWorkspace: true,
    prompt:
      'Review the current workspace changes. Prioritise correctness, regressions, security, data integrity, accessibility, and missing tests. Lead with findings and cite files where possible.',
  },
  {
    id: 'security-sweep',
    title: 'Security sweep',
    subtitle: 'Check auth, secrets, command risk, dependency exposure, and unsafe data paths.',
    personaId: 'security',
    tone: 'red',
    requiresActiveWorkspace: true,
    prompt:
      'Do a focused security sweep of the current workspace changes. Prioritise auth, data exposure, command execution, secrets, dependency risk, unsafe file access, and production blast radius. Lead with concrete findings and cite files.',
  },
  {
    id: 'work-items',
    title: 'Work items',
    subtitle: 'Turn the current repo state into clear next tasks and blockers.',
    personaId: 'planner',
    tone: 'purple',
    requiresActiveWorkspace: true,
    prompt:
      'Triage the current workspace into actionable work items. Identify what is in progress, what is blocked, what needs review, and the next smallest useful tasks. Keep it concrete and local to this workspace.',
  },
  {
    id: 'test-hunt',
    title: 'Find missing tests',
    subtitle: 'Identify the smallest useful test pass before this work ships.',
    personaId: 'coder',
    tone: 'green',
    requiresActiveWorkspace: true,
    prompt:
      'Find the most important missing tests for the current workspace changes. Suggest focused tests that would catch real regressions, and call out the narrowest useful commands to run.',
  },
  {
    id: 'ship-handoff',
    title: 'Ship handoff',
    subtitle: 'Create a tight handoff with changed behaviour, verification, and residual risk.',
    personaId: 'docs',
    tone: 'purple',
    requiresActiveWorkspace: true,
    prompt:
      'Prepare a tight engineering handoff for the current workspace. Include what changed, how to verify it, known risks, follow-ups, and any commands that should be run before shipping.',
  },
];

let server: Server | null = null;
let serverRunning = false;
let serverError: string | null = null;
let meshHostEndpointGeneration: string | null = null;
let managedEligibleGeneration: string | null = null;
let managedRetryDelayMs = 0;
let managedRetryAt = 0;
let meshHostIdentityKey: string | null = null;
let meshHostIdentity: {
  hostEnrollmentId: string;
  machineId: string;
  endpointGeneration: string;
} | null = null;
let meshHostSessionService: MeshHostSessionService | null = null;
let unregisterMeshHostSessionService: (() => void) | null = null;
let meshHostPrivateServer: MeshHostSessionServer | null = null;
let meshHostManagedServer: MeshHostSessionServer | null = null;
let meshManagedIngressServer: Server | null = null;
let meshManagedReservation: ManagedHostEndpointResult['reservation'];
let meshManagedOrigin: string | null = null;
let meshHostBindFailed = false;
let meshHostLifecycleTimer: ReturnType<typeof setInterval> | null = null;
let meshHostLifecyclePromise: Promise<void> | null = null;
let meshAttachmentUploadCleanupComplete = false;
const pairingTickets = new Map<string, PairingTicketState>();
const recentNotifications: MobileCompanionNotification[] = [];

interface MeshHostOwner {
  scope: SyncScope;
  hostEnrollmentId: string;
  machineId: string;
  identityKey: string;
}

// A prior enrollment can still own the installation ID after signing in again.
// Leave its record and the QR identity alone. Reuse the same alternate ID on
// each confirmed conflict, without rotating identities on transient errors.
let conflictedOwner: string | null = null;

function meshOwnerKey(scope: SyncScope, enrollmentId: string, instanceId: string): string {
  return JSON.stringify([scope.backendId, scope.accountId, enrollmentId, instanceId]);
}

function currentMeshHostOwner(): MeshHostOwner | null {
  const scope = activeSyncScope();
  const { auth, sessionExpired } = getRuntimeStatus();
  if (
    sessionExpired ||
    scope === null ||
    auth.state !== 'signed-in' ||
    auth.accountId === null ||
    auth.enrollmentId === null ||
    auth.accountId !== scope.accountId
  )
    return null;
  const instanceId = ensureMobileCompanionSettings().instance_id;
  const ownerKey = meshOwnerKey(scope, auth.enrollmentId, instanceId);
  const machineId =
    conflictedOwner === ownerKey ? createHash('sha256').update(ownerKey).digest('hex') : instanceId;
  return {
    scope,
    hostEnrollmentId: auth.enrollmentId,
    machineId,
    identityKey: JSON.stringify({
      backendId: scope.backendId,
      accountId: scope.accountId,
      datasetEpoch: scope.datasetEpoch,
      hostEnrollmentId: auth.enrollmentId,
      machineId,
    }),
  };
}

function activeMeshHostScope(identityKey: string): SyncScope | null {
  const owner = currentMeshHostOwner();
  return owner?.identityKey === identityKey ? owner.scope : null;
}

function dashboardSessionContext(
  scope: SyncScope,
  grantId: string,
): MeshHostDashboardContext | null {
  const grant = getDashboardGrantMachineSessionContext(scope, grantId);
  if (grant === null) return null;
  return {
    accountId: grant.accountId,
    sourceBrowserId: grant.sourceBrowserId,
    grantId: grant.grantId,
    ...(grant.trustId === undefined ? {} : { trustId: grant.trustId }),
    origin: grant.origin,
    workspaceIds: [...grant.workspaceIds],
    repositoryIds: [...grant.repositoryIds],
    scopes: [...grant.scopes],
    sessionScope: {
      workspaceIds: [...grant.sessionScope.workspaceIds],
      repositoryIds: [...grant.sessionScope.repositoryIds],
      scopes: [...grant.sessionScope.scopes],
      operations: [...grant.sessionScope.operations],
    },
    expiresAt: grant.expiresAt,
  };
}

function refreshMeshHostStatus(): void {
  const settings = ensureMobileCompanionSettings();
  const enabled = isMeshMachineEndpointEnabled();
  const owner = currentMeshHostOwner();
  const identityIsCurrent = owner !== null && owner.identityKey === meshHostIdentityKey;
  const state = !enabled
    ? 'disabled'
    : owner === null
      ? 'offline'
      : meshHostBindFailed
        ? 'bind-error'
        : serverRunning && meshHostPrivateServer !== null && identityIsCurrent
          ? 'listening'
          : 'starting';
  setMeshMachineHostStatus({
    enabled,
    running: state === 'listening',
    state,
    ...(meshHostBindFailed ? { lastErrorCode: 'listener-bind-failed' } : {}),
    machineId: meshHostIdentity?.machineId ?? settings.instance_id,
    endpointGeneration: meshHostIdentity?.endpointGeneration ?? null,
    protocolVersion: MESH_MACHINE_PROTOCOL_VERSION,
    capabilities: [...MESH_MACHINE_CAPABILITIES],
    activeSessions: meshHostSessionService?.activeSessionCount() ?? 0,
    managedOrigin: meshManagedOrigin,
  });
}

function makeMeshHostSessionServer(
  service: MeshHostSessionService,
  ingress: { kind: 'private' } | { kind: 'managed'; allowedHost: string },
): MeshHostSessionServer {
  return new MeshHostSessionServer({
    sessions: service,
    enabled: isMeshMachineEndpointEnabled,
    ingress,
    isOriginApproved: (origin) => {
      const owner = currentMeshHostOwner();
      const scope = owner?.identityKey === meshHostIdentityKey ? owner.scope : null;
      return scope !== null && isDashboardGrantMachineOriginApproved(scope, origin);
    },
  });
}

async function syncMeshHostEndpointRuntime(): Promise<void> {
  if (meshHostLifecyclePromise !== null) {
    await meshHostLifecyclePromise;
    return;
  }
  const running = reconcileMeshHostEndpointRuntime();
  meshHostLifecyclePromise = running;
  try {
    await running;
  } finally {
    if (meshHostLifecyclePromise === running) meshHostLifecyclePromise = null;
  }
}

async function reconcileMeshHostEndpointRuntime(): Promise<void> {
  if (!serverRunning || !isMeshMachineEndpointEnabled()) {
    const hadMeshIdentity = meshHostIdentity !== null;
    await stopMeshHostEndpointRuntime();
    refreshMeshHostStatus();
    if (hadMeshIdentity) void advertiseCompanionPresence();
    return;
  }
  const owner = currentMeshHostOwner();
  if (owner === null) {
    const hadMeshIdentity = meshHostIdentity !== null;
    await stopMeshHostEndpointRuntime();
    refreshMeshHostStatus();
    if (hadMeshIdentity) void advertiseCompanionPresence();
    return;
  }
  let identityChanged = false;
  if (meshHostIdentityKey !== owner.identityKey || meshHostSessionService === null) {
    await stopMeshHostEndpointRuntime();
    meshHostEndpointGeneration = randomUUID();
    meshHostIdentityKey = owner.identityKey;
    meshHostIdentity = {
      hostEnrollmentId: owner.hostEnrollmentId,
      machineId: owner.machineId,
      endpointGeneration: meshHostEndpointGeneration,
    };
    identityChanged = true;
    meshHostSessionService = createMeshHostSessionService({
      identity: () => {
        if (meshHostIdentity === null) throw new Error('Mesh host identity is unavailable.');
        return meshHostIdentity;
      },
      activeScope: () => activeMeshHostScope(owner.identityKey),
      getDashboardContext: dashboardSessionContext,
      verifyDashboardProof: verifyDashboardMachineBootstrapProof,
      createDashboardHostProof: createDashboardMachineBootstrapHostProof,
      refreshDashboard: refreshDashboardGrantMachineSession,
    });
    unregisterMeshHostSessionService = registerMeshHostSessionService(meshHostSessionService);
    meshHostPrivateServer = makeMeshHostSessionServer(meshHostSessionService, { kind: 'private' });
  }

  // The broker needs the private host advertisement before it can allocate ingress.
  if (identityChanged) void advertiseCompanionPresence();
  const previousManagedOrigin = meshManagedOrigin;
  if (managedEligibleGeneration === null || managedEligibleGeneration !== meshHostEndpointGeneration) {
    if (meshManagedIngressServer !== null) await stopManagedMeshIngress();
  } else {
    if (meshManagedOrigin !== null && getMeshManagedConnectorStatus().state === 'error') {
      // Keep the port so a restarted connector can reuse its broker allocation.
      detachManagedHandler();
    }
    if (Date.now() >= managedRetryAt) {
      if (meshManagedOrigin === null) {
        await startManagedMeshIngress();
        // A successful spawn can still exit immediately. Reset the delay only
        // after the connector survives its retry window.
        managedRetryDelayMs = Math.min(10 * 60_000, managedRetryDelayMs * 2 || 30_000);
        managedRetryAt = Date.now() + managedRetryDelayMs;
      } else {
        managedRetryDelayMs = 0;
        managedRetryAt = 0;
      }
    }
  }
  refreshMeshHostStatus();
  if (previousManagedOrigin !== meshManagedOrigin) void advertiseCompanionPresence();
}

async function startManagedMeshIngress(): Promise<void> {
  const service = meshHostSessionService;
  const identity = meshHostIdentity;
  if (service === null || identity === null) return;
  const loopbackServer = meshManagedIngressServer ?? createServer((req, res) => {
    const handler = meshHostManagedServer;
    if (handler === null) {
      sendJson(res, 404, { error: 'Machine endpoint not found.' });
      return;
    }
    void handler.handleRequest(req, res).then((handled) => {
      if (!handled && !res.headersSent)
        sendJson(res, 404, { error: 'Machine endpoint not found.' });
    });
  });
  try {
    const address = loopbackServer.address();
    const port = address && typeof address !== 'string' ? address.port : await listenLoopback(loopbackServer);
    meshManagedIngressServer = loopbackServer;
    const assignment = await startManagedEndpointForHost({
      machineId: identity.machineId,
      endpointGeneration: identity.endpointGeneration,
      localOrigin: `http://127.0.0.1:${port}`,
      reservation: meshManagedReservation,
    });
    meshManagedReservation = assignment.reservation;
    if (assignment.status.state !== 'running' || assignment.managedOrigin === null) {
      // Keep the local port reserved without accepting managed traffic until
      // the broker can issue a credential for this specific generation.
      if (meshManagedReservation) return;
      await closeHttpServer(loopbackServer);
      meshManagedIngressServer = null;
      return;
    }
    const managed = new URL(assignment.managedOrigin);
    if (managed.protocol !== 'https:' || managed.username !== '' || managed.password !== '') {
      await stopManagedMeshIngress();
      return;
    }
    meshManagedOrigin = managed.origin;
    meshHostManagedServer = makeMeshHostSessionServer(service, {
      kind: 'managed',
      allowedHost: managed.hostname,
    });
    loopbackServer.on('upgrade', handleManagedUpgrade);
  } catch {
    if (meshManagedIngressServer === loopbackServer) await stopManagedMeshIngress();
    else await closeHttpServer(loopbackServer).catch(() => undefined);
  }
}

function handleManagedUpgrade(req: IncomingMessage, socket: import('node:net').Socket, head: Buffer): void {
  if (!meshHostManagedServer?.handleUpgrade(req, socket, head)) socket.destroy();
}

function detachManagedHandler(): void {
  meshManagedIngressServer?.removeListener('upgrade', handleManagedUpgrade);
  meshHostManagedServer?.dispose();
  meshHostManagedServer = null;
  meshManagedOrigin = null;
}

async function stopManagedMeshIngress(): Promise<void> {
  const previousIdentity = meshHostIdentity;
  if (previousIdentity !== null && meshManagedIngressServer !== null) {
    await stopManagedEndpointForHost({
      ...previousIdentity,
      allocationGeneration: meshManagedReservation?.allocationGeneration,
    }).catch(() => undefined);
  }
  meshManagedReservation = undefined;
  detachManagedHandler();
  const managedServer = meshManagedIngressServer;
  if (managedServer !== null) {
    meshManagedIngressServer = null;
    await closeHttpServer(managedServer);
  }
}

async function stopMeshHostEndpointRuntime(): Promise<void> {
  await stopManagedMeshIngress();
  managedEligibleGeneration = null;
  managedRetryDelayMs = 0;
  managedRetryAt = 0;
  meshHostPrivateServer?.dispose();
  meshHostPrivateServer = null;
  unregisterMeshHostSessionService?.();
  unregisterMeshHostSessionService = null;
  meshHostSessionService = null;
  meshHostIdentity = null;
  meshHostIdentityKey = null;
  meshHostEndpointGeneration = null;
}

async function listenLoopback(listener: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    listener.once('error', onError);
    listener.listen(0, '127.0.0.1', () => {
      listener.removeListener('error', onError);
      resolve();
    });
  });
  const address = listener.address();
  if (address === null || typeof address === 'string')
    throw new Error('Loopback listener did not bind.');
  return address.port;
}

async function closeHttpServer(listener: Server): Promise<void> {
  if (!listener.listening) return;
  await new Promise<void>((resolve) => {
    listener.close(() => resolve());
    listener.closeAllConnections();
  });
}

function startMeshHostLifecycleLoop(): void {
  if (!isMeshMachineEndpointEnabled() || meshHostLifecycleTimer !== null) return;
  void syncMeshHostEndpointRuntime();
  meshHostLifecycleTimer = setInterval(() => {
    expireMeshCompanionAttachmentUploads();
    void syncMeshHostEndpointRuntime();
  }, 15_000);
  meshHostLifecycleTimer.unref();
}

async function stopMeshHostLifecycleLoop(): Promise<void> {
  if (meshHostLifecycleTimer !== null) {
    clearInterval(meshHostLifecycleTimer);
    meshHostLifecycleTimer = null;
  }
  await stopMeshHostEndpointRuntime();
  refreshMeshHostStatus();
}

export async function getMobileCompanionStatus(): Promise<MobileCompanionStatus> {
  const settings = ensureMobileCompanionSettings();
  return buildStatus(settings);
}

export function saveMobileCompanionEnabled(enabled: boolean, port?: number): void {
  ensureMobileCompanionSettings();
  getDb()
    .prepare(
      `UPDATE mobile_companion_settings
       SET enabled = ?, port = COALESCE(?, port), updated_at = ?
       WHERE id = 1`,
    )
    .run(enabled ? 1 : 0, port ?? null, new Date().toISOString());
}

export async function setMobileCompanionEnabled(enabled: boolean): Promise<MobileCompanionStatus> {
  saveMobileCompanionEnabled(enabled);
  if (enabled) {
    await startMobileCompanionServer();
  } else if (isMeshMachineEndpointEnabled()) {
    await startMobileCompanionServer();
  } else {
    await stopMobileCompanionServer();
  }

  emitCompanionEvent('settings');
  void advertiseCompanionPresence();
  return getMobileCompanionStatus();
}

export async function syncMobileCompanionServer(): Promise<void> {
  const settings = ensureMobileCompanionSettings();
  if (
    settings.enabled !== 0 ||
    (isMeshMachineEndpointEnabled() && currentMeshHostOwner() !== null)
  ) {
    await startMobileCompanionServer();
  } else {
    await stopMobileCompanionServer();
  }
}

export async function startMobileCompanionServer(): Promise<void> {
  if (!meshAttachmentUploadCleanupComplete) {
    cleanupMeshCompanionAttachmentUploads();
    meshAttachmentUploadCleanupComplete = true;
  }
  const settings = ensureMobileCompanionSettings();
  if (
    settings.enabled === 0 &&
    (!isMeshMachineEndpointEnabled() || currentMeshHostOwner() === null)
  ) {
    if (server !== null) await stopMobileCompanionServer();
    else {
      await stopMeshHostLifecycleLoop();
    }
    return;
  }
  if (server) {
    meshHostBindFailed = false;
    startMeshHostLifecycleLoop();
    await syncMeshHostEndpointRuntime();
    void advertiseCompanionPresence();
    return;
  }

  meshHostBindFailed = false;
  refreshMeshHostStatus();
  serverError = null;
  server = createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (err instanceof AntigravityModelError) {
        sendJson(res, 409, { error: 'Antigravity model unavailable.', modelRejected: true });
        return;
      }
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Mobile companion request failed',
      });
    });
  });
  server.on('upgrade', (req, socket, head) => {
    const handled = meshHostPrivateServer?.handleUpgrade(req, socket, head) ?? false;
    if (!handled && req.url?.split('?')[0] === MESH_MACHINE_ROUTE_PATHS.socket) socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    server?.once('error', (err) => {
      serverError = err.message;
      server = null;
      serverRunning = false;
      meshHostBindFailed = isMeshMachineEndpointEnabled();
      refreshMeshHostStatus();
      reject(err);
    });
    server?.listen(settings.port, settings.host, () => {
      serverRunning = true;
      meshHostBindFailed = false;
      refreshMeshHostStatus();
      resolve();
    });
  });

  startAdvertisementLoop();
  startMeshHostLifecycleLoop();
}

export async function stopMobileCompanionServer(): Promise<void> {
  await stopMeshHostLifecycleLoop();
  companionAdvertisementPublisher.stop();
  if (advertiseTimer !== null) {
    clearInterval(advertiseTimer);
    advertiseTimer = null;
  }
  if (!server) {
    serverRunning = false;
    meshHostBindFailed = false;
    refreshMeshHostStatus();
    return;
  }

  const closing = server;
  server = null;
  await new Promise<void>((resolve) => {
    closing.close(() => resolve());
  });
  serverRunning = false;
  meshHostBindFailed = false;
  refreshMeshHostStatus();
}

// ---- MOB-01 endpoint advertisement -------------------------------------
// While the companion server runs and this host is signed in, publish its
// dialable endpoints and separate Mesh preference hints to the account object so
// enrolled companions can find it. Refreshed well inside the ad TTL;
// unsigned/offline hosts simply stay unadvertised.

const ADVERTISE_REFRESH_MS = 10 * 60 * 1000;
let advertiseTimer: ReturnType<typeof setInterval> | null = null;

function currentCompanionEndpoints(): CompanionEndpoint[] {
  const settings = ensureMobileCompanionSettings();
  return meshAdvertisedInterfaces(settings.port).map(({ endpoint }) => endpoint);
}

const companionAdvertisementPublisher = new LatestMeshAdvertisementPublisher({
  scope: companionAdvertisementScopeKey,
  refreshAfterMs: ADVERTISE_REFRESH_MS,
  build: () => {
    const settings = ensureMobileCompanionSettings();
    const owner = currentMeshHostOwner();
    const machine: MeshMachineAdvertisedEndpoint | undefined =
      isMeshMachineEndpointEnabled() &&
      serverRunning &&
      meshHostPrivateServer !== null &&
      meshHostIdentity !== null &&
      owner !== null &&
      owner.identityKey === meshHostIdentityKey
        ? {
            ...meshHostIdentity,
            protocolVersion: MESH_MACHINE_PROTOCOL_VERSION,
            capabilities: [...MESH_MACHINE_CAPABILITIES],
            operations: [...MESH_MACHINE_OPERATIONS],
          }
        : undefined;
    return buildCompanionAdvertisementPayload({
      companionEnabled: settings.enabled !== 0,
      machine,
      endpoints: currentCompanionEndpoints(),
    });
  },
  publish: async (payload, scope) => {
    const machine = payload.machine;
    const currentOwner = () => {
      if (
        !machine ||
        !serverRunning ||
        meshHostLifecycleTimer === null ||
        machine.endpointGeneration !== meshHostEndpointGeneration ||
        scope !== companionAdvertisementScopeKey()
      )
        return null;
      const owner = currentMeshHostOwner();
      return owner?.identityKey === meshHostIdentityKey &&
        owner.hostEnrollmentId === machine.hostEnrollmentId &&
        owner.machineId === machine.machineId
        ? owner
        : null;
    };
    let managedEndpointsEnabled: boolean | undefined;
    try {
      const result = await publishCompanionAdvertisement(payload, scope);
      managedEndpointsEnabled = result.managedEndpointsEnabled;
    } catch (error) {
      if (
        machine &&
        error instanceof BackendRpcError &&
        error.code === 'conflict' &&
        error.details?.reason === 'machine-id-already-advertised'
      ) {
        await meshHostLifecyclePromise;
        const owner = currentOwner();
        if (owner && machine.machineId === ensureMobileCompanionSettings().instance_id) {
          conflictedOwner = meshOwnerKey(owner.scope, owner.hostEnrollmentId, machine.machineId);
          // Reconcile the listener and generation together before publishing again.
          await syncMeshHostEndpointRuntime();
        }
      }
      throw error;
    }
    // request() can join an older in-flight publication. Only an acknowledgement
    // for this exact generation makes it eligible for managed allocation.
    if (!machine) return;
    await meshHostLifecyclePromise;
    if (!currentOwner()) return;
    // Recheck on normal advertisement refresh, without a discovery poll.
    // An older broker has no hint and still gets a bounded allocation attempt.
    const eligible = managedEndpointsEnabled === false ? null : machine.endpointGeneration;
    if (managedEligibleGeneration === eligible) return;
    managedEligibleGeneration = eligible;
    managedRetryDelayMs = 0;
    managedRetryAt = 0;
    await syncMeshHostEndpointRuntime();
  },
});

async function advertiseCompanionPresence(): Promise<void> {
  await companionAdvertisementPublisher.request();
}

/** Network changes retain a dirty latest revision until its scoped publication succeeds. */
export function refreshMobileCompanionAdvertisement(): Promise<void> {
  return advertiseCompanionPresence();
}

export function cancelMobileCompanionAdvertisement(): void {
  companionAdvertisementPublisher.stop();
}

function startAdvertisementLoop(): void {
  if (advertiseTimer !== null) return;
  void advertiseCompanionPresence();
  advertiseTimer = setInterval(() => {
    void advertiseCompanionPresence();
  }, ADVERTISE_REFRESH_MS);
  advertiseTimer.unref();
}

export async function createMobilePairingTicket(): Promise<MobilePairingTicket> {
  const settings = ensureMobileCompanionSettings();
  if (!settings.enabled || !serverRunning) {
    await setMobileCompanionEnabled(true);
  }

  const latestSettings = ensureMobileCompanionSettings();
  const baseUrl = selectPairingBaseUrl(latestSettings);
  const ticket = randomToken(18);
  const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
  pairingTickets.set(ticket, { ticket, expiresAt });

  const payload: MobilePairingPayload = {
    app: 'mezair',
    version: 1,
    instanceId: latestSettings.instance_id,
    baseUrl,
    ticket,
    expiresAt,
  };
  const pairingUrl = JSON.stringify(payload);
  const qrSvg = await QRCode.toString(pairingUrl, {
    type: 'svg',
    margin: 1,
    color: {
      dark: '#111827',
      light: '#ffffff',
    },
  });

  return { ticket, expiresAt, pairingUrl, qrSvg };
}

export async function createRaycastCompanionToken(): Promise<RaycastCompanionToken> {
  const settings = ensureMobileCompanionSettings();
  if (!settings.enabled || !serverRunning) {
    await setMobileCompanionEnabled(true);
  }

  const latestSettings = ensureMobileCompanionSettings();
  const token = randomToken(32);
  const now = new Date().toISOString();
  const device = createCompanionDevice('Raycast', 'raycast', token, now);
  emitCompanionEvent('settings');

  return {
    baseUrl: selectPairingBaseUrl(latestSettings),
    token,
    device,
  };
}

export function listMobileCompanionDevices(): MobileCompanionDevice[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM mobile_companion_devices
       ORDER BY created_at DESC`,
    )
    .all() as MobileCompanionDeviceRow[];
  return rows.map(mapDevice);
}

export function revokeMobileCompanionDevice(deviceId: string): void {
  getDb()
    .prepare(
      `UPDATE mobile_companion_devices
       SET revoked_at = COALESCE(revoked_at, ?)
       WHERE id = ?`,
    )
    .run(new Date().toISOString(), deviceId);
  clearCompanionAttestationCache();
}

export function listMobileQuickActions(): MobileQuickAction[] {
  return QUICK_ACTIONS;
}

function ensureMobileCompanionSettings(): MobileCompanionSettingsRow {
  const db = getDb();
  db.prepare(
    `INSERT OR IGNORE INTO mobile_companion_settings
     (id, enabled, host, port, instance_id, updated_at)
     VALUES (1, 0, ?, ?, ?, ?)`,
  ).run(DEFAULT_HOST, DEFAULT_PORT, randomUUID(), new Date().toISOString());

  return db
    .prepare('SELECT enabled, host, port, instance_id FROM mobile_companion_settings WHERE id = 1')
    .get() as MobileCompanionSettingsRow;
}

function buildStatus(settings: MobileCompanionSettingsRow): MobileCompanionStatus {
  const advertisedAddresses = getAdvertisedAddresses(settings.port);
  const baseUrl = settings.enabled ? selectPairingBaseUrl(settings) : null;
  const pairedDeviceCount = getPairedDeviceCount();

  return {
    enabled: Boolean(settings.enabled),
    running: serverRunning,
    host: settings.host,
    port: settings.port,
    baseUrl,
    advertisedAddresses,
    pairedDeviceCount,
  };
}

function getPairedDeviceCount(): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS count
       FROM mobile_companion_devices
       WHERE revoked_at IS NULL`,
    )
    .get() as { count: number };
  return row.count;
}

function selectPairingBaseUrl(settings: MobileCompanionSettingsRow): string {
  const addresses = getAdvertisedAddresses(settings.port);
  return (
    addresses.find((address) => address.kind !== 'loopback')?.url ??
    `http://127.0.0.1:${settings.port}`
  );
}

function getAdvertisedAddresses(port: number): MobileCompanionAdvertisedAddress[] {
  return meshAdvertisedInterfaces(port).map(({ name, endpoint }) => ({
    label:
      endpoint.kind === 'loopback'
        ? 'This Mac'
        : `${endpoint.meshNetworkKind === 'lan' ? 'LAN' : 'Private Network'} · ${name}`,
    url: `http://${endpoint.host}:${endpoint.port}`,
    kind: endpoint.kind,
  }));
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (isMeshSessionHttpPath(url.pathname)) {
    if (meshHostPrivateServer !== null) {
      const handled = await meshHostPrivateServer.handleRequest(req, res);
      if (handled) return;
    }
    sendJson(res, 404, { error: 'Machine endpoint not found.' });
    return;
  }
  setCommonHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const pathParts = url.pathname.split('/').filter(Boolean);

  if (req.method === 'GET' && url.pathname === '/health') {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 404, { error: 'Mobile companion endpoint not found.' });
      return;
    }
    sendJson(res, 200, { ok: true, status: await getMobileCompanionStatus(), error: serverError });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/pair') {
    if (!ensureMobileCompanionSettings().enabled) {
      sendJson(res, 404, { error: 'Mobile companion endpoint not found.' });
      return;
    }
    const body = await readJsonBody<{ ticket?: string; deviceName?: string }>(req);
    pairDevice(res, body.ticket, body.deviceName);
    return;
  }

  if (!ensureMobileCompanionSettings().enabled) {
    sendJson(res, 404, { error: 'Mobile companion endpoint not found.' });
    return;
  }

  const streamTicket =
    req.method === 'GET' && url.pathname === '/api/events' ? url.searchParams.get('ticket') : null;
  const authn =
    streamTicket === null ? await authenticateRequest(req) : consumeEventStreamTicket(streamTicket);
  if (!authn.ok) {
    sendJson(res, authn.status, {
      error: authn.error,
      ...(authn.enrollmentId === undefined ? {} : { enrollmentId: authn.enrollmentId }),
    });
    return;
  }

  // Per-enrollment policy gates what an account credential may do; paired
  // tokens keep their existing full-access semantics.
  if (authn.auth.kind === 'enrollment') {
    const required = requiredCompanionTier(req.method ?? 'GET', pathParts);
    if (TIER_RANK[authn.auth.tier] < TIER_RANK[required]) {
      sendJson(res, 403, {
        error: `This device does not have '${required}' access on the host.`,
        required,
        granted: authn.auth.tier,
      });
      return;
    }
  } else {
    touchDevice(authn.auth.device.id);
  }

  if (
    req.method === 'POST' &&
    (url.pathname === '/api/preview/frame' || url.pathname === '/api/preview/input')
  ) {
    const { runCompanionPreview } = await import('./companion-preview.service.js');
    res.setHeader('Cache-Control', 'no-store');
    const body = await readJsonBody<unknown>(req);
    const fresh = await authenticateRequest(req);
    if (!fresh.ok || (fresh.auth.kind === 'enrollment' && fresh.auth.tier !== 'steer')) {
      sendJson(res, 403, { error: 'Preview access denied.' });
      return;
    }
    sendJson(res, 200, await runCompanionPreview(body, url.pathname === '/api/preview/input'));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/events/ticket') {
    const issued = issueEventStreamTicket(authn.auth);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    sendJson(res, 201, {
      ticket: issued.ticket,
      expiresAt: new Date(issued.expiresAt).toISOString(),
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/overview') {
    if (url.searchParams.get('refreshProviders') === '1') await refreshCompanionProviders();
    const overview = getMobileOverview(url.searchParams.get('workspaceId') ?? undefined);
    if (authn.auth.kind === 'paired' || authn.auth.tier === 'steer')
      overview.pendingQuestions = listCompanionQuestions(overview.activeSessions);
    sendJson(res, 200, snapshotResponse(overview, conditionalQuery(url.searchParams)), req);
    return;
  }

  if (
    req.method === 'GET' &&
    pathParts[0] === 'api' &&
    pathParts[1] === 'workspace-health' &&
    pathParts[2] === 'signals' &&
    pathParts[3]
  ) {
    const detail = getMobileWorkspaceSignalDetail(decodeURIComponent(pathParts.slice(3).join('/')));
    if (!detail) {
      sendJson(res, 404, { error: 'Workspace health signal not found.' });
      return;
    }
    sendJson(res, 200, detail);
    return;
  }

  if (pathParts[0] === 'api' && pathParts[1] === 'carplay') {
    if (req.method === 'POST' && url.pathname === '/api/carplay/chat') {
      const { voiceBriefing } = await import('./conductor.service.js');
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 200, await voiceBriefing(await readJsonBody<unknown>(req)));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/carplay/voice') {
      res.setHeader('Cache-Control', 'no-store');
      const canSave = authn.auth.kind === 'paired' || authn.auth.tier === 'steer';
      sendJson(res, 200, getDriveVoiceStatus(url.searchParams.get('workspaceId') ?? '', canSave));
      return;
    }
    await handleCarPlayRequest(req, res, pathParts);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/chat/threads') {
    sendJson(res, 200, listMobileChatThreads());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/chat/skills') {
    sendJson(res, 200, await listMobileChatSkills(url.searchParams.get('query') ?? ''));
    return;
  }

  if (req.method === 'GET' && pathParts[0] === 'api' && pathParts[1] === 'chat') {
    const threadId = pathParts[3];
    if (pathParts[2] === 'threads' && threadId && pathParts[4] === 'history') {
      // HTTP has no frame limit, so a local network phone always gets one page.
      const request = conditionalQuery(url.searchParams);
      sendJson(
        res,
        200,
        historyResponse(loadConversationHistory(threadId), request, Infinity),
        req,
      );
      return;
    }
    if (isChatAttachmentRoute(pathParts)) {
      sendChatAttachment(res, decodeURIComponent(pathParts.slice(3).join('/')));
      return;
    }
  }

  if (req.method === 'POST' && pathParts[0] === 'api' && pathParts[1] === 'chat') {
    if (pathParts[2] === 'attachments' && pathParts[3] === 'prepare') {
      const body = await readJsonBody<{ attachments?: MobileSendChatMessageInput['attachments'] }>(
        req,
      );
      sendJson(res, 200, prepareChatAttachments(body.attachments ?? []));
      return;
    }

    if (pathParts[2] === 'file-mentions' && pathParts[3] === 'search') {
      const body = await readJsonBody<{ repoIds?: string[]; query?: string; limit?: number }>(req);
      sendJson(
        res,
        200,
        await searchChatFileMentions({
          repoIds: Array.isArray(body.repoIds) ? body.repoIds : [],
          query: body.query,
          limit: body.limit,
        }),
      );
      return;
    }

    const threadId = pathParts[3];
    if (pathParts[2] === 'threads' && threadId && pathParts[4] === 'messages') {
      const body = await readJsonBody<MobileSendChatMessageInput>(req);
      const queuedRequestId = await sendMobileMessage(threadId, body);
      sendJson(res, 202, { ok: true, queuedRequestId });
      return;
    }

    if (pathParts[2] === 'answer') {
      const answer = await readJsonBody<MobileChatAnswer>(req);
      sendJson(res, 200, answerCompanionQuestion(answer));
      return;
    }

    if (pathParts[2] === 'start') {
      const body = await readJsonBody<MobileStartChatInput>(req);
      const source =
        authn.auth.kind === 'paired'
          ? `paired:${authn.auth.device.id}`
          : `enrollment:${authn.auth.enrollmentId}`;
      const result = await startPairedChat(body, { source });
      sendJson(res, 'workspaceTrustRequired' in result ? 200 : 201, result);
      return;
    }
  }

  if (req.method === 'POST' && pathParts[0] === 'api' && pathParts[1] === 'approvals') {
    const sessionId = decodeURIComponent(pathParts[2] ?? '');
    const requestKey = decodeURIComponent(pathParts[3] ?? '');
    if (sessionId && requestKey && pathParts[4] === 'resolve') {
      const body = await readJsonBody<{
        decision?: 'accept' | 'acceptForSession' | 'decline' | 'cancel';
        reviewId?: string;
      }>(req);
      resolveMobileApproval(sessionId, requestKey, body.decision, undefined, body.reviewId);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  if (req.method === 'POST' && pathParts[0] === 'api' && pathParts[1] === 'sessions') {
    const sessionId = pathParts[2];
    if (sessionId && pathParts[3] === 'interrupt') {
      interruptCompanionTurn(sessionId);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/desktop/open') {
    focusDesktop();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    writeEventStream(res);
    return;
  }

  sendJson(res, 404, { error: 'Mobile companion endpoint not found.' });
}

async function handleCarPlayRequest(
  req: IncomingMessage,
  res: ServerResponse,
  pathParts: string[],
): Promise<void> {
  if (req.method === 'GET' && pathParts.length === 2) {
    sendJson(res, 200, getCarPlayDriveSnapshot());
    return;
  }

  if (req.method === 'GET' && pathParts[2] === 'approvals') {
    const approval = findCarPlayApproval(pathParts[3]);
    if (!approval) {
      sendJson(res, 404, { error: 'CarPlay approval not found.' });
      return;
    }
    sendJson(res, 200, approval);
    return;
  }

  if (req.method === 'POST' && pathParts[2] === 'sessions') {
    const sessionId = pathParts[3];
    if (sessionId && pathParts[4] === 'pause') {
      interruptCompanionTurn(sessionId);
      pushCompanionNotification(
        'sessions',
        'Paused',
        'The session was paused from Mezair Drive.',
        'carplay',
      );
      emitCompanionEvent('sessions');
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathParts[3] === 'pause-all') {
      sendJson(res, 200, pauseAllMeshCarPlaySessions());
      return;
    }
  }

  if (req.method === 'POST' && pathParts[2] === 'approvals') {
    const approvalIdParam = pathParts[3];
    const action = pathParts[4];
    const approval = findCarPlayApproval(approvalIdParam);
    if (!approval) {
      sendJson(res, 404, { error: 'CarPlay approval not found.' });
      return;
    }

    if (action === 'approve') {
      try {
        approveCarPlayApproval(approval);
      } catch (err) {
        sendJson(res, 403, {
          error: err instanceof Error ? err.message : 'Requires desktop review',
        });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (action === 'decline') {
      resolveMobileApproval(approval.sessionId, approval.requestKey, 'decline');
      pushCompanionNotification(
        'approvals',
        'Declined',
        'The approval was declined from Mezair Drive.',
        'carplay',
      );
      sendJson(res, 200, { ok: true });
      return;
    }

    if (action === 'later') {
      markCarPlayApprovalForLater(approval);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  if (req.method === 'POST' && pathParts[2] === 'notes') {
    const body = await readJsonBody<CarPlayNoteRequest>(req);
    if (body.voice !== undefined) {
      const fresh = await authenticateRequest(req);
      if (!fresh.ok || (fresh.auth.kind === 'enrollment' && fresh.auth.tier !== 'steer')) {
        sendJson(res, 403, { error: 'Note access denied.' });
        return;
      }
      sendJson(res, 201, createMeshCarPlayNote(body));
      return;
    }
    const note = createWorkspaceNote({
      workspaceId: body.workspaceId ?? getSettings().activeWorkspaceId ?? undefined,
      repo: body.repo,
      body: body.body,
      source: body.source === 'siri' ? 'siri' : 'carplay',
    });
    pushCompanionNotification(
      'notes',
      'Captured note',
      'A workspace note is ready for desktop review.',
      note.source,
    );
    sendJson(res, 201, note);
    return;
  }

  if (req.method === 'POST' && pathParts[2] === 'handover') {
    const body = await readJsonBody<{ workspaceId?: string }>(req);
    const result = await startMobileWorkflow(
      {
        actionId: 'ship-handoff',
        workspaceId: body.workspaceId ?? getSettings().activeWorkspaceId ?? undefined,
      },
      { source: 'carplay' },
    );
    pushCompanionNotification(
      'handover',
      'Handover started',
      'Mezair is preparing a desktop handover.',
      'carplay',
    );
    emitCompanionEvent('handover');
    sendJson(res, 202, result);
    return;
  }

  sendJson(res, 404, { error: 'CarPlay companion endpoint not found.' });
}

function pairDevice(
  res: ServerResponse,
  ticket: string | undefined,
  deviceName: string | undefined,
): void {
  if (!ticket) {
    sendJson(res, 400, { error: 'Pairing ticket is required.' });
    return;
  }

  const state = pairingTickets.get(ticket);
  if (!state) {
    sendJson(res, 401, { error: 'Pairing ticket is invalid or already used.' });
    return;
  }

  pairingTickets.delete(ticket);
  if (new Date(state.expiresAt).getTime() < Date.now()) {
    sendJson(res, 401, { error: 'Pairing ticket has expired.' });
    return;
  }

  const token = randomToken(32);
  const now = new Date().toISOString();
  const device = createCompanionDevice(
    deviceName?.trim() || 'Mobile companion',
    'mobile',
    token,
    now,
  );
  emitCompanionEvent('settings');

  sendJson(res, 200, {
    token,
    device,
  });
}

function createCompanionDevice(
  name: string,
  clientType: MobileCompanionClientType,
  token: string,
  now: string,
): MobileCompanionDevice {
  const id = randomUUID();
  getDb()
    .prepare(
      `INSERT INTO mobile_companion_devices
       (id, name, client_type, token_hash, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, name, clientType, hashToken(token), now, now);

  return {
    id,
    name,
    clientType,
    createdAt: now,
    lastSeenAt: now,
  };
}

/**
 * MOB-01: verifies a bearer that is not a paired-device token by attesting
 * it through the backend (`session.attest` via sync-runtime). A token is
 * valid only when it resolves to a non-revoked enrollment on THIS host's
 * signed-in account. Cache entries are bound to the current host session and
 * positive attestations age out in 60s, bounding remote revoke propagation.
 * Failures age out in 15s to keep bad tokens cheap.
 */
async function attestEnrollment(
  token: string,
): Promise<{ enrollmentId: string; accountId: string } | null> {
  const tokenHash = hashToken(token);
  const now = Date.now();
  const snapshot = getRuntimeStatus().auth;
  if (snapshot.state !== 'signed-in' || snapshot.accountId === null) {
    // Signed out: attestation is impossible. P2P paired tokens still work.
    return null;
  }
  const cached = attestCache.get(tokenHash);
  if (cached !== undefined && cached.expiresAt > now) {
    if (cached.accountId === snapshot.accountId && cached.authExpiresAt === snapshot.expiresAt) {
      if (cached.enrollmentId === null) return null;
      return { enrollmentId: cached.enrollmentId, accountId: cached.accountId };
    }
    attestCache.delete(tokenHash);
  }
  const claims = await attestDeviceAccessToken(token).catch(() => null);
  const verified = claims !== null && claims.accountId === snapshot.accountId ? claims : null;
  const currentAuth = getRuntimeStatus().auth;
  if (
    currentAuth.state !== 'signed-in' ||
    currentAuth.accountId !== snapshot.accountId ||
    currentAuth.expiresAt !== snapshot.expiresAt
  ) {
    return null;
  }
  attestCache.set(tokenHash, {
    enrollmentId: verified === null ? null : verified.enrollmentId,
    accountId: snapshot.accountId,
    authExpiresAt: snapshot.expiresAt,
    expiresAt: now + (verified === null ? ATTEST_NEGATIVE_TTL_MS : ATTEST_POSITIVE_TTL_MS),
  });
  return verified === null
    ? null
    : { enrollmentId: verified.enrollmentId, accountId: verified.accountId };
}

/** Drops all cached attestations (sign-in changes, revocation notices). */
export function clearCompanionAttestationCache(): void {
  clearCompanionAuthCaches();
}

function issueEventStreamTicket(auth: CompanionRequestAuth): { ticket: string; expiresAt: number } {
  const now = Date.now();
  for (const [key, ticket] of eventStreamTickets) {
    if (ticket.expiresAt <= now) eventStreamTickets.delete(key);
  }
  while (eventStreamTickets.size >= EVENT_STREAM_TICKET_MAX) {
    const oldest = eventStreamTickets.keys().next().value;
    if (oldest === undefined) break;
    eventStreamTickets.delete(oldest);
  }

  const ticket = randomToken(32);
  const expiresAt = now + EVENT_STREAM_TICKET_TTL_MS;
  const snapshot = getRuntimeStatus().auth;
  eventStreamTickets.set(hashToken(ticket), {
    auth,
    authExpiresAt: snapshot.state === 'signed-in' ? snapshot.expiresAt : null,
    expiresAt,
  });
  return { ticket, expiresAt };
}

function consumeEventStreamTicket(ticket: string): CompanionAuthResult {
  const key = hashToken(ticket);
  const state = eventStreamTickets.get(key);
  eventStreamTickets.delete(key);
  if (state === undefined || state.expiresAt <= Date.now()) {
    return { ok: false, status: 401, error: 'Missing or invalid mobile companion token.' };
  }

  if (state.auth.kind === 'paired') {
    const device = getDb()
      .prepare(
        `SELECT * FROM mobile_companion_devices
         WHERE id = ? AND token_hash = ? AND revoked_at IS NULL`,
      )
      .get(state.auth.device.id, state.auth.device.token_hash) as
      MobileCompanionDeviceRow | undefined;
    return device === undefined
      ? { ok: false, status: 401, error: 'Missing or invalid mobile companion token.' }
      : { ok: true, auth: { kind: 'paired', device } };
  }

  const snapshot = getRuntimeStatus().auth;
  if (
    snapshot.state !== 'signed-in' ||
    snapshot.accountId !== state.auth.accountId ||
    snapshot.expiresAt !== state.authExpiresAt
  ) {
    return { ok: false, status: 401, error: 'Missing or invalid mobile companion token.' };
  }
  const policy = readPolicyRow(state.auth.enrollmentId);
  if (policy === undefined || policy.account_id !== state.auth.accountId) {
    return { ok: false, status: 401, error: 'Missing or invalid mobile companion token.' };
  }
  if (policy.tier === 'pending') {
    return {
      ok: false,
      status: 403,
      error: 'This device is waiting for approval on the host.',
      enrollmentId: state.auth.enrollmentId,
    };
  }
  if (policy.tier === 'denied') {
    return {
      ok: false,
      status: 403,
      error: 'This device was denied access on the host.',
      enrollmentId: state.auth.enrollmentId,
    };
  }
  return {
    ok: true,
    auth: {
      kind: 'enrollment',
      enrollmentId: state.auth.enrollmentId,
      accountId: state.auth.accountId,
      tier: policy.tier,
    },
  };
}

function readPolicyRow(enrollmentId: string): CompanionEnrollmentPolicyRow | undefined {
  return getDb()
    .prepare('SELECT * FROM companion_enrollment_policies WHERE enrollment_id = ?')
    .get(enrollmentId) as CompanionEnrollmentPolicyRow | undefined;
}

function mapPolicyRow(row: CompanionEnrollmentPolicyRow): CompanionEnrollmentPolicy {
  return {
    enrollmentId: row.enrollment_id,
    accountId: row.account_id,
    displayName: row.display_name,
    tier: row.tier,
    firstSeenAt: row.first_seen_at,
    decidedAt: row.decided_at,
    updatedAt: row.updated_at,
  };
}

/**
 * First contact from a verified enrollment creates a `pending` policy row
 * and surfaces it (settings event) — the host decides the tier; nothing is
 * granted by account membership alone. Best-effort name enrichment runs
 * in the background through `device.list`.
 */
// DAEMON-01: headless hosts have no first-contact approval UX, so a daemon
// may set a default tier for first-seen enrollments. Desktops leave this
// null — every new enrollment still lands as pending there.
let defaultPolicyTier: 'observe' | 'approve' | 'steer' | 'denied' | null = null;

export function setCompanionDefaultPolicyTier(
  tier: 'observe' | 'approve' | 'steer' | 'denied' | null,
): void {
  defaultPolicyTier = tier;
}

function ensurePolicyRow(enrollmentId: string, accountId: string): CompanionEnrollmentPolicyRow {
  const existing = readPolicyRow(enrollmentId);
  if (existing !== undefined) {
    return existing;
  }
  const now = new Date().toISOString();
  const tier = defaultPolicyTier ?? 'pending';
  getDb()
    .prepare(
      `INSERT INTO companion_enrollment_policies
       (enrollment_id, account_id, display_name, tier, first_seen_at, decided_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?)`,
    )
    .run(enrollmentId, accountId, tier, now, tier === 'pending' ? null : now, now);
  emitCompanionEvent('settings');
  void enrichPendingPolicyName(enrollmentId);
  return readPolicyRow(enrollmentId) as CompanionEnrollmentPolicyRow;
}

export type MeshCompanionEnrollmentPolicyStatus =
  | { state: 'authorized'; tier: 'observe' | 'approve' | 'steer' }
  | { state: 'approval-required' }
  | { state: 'denied' }
  | { state: 'unavailable' };

/** First Mesh ticket contact creates the same local policy row as REST enrollment auth. */
export function ensureMeshCompanionEnrollmentPolicy(
  enrollmentId: string,
  accountId: string,
): MeshCompanionEnrollmentPolicyStatus {
  const owner = currentMeshHostOwner();
  if (
    owner === null ||
    owner.scope.accountId !== accountId ||
    owner.hostEnrollmentId === enrollmentId
  )
    return { state: 'unavailable' };
  const policy = ensurePolicyRow(enrollmentId, accountId);
  if (policy.account_id !== accountId) return { state: 'unavailable' };
  touchPolicy(enrollmentId);
  if (policy.tier === 'pending') return { state: 'approval-required' };
  if (policy.tier === 'denied') return { state: 'denied' };
  if (policy.tier === 'observe' || policy.tier === 'approve' || policy.tier === 'steer') {
    return { state: 'authorized', tier: policy.tier };
  }
  return { state: 'unavailable' };
}

async function enrichPendingPolicyName(enrollmentId: string): Promise<void> {
  try {
    const { listDevices } = await import('./sync-runtime.service.js');
    const { devices } = await listDevices();
    const match = devices.find((d) => d.enrollmentId === enrollmentId);
    if (match?.displayName !== undefined && match.displayName !== null) {
      const updated = getDb()
        .prepare(
          'UPDATE companion_enrollment_policies SET display_name = ? WHERE enrollment_id = ?',
        )
        .run(match.displayName, enrollmentId);
      // The initial request is visible before the roster returns. Refresh its name in place.
      if (updated.changes > 0) emitCompanionEvent('settings');
    }
  } catch {
    // Name enrichment is cosmetic; a null displayName falls back to the id.
  }
}

function touchPolicy(enrollmentId: string): void {
  getDb()
    .prepare('UPDATE companion_enrollment_policies SET updated_at = ? WHERE enrollment_id = ?')
    .run(new Date().toISOString(), enrollmentId);
}

export function listCompanionEnrollmentPolicies(): CompanionEnrollmentPolicy[] {
  const rows = getDb()
    .prepare('SELECT * FROM companion_enrollment_policies ORDER BY first_seen_at DESC')
    .all() as CompanionEnrollmentPolicyRow[];
  return rows.map(mapPolicyRow);
}

/**
 * Host decision on an enrollment. `pending` resets to undecided; 'denied'
 * blocks without deleting the audit row.
 */
export function setCompanionEnrollmentPolicy(
  enrollmentId: string,
  tier: CompanionPolicyState,
): CompanionEnrollmentPolicy | null {
  const row = readPolicyRow(enrollmentId);
  if (row === undefined) return null;
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `UPDATE companion_enrollment_policies
       SET tier = ?, decided_at = ?, updated_at = ? WHERE enrollment_id = ?`,
    )
    .run(tier, tier === 'pending' ? null : now, now, enrollmentId);
  emitCompanionEvent('settings');
  const updated = readPolicyRow(enrollmentId);
  return updated === undefined ? null : mapPolicyRow(updated);
}

/** Forgets an enrollment row entirely; the next contact re-pends. */
export function removeCompanionEnrollmentPolicy(enrollmentId: string): void {
  getDb()
    .prepare('DELETE FROM companion_enrollment_policies WHERE enrollment_id = ?')
    .run(enrollmentId);
  emitCompanionEvent('settings');
}

/** Minimum tier each request needs; paired tokens bypass tiering entirely. */
function requiredCompanionTier(
  method: string | undefined,
  pathParts: string[],
): CompanionPolicyTier {
  if (method === 'POST' && pathParts[0] === 'api' && pathParts[1] === 'events') {
    return 'observe';
  }
  if (method === 'GET' || method === 'HEAD') return 'observe';
  if (pathParts[0] === 'api' && pathParts[1] === 'approvals') return 'approve';
  if (
    pathParts[0] === 'api' &&
    pathParts[1] === 'chat' &&
    pathParts[2] === 'file-mentions' &&
    pathParts[3] === 'search'
  ) {
    return 'observe';
  }
  return 'steer';
}

async function authenticateRequest(req: IncomingMessage): Promise<CompanionAuthResult> {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
  if (!token) {
    return { ok: false, status: 401, error: 'Missing or invalid mobile companion token.' };
  }
  const tokenHash = hashToken(token);
  const row = getDb()
    .prepare(
      `SELECT * FROM mobile_companion_devices
       WHERE token_hash = ? AND revoked_at IS NULL`,
    )
    .get(tokenHash) as MobileCompanionDeviceRow | undefined;
  if (row !== undefined) {
    return { ok: true, auth: { kind: 'paired', device: row } };
  }
  // Enrollment credential path: attest → same-account check → host policy.
  const attested = await attestEnrollment(token);
  if (attested === null) {
    return { ok: false, status: 401, error: 'Missing or invalid mobile companion token.' };
  }
  const policy = ensurePolicyRow(attested.enrollmentId, attested.accountId);
  touchPolicy(attested.enrollmentId);
  if (policy.tier === 'pending') {
    return {
      ok: false,
      status: 403,
      error: 'This device is waiting for approval on the host.',
      enrollmentId: attested.enrollmentId,
    };
  }
  if (policy.tier === 'denied') {
    return {
      ok: false,
      status: 403,
      error: 'This device was denied access on the host.',
      enrollmentId: attested.enrollmentId,
    };
  }
  return {
    ok: true,
    auth: {
      kind: 'enrollment',
      enrollmentId: attested.enrollmentId,
      accountId: attested.accountId,
      tier: policy.tier,
    },
  };
}

function touchDevice(deviceId: string): void {
  getDb()
    .prepare('UPDATE mobile_companion_devices SET last_seen_at = ? WHERE id = ?')
    .run(new Date().toISOString(), deviceId);
}

export function getMobileOverview(requestedWorkspaceId?: string): MobileOverview {
  const settings = getSettings();
  const workspaces = listWorkspaces();
  const activeSessions = listActiveCodexSessions();
  const activeWorkspace = resolveMobileActiveWorkspace(
    requestedWorkspaceId,
    settings.activeWorkspaceId,
    workspaces,
    activeSessions.map((session) => session.workspaceId),
  );
  const approvals = listPendingApprovalRequests();
  const pendingApprovals = enrichMobileApprovalRequests(approvals, activeWorkspace, activeSessions);
  const threads = listMobileChatThreads(settings, activeSessions, approvals);
  const recentRuns = activeWorkspace ? listAgentRuns(activeWorkspace.id, 8) : [];
  const workspaceHealth = buildMobileWorkspaceHealth(activeWorkspace);
  const workItems = listMobileWorkItems(activeWorkspace?.id);
  const currentIterationPath = resolveCurrentIterationPath(activeWorkspace?.id);

  return {
    generatedAt: new Date().toISOString(),
    activeWorkspace,
    workspaces,
    activeSessions,
    pendingApprovals,
    threads,
    recentRuns,
    workspaceHealth,
    workItems,
    currentIterationPath,
    workQueue: buildMobileWorkQueue(activeWorkspace, activeSessions, pendingApprovals, threads),
    workflow: buildWorkflowDigest(activeWorkspace, activeSessions, pendingApprovals, threads),
    quickActions: listMobileQuickActions(),
    companion: buildStatus(ensureMobileCompanionSettings()),
    notifications: [...listRecentCompanionNotifications(), ...recentPickups()],
    providers: listCompanionProviders(),
    defaultProvider: defaultCompanionProvider(),
  };
}

function defaultCompanionProvider(): AgentProvider | undefined {
  try {
    return resolveCompanionProvider();
  } catch {
    return undefined;
  }
}

/** Mesh's encrypted snapshot omits this host's filesystem paths. */
export function getMeshCompanionOverview(requestedWorkspaceId?: string) {
  if (requestedWorkspaceId !== undefined && safeGetWorkspace(requestedWorkspaceId) === undefined) {
    throw new Error('The requested Mesh workspace is unavailable.');
  }
  const overview = getMobileOverview(requestedWorkspaceId);
  if (requestedWorkspaceId !== undefined && overview.activeWorkspace?.id !== requestedWorkspaceId) {
    throw new Error('The requested Mesh workspace is unavailable.');
  }
  const activeWorkspace = overview.activeWorkspace;
  return {
    ...overview,
    currentIterationPath: undefined,
    pendingApprovals: overview.pendingApprovals.map(stripMeshApprovalPaths),
    ...(activeWorkspace === undefined
      ? { activeWorkspace: undefined }
      : {
          activeWorkspace: {
            ...activeWorkspace,
            repos: activeWorkspace.repos.map(({ path: _path, ...repo }) => repo),
          },
        }),
  };
}

function resolveCurrentIterationPath(workspaceId?: string): string | undefined {
  if (!databaseHasTables(['scoped_work_items_cache'])) return undefined;
  const rows = cachedWorkItemRows(workspaceId)
    .filter((row) => row.iteration_path?.trim())
    .sort((a, b) => b.fetched_at.localeCompare(a.fetched_at))
    .slice(0, 100);

  for (const row of rows) {
    if (!row.iteration_path || !row.raw_json) continue;
    try {
      const raw = JSON.parse(row.raw_json) as unknown;
      if (containsActiveIteration(raw)) return row.iteration_path;
    } catch {
      // Provider cache payloads are best-effort metadata; malformed JSON should not break mobile.
    }
  }
  return undefined;
}

function containsActiveIteration(value: unknown, iterationContext = false): boolean {
  if (Array.isArray(value))
    return value.some((item) => containsActiveIteration(item, iterationContext));
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (
    iterationContext &&
    typeof record.state === 'string' &&
    record.state.toLowerCase() === 'active'
  ) {
    return true;
  }
  for (const [key, nested] of Object.entries(record)) {
    if (
      containsActiveIteration(nested, iterationContext || /(sprint|cycle|iteration)/i.test(key))
    ) {
      return true;
    }
  }
  return false;
}

function listMobileWorkItems(workspaceId?: string): MobileWorkItemSummary[] {
  if (!databaseHasTables(['scoped_work_items_cache'])) return [];

  const rows = cachedWorkItemRows(workspaceId)
    .filter(
      (row) =>
        !['done', 'closed', 'resolved', 'complete', 'completed'].includes(row.state.toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(!a.iteration_path) - Number(!b.iteration_path) ||
        a.priority - b.priority ||
        b.fetched_at.localeCompare(a.fetched_at),
    )
    .slice(0, 100);

  return rows.map((row) => ({
    id: row.id,
    title: row.title ?? row.id,
    type: row.type ?? undefined,
    state: row.state ?? undefined,
    priority: row.priority ?? undefined,
    assignee: row.assignee ?? undefined,
    iterationPath: row.iteration_path ?? undefined,
    updatedAt: row.fetched_at ?? new Date().toISOString(),
  }));
}

export function resolveMobileActiveWorkspace(
  requestedWorkspaceId: string | undefined,
  activeWorkspaceId: string | undefined,
  workspaces: MobileOverview['workspaces'],
  activeSessionWorkspaceIds: Array<string | undefined> = [],
  desktopWindowWorkspaceId = getDesktopWindowWorkspaceId(),
): MobileOverview['activeWorkspace'] {
  const candidateIds = [
    requestedWorkspaceId,
    activeWorkspaceId,
    desktopWindowWorkspaceId,
    ...activeSessionWorkspaceIds,
    workspaces[0]?.id,
  ].filter((workspaceId): workspaceId is string => Boolean(workspaceId));

  for (const candidateId of candidateIds) {
    const workspace = safeGetWorkspace(candidateId);
    if (!workspace) continue;
    return workspace;
  }

  if (activeWorkspaceId && workspaces.some((workspace) => workspace.id === activeWorkspaceId)) {
    const workspace = safeGetWorkspace(activeWorkspaceId);
    if (workspace) return workspace;
  }

  return undefined;
}

function requireDriveWorkspace(workspaceId: string | undefined): string {
  if (
    typeof workspaceId !== 'string' ||
    !workspaceId.trim() ||
    getWorkspace(workspaceId).id !== workspaceId
  )
    throw new Error('Choose an available Drive workspace.');
  return workspaceId;
}

export function getDriveVoiceStatus(workspaceId: string, canSave: boolean): DriveVoiceStatus {
  requireDriveWorkspace(workspaceId);
  const sessions = listActiveCodexSessions().filter((s) => s.workspaceId === workspaceId);
  const ids = new Set(sessions.map((s) => s.id));
  const requests = new Set<string>();
  const blocked = new Set<string>();
  let desktop = 0;
  for (const approval of listPendingApprovalRequests()) {
    if (!ids.has(approval.sessionId)) continue;
    const id = approvalId(approval.sessionId, approval.requestKey);
    if (requests.has(id)) continue;
    requests.add(id);
    blocked.add(approval.sessionId);
    if (buildApprovalPolicy(approval).requiresFullReview) desktop++;
  }
  return {
    workspaceId,
    canSave,
    desktop,
    pending: requests.size,
    blocked: blocked.size,
    running: sessions.filter((s) => s.status === 'busy' && !blocked.has(s.id)).length,
  };
}

export function getCarPlayDriveSnapshot(): CarPlayDriveSnapshot {
  const overview = getMobileOverview();
  const approvals = listCarPlayApprovalRequests();
  const sessions = listCarPlaySessions();
  const requiresDesktopReview = approvals.filter((approval) => !approval.carPlayApprovable).length;

  return {
    generatedAt: new Date().toISOString(),
    title: 'Mezair Drive',
    attention: {
      pendingApprovals: approvals.length,
      blockedSessions: approvals.length,
      requiresDesktopReview,
      failedChecks: overview.activeSessions.filter((session) => session.status === 'error').length,
    },
    sessions,
    approvals,
    recentNotes: listWorkspaceNotes(overview.activeWorkspace?.id).slice(0, 5),
    safeActions: [
      { id: 'pause-all', label: 'Pause all', enabled: sessions.length > 0 },
      {
        id: 'continue-low-risk-checks',
        label: 'Continue checks',
        enabled: approvals.some((approval) => approval.carPlayApprovable),
      },
      {
        id: 'prepare-handover',
        label: 'Prepare handover',
        enabled: Boolean(overview.activeWorkspace),
      },
      {
        id: 'mark-everything-later',
        label: 'Review later',
        enabled: approvals.length > 0,
      },
      { id: 'capture-note', label: 'Capture note', enabled: Boolean(overview.activeWorkspace) },
    ],
  };
}

export function getMeshCarPlaySnapshot(): CarPlayDriveSnapshot {
  const snapshot = getCarPlayDriveSnapshot();
  return { ...snapshot, approvals: snapshot.approvals.map(stripMeshApprovalPaths) };
}

export function getMeshCarPlayApproval(approvalId: string): CarPlayApprovalRequest | null {
  if (!approvalId.trim() || approvalId.length > 512)
    throw new Error('A valid approval id is required.');
  const approval = findCarPlayApproval(approvalId);
  return approval === undefined ? null : stripMeshApprovalPaths(approval);
}

function stripMeshApprovalPaths<T extends { cwd?: string; grantRoot?: string }>(
  approval: T,
): Omit<T, 'cwd' | 'grantRoot'> {
  const { cwd: _cwd, grantRoot: _grantRoot, ...safeApproval } = approval;
  void _cwd;
  void _grantRoot;
  return safeApproval;
}

export function resolveMeshCarPlayApproval(input: {
  approvalId: string;
  decision: 'approve' | 'decline' | 'later';
}): { ok: true } {
  const approval = getMeshCarPlayApproval(input.approvalId);
  if (approval === null) throw new Error('CarPlay approval is no longer active.');
  if (input.decision === 'approve') approveCarPlayApproval(approval);
  else if (input.decision === 'decline') {
    resolveMobileApproval(approval.sessionId, approval.requestKey, 'decline');
    pushCompanionNotification(
      'approvals',
      'Declined',
      'The approval was declined from Mezair Drive.',
      'carplay',
    );
  } else markCarPlayApprovalForLater(approval);
  return { ok: true };
}

export function pauseMeshCarPlaySession(sessionId: string): { ok: true } {
  if (!sessionId.trim() || sessionId.length > 256)
    throw new Error('A valid session id is required.');
  interruptCompanionTurn(sessionId);
  pushCompanionNotification(
    'sessions',
    'Paused',
    'The session was paused from Mezair Drive.',
    'carplay',
  );
  emitCompanionEvent('sessions');
  return { ok: true };
}

export function pauseAllMeshCarPlaySessions(): { ok: true } {
  const sessions = listActiveCodexSessions();
  if (sessions.length === 0) return { ok: true };
  for (const session of sessions) interruptTurn(session.id);
  pushCompanionNotification(
    'sessions',
    'Paused',
    `Paused ${sessions.length} companion ${sessions.length === 1 ? 'session' : 'sessions'} from Mezair Drive.`,
    'carplay',
  );
  emitCompanionEvent('sessions');
  return { ok: true };
}

export function createMeshCarPlayNote(input: CarPlayNoteRequest) {
  if (
    typeof input.body !== 'string' ||
    input.body.trim().length === 0 ||
    input.body.length > 8_000 ||
    (input.source !== 'carplay' && input.source !== 'siri')
  )
    throw new Error('CarPlay note request is invalid.');
  if (input.voice !== undefined) {
    const { id, expiresAt } = input.voice ?? {};
    const now = Date.now();
    if (
      input.source !== 'carplay' ||
      input.repo !== undefined ||
      input.body.length > 240 ||
      typeof id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now ||
      expiresAt > now + 30000
    )
      throw new Error('Invalid or expired Drive confirmation.');
    const { note, created } = saveConfirmedDriveNote(
      id,
      requireDriveWorkspace(input.workspaceId),
      input.body.trim(),
    );
    if (created)
      pushCompanionNotification(
        'notes',
        'Captured note',
        'A workspace note is ready for desktop review.',
        note.source,
      );
    return note;
  }
  const note = createWorkspaceNote({
    workspaceId: input.workspaceId ?? getSettings().activeWorkspaceId ?? undefined,
    repo: input.repo,
    body: input.body,
    source: input.source,
  });
  pushCompanionNotification(
    'notes',
    'Captured note',
    'A workspace note is ready for desktop review.',
    note.source,
  );
  return note;
}

export async function startMeshCarPlayHandover(input: {
  workspaceId?: string;
}): Promise<MobileStartChatResult> {
  if (input.workspaceId !== undefined && input.workspaceId.length > 128) {
    throw new Error('Workspace id is invalid.');
  }
  const result = await startMobileWorkflow(
    {
      actionId: 'ship-handoff',
      workspaceId: input.workspaceId ?? getSettings().activeWorkspaceId ?? undefined,
    },
    { source: 'mesh-carplay' },
  );
  pushCompanionNotification(
    'handover',
    'Handover started',
    'Mezair is preparing a desktop handover.',
    'carplay',
  );
  emitCompanionEvent('handover');
  return result;
}

export function listCarPlayApprovalRequests(): CarPlayApprovalRequest[] {
  const overview = getMobileOverview();
  const markedLater = new Set(
    listCompanionReviewItems()
      .filter((item) => item.status === 'later')
      .map((item) => `${item.session_id}:${item.request_key}`),
  );

  return overview.pendingApprovals
    .filter((approval) => !approval.oneTime)
    .map((approval) => {
      const policy = buildApprovalPolicy(approval);
      const session = overview.activeSessions.find(
        (candidate) => candidate.id === approval.sessionId,
      );
      const workspace =
        session?.workspaceId && overview.activeWorkspace?.id === session.workspaceId
          ? overview.activeWorkspace
          : overview.activeWorkspace;
      const repo = session?.repoId
        ? workspace?.repos.find((candidate) => candidate.id === session.repoId)
        : undefined;
      const id = approvalId(approval.sessionId, approval.requestKey);

      return {
        ...approval,
        id,
        title:
          approval.kind === 'command'
            ? 'Command approval'
            : approval.kind === 'file_change'
              ? 'File change approval'
              : 'Permission request',
        workspaceId: workspace?.id,
        workspaceName: workspace?.name,
        repo: repo?.name ?? repo?.path ?? approval.repoName,
        summary: policy.summary,
        requestedAction: policy.requestedAction,
        risk: policy.risk,
        requiresFullReview: policy.requiresFullReview,
        allowedSurfaces: policy.allowedSurfaces,
        carPlayApprovable: isCarPlayApprovable(policy),
        blockedReason: policy.blockedReason,
        markedForLater: markedLater.has(`${approval.sessionId}:${approval.requestKey}`),
      };
    });
}

export function listCarPlaySessions(): CarPlaySessionSummary[] {
  const overview = getMobileOverview();

  return overview.activeSessions.map((session) => {
    const thread = overview.threads.find((candidate) => candidate.activeSessionId === session.id);
    const workspace =
      session.workspaceId && overview.activeWorkspace?.id === session.workspaceId
        ? overview.activeWorkspace
        : overview.activeWorkspace;
    const repo = session.repoId
      ? workspace?.repos.find((candidate) => candidate.id === session.repoId)
      : undefined;
    const pendingApprovalCount = overview.pendingApprovals.filter(
      (approval) => approval.sessionId === session.id,
    ).length;

    return {
      id: session.id,
      workspaceId: workspace?.id,
      workspaceName: workspace?.name,
      repo: repo?.name ?? repo?.path,
      title: thread?.title ?? `${session.personaId} session`,
      status:
        pendingApprovalCount > 0 ? 'blocked' : session.status === 'busy' ? 'active' : 'paused',
      summary:
        pendingApprovalCount > 0
          ? `${pendingApprovalCount} approval${pendingApprovalCount === 1 ? '' : 's'} waiting.`
          : session.status === 'busy'
            ? 'Agent is working.'
            : 'Agent is waiting.',
      updatedAt: thread?.updatedAt ?? session.startedAt,
    };
  });
}

function listMobileChatThreads(
  settings?: ReturnType<typeof getSettings>,
  sessions = listActiveCodexSessions(),
  approvals = listPendingApprovalRequests(),
): MobileChatThreadSummary[] {
  if (!databaseHasTables(['chat_threads', 'chat_messages'])) {
    return sessions.map((session) => mobileThreadSummaryFromSession(session, approvals));
  }

  const rows = getDb()
    .prepare(
      `SELECT
        t.id,
        t.workspace_id,
        t.persona_id,
        t.title,
        t.repo_ids_json,
        t.updated_at,
        t.last_message_at,
        t.attention_state,
        t.attention_updated_at,
        t.model_selection_json,
        COALESCE(t.provider_thread_provider, (
          SELECT s.provider
          FROM chat_sessions s
          WHERE s.thread_id = t.id
          ORDER BY s.started_at DESC, s.rowid DESC
          LIMIT 1
        )) AS provider,
        t.ag_ui_connection_id IS NOT NULL AS external,
        (
          SELECT substr(trim(m.content), 1, 240)
          FROM chat_messages m
          WHERE m.thread_id = t.id AND m.role IN ('user', 'assistant')
            AND trim(m.content) <> ''
          ORDER BY m.timestamp DESC, m.rowid DESC
          LIMIT 1
        ) AS preview,
        (
          SELECT COUNT(*)
          FROM chat_messages m
          WHERE m.thread_id = t.id AND m.role IN ('user', 'assistant')
        ) AS message_count
       FROM chat_threads t
       ORDER BY COALESCE(t.last_message_at, t.updated_at) DESC
       LIMIT 40`,
    )
    .all() as ChatThreadRow[];

  const threads = rows.map((row) => {
    const activeSession = sessions.find((session) => session.appThreadId === row.id);
    const saved = parseThreadModelSelection(row.model_selection_json);
    const provider =
      activeSession?.provider ??
      saved?.provider ??
      (isAgentProvider(row.provider) ? row.provider : undefined);
    return {
      id: row.id,
      personaId: row.persona_id,
      title: row.title,
      workspaceId: row.workspace_id ?? undefined,
      repoIds: parseRepoIds(row.repo_ids_json),
      preview: row.preview ?? undefined,
      messageCount: row.message_count,
      updatedAt: row.last_message_at ?? row.updated_at,
      attentionState: row.attention_state,
      attentionUpdatedAt: row.attention_updated_at ?? undefined,
      activeSessionId: activeSession?.id,
      activeSessionStatus: activeSession?.status,
      ...(needsAccessRestart(activeSession) ? { restartForAccess: true } : {}),
      pendingApprovalCount: activeSession
        ? approvals.filter((approval) => approval.sessionId === activeSession.id).length
        : 0,
      ...(provider
        ? {
            provider,
            ...companionThreadModel(
              provider,
              saved?.provider === provider ? saved : undefined,
              (settings ??= getSettings()),
            ),
          }
        : {}),
      ...(row.external ? { external: true } : {}),
    };
  });
  const representedSessionIds = new Set(
    threads
      .map((thread) => thread.activeSessionId)
      .filter((sessionId): sessionId is string => Boolean(sessionId)),
  );
  const representedThreadIds = new Set(threads.map((thread) => thread.id));
  const missingActiveThreads = sessions
    .filter((session) => {
      if (representedSessionIds.has(session.id)) return false;
      if (session.appThreadId && representedThreadIds.has(session.appThreadId)) return false;
      return true;
    })
    .map((session) => mobileThreadSummaryFromSession(session, approvals));

  return [...missingActiveThreads, ...threads]
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 40);
}

/** What the thread runs on when the companion does not choose, so it can show that. */
function companionThreadModel(
  provider: AgentProvider,
  saved: ThreadModelSelection | undefined,
  settings: ReturnType<typeof getSettings>,
): Pick<MobileChatThreadSummary, 'model' | 'reasoningEffort'> {
  return {
    model: (saved?.model ?? defaultModelForProvider(provider, settings)) || undefined,
    reasoningEffort: isLocalChatOnlyProvider(provider)
      ? provider === 'muse' && saved?.model && saved.model !== 'auto'
        ? saved.reasoningEffort
        : undefined
      : (saved?.reasoningEffort ?? settings.reasoningLevel),
  };
}

/** Mesh RPC projection; local policy and operation scope are enforced by the caller. */
export function listMeshCompanionChatThreads(workspaceId?: string): MobileChatThreadSummary[] {
  const threads = listMobileChatThreads();
  return workspaceId === undefined
    ? threads
    : threads.filter((thread) => thread.workspaceId === workspaceId);
}

export type MeshCompanionChatMessage = Omit<
  ChatMessage,
  'attachments' | 'event' | 'repoContext'
> & {
  event?: Pick<
    NonNullable<ChatMessage['event']>,
    | 'type'
    | 'turnOutcome'
    | 'turnFailure'
    | 'exitCode'
    | 'toolStatus'
    | 'followUpRequestId'
    | 'followUpStatus'
  >;
  attachments?: Array<Omit<ChatAttachment, 'path'>>;
  citations?: Citation[];
};

export function readMeshCompanionThreadHistory(threadId: string): MeshCompanionChatMessage[] {
  if (!threadId.trim() || threadId.length > 256) throw new Error('A valid thread id is required.');
  return loadConversationHistory(threadId).flatMap<MeshCompanionChatMessage>(
    ({ attachments, event, repoContext: _repoContext, citations, ...message }) => {
      // Only project display hints. Never forward raw events, tool inputs or host paths.
      const activity = message.role === 'system' ? event : undefined;
      if (activity) {
        switch (activity.type) {
          case 'follow_up_delivery': {
            const { followUpRequestId, followUpStatus } = activity;
            if (
              !followUpRequestId ||
              !/^mobile:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(followUpRequestId) ||
              (followUpStatus !== 'failed' && followUpStatus !== 'delivered')
            )
              return [];
            return [
              {
                id: message.id,
                timestamp: message.timestamp,
                role: 'system',
                content: '',
                event: { type: activity.type, followUpRequestId, followUpStatus },
              },
            ];
          }
          case 'turn_outcome':
            if (activity.turnOutcome !== 'failed' && activity.turnOutcome !== 'interrupted')
              return [];
            return [
              {
                ...message,
                content: activity.turnOutcome === 'failed' ? 'Run failed' : 'Run interrupted',
                event: {
                  type: activity.type,
                  turnOutcome: activity.turnOutcome,
                  ...(activity.turnFailure === 'muse-quota'
                    ? { turnFailure: activity.turnFailure }
                    : {}),
                },
              },
            ];
          case 'command_exec':
            return [
              {
                ...message,
                content:
                  message.content.length > 240
                    ? message.content.slice(0, 240) + '…'
                    : message.content,
                event: { type: activity.type, exitCode: activity.exitCode },
              },
            ];
          case 'subagent_update':
            if (!message.id.startsWith('delegation:')) return [];
            break;
          case 'file_read':
          case 'file_edit':
          case 'tool_call':
          case 'error':
          case 'text':
            break;
          default:
            return [];
        }
      }
      return [
        {
          ...message,
          ...(activity
            ? {
                event: {
                  type: activity.type,
                  ...(activity.type === 'tool_call' && activity.toolStatus === 'failed'
                    ? { toolStatus: 'failed' as const }
                    : {}),
                },
              }
            : {}),
          ...(citations === undefined
            ? {}
            : {
                citations: citations.map((citation) => ({
                  ...citation,
                  filePath: safeMeshCitationLabel(citation.filePath),
                })),
              }),
          ...(attachments === undefined
            ? {}
            : { attachments: attachments.map(({ path: _hostPath, ...attachment }) => attachment) }),
        },
      ];
    },
  );
}

/** Companion history may show a citation label, but never the host's directory structure. */
function safeMeshCitationLabel(filePath: string): string {
  const label = filePath.replace(/\\/g, '/').split('/').filter(Boolean).at(-1) ?? '';
  return Array.from(label)
    .filter((character) => {
      const codePoint = character.codePointAt(0);
      return codePoint !== undefined && codePoint >= 0x20 && codePoint !== 0x7f;
    })
    .join('')
    .slice(0, 255);
}

export function readMeshCompanionWorkspaceSignal(
  signalId: string,
): MobileWorkspaceSignalDetail | null {
  if (!signalId.trim() || signalId.length > 512) throw new Error('A valid signal id is required.');
  const detail = getMobileWorkspaceSignalDetail(signalId);
  return detail === null
    ? null
    : {
        ...detail,
        files: detail.files.map((file) => ({ ...file, path: safeMeshCitationLabel(file.path) })),
      };
}

export async function getMeshCompanionChatSkills(query = '') {
  if (query.length > 256) throw new Error('The skill search query is too long.');
  const skills = await listMobileChatSkills(query);
  return skills.map(({ path: _path, directory: _directory, ...skill }): CodexRegisteredSkill => ({
    ...skill,
    path: '',
    directory: '',
  }));
}

export async function searchMeshCompanionFileMentions(input: {
  repoIds: string[];
  query?: string;
  limit?: number;
}): Promise<Array<Omit<ChatFileMentionSearchResult, 'path'>>> {
  if (
    !Array.isArray(input.repoIds) ||
    input.repoIds.length > 32 ||
    input.repoIds.some((repoId) => typeof repoId !== 'string' || repoId.length > 128) ||
    (input.query !== undefined && input.query.length > 256)
  ) {
    throw new Error('File mention search request is invalid.');
  }
  const mentions = await searchChatFileMentions(input);
  return mentions.map(({ path: _path, ...mention }) => mention);
}

export function prepareMeshCompanionAttachments(
  inputs: ChatAttachmentInput[],
  context: MeshCompanionAttachmentContext,
  batchId: string,
): MeshCompanionAttachmentReference[] {
  validateMeshInlineAttachments(inputs);
  if (!isSafeMeshAttachmentBatchId(batchId)) throw new Error('Attachment batch id is invalid.');
  const prepared: ChatAttachment[] = [];
  try {
    for (const input of inputs) {
      const [attachment] = prepareChatAttachments([{ ...input, id: randomUUID() }]);
      if (attachment === undefined) throw new Error('Inline attachment preparation failed.');
      prepared.push(attachment);
    }
    return registerMeshCompanionPreparedAttachments(context, { batchId, attachments: prepared });
  } finally {
    for (const attachment of prepared) {
      try {
        unlinkSync(attachment.path);
      } catch {
        // The upload helper owns its staged copy; temporary source cleanup is best effort.
      }
    }
  }
}

function validateMeshInlineAttachments(inputs: ChatAttachmentInput[]): void {
  if (!Array.isArray(inputs) || inputs.length > MESH_ATTACHMENT_MAX_COUNT) {
    throw new Error('Mesh attachment request is invalid or contains too many files.');
  }
  if (
    inputs.some(
      (input) =>
        typeof input !== 'object' ||
        input === null ||
        input.path !== undefined ||
        typeof input.dataUrl !== 'string' ||
        input.dataUrl.length === 0 ||
        input.dataUrl.length > MESH_ATTACHMENT_PREPARE_MAX_DATA_URL_CHARS ||
        typeof input.name !== 'string' ||
        input.name.length > 256 ||
        (input.mimeType !== undefined &&
          (typeof input.mimeType !== 'string' || input.mimeType.length > 128)),
    )
  ) {
    throw new Error('Mesh attachments must contain bounded uploaded data, not host file paths.');
  }
  const dataUrlChars = inputs.reduce((total, input) => total + (input.dataUrl?.length ?? 0), 0);
  if (dataUrlChars > MESH_ATTACHMENT_PREPARE_MAX_DATA_URL_CHARS) {
    throw new Error('Mesh attachment upload exceeds the current encrypted-frame limit.');
  }
}

export interface MeshCompanionAttachmentChunk {
  attachmentId: string;
  name: string;
  mimeType: string;
  totalBytes: number;
  offset: number;
  bytesBase64: string;
  nextOffset: number;
}

/** Derive upload ownership from the live, authenticated session and current host identity. */
export function getMeshCompanionAttachmentContext(
  sessionId: string,
  principal: MeshMachineSessionPrincipal,
): MeshCompanionAttachmentContext {
  if (!sessionId.trim() || sessionId.length > 256) throw new Error('Mesh session is invalid.');
  const owner = currentMeshHostOwner();
  const identity = meshHostIdentity;
  if (
    owner === null ||
    identity === null ||
    owner.identityKey !== meshHostIdentityKey ||
    principal.accountId !== owner.scope.accountId ||
    identity.hostEnrollmentId !== owner.hostEnrollmentId ||
    identity.machineId !== owner.machineId
  ) {
    throw new Error('Mesh host session is no longer authorized.');
  }
  return {
    sessionId,
    principalId:
      principal.kind === 'enrollment'
        ? `enrollment:${principal.sourceEnrollmentId}`
        : `dashboard:${principal.grantId}`,
    accountId: owner.scope.accountId,
    backendId: owner.scope.backendId,
    datasetEpoch: owner.scope.datasetEpoch,
    hostEnrollmentId: identity.hostEnrollmentId,
    machineId: identity.machineId,
    endpointGeneration: identity.endpointGeneration,
  };
}

export function beginMeshCompanionAttachmentUploadForSession(
  sessionId: string,
  principal: MeshMachineSessionPrincipal,
  input: { batchId: string; uploadId: string; name: string; mimeType: string; totalBytes: number },
): { batchId: string; uploadId: string; nextOffset: number; chunkBytes: number } {
  expireMeshCompanionAttachmentUploads();
  if (!isSafeMeshAttachmentBatchId(input.batchId))
    throw new Error('Attachment batch id is invalid.');
  return beginMeshCompanionAttachmentUpload(
    getMeshCompanionAttachmentContext(sessionId, principal),
    input,
  );
}

export function writeMeshCompanionAttachmentChunkForSession(
  sessionId: string,
  principal: MeshMachineSessionPrincipal,
  input: { uploadId: string; offset: number; bytesBase64: string },
): { uploadId: string; nextOffset: number } {
  expireMeshCompanionAttachmentUploads();
  return writeMeshCompanionAttachmentChunk(
    getMeshCompanionAttachmentContext(sessionId, principal),
    input,
  );
}

export function finishMeshCompanionAttachmentUploadForSession(
  sessionId: string,
  principal: MeshMachineSessionPrincipal,
  input: { uploadId: string; sha256: string },
): MeshCompanionAttachmentReference {
  expireMeshCompanionAttachmentUploads();
  return finishMeshCompanionAttachmentUpload(
    getMeshCompanionAttachmentContext(sessionId, principal),
    input,
  );
}

export function claimMeshCompanionAttachmentsForSession(
  sessionId: string,
  principal: MeshMachineSessionPrincipal,
  input: { batchId: string; attachmentIds: string[] },
): ChatAttachmentInput[] {
  expireMeshCompanionAttachmentUploads();
  if (!isSafeMeshAttachmentBatchId(input.batchId))
    throw new Error('Attachment batch id is invalid.');
  return claimMeshCompanionAttachmentReferences(
    getMeshCompanionAttachmentContext(sessionId, principal),
    input,
  );
}

function isSafeMeshAttachmentBatchId(value: string): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);
}

/** Safe scope metadata for the dispatcher to authorize thread-history reads. */
export function getMeshCompanionThreadAccess(threadId: string): {
  workspaceId?: string;
  repoIds: string[];
} | null {
  const thread = getChatThread(threadId);
  if (thread === null) return null;
  return {
    ...(thread.workspaceId === undefined ? {} : { workspaceId: thread.workspaceId }),
    repoIds: [...thread.repoIds],
  };
}

export function getMeshCompanionAttachmentThreadAccess(attachmentId: string): Array<{
  threadId: string;
  workspaceId?: string;
  repoIds: string[];
}> {
  if (!attachmentId.trim() || attachmentId.length > 256) {
    throw new Error('A valid attachment id is required.');
  }
  return findChatAttachmentThreadIds(attachmentId).flatMap((threadId) => {
    const access = getMeshCompanionThreadAccess(threadId);
    return access === null ? [] : [{ threadId, ...access }];
  });
}

export interface MeshCompanionFileMentionInput {
  repoId: string;
  relativePath: string;
}

/** Snapshot mobile @file mentions into app-owned storage after checking repo membership and containment. */
export function resolveMeshCompanionFileMentions(
  requestedWorkspaceId: string | undefined,
  allowedRepoIds: string[],
  fileMentions: MeshCompanionFileMentionInput[],
): ChatAttachmentInput[] {
  const workspaceId = requestedWorkspaceId ?? getSettings().activeWorkspaceId;
  if (
    typeof workspaceId !== 'string' ||
    workspaceId.length < 1 ||
    workspaceId.length > 128 ||
    !Array.isArray(allowedRepoIds) ||
    allowedRepoIds.length > 64 ||
    !Array.isArray(fileMentions) ||
    fileMentions.length > MESH_ATTACHMENT_MAX_COUNT
  ) {
    throw new Error('Mesh file mention request is invalid.');
  }
  const workspace = safeGetWorkspace(workspaceId);
  if (workspace === undefined) throw new Error('The selected workspace is unavailable.');
  const allowed = new Set(allowedRepoIds);
  const restrictRepos = allowed.size > 0;
  let totalBytes = 0;
  const attachments: ChatAttachmentInput[] = [];
  try {
    if (fileMentions.length > 0) ensureMeshFileMentionStorageDirectory();
    for (const mention of fileMentions) {
      if (
        typeof mention !== 'object' ||
        mention === null ||
        typeof mention.repoId !== 'string' ||
        mention.repoId.length > 128 ||
        typeof mention.relativePath !== 'string' ||
        mention.relativePath.length < 1 ||
        mention.relativePath.length > 2_048 ||
        hasControlCharacters(mention.relativePath) ||
        mention.relativePath.includes(':') ||
        path.isAbsolute(mention.relativePath) ||
        path.win32.isAbsolute(mention.relativePath) ||
        /^[A-Za-z]:/.test(mention.relativePath) ||
        mention.relativePath.split(/[\\/]/).some((part) => part === '..') ||
        (restrictRepos && !allowed.has(mention.repoId))
      ) {
        throw new Error('Mesh file mention is outside the selected repository scope.');
      }
      const repo = workspace.repos.find((candidate) => candidate.id === mention.repoId);
      if (repo === undefined) throw new Error('Mesh file mention repository is unavailable.');
      const snapshot = snapshotMeshFileMention(repo.path, mention.relativePath, totalBytes);
      totalBytes += snapshot.size;
      attachments.push({ name: snapshot.name, path: snapshot.path, size: snapshot.size });
    }
    return attachments;
  } catch (error) {
    for (const attachment of attachments) {
      if (attachment.path !== undefined) {
        try {
          unlinkSync(attachment.path);
        } catch {
          // Keep the original validation or snapshot error.
        }
      }
    }
    throw error;
  }
}

function snapshotMeshFileMention(
  repositoryPath: string,
  relativePath: string,
  totalBytes: number,
): { name: string; path: string; size: number } {
  let repositoryRoot: string;
  let sourcePath: string;
  try {
    repositoryRoot = realpathSync(repositoryPath);
    const rootInfo = statSync(repositoryRoot);
    if (!rootInfo.isDirectory()) throw new Error('not a directory');
    const lexicalPath = path.resolve(repositoryRoot, relativePath);
    assertPathWithinRoot(repositoryRoot, lexicalPath);
    sourcePath = realpathSync(lexicalPath);
  } catch {
    throw new Error('Mesh file mention is unavailable.');
  }
  if (!isPathWithinRoot(repositoryRoot, sourcePath)) {
    throw new Error('Mesh file mention resolves outside its repository.');
  }

  let sourceFd: number | undefined;
  let destinationFd: number | undefined;
  let destinationPath: string | undefined;
  try {
    sourceFd = openSync(sourcePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const initialInfo = fstatSync(sourceFd, { bigint: true });
    if (!initialInfo.isFile() || initialInfo.size > BigInt(MESH_FILE_MENTION_MAX_BYTES)) {
      throw new Error('Mesh file mention must be a regular file no larger than 25 MiB.');
    }
    const size = Number(initialInfo.size);
    if (totalBytes + size > MESH_FILE_MENTION_MAX_TOTAL_BYTES) {
      throw new Error('Mesh file mentions exceed the 75 MiB batch limit.');
    }
    assertMeshMentionSourceIdentity(repositoryRoot, sourcePath, initialInfo);

    const safeName = sanitizeMeshMentionFileName(path.basename(sourcePath));
    destinationPath = path.join(
      getMeshFileMentionStorageDirectory(),
      `${randomUUID()}-${safeName}`,
    );
    destinationFd = openSync(
      destinationPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      0o600,
    );
    copyDescriptorBytes(sourceFd, destinationFd, size);
    fsyncSync(destinationFd);

    const finalInfo = fstatSync(sourceFd, { bigint: true });
    if (!sameMeshMentionSnapshot(initialInfo, finalInfo)) {
      throw new Error('Mesh file mention changed while it was being attached.');
    }
    assertMeshMentionSourceIdentity(repositoryRoot, sourcePath, finalInfo);
    return { name: safeName, path: destinationPath, size };
  } catch (error) {
    if (destinationPath !== undefined) {
      try {
        unlinkSync(destinationPath);
      } catch {
        // Ignore cleanup errors and preserve the snapshot error.
      }
    }
    if (isMeshFileMentionSizeError(error)) throw error;
    if (error instanceof Error && error.message.includes('Mesh file mention')) throw error;
    throw new Error('Mesh file mention is unavailable.');
  } finally {
    if (destinationFd !== undefined) closeSync(destinationFd);
    if (sourceFd !== undefined) closeSync(sourceFd);
  }
}

function assertPathWithinRoot(root: string, candidate: string): void {
  if (!isPathWithinRoot(root, candidate)) {
    throw new Error('outside repository');
  }
}

function isPathWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function assertMeshMentionSourceIdentity(
  repositoryRoot: string,
  sourcePath: string,
  descriptorInfo: BigIntStats,
): void {
  if (!isPathWithinRoot(repositoryRoot, realpathSync(sourcePath))) {
    throw new Error('Mesh file mention resolves outside its repository.');
  }
  const pathInfo = lstatSync(sourcePath, { bigint: true });
  if (
    pathInfo.isSymbolicLink() ||
    !pathInfo.isFile() ||
    pathInfo.dev !== descriptorInfo.dev ||
    pathInfo.ino !== descriptorInfo.ino
  ) {
    throw new Error('Mesh file mention changed while it was being attached.');
  }
}

function sameMeshMentionSnapshot(initialInfo: BigIntStats, finalInfo: BigIntStats): boolean {
  return (
    initialInfo.dev === finalInfo.dev &&
    initialInfo.ino === finalInfo.ino &&
    initialInfo.size === finalInfo.size &&
    initialInfo.mtimeNs === finalInfo.mtimeNs &&
    initialInfo.ctimeNs === finalInfo.ctimeNs
  );
}

function copyDescriptorBytes(sourceFd: number, destinationFd: number, size: number): void {
  const buffer = Buffer.allocUnsafe(MESH_FILE_MENTION_COPY_CHUNK_BYTES);
  let copied = 0;
  while (copied < size) {
    const bytesToRead = Math.min(buffer.length, size - copied);
    const bytesRead = readSync(sourceFd, buffer, 0, bytesToRead, null);
    if (bytesRead === 0) throw new Error('Mesh file mention changed while it was being attached.');
    let written = 0;
    while (written < bytesRead) {
      const bytesWritten = writeSync(destinationFd, buffer, written, bytesRead - written);
      if (bytesWritten === 0) throw new Error('Mesh file mention snapshot could not be written.');
      written += bytesWritten;
    }
    copied += bytesRead;
  }
}

function ensureMeshFileMentionStorageDirectory(): void {
  const userDataPath = path.resolve(app.getPath('userData'));
  const userDataInfo = lstatSync(userDataPath);
  if (!userDataInfo.isDirectory() || userDataInfo.isSymbolicLink()) {
    throw new Error('Mesh file mention storage is unavailable.');
  }
  const attachmentRoot = path.join(userDataPath, 'chat-attachments');
  try {
    mkdirSync(attachmentRoot, { mode: 0o700 });
  } catch (error) {
    if (!isAlreadyExistsError(error)) throw error;
  }
  const attachmentRootInfo = lstatSync(attachmentRoot);
  if (!attachmentRootInfo.isDirectory() || attachmentRootInfo.isSymbolicLink()) {
    throw new Error('Mesh file mention storage is unavailable.');
  }
  const mentionDirectory = path.join(attachmentRoot, MESH_FILE_MENTION_DIRECTORY);
  try {
    mkdirSync(mentionDirectory, { mode: 0o700 });
  } catch (error) {
    if (!isAlreadyExistsError(error)) throw error;
  }
  const mentionDirectoryInfo = lstatSync(mentionDirectory);
  if (!mentionDirectoryInfo.isDirectory() || mentionDirectoryInfo.isSymbolicLink()) {
    throw new Error('Mesh file mention storage is unavailable.');
  }
  return;
}

function getMeshFileMentionStorageDirectory(): string {
  const userDataPath = path.resolve(app.getPath('userData'));
  return path.join(userDataPath, 'chat-attachments', MESH_FILE_MENTION_DIRECTORY);
}

function sanitizeMeshMentionFileName(name: string): string {
  const sanitized = Array.from(name, (character) => {
    const codePoint = character.codePointAt(0);
    return character === '/' ||
      character === '\\' ||
      character === ':' ||
      codePoint === undefined ||
      codePoint < 0x20 ||
      codePoint === 0x7f
      ? '-'
      : character;
  })
    .join('')
    .trim()
    .slice(0, 160);
  return sanitized || 'attachment';
}

function isAlreadyExistsError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST';
}

function isMeshFileMentionSizeError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.includes('25 MiB') || error.message.includes('75 MiB batch limit'))
  );
}

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint < 0x20 || codePoint === 0x7f);
  });
}

export async function readMeshCompanionAttachmentChunk(input: {
  attachmentId: string;
  offset: number;
  byteLength: number;
}): Promise<MeshCompanionAttachmentChunk> {
  if (
    !input.attachmentId.trim() ||
    input.attachmentId.length > 256 ||
    !Number.isSafeInteger(input.offset) ||
    input.offset < 0 ||
    !Number.isSafeInteger(input.byteLength) ||
    input.byteLength < 1 ||
    input.byteLength > MESH_ATTACHMENT_READ_CHUNK_MAX_BYTES
  ) {
    throw new Error('Attachment read request is invalid.');
  }
  const attachment = findChatAttachment(input.attachmentId);
  if (attachment === null || !existsSync(attachment.path))
    throw new Error('Chat attachment not found.');
  const fileStat = statSync(attachment.path);
  if (!fileStat.isFile() || fileStat.size > 25 * 1024 * 1024 || input.offset > fileStat.size) {
    throw new Error('Chat attachment is unavailable.');
  }
  const byteLength = Math.min(input.byteLength, fileStat.size - input.offset);
  const chunks: Buffer[] = [];
  if (byteLength > 0) {
    const stream = createReadStream(attachment.path, {
      start: input.offset,
      end: input.offset + byteLength - 1,
    });
    for await (const chunk of stream)
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  return {
    attachmentId: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType || 'application/octet-stream',
    totalBytes: fileStat.size,
    offset: input.offset,
    bytesBase64: bytes.toString('base64'),
    nextOffset: input.offset + bytes.byteLength,
  };
}

interface PairedChat {
  source: string;
  claimAttachments?: () => Promise<ChatAttachmentInput[]>;
}

async function startPairedChat(
  input: MobileStartChatInput,
  client: PairedChat,
): Promise<MobileStartChatResult | { workspaceTrustRequired: MobileWorkspaceChallenge }> {
  try {
    return await startMobileWorkflow(input, client);
  } catch (error) {
    if (error instanceof WorkspaceTrustRequired) return { workspaceTrustRequired: error.challenge };
    throw error;
  }
}

export async function startMeshCompanionWorkflow(
  input: MobileStartChatInput,
  sourceEnrollmentId: string,
  claimAttachments: () => Promise<ChatAttachmentInput[]>,
) {
  if (input.attachments?.some((attachment) => attachment.path !== undefined)) {
    throw new Error('Mesh workflow attachments must use encrypted upload references.');
  }
  validateMeshInlineAttachments(input.attachments ?? []);
  try {
    return await startPairedChat(input, { source: `mesh:${sourceEnrollmentId}`, claimAttachments });
  } catch (error) {
    if (error instanceof AntigravityModelError)
      return { accepted: false, modelRejected: true } as const;
    throw error;
  }
}

export async function sendMeshCompanionMessage(
  sessionId: string,
  input: MobileSendChatMessageInput,
  claimAttachments: () => Promise<ChatAttachmentInput[]>,
): Promise<
  | { accepted: true; sessionId: string; queuedRequestId?: string }
  | { accepted: false; sessionId: string; modelRejected: true }
  | { accepted: false; sessionId: string; restartForAccess: true }
> {
  if (!input.message?.trim() || input.message.length > 32_000) {
    throw new Error('A bounded non-empty message is required.');
  }
  if (input.attachments?.some((attachment) => attachment.path !== undefined)) {
    throw new Error('Mesh message attachments must use encrypted upload references.');
  }
  validateMeshInlineAttachments(input.attachments ?? []);
  const thread = listMobileChatThreads().find(
    (candidate) => candidate.activeSessionId === sessionId,
  );
  if (thread === undefined) throw new Error('This session has no active companion thread.');
  // A negative receipt distinguishes this safe retry from an interrupted delivery.
  if (thread.restartForAccess) return { accepted: false, sessionId, restartForAccess: true };
  try {
    const queuedRequestId = await sendMobileMessage(
      thread.id,
      { ...input, sessionId },
      claimAttachments,
    );
    return { accepted: true, sessionId, ...(queuedRequestId ? { queuedRequestId } : {}) };
  } catch (error) {
    if (error instanceof AntigravityModelError)
      return { accepted: false, sessionId, modelRejected: true };
    throw error;
  }
}

export function resolveMeshCompanionApproval(
  sessionId: string,
  requestKey: string,
  decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
  optionId?: string,
  reviewId?: string,
): { ok: true } {
  if (
    sessionId.length > 256 ||
    requestKey.length > 256 ||
    (optionId !== undefined && optionId.length > 256)
  ) {
    throw new Error('Approval request is invalid.');
  }
  resolveMobileApproval(sessionId, requestKey, decision, optionId, reviewId);
  return { ok: true };
}

export function interruptMeshCompanionSession(sessionId: string): { ok: true } {
  if (!sessionId.trim() || sessionId.length > 256)
    throw new Error('A valid session id is required.');
  interruptCompanionTurn(sessionId);
  return { ok: true };
}

function interruptCompanionTurn(sessionId: string): void {
  interruptTurn(sessionId);
}

export function openMeshCompanionDesktop(): { opened: true } {
  focusDesktop();
  return { opened: true };
}

function mobileThreadSummaryFromSession(
  session: ReturnType<typeof listActiveCodexSessions>[number],
  approvals: ReturnType<typeof listPendingApprovalRequests>,
): MobileChatThreadSummary {
  const pendingApprovalCount = approvals.filter(
    (approval) => approval.sessionId === session.id,
  ).length;
  return {
    id: session.appThreadId ?? session.id,
    personaId: session.personaId,
    title: `${session.personaId} session`,
    workspaceId: session.workspaceId,
    repoIds: session.repoId ? [session.repoId] : [],
    preview:
      pendingApprovalCount > 0
        ? `${pendingApprovalCount} approval${pendingApprovalCount === 1 ? '' : 's'} waiting`
        : session.status === 'busy'
          ? 'Agent is working'
          : session.status === 'starting'
            ? 'Starting'
            : 'Ready for steering',
    messageCount: 0,
    updatedAt: session.startedAt,
    activeSessionId: session.id,
    activeSessionStatus: session.status,
    ...(needsAccessRestart(session) ? { restartForAccess: true } : {}),
    pendingApprovalCount,
    provider: session.provider,
  };
}

function parseRepoIds(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : [];
  } catch {
    return [];
  }
}

/** A live session keeps the access it started with, even after Desktop lowers it. */
function exceedsThreadAccess(session: CodexSession, threadId: string): boolean {
  const limit = getChatThreadAccessLimit(threadId);
  const current = session.requestedMode ?? session.mode;
  return Boolean(limit && current && constrainPermissionMode(current, limit) !== current);
}

function needsAccessRestart(session: CodexSession | undefined): boolean {
  return (
    session?.status === 'ready' &&
    !!session.appThreadId &&
    exceedsThreadAccess(session, session.appThreadId)
  );
}

function checkInteractiveTurn(
  provider: AgentProvider | undefined,
  input: MobileSendChatMessageInput,
) {
  if (!isLocalChatOnlyProvider(provider)) return;
  if ('actionId' in input && input.actionId)
    throw new Error('Choose an interactive chat for this provider.');
  if (input.collaborationMode && input.collaborationMode !== 'default')
    throw new Error(
      `${agentProviderLabel(provider)} supports Build only. Choose a different agent for Plan.`,
    );
  if (provider === 'agy') {
    if (input.reasoningEffort)
      throw new Error('Choose an Antigravity model with the desired reasoning level.');
    const model = input.model?.trim();
    if (model && model !== 'auto') {
      // Reject a stale or cross-provider choice before stopping the previous agent.
      const agy = listCompanionProviders().find((option) => option.id === 'agy');
      if (!agy?.available || !agy.models.some((option) => option.id === model))
        throw new AntigravityModelError(
          'That Antigravity model is unavailable. Refresh the list or choose Auto.',
        );
    }
  }
}

function mobileAccess(provider: AgentProvider, limit?: CodexMode): CodexMode {
  const configured = getSettings().codexMode ?? 'on-request';
  const mode = limit ? constrainPermissionMode(configured, limit) : configured;
  if (!isLocalChatOnlyProvider(provider)) return mode;
  if (mode === 'read-only' || mode === 'workspace-auto')
    throw new Error(
      `${agentProviderLabel(provider)} cannot enforce ${mode} access. Choose a different agent or select on-request on your computer.`,
    );
  return 'on-request';
}

function prepareMobileStart(
  provider: AgentProvider,
  personaId: string,
  mode: CodexMode,
  repoPaths: string[],
  repoIds: string[],
  workspaceId: string | undefined,
  input: MobileStartChatInput,
  client?: PairedChat,
) {
  if (isLocalChatOnlyProvider(provider)) {
    if (!repoIds.length || (provider === 'muse' && repoIds.length !== 1))
      throw new Error('Select one repository to chat with this agent.');
    if (resolvePersonaCodexPolicy(mode, personaId).sandbox === 'read-only')
      throw new Error('Choose a persona that allows edits for this agent.');
  }
  if (!client) return undefined;
  // A workspace chat with no repositories uses an app-owned directory, never a user checkout.
  if (!repoIds.length) {
    if (input.workspaceTrust?.token !== undefined)
      throw new Error('The checkout changed. Refresh and try again.');
    return undefined;
  }
  return authorizeCompanionWorkspace(
    {
      provider,
      repoId: repoIds[0],
      cwd: repoPaths[0],
      readOnly: resolvePersonaCodexPolicy(mode, personaId).sandbox === 'read-only',
    },
    client.source,
    { workspaceId, repoIds, threadId: input.threadId, workspaceTrust: input.workspaceTrust },
  );
}

// A cancelled trust prompt must leave a one-shot Mesh upload available for the confirmed start.
async function withClaimedAttachments(
  input: MobileStartChatInput,
  claim?: PairedChat['claimAttachments'],
) {
  if (!claim) return input.attachments ?? [];
  return [...(input.attachments ?? []), ...(await claim())];
}

/** A steer is addressed to exactly one session. Only a thread continuation may replace it. */
async function sendMobileMessage(
  threadId: string,
  input: MobileSendChatMessageInput,
  claimAttachments?: PairedChat['claimAttachments'],
): Promise<string | undefined> {
  const message = input.message;
  if (!message?.trim()) throw new Error('Message is required.');
  const targetSessionId =
    input.sessionId ??
    listMobileChatThreads().find((thread) => thread.id === threadId)?.activeSessionId;
  const session = targetSessionId ? getCodexSession(targetSessionId) : null;
  if (!targetSessionId || !session) {
    throw new Error('This thread has no running agent. Send again to continue it.');
  }
  if (session.appThreadId && session.appThreadId !== threadId)
    throw new Error('That agent belongs to a different thread. Refresh and try again.');
  checkInteractiveTurn(session.provider, input);
  if (isLocalChatOnlyProvider(session.provider)) {
    resolveCompanionProvider(session.provider);
    assertCodexSessionScope(targetSessionId);
    mobileAccess(session.provider, getChatThreadAccessLimit(threadId));
  }
  if (exceedsThreadAccess(session, threadId)) {
    if (session.status !== 'ready' && session.status !== 'error')
      throw new Error(
        'Access for this thread was reduced on your computer. Stop the run, then send again.',
      );
    throw new Error('Access changed on your computer. Refresh the thread and try again.');
  }
  const thread = getChatThread(threadId);
  // Delivery receipts name the request, so the saved message must share its id.
  const defer = session.provider === 'agy';
  const messageId = defer && session.status === 'busy' ? `mobile:${randomUUID()}` : randomUUID();
  const timestamp = new Date().toISOString();
  const attachments = prepareChatAttachments(
    claimAttachments
      ? await withClaimedAttachments(input, claimAttachments)
      : (input.attachments ?? []),
  );
  if (claimAttachments) {
    const latest = getCodexSession(targetSessionId);
    if (
      !latest ||
      (latest.appThreadId ?? latest.id) !== threadId ||
      latest.status !== session.status ||
      exceedsThreadAccess(latest, threadId)
    )
      throw new Error('The thread changed during upload. Refresh and send again.');
    assertCodexSessionScope(targetSessionId);
  }
  const saveMessage = () => {
    if (!thread) return;
    const current = defer ? (getCodexSession(targetSessionId) ?? session) : session;
    saveCompanionMessage(threadId, session.repoId ?? null, current, {
      id: messageId,
      role: 'user',
      content: message.trim(),
      attachments,
      timestamp,
      personaId: session.personaId,
      sessionId: targetSessionId,
      threadId,
    });
  };
  const options = {
    collaborationMode: input.collaborationMode,
    companion: true,
    reasoningEffort: companionEffort(input, thread, session.provider),
    model: companionModel(session.provider, input.model, getCodexSessionModel(targetSessionId)),
  };
  // AGY can reject the model just before dispatch, even for a previously queued turn.
  if (!defer) saveMessage();
  const commit = () => {
    if (defer) saveMessage();
    if (thread && session.provider && (input.model?.trim() || input.reasoningEffort))
      saveThreadModel(threadId, targetSessionId, {
        provider: session.provider,
        model:
          input.model?.trim() ||
          savedSelection(thread, session.provider)?.model ||
          options.model ||
          getCodexSessionModel(targetSessionId) ||
          undefined,
        reasoningEffort: options.reasoningEffort,
      });
    pushCompanionNotification(
      'sessions',
      'Session updated',
      'A companion message was sent to an active session.',
      'mobile',
    );
    emitCompanionEvent('sessions');
  };
  // A second prompt must not compete with the running turn: guide Codex, queue the others.
  // A plan needs a turn of its own, because guidance runs with the current turn's access.
  if (session.status === 'busy') {
    const canGuide =
      !isAcpAgentProvider(session.provider) &&
      Boolean(session.currentTurnId) &&
      input.collaborationMode !== 'plan';
    const result = await followUpTurn(
      {
        sessionId: targetSessionId,
        requestId: messageId,
        intent: canGuide ? 'guide' : 'queue',
        message: message.trim(),
        attachments,
      },
      defer ? { ...options, onQueuedDispatch: commit } : options,
    );
    if (result.status === 'failed')
      throw new Error(result.error ?? 'The running agent could not accept this message.');
    if (defer && result.status === 'queued') return messageId;
  } else {
    await sendMessage(targetSessionId, message.trim(), attachments, options);
  }
  commit();
}

export async function startMobileWorkflow(
  input: MobileStartChatInput,
  client?: PairedChat,
): Promise<MobileStartChatResult> {
  const action = input.actionId
    ? QUICK_ACTIONS.find((candidate) => candidate.id === input.actionId)
    : undefined;
  if (input.actionId && !action) {
    throw new Error(`Unknown companion quick action: ${input.actionId}`);
  }

  const message = input.message?.trim() || action?.prompt;
  if (!message) throw new Error('Message is required.');

  if (input.threadId !== undefined)
    return continueMobileThread(input.threadId, input, message, client);

  const settings = getSettings();
  const provider = resolveCompanionProvider(input.provider);
  checkInteractiveTurn(provider, input);
  const model = companionModel(provider, input.model);
  const activeWorkspaceId = settings.activeWorkspaceId;
  const targetWorkspaceId = input.workspaceId ?? activeWorkspaceId;
  const workspace = targetWorkspaceId ? safeGetWorkspace(targetWorkspaceId) : undefined;

  if (action?.requiresActiveWorkspace && !workspace) {
    throw new Error('Select an active workspace in the desktop app before launching this action.');
  }

  const workspaceRepoIds = workspace?.repos.map((repo) => repo.id) ?? [];
  const repoIds = input.repoIds?.length ? input.repoIds : workspaceRepoIds;
  const repoPaths = repoIds
    .map((repoId) => workspace?.repos.find((repo) => repo.id === repoId)?.path)
    .filter((repoPath): repoPath is string => Boolean(repoPath));

  if (repoIds.length > 0 && repoPaths.length > 0 && repoPaths.length !== repoIds.length)
    throw new Error('A selected repository is not in this workspace. Refresh and choose again.');
  if (repoIds.length === 0 || repoPaths.length === 0) {
    throw new Error(
      'Add at least one repository to this workspace on your computer before starting a task.',
    );
  }

  // The window reports workspace defaults as it opens. A headless host has no window or defaults.
  if (!hasDesktopReportedAccess() && !isAutomationDaemonMode())
    throw new Error('Mezair is still starting on your computer. Try again in a moment.');
  const access = () =>
    mobileAccess(provider, workspace ? getWorkspaceAccessLimit(workspace.id) : undefined);
  const personaId = input.personaId?.trim() || action?.personaId || 'coder';
  const title = input.title?.trim() || action?.title || titleFromMessage(message);
  const companionConfirmation = prepareMobileStart(
    provider,
    personaId,
    access(),
    repoPaths,
    repoIds,
    workspace?.id,
    input,
    client,
  );
  const attachments = prepareChatAttachments(
    await withClaimedAttachments(input, client?.claimAttachments),
  );
  const codexMode = access();
  const thread = createChatThread({
    workspaceId: workspace?.id ?? null,
    personaId,
    title,
    repoIds,
    activeRepoId: repoIds[0] ?? null,
  });
  let session: Awaited<ReturnType<typeof startSession>>;
  try {
    session = await startSession(repoPaths, repoIds, personaId, {
      threadId: thread.id,
      provider,
      model,
      codexMode,
      companionConfirmation,
      workspace: workspace ? { workspaceId: workspace.id } : undefined,
    });
  } catch (err) {
    deleteChatThread(thread.id);
    throw err;
  }

  return runMobileTurn({ thread, session, title, message, attachments, model, input });
}

function sendChatEventToWindows(event: CodexEvent & { sessionId: string; appThreadId: string }) {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send('chat:event', event);
}

/**
 * Save a companion's message and tell open windows. They did not start this session, so without
 * the event they would ignore its output.
 */
function saveCompanionMessage(
  threadId: string,
  repoId: string | null,
  session: CodexSession,
  message: ChatMessage,
): void {
  saveChatEntry(threadId, repoId, session.id, message);
  const thread = getChatThread(threadId);
  if (!thread) return;
  sendChatEventToWindows({
    type: 'companion_turn',
    sessionId: session.id,
    appThreadId: threadId,
    companionTurn: { thread, session, message },
  });
}

/** Save the companion's choice and tell open windows, which may be showing this thread. */
function saveThreadModel(
  threadId: string,
  sessionId: string,
  modelSelection: ThreadModelSelection,
): void {
  updateChatThread(threadId, { modelSelection });
  sendChatEventToWindows({
    type: 'model_selection',
    sessionId,
    appThreadId: threadId,
    modelSelection,
  });
}

/** A thread's saved model and effort only apply while it stays on the same provider. */
function savedSelection(
  thread: Pick<ChatThread, 'modelSelection'> | null,
  provider: AgentProvider | undefined,
): ChatThread['modelSelection'] {
  return thread?.modelSelection?.provider === provider ? thread?.modelSelection : undefined;
}

/** Effort belongs to a single model. In particular, Muse's CLI default takes no override. */
function companionEffort(
  input: MobileSendChatMessageInput,
  thread: Pick<ChatThread, 'modelSelection'> | null,
  provider: AgentProvider | undefined,
) {
  const saved = savedSelection(thread, provider);
  const requested = input.model?.trim();
  if (
    provider === 'agy' ||
    (provider === 'muse' && (requested || saved?.model || 'auto') === 'auto')
  )
    return undefined;
  return (
    input.reasoningEffort ??
    (!requested || requested === saved?.model ? saved?.reasoningEffort : undefined)
  );
}

/** ACP agents must not inherit the Codex model from Settings. */
function companionModel(
  provider: AgentProvider | undefined,
  requested: string | undefined,
  current?: string | null,
): string | undefined {
  return requested?.trim() || (isAcpAgentProvider(provider) ? current || 'auto' : undefined);
}

/**
 * Continue an existing thread. The same provider resumes its own session when it can;
 * a different provider starts on the same thread with the transcript.
 */
async function continueMobileThread(
  threadId: string,
  input: MobileStartChatInput,
  message: string,
  client?: PairedChat,
): Promise<MobileStartChatResult> {
  const thread = typeof threadId === 'string' ? getChatThread(threadId) : null;
  if (!thread || thread.temporary)
    throw new Error('This thread is no longer available. Refresh and try again.');
  if (thread.externalAgentConnectionId)
    throw new Error('This conversation runs through an external agent. Continue it on Desktop.');
  if (input.workspaceId !== undefined && input.workspaceId !== thread.workspaceId)
    throw new Error('This thread belongs to a different workspace. Refresh and try again.');

  const live = listActiveCodexSessions().find((session) => session.appThreadId === threadId);
  const binding = getChatThreadProviderBinding(threadId);
  const summaryProvider = listMobileChatThreads().find((item) => item.id === threadId)?.provider;
  const previous =
    live?.provider ?? thread.modelSelection?.provider ?? binding?.provider ?? summaryProvider;
  const provider = resolveCompanionProvider(input.provider ?? previous);
  checkInteractiveTurn(provider, input);

  if (live && live.provider === provider && live.status !== 'error' && !needsAccessRestart(live)) {
    if (input.workspaceTrust?.token !== undefined)
      throw new Error(
        'This session changed during confirmation. Review the thread and send again.',
      );
    const queuedRequestId = await sendMobileMessage(
      threadId,
      { ...input, message, sessionId: live.id },
      client?.claimAttachments,
    );
    return {
      ...mobileStartResult(threadId, getCodexSession(live.id) ?? live, message),
      ...(queuedRequestId ? { queuedRequestId } : {}),
    };
  }
  if (live && live.status !== 'ready' && live.status !== 'error')
    throw new Error('Stop the running agent before handing this thread to another provider.');

  const repoPaths =
    resolveReviewRepairPaths(threadId, thread.repoIds) ?? threadRepoPaths(thread.repoIds);
  if (repoPaths.length !== thread.repoIds.length)
    throw new Error('A repository in this thread is unavailable. Reconnect it on your computer.');
  const access = () =>
    mobileAccess(
      provider,
      thread.purpose === 'side-question' ? 'read-only' : getChatThreadAccessCeiling(threadId),
    );
  const companionConfirmation = prepareMobileStart(
    provider,
    thread.personaId,
    access(),
    repoPaths,
    thread.repoIds,
    thread.workspaceId ?? undefined,
    input,
    client && { ...client, source: JSON.stringify([client.source, live?.id]) },
  );
  const attachments = prepareChatAttachments(
    client?.claimAttachments
      ? await withClaimedAttachments(input, client?.claimAttachments)
      : (input.attachments ?? []),
  );
  // Uploads can finish after Desktop has started a different turn. Do not interrupt it.
  if (client?.claimAttachments) {
    const current = listActiveCodexSessions().find((s) => s.appThreadId === threadId);
    if (current?.id !== live?.id || current?.status !== live?.status)
      throw new Error('The thread changed during upload. Refresh and send again.');
    access();
  }
  const saved = savedSelection(thread, provider);
  const model = companionModel(provider, input.model ?? saved?.model);
  if (live) await stopSessionAndWait(live.id);
  // The desktop window owns per-thread access, so never exceed what it last chose. Read it
  // here: startSession fences later changes, and nothing may be awaited in between.
  const codexMode = access();
  const session = await startSession(repoPaths, thread.repoIds, thread.personaId, {
    threadId,
    provider,
    model,
    codexMode,
    companionConfirmation,
    providerThreadId: binding?.provider === provider ? binding.providerThreadId : undefined,
    workspace: thread.workspaceId ? { workspaceId: thread.workspaceId } : undefined,
  });
  return runMobileTurn({
    thread,
    session,
    title: thread.title,
    message,
    attachments,
    model,
    input,
  });
}

function threadRepoPaths(repoIds: string[]): string[] {
  const find = getDb().prepare('SELECT path FROM repos WHERE id = ?');
  return repoIds.flatMap((repoId) => {
    const row = find.get(repoId) as { path: string } | undefined;
    return row ? [row.path] : [];
  });
}

async function runMobileTurn(turn: {
  thread: Pick<ChatThread, 'id' | 'personaId' | 'repoIds' | 'modelSelection'>;
  session: CodexSession;
  title: string;
  message: string;
  attachments: ChatAttachment[];
  model: string | undefined;
  input: MobileStartChatInput;
}): Promise<MobileStartChatResult> {
  const { thread, session, message, attachments, input } = turn;
  const reasoningEffort = companionEffort(input, thread, session.provider);
  const dispatch = () =>
    sendMessage(session.id, message, attachments, {
      collaborationMode: input.collaborationMode,
      companion: true,
      reasoningEffort,
      model: turn.model,
    });
  // createChatSession replaces the native binding. Keep the previous one until AGY has
  // confirmed the exact variant and accepted the prompt write, before any output can arrive.
  const defer = session.provider === 'agy';
  try {
    if (exceedsThreadAccess(session, thread.id))
      throw new Error('Access changed on your computer while this was starting. Send it again.');
    if (defer) await dispatch();
  } catch (error) {
    await stopSessionAndWait(session.id);
    if (input.threadId === undefined && !hasActiveThreadSession(thread.id)) {
      const current = getChatThread(thread.id);
      if (current && !current.checkoutLocked && !current.messageCount) deleteChatThread(thread.id);
    }
    throw error;
  }
  const repoId = thread.repoIds[0] ?? null;
  createChatSession(
    thread.id,
    repoId,
    thread.personaId,
    session.id,
    session.providerThreadId ?? null,
    session.provider,
  );
  const active = defer ? (getCodexSession(session.id) ?? session) : session;
  saveCompanionMessage(thread.id, repoId, active, {
    id: randomUUID(),
    role: 'user',
    content: message,
    attachments,
    timestamp: new Date().toISOString(),
    personaId: thread.personaId,
    sessionId: session.id,
    threadId: thread.id,
  });
  if (session.provider)
    saveThreadModel(thread.id, session.id, {
      provider: session.provider,
      model: getCodexSessionModel(session.id) ?? turn.model,
      reasoningEffort,
    });
  if (!defer) await dispatch();
  pushCompanionNotification(
    'sessions',
    'Workflow started',
    `${turn.title} is running on the desktop host.`,
    'mobile',
  );
  emitCompanionEvent('sessions');
  return mobileStartResult(thread.id, active, message);
}

function mobileStartResult(
  threadId: string,
  session: CodexSession,
  queuedMessage: string,
): MobileStartChatResult {
  const thread = listMobileChatThreads().find((candidate) => candidate.id === threadId);
  if (!thread) {
    throw new Error('Started workflow, but failed to load the companion thread summary.');
  }
  return { thread, session, queuedMessage };
}

async function listMobileChatSkills(query: string) {
  const normalized = query.trim().toLowerCase();
  const { skills } = await getCodexRegistrySnapshot();
  const matches = normalized
    ? skills.filter((skill) =>
        [skill.name, skill.description, skill.source, ...(skill.tags ?? [])]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(normalized),
      )
    : skills;
  return matches.slice(0, 30);
}

function enrichMobileApprovalRequests(
  approvals: MobileOverview['pendingApprovals'],
  activeWorkspace: MobileOverview['activeWorkspace'],
  activeSessions: MobileOverview['activeSessions'],
): MobileOverview['pendingApprovals'] {
  return approvals.map((approval) => {
    const session = activeSessions.find((candidate) => candidate.id === approval.sessionId);
    const workspace = resolveSessionWorkspace(session, activeWorkspace);
    const repo = session?.repoId
      ? workspace?.repos.find((candidate) => candidate.id === session.repoId)
      : undefined;

    return {
      ...approval,
      workspaceId: workspace?.id,
      workspaceName: workspace?.name,
      repoId: repo?.id ?? session?.repoId,
      repoName: repo?.name ?? repo?.path ?? approval.repoName,
      policy: buildApprovalPolicy(approval),
    };
  });
}

export function buildMobileWorkQueue(
  activeWorkspace: MobileOverview['activeWorkspace'],
  activeSessions: MobileOverview['activeSessions'],
  pendingApprovals: MobileOverview['pendingApprovals'],
  threads: MobileOverview['threads'],
): MobileWorkQueueItem[] {
  const approvalItems = pendingApprovals.map((approval): MobileWorkQueueItem => {
    const policy = approval.policy ?? buildApprovalPolicy(approval);
    return {
      id: `approval:${approval.sessionId}:${approval.requestKey}`,
      kind: 'approval',
      priority: approvalPriority(policy.risk),
      title: policy.summary,
      detail: approval.reason ?? policy.requestedAction,
      statusLabel: policy.requiresFullReview ? 'Desktop review' : 'Needs approval',
      updatedAt: approval.createdAt,
      workspaceId: approval.workspaceId,
      workspaceName: approval.workspaceName,
      repoId: approval.repoId,
      repoName: approval.repoName,
      sessionId: approval.sessionId,
      requestKey: approval.requestKey,
      risk: policy.risk,
      requiresDesktopReview: policy.requiresFullReview,
      actionLabel: policy.requiresFullReview ? 'Open Mac' : 'Decide',
    };
  });

  const sessionItems = activeSessions.map((session): MobileWorkQueueItem => {
    const thread = threads.find((candidate) => candidate.activeSessionId === session.id);
    const approvalCount = pendingApprovals.filter(
      (approval) => approval.sessionId === session.id,
    ).length;
    const workspace = resolveSessionWorkspace(session, activeWorkspace);
    const repo = session.repoId
      ? workspace?.repos.find((candidate) => candidate.id === session.repoId)
      : undefined;

    return {
      id: `session:${session.id}`,
      kind: 'session',
      priority:
        session.status === 'error'
          ? 'critical'
          : approvalCount > 0
            ? 'high'
            : session.status === 'busy' || session.status === 'starting'
              ? 'normal'
              : 'low',
      title: thread?.title ?? `${session.personaId} session`,
      detail:
        approvalCount > 0
          ? `${approvalCount} approval${approvalCount === 1 ? '' : 's'} blocking this run.`
          : session.status === 'busy'
            ? 'Agent is working on the desktop host.'
            : session.status === 'starting'
              ? 'Starting the local Codex process.'
              : session.status === 'error'
                ? 'Session hit an error and needs attention.'
                : 'Session is ready for steering or handoff.',
      statusLabel: approvalCount > 0 ? 'Blocked' : sessionStatusLabel(session.status),
      updatedAt: thread?.updatedAt ?? session.startedAt,
      workspaceId: workspace?.id,
      workspaceName: workspace?.name,
      repoId: repo?.id ?? session.repoId,
      repoName: repo?.name ?? repo?.path,
      sessionId: session.id,
      threadId: thread?.id ?? session.appThreadId,
      actionLabel:
        session.status === 'busy' || session.status === 'starting' ? 'Interrupt' : 'Open thread',
    };
  });

  const activeThreadIds = new Set(
    sessionItems
      .map((item) => item.threadId)
      .filter((threadId): threadId is string => Boolean(threadId)),
  );
  const recentThreadItems = threads
    .filter((thread) => !activeThreadIds.has(thread.id) && thread.pendingApprovalCount === 0)
    .slice(0, 4)
    .map((thread): MobileWorkQueueItem => {
      const repo = activeWorkspace?.repos[0];
      return {
        id: `thread:${thread.id}`,
        kind: 'thread',
        priority: 'low',
        title: thread.title,
        detail: thread.preview ?? `${thread.personaId} thread`,
        statusLabel: 'Recent',
        updatedAt: thread.updatedAt,
        workspaceId: thread.workspaceId,
        workspaceName:
          thread.workspaceId && thread.workspaceId === activeWorkspace?.id
            ? activeWorkspace.name
            : undefined,
        repoId: repo?.id,
        repoName: repo?.name ?? repo?.path,
        threadId: thread.id,
        sessionId: thread.activeSessionId,
        actionLabel: 'Continue',
      };
    });

  return [...approvalItems, ...sessionItems, ...recentThreadItems]
    .sort(compareWorkQueueItems)
    .slice(0, 12);
}

export function buildMobileWorkspaceHealth(
  activeWorkspace: MobileOverview['activeWorkspace'],
): MobileWorkspaceHealth {
  if (!activeWorkspace) {
    return emptyWorkspaceHealth();
  }

  const repoIds = activeWorkspace.repos.map((repo) => repo.id);
  if (repoIds.length === 0) {
    const lifecycleSignals = buildLifecycleSignals(activeWorkspace.id);
    return {
      ...emptyWorkspaceHealth(),
      lifecycleItemCount: lifecycleSignals.count,
      signals: lifecycleSignals.signals,
    };
  }

  const reviewFindings = listMobileReviewFindings(repoIds);
  const securityFindings = listMobileSecurityFindings(repoIds);
  const lifecycleSignals = buildLifecycleSignals(activeWorkspace.id);
  const workItemSignals = buildWorkItemSignals(activeWorkspace.id);
  const signals = [
    ...reviewFindings.slice(0, 10).map(reviewFindingSignal),
    ...securityFindings.slice(0, 10).map(securityFindingSignal),
    ...lifecycleSignals.signals,
    ...workItemSignals.signals,
  ]
    .sort(compareWorkspaceSignals)
    .slice(0, 30);

  return {
    reviewFindingCount: reviewFindings.length,
    securityFindingCount: securityFindings.length,
    lifecycleItemCount: lifecycleSignals.count,
    workItemCount: workItemSignals.count,
    criticalCount:
      reviewFindings.filter((finding) => finding.severity === 'critical').length +
      securityFindings.filter((finding) => finding.severity === 'critical').length,
    highCount:
      reviewFindings.filter((finding) => finding.severity === 'major').length +
      securityFindings.filter((finding) => finding.severity === 'high').length,
    signals,
  };
}

function emptyWorkspaceHealth(): MobileWorkspaceHealth {
  return {
    reviewFindingCount: 0,
    securityFindingCount: 0,
    lifecycleItemCount: 0,
    workItemCount: 0,
    criticalCount: 0,
    highCount: 0,
    signals: [],
  };
}

function databaseHasTables(tableNames: string[]): boolean {
  if (tableNames.length === 0) return true;
  const placeholders = tableNames.map(() => '?').join(',');
  const rows = getDb()
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`)
    .all(...tableNames) as { name: string }[];
  const existing = new Set(rows.map((row) => row.name));
  return tableNames.every((tableName) => existing.has(tableName));
}

function listMobileReviewFindings(repoIds: string[]): MobileReviewFindingRow[] {
  if (repoIds.length === 0) return [];
  if (!databaseHasTables(['code_review_findings', 'code_reviews'])) return [];
  return getDb()
    .prepare(
      `SELECT
         f.id,
         f.review_id,
         cr.repo_id,
         repos.name AS repo_name,
         f.severity,
         f.category,
         f.file_path,
         f.description,
         cr.started_at
       FROM code_review_findings f
       JOIN code_reviews cr ON cr.id = f.review_id
       LEFT JOIN repos ON repos.id = cr.repo_id
       WHERE f.dismissed = 0
         AND cr.repo_id IN (${repoIds.map(() => '?').join(',')})
       ORDER BY
         CASE f.severity
           WHEN 'critical' THEN 0
           WHEN 'major' THEN 1
           WHEN 'minor' THEN 2
           WHEN 'suggestion' THEN 3
           WHEN 'nitpick' THEN 4
           ELSE 5
         END,
         cr.started_at DESC
       LIMIT 20`,
    )
    .all(...repoIds) as MobileReviewFindingRow[];
}

function listMobileSecurityFindings(repoIds: string[]): MobileSecurityFindingRow[] {
  if (repoIds.length === 0) return [];
  if (!databaseHasTables(['security_findings', 'security_audits'])) return [];
  try {
    return getDb()
      .prepare(
        `SELECT
           f.id,
           f.audit_id,
           a.repo_id,
           repos.name AS repo_name,
           f.severity,
           f.category,
           f.affected_files,
           f.description,
           a.started_at
         FROM security_findings f
         JOIN security_audits a ON a.id = f.audit_id
         LEFT JOIN repos ON repos.id = a.repo_id
         WHERE f.dismissed = 0
           AND a.repo_id IN (${repoIds.map(() => '?').join(',')})
         ORDER BY
           CASE f.severity
             WHEN 'critical' THEN 0
             WHEN 'high' THEN 1
             WHEN 'medium' THEN 2
             WHEN 'low' THEN 3
             WHEN 'info' THEN 4
             ELSE 5
           END,
           a.started_at DESC
         LIMIT 20`,
      )
      .all(...repoIds) as MobileSecurityFindingRow[];
  } catch (error) {
    if (isMissingSqliteTableError(error)) return [];
    throw error;
  }
}

function buildLifecycleSignals(workspaceId: string): {
  count: number;
  signals: MobileWorkspaceSignal[];
} {
  const items = listLifecycleItems(workspaceId);
  return {
    count: items.length,
    signals: items.slice(0, 10).map((item) => ({
      id: `lifecycle:${item.id}`,
      kind: 'lifecycle',
      priority: 'normal',
      title: item.title,
      detail:
        item.description ??
        `${item.linkedRepoIds.length} linked repo${item.linkedRepoIds.length === 1 ? '' : 's'}`,
      statusLabel: item.stage,
      updatedAt: item.updatedAt,
      sourceId: item.id,
      actionId: 'work-items',
    })),
  };
}

function buildWorkItemSignals(workspaceId?: string): {
  count: number;
  signals: MobileWorkspaceSignal[];
} {
  if (!databaseHasTables(['scoped_work_items_cache'])) {
    return { count: 0, signals: [] };
  }

  const rows = cachedWorkItemRows(workspaceId)
    .filter(
      (row) =>
        !['done', 'closed', 'resolved', 'complete', 'completed'].includes(row.state.toLowerCase()),
    )
    .sort((a, b) => a.priority - b.priority || b.fetched_at.localeCompare(a.fetched_at))
    .slice(0, 12);

  return {
    count: rows.length,
    signals: rows.map((row) => ({
      id: `work-item:${row.id}`,
      kind: 'work_item',
      priority: row.priority !== null && row.priority <= 1 ? 'high' : 'low',
      title: row.title ?? row.id,
      detail: row.type ?? 'Tracked work item',
      statusLabel: row.state ?? 'Open',
      updatedAt: row.fetched_at ?? new Date().toISOString(),
      sourceId: row.id,
      actionId: 'work-items',
    })),
  };
}

function getMobileWorkspaceSignalDetail(signalId: string): MobileWorkspaceSignalDetail | null {
  const [kind, ...idParts] = signalId.split(':');
  const sourceId = idParts.join(':');
  if (!sourceId) return null;

  switch (kind) {
    case 'review-finding':
      return getMobileReviewFindingDetail(sourceId);
    case 'security-finding':
      return getMobileSecurityFindingDetail(sourceId);
    case 'lifecycle':
      return getMobileLifecycleDetail(sourceId);
    case 'work-item':
      return getMobileWorkItemDetail(sourceId);
    default:
      return null;
  }
}

function getMobileReviewFindingDetail(findingId: string): MobileWorkspaceSignalDetail | null {
  if (!databaseHasTables(['code_review_findings', 'code_reviews'])) return null;

  const row = getDb()
    .prepare(
      `SELECT
         f.id,
         f.review_id,
         cr.repo_id,
         repos.name AS repo_name,
         f.severity,
         f.category,
         f.file_path,
         f.line_start,
         f.line_end,
         f.description,
         f.suggestion,
         f.work_item_id,
         f.pr_comment_url,
         f.pr_commented_at,
         cr.mode AS review_mode,
         cr.scope_type AS review_scope_type,
         cr.scope_ref AS review_scope_ref,
         cr.status AS review_status,
         cr.summary AS review_summary,
         cr.verification_status,
         cr.verification_summary,
         cr.started_at,
         cr.completed_at
       FROM code_review_findings f
       JOIN code_reviews cr ON cr.id = f.review_id
       LEFT JOIN repos ON repos.id = cr.repo_id
       WHERE f.id = ? AND f.dismissed = 0`,
    )
    .get(findingId) as MobileReviewFindingDetailRow | undefined;
  if (!row) return null;

  const signal = reviewFindingSignal(row);
  return {
    signal,
    summary: row.review_summary ?? undefined,
    description: row.description,
    recommendation: row.suggestion ?? undefined,
    files: row.file_path
      ? [
          {
            path: row.file_path,
            lineStart: row.line_start ?? undefined,
            lineEnd: row.line_end ?? undefined,
          },
        ]
      : [],
    linkedWorkItemId: row.work_item_id ?? undefined,
    provenance: compactProvenance([
      ['Review', row.review_id],
      ['Mode', row.review_mode],
      ['Scope', [row.review_scope_type, row.review_scope_ref].filter(Boolean).join(' / ')],
      ['Status', row.review_status],
      ['Verification', row.verification_status],
      ['PR comment', row.pr_comment_url],
      ['Commented', row.pr_commented_at],
      ['Completed', row.completed_at],
    ]),
  };
}

function getMobileSecurityFindingDetail(findingId: string): MobileWorkspaceSignalDetail | null {
  if (!databaseHasTables(['security_findings', 'security_audits'])) return null;

  let row: MobileSecurityFindingDetailRow | undefined;
  try {
    row = getDb()
      .prepare(
        `SELECT
           f.id,
           f.audit_id,
           a.repo_id,
           repos.name AS repo_name,
           f.severity,
           f.category,
           f.affected_files,
           f.owasp_ref,
           f.cwe_ref,
           f.description,
           f.remediation,
           f.work_item_id,
           a.scope AS audit_scope,
           a.status AS audit_status,
           a.summary AS audit_summary,
           a.model_version,
           a.started_at,
           a.completed_at
         FROM security_findings f
         JOIN security_audits a ON a.id = f.audit_id
         LEFT JOIN repos ON repos.id = a.repo_id
         WHERE f.id = ? AND f.dismissed = 0`,
      )
      .get(findingId) as MobileSecurityFindingDetailRow | undefined;
  } catch (error) {
    if (isMissingSqliteTableError(error)) return null;
    throw error;
  }
  if (!row) return null;

  const files = parseAffectedFiles(row.affected_files).map((path) => ({ path }));
  return {
    signal: securityFindingSignal(row),
    summary: row.audit_summary ?? undefined,
    description: row.description,
    recommendation: row.remediation ?? undefined,
    files,
    linkedWorkItemId: row.work_item_id ?? undefined,
    provenance: compactProvenance([
      ['Audit', row.audit_id],
      ['Scope', row.audit_scope],
      ['Status', row.audit_status],
      ['OWASP', row.owasp_ref],
      ['CWE', row.cwe_ref],
      ['Model', row.model_version],
      ['Completed', row.completed_at],
    ]),
  };
}

function getMobileLifecycleDetail(itemId: string): MobileWorkspaceSignalDetail | null {
  try {
    const item = getLifecycleItem(itemId);
    const repoNames = item.linkedRepoIds.map((repoId) => getRepoName(repoId) ?? repoId);
    return {
      signal: {
        id: `lifecycle:${item.id}`,
        kind: 'lifecycle',
        priority: 'normal',
        title: item.title,
        detail:
          item.description ??
          `${item.linkedRepoIds.length} linked repo${item.linkedRepoIds.length === 1 ? '' : 's'}`,
        statusLabel: item.stage,
        updatedAt: item.updatedAt,
        sourceId: item.id,
        actionId: 'work-items',
      },
      description: item.description,
      files: [],
      linkedWorkItemId: item.linkedWorkItemId,
      provenance: compactProvenance([
        ['Stage', item.stage],
        ['Classification', item.changeClassification],
        ['Linked repos', repoNames.join(', ')],
        ['Work item provider', item.linkedWorkItemProvider],
        ['Created', item.createdAt],
        ['Updated', item.updatedAt],
      ]),
    };
  } catch {
    return null;
  }
}

function getMobileWorkItemDetail(workItemId: string): MobileWorkspaceSignalDetail | null {
  const row = cachedWorkItemRows(getSettings().activeWorkspaceId).find(
    (row) => row.id === workItemId,
  );
  if (!row) return null;

  const signal: MobileWorkspaceSignal = {
    id: `work-item:${row.id}`,
    kind: 'work_item' as const,
    priority: row.priority !== null && row.priority <= 1 ? 'high' : 'low',
    title: row.title ?? row.id,
    detail: row.type ?? 'Tracked work item',
    statusLabel: row.state ?? 'Open',
    updatedAt: row.fetched_at ?? new Date().toISOString(),
    sourceId: row.id,
    actionId: 'work-items',
  };

  return {
    signal,
    description: row.description ?? undefined,
    recommendation: row.acceptance_criteria ?? undefined,
    files: [],
    linkedWorkItemId: row.id,
    provenance: compactProvenance([
      ['Type', row.type],
      ['State', row.state],
      ['Priority', row.priority === null ? undefined : String(row.priority)],
      ['Assignee', row.assignee],
      ['Tags', row.tags],
      ['Iteration', row.iteration_path],
      ['Parent', row.parent_id],
      ['Repo URL', row.repo_url],
      ['Fetched', row.fetched_at],
    ]),
  };
}

function reviewFindingSignal(row: MobileReviewFindingRow): MobileWorkspaceSignal {
  return {
    id: `review-finding:${row.id}`,
    kind: 'code_review',
    priority: reviewSeverityPriority(row.severity),
    title: row.description,
    detail: [row.category, row.file_path].filter(Boolean).join(' / ') || 'Code review finding',
    statusLabel: row.severity,
    updatedAt: row.started_at,
    repoId: row.repo_id,
    repoName: row.repo_name ?? undefined,
    sourceId: row.review_id,
    actionId: 'review-diff',
  };
}

function securityFindingSignal(row: MobileSecurityFindingRow): MobileWorkspaceSignal {
  return {
    id: `security-finding:${row.id}`,
    kind: 'security',
    priority: securitySeverityPriority(row.severity),
    title: row.description,
    detail:
      [row.category, firstAffectedFile(row.affected_files)].filter(Boolean).join(' / ') ||
      'Security finding',
    statusLabel: row.severity,
    updatedAt: row.started_at,
    repoId: row.repo_id,
    repoName: row.repo_name ?? undefined,
    sourceId: row.audit_id,
    actionId: 'security-sweep',
  };
}

function compactProvenance(
  entries: Array<[label: string, value: string | null | undefined]>,
): MobileWorkspaceSignalDetail['provenance'] {
  return entries
    .map(([label, value]) => ({ label, value: value?.trim() ?? '' }))
    .filter((entry) => entry.value.length > 0);
}

function getRepoName(repoId: string): string | undefined {
  const row = getDb().prepare('SELECT name, path FROM repos WHERE id = ?').get(repoId) as
    { name: string | null; path: string | null } | undefined;
  return row?.name ?? row?.path ?? undefined;
}

function firstAffectedFile(value: string | null): string | undefined {
  return parseAffectedFiles(value)[0];
}

function parseAffectedFiles(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0,
    );
  } catch {
    return [];
  }
}

function reviewSeverityPriority(severity: string): MobileWorkQueueItem['priority'] {
  if (severity === 'critical') return 'critical';
  if (severity === 'major') return 'high';
  if (severity === 'minor') return 'normal';
  return 'low';
}

function securitySeverityPriority(severity: string): MobileWorkQueueItem['priority'] {
  if (severity === 'critical') return 'critical';
  if (severity === 'high') return 'high';
  if (severity === 'medium') return 'normal';
  return 'low';
}

function compareWorkspaceSignals(a: MobileWorkspaceSignal, b: MobileWorkspaceSignal): number {
  const priorityDelta = queuePriorityRank(a.priority) - queuePriorityRank(b.priority);
  if (priorityDelta !== 0) return priorityDelta;
  return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
}

function queuePriorityRank(priority: MobileWorkQueueItem['priority']): number {
  switch (priority) {
    case 'critical':
      return 0;
    case 'high':
      return 1;
    case 'normal':
      return 2;
    case 'low':
      return 3;
  }
}

export function buildWorkflowDigest(
  activeWorkspace: MobileOverview['activeWorkspace'],
  activeSessions: MobileOverview['activeSessions'],
  pendingApprovals: MobileOverview['pendingApprovals'],
  threads: MobileOverview['threads'],
): MobileWorkflowDigest {
  const busySessions = activeSessions.filter((session) => session.status === 'busy').length;
  const readySessions = activeSessions.filter((session) => session.status === 'ready').length;
  const workspaceRepos = activeWorkspace?.repos.length ?? 0;

  if (!activeWorkspace) {
    return {
      health: 'unconfigured',
      headline: 'No active workspace',
      detail: 'Choose a workspace on the Mac before launching remote workflows.',
      counts: buildWorkflowCounts(
        pendingApprovals.length,
        activeSessions.length,
        busySessions,
        readySessions,
        threads.length,
        workspaceRepos,
      ),
    };
  }

  if (pendingApprovals.length > 0) {
    return {
      health: 'needs-approval',
      headline: `${pendingApprovals.length} approval${pendingApprovals.length === 1 ? '' : 's'} waiting`,
      detail: 'Remote review is the fastest way to unblock the running session.',
      counts: buildWorkflowCounts(
        pendingApprovals.length,
        activeSessions.length,
        busySessions,
        readySessions,
        threads.length,
        workspaceRepos,
      ),
    };
  }

  if (busySessions > 0) {
    return {
      health: 'busy',
      headline: `${busySessions} session${busySessions === 1 ? '' : 's'} working`,
      detail: 'Keep an eye on progress, interrupt bad turns, or send steering input.',
      counts: buildWorkflowCounts(
        pendingApprovals.length,
        activeSessions.length,
        busySessions,
        readySessions,
        threads.length,
        workspaceRepos,
      ),
    };
  }

  if (activeSessions.length > 0) {
    return {
      health: 'ready',
      headline: 'Sessions ready',
      detail: 'You can continue, summarise, review, or hand off without opening the full app.',
      counts: buildWorkflowCounts(
        pendingApprovals.length,
        activeSessions.length,
        busySessions,
        readySessions,
        threads.length,
        workspaceRepos,
      ),
    };
  }

  return {
    health: workspaceRepos > 0 ? 'idle' : 'unconfigured',
    headline: workspaceRepos > 0 ? 'Ready to launch' : 'Workspace needs repos',
    detail:
      workspaceRepos > 0
        ? 'Start a focused review, test hunt, or handoff from any companion surface.'
        : 'Add a repo to this workspace before launching agent workflows.',
    counts: buildWorkflowCounts(
      pendingApprovals.length,
      activeSessions.length,
      busySessions,
      readySessions,
      threads.length,
      workspaceRepos,
    ),
  };
}

function approvalPriority(risk: MobileWorkQueueItem['risk']): MobileWorkQueueItem['priority'] {
  if (risk === 'destructive' || risk === 'high') return 'critical';
  if (risk === 'medium') return 'high';
  return 'normal';
}

function sessionStatusLabel(status: MobileOverview['activeSessions'][number]['status']): string {
  switch (status) {
    case 'busy':
      return 'Working';
    case 'starting':
      return 'Starting';
    case 'error':
      return 'Error';
    case 'ready':
      return 'Ready';
  }
}

function compareWorkQueueItems(a: MobileWorkQueueItem, b: MobileWorkQueueItem): number {
  const priorityOrder: Record<MobileWorkQueueItem['priority'], number> = {
    critical: 0,
    high: 1,
    normal: 2,
    low: 3,
  };
  const priorityDelta = priorityOrder[a.priority] - priorityOrder[b.priority];
  if (priorityDelta !== 0) return priorityDelta;
  return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
}

function resolveSessionWorkspace(
  session: MobileOverview['activeSessions'][number] | undefined,
  activeWorkspace: MobileOverview['activeWorkspace'],
): MobileOverview['activeWorkspace'] {
  if (!session?.workspaceId) return activeWorkspace;
  if (activeWorkspace?.id === session.workspaceId) return activeWorkspace;
  return safeGetWorkspace(session.workspaceId);
}

function buildWorkflowCounts(
  pendingApprovals: number,
  activeSessions: number,
  busySessions: number,
  readySessions: number,
  recentThreads: number,
  workspaceRepos: number,
): MobileWorkflowDigest['counts'] {
  return {
    pendingApprovals,
    activeSessions,
    busySessions,
    readySessions,
    recentThreads,
    workspaceRepos,
  };
}

function titleFromMessage(message: string): string {
  const firstLine =
    message
      .split('\n')
      .find((line) => line.trim())
      ?.trim() ?? 'Remote workflow';
  return firstLine.length > 64 ? `${firstLine.slice(0, 61)}...` : firstLine;
}

function resolveMobileApproval(
  sessionId: string,
  requestKey: string,
  decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel' | undefined,
  optionId?: string,
  reviewId?: string,
): void {
  if (!decision) throw new Error('Approval decision is required.');
  const approval = listPendingApprovalRequests().find(
    (candidate) => candidate.sessionId === sessionId && candidate.requestKey === requestKey,
  );
  if (!approval) throw new Error('Approval request is no longer active.');
  if (approval.oneTime && decision !== 'decline' && decision !== 'cancel') {
    if (
      decision !== 'accept' ||
      !reviewId ||
      reviewId !== approval.oneTime.reviewId ||
      optionId !== undefined ||
      buildApprovalPolicy(approval).requiresFullReview
    )
      throw new Error('Review the current one-time request on your phone or computer.');
    const session = getCodexSession(sessionId);
    if (!session?.appThreadId || exceedsThreadAccess(session, session.appThreadId))
      throw new Error('This session no longer has access. Refresh the thread.');
  }
  if (optionId === undefined) {
    resolveApproval(sessionId, approval.requestId, decision);
  } else {
    resolveApproval(sessionId, approval.requestId, decision, optionId);
  }
  pushCompanionNotification(
    'approvals',
    decision === 'decline' ? 'Approval declined' : 'Approval resolved',
    'An approval was resolved from a paired companion surface.',
    'mobile',
  );
  emitCompanionEvent('approvals');
}

export function approveCarPlayApproval(approval: CarPlayApprovalRequest): void {
  const policy = buildApprovalPolicy(approval);
  if (!isCarPlayActionAllowed(policy, 'approve')) {
    throw new Error('Requires desktop review');
  }
  resolveMobileApproval(approval.sessionId, approval.requestKey, 'accept');
  pushCompanionNotification(
    'approvals',
    'Approved',
    'A low-risk approval was accepted from Mezair Drive.',
    'carplay',
  );
}

export function markCarPlayApprovalForLater(approval: CarPlayApprovalRequest): void {
  const policy = buildApprovalPolicy(approval);
  if (!isCarPlayActionAllowed(policy, 'mark-for-later')) {
    throw new Error('This approval cannot be marked for later from CarPlay.');
  }

  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO companion_review_items
       (id, workspace_id, session_id, request_key, title, summary, requested_action, risk, surface, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'carplay', 'later', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = 'later',
         updated_at = excluded.updated_at`,
    )
    .run(
      approval.id,
      approval.workspaceId ?? null,
      approval.sessionId,
      approval.requestKey,
      approval.title,
      approval.summary,
      approval.requestedAction,
      approval.risk,
      now,
      now,
    );

  pushCompanionNotification(
    'carplay',
    'Marked for later',
    'The approval is queued for desktop review.',
    'carplay',
  );
  emitCompanionEvent('carplay');
}

function findCarPlayApproval(id: string | undefined): CarPlayApprovalRequest | undefined {
  if (!id) return undefined;
  const decoded = decodeURIComponent(id);
  return listCarPlayApprovalRequests().find((approval) => approval.id === decoded);
}

function approvalId(sessionId: string, requestKey: string): string {
  return `${sessionId}:${requestKey}`;
}

function listCompanionReviewItems(): CompanionReviewItemRow[] {
  return getDb()
    .prepare(
      `SELECT *
       FROM companion_review_items
       ORDER BY updated_at DESC
       LIMIT 100`,
    )
    .all() as CompanionReviewItemRow[];
}

function listRecentCompanionNotifications(): MobileCompanionNotification[] {
  return recentNotifications.slice(0, 25);
}

function pushCompanionNotification(
  type: MobileCompanionNotification['type'],
  title: string,
  body: string,
  surface?: MobileCompanionNotification['surface'],
): void {
  recentNotifications.unshift({
    id: randomUUID(),
    type,
    surface,
    title,
    body,
    createdAt: new Date().toISOString(),
  });
  recentNotifications.splice(25);
}

function safeGetWorkspace(workspaceId: string): MobileOverview['activeWorkspace'] {
  try {
    return getWorkspace(workspaceId);
  } catch {
    return undefined;
  }
}

function getDesktopWindowWorkspaceId(): string | undefined {
  for (const win of BrowserWindow.getAllWindows()) {
    const workspaceId = parseWorkspaceIdFromUrl(win.webContents.getURL());
    if (workspaceId) return workspaceId;
  }
  return undefined;
}

function parseWorkspaceIdFromUrl(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    if (!hash) return url.searchParams.get('workspaceId') ?? undefined;
    const hashUrl = new URL(hash, 'mezair://desktop');
    return hashUrl.searchParams.get('workspaceId') ?? undefined;
  } catch {
    return undefined;
  }
}

function isMissingSqliteTableError(error: unknown): boolean {
  return error instanceof Error && /no such table:/i.test(error.message);
}

function focusDesktop(): void {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
}

function writeEventStream(res: ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  const unsubscribe = onCompanionEvent((event) => {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  });
  const interval = setInterval(() => {
    res.write(
      `event: heartbeat\ndata: ${JSON.stringify({ generatedAt: new Date().toISOString() })}\n\n`,
    );
  }, 30_000);
  res.on('close', () => {
    clearInterval(interval);
    unsubscribe();
  });
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

function setCommonHeaders(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (!origin) return;
  res.setHeader('Vary', 'Origin');
  if (!isSameHostOrigin(origin, req.socket.localAddress, req.socket.remoteAddress)) return;
  res.setHeader('Access-Control-Allow-Origin', new URL(origin).origin);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}

function isMeshSessionHttpPath(path: string): boolean {
  return (
    path === MESH_MACHINE_ROUTE_PATHS.info ||
    path === MESH_MACHINE_ROUTE_PATHS.challenge ||
    path === MESH_MACHINE_ROUTE_PATHS.bootstrap ||
    path.startsWith('/api/machine/v2/sessions/')
  );
}

function isSameHostOrigin(
  origin: string,
  localAddress: string | undefined,
  remoteAddress: string | undefined,
): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const originHost = normalizeAddress(url.hostname);
    const localHost = normalizeAddress(localAddress ?? '');
    const remoteHost = normalizeAddress(remoteAddress ?? '');
    const sameHost = originHost === localHost;
    const localLoopbackOrigin =
      isLoopbackAddress(originHost) &&
      ((isLoopbackAddress(localHost) && isLoopbackAddress(remoteHost)) ||
        (localHost !== '' && localHost === remoteHost));
    return (sameHost || localLoopbackOrigin) && url.port === EXPO_WEB_PORT;
  } catch {
    return false;
  }
}

function normalizeAddress(address: string): string {
  return address
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/^::ffff:/, '');
}

function isLoopbackAddress(address: string | undefined): boolean {
  const normalized = normalizeAddress(address ?? '');
  return normalized === 'localhost' || normalized === '::1' || normalized.startsWith('127.');
}

function isChatAttachmentRoute(pathParts: string[]): boolean {
  return (
    pathParts[0] === 'api' &&
    pathParts[1] === 'chat' &&
    pathParts[2] === 'attachments' &&
    Boolean(pathParts[3])
  );
}

function sendChatAttachment(res: ServerResponse, attachmentId: string): void {
  const attachment = findChatAttachment(attachmentId);
  if (!attachment) {
    sendJson(res, 404, { error: 'Chat attachment not found.' });
    return;
  }
  if (!existsSync(attachment.path)) {
    sendJson(res, 404, { error: 'Chat attachment file is no longer available.' });
    return;
  }

  const fileStat = statSync(attachment.path);
  if (!fileStat.isFile()) {
    sendJson(res, 404, { error: 'Chat attachment file is no longer available.' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': attachment.mimeType || 'application/octet-stream',
    'Content-Length': fileStat.size,
    'Cache-Control': 'private, max-age=300',
    'Content-Disposition': `inline; filename="${sanitizeHeaderValue(attachment.name)}"`,
  });
  createReadStream(attachment.path).pipe(res);
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/["\r\n]/g, '_').slice(0, 160);
}

function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function mapDevice(row: MobileCompanionDeviceRow): MobileCompanionDevice {
  return {
    id: row.id,
    name: row.name,
    clientType: row.client_type ?? 'mobile',
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at ?? undefined,
    revokedAt: row.revoked_at ?? undefined,
  };
}
