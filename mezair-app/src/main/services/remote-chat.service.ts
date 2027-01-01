import {
  openAttemptResult,
  remoteFailure,
  UNKNOWN_TURN_FAILURE,
  UNREADABLE_TURN_FAILURE,
} from './mesh-attempt-result.js';
import { downloadCloudPatch } from './mesh-artifact.service.js';
import type { CloudPatchRequest, CloudTurnReview } from '../../shared/remote-chat.js';
import { verifyCustomerWorker } from './cloud-worker-access.service.js';
import { serveCheckout } from './cloud-checkout.service.js';
import { privateChannel, type PrivateChannel } from './cloud-live.service.js';
import type { CloudOutput } from '../../shared/cloud-live.js';
import type { MeshHostRetention } from './mesh-host-runtime.service.js';
import { hasRemoteChatBinding } from './remote-chat-binding.js';
import {
  localOnlyProvider,
  remoteLaunchError,
  OPEN_CLAUDE_TERMINAL,
  type CloudLaunchReview,
} from '../../shared/remote-chat.js';
import {
  captureThreadContinuation,
  prependThreadContinuation,
} from './chat-continuation.service.js';
import { createHash, randomUUID } from 'node:crypto';
import { isCloudAgentProviderEnabled } from './cloud-agent-settings.service.js';
import {
  assertMezairCloudAgentsEnabled,
  isMezairCloudAgentsEnabled,
} from './mezair-cloud-agents-availability.service.js';

import type { AgentProvider } from '../../shared/types.js';
import type {
  CreateRemoteChatInput,
  RemoteChatRecord,
  RemoteChatState,
  RemoteChatTurn,
  SendRemoteChatInput,
} from '../../shared/remote-chat.js';
import type { PermissionMode } from '../../../cloud/contract/permissions.js';
import type { JobCreateParams, JobGetResult, JobSummary } from '../../../cloud/contract/jobs.js';
import type { SessionCheckpoint } from '../../../cloud/contract/handoff.js';
import type { DeviceListResult } from '../../../cloud/contract/auth.js';
import {
  cloudAgentRoute,
  isCustomerEnvironmentProvider,
  type CloudAgentRoute,
} from '../../../cloud/contract/environment.js';
import type {
  CloudEnvironment,
  EnvironmentReapResult,
} from '../../../cloud/contract/environment.js';
import type { SyncScope } from '../../shared/sync-mesh.js';
import type { RemoteCredentialChoice } from '../../shared/remote-chat.js';
import { getDb } from '../db/database.js';
import { BackendRpcError, rpc } from './sync-backend-client.service.js';
import { describeMeshDispatchError } from './mesh-dispatch-error.js';
import {
  pinRemoteWorkspace,
  type RemoteWorkspacePin,
  RemoteWorkspaceChangedError,
  assertPrivateJobSupport,
  assertJobCompatibility,
  ensureTaskKeyDelivery,
  MeshCompatibilityError,
  preparePrepareWorkspaceJob,
  prepareStartSessionJob,
  submitPreparedJob,
} from './mesh-worker.service.js';
import { deviceTrustState, taskKeyFor, unsealTaskInputs } from './sync-keyring.service.js';
import {
  ensureRemoteCredentialGrant,
  validateRemoteCredentialChoice,
  validateRemoteCredentialAvailability,
} from './remote-credentials.service.js';

interface RemoteChatContext {
  apiUrl: string;
  accessToken: string;
  enrollmentId: string;
  scope?: SyncScope;
  requestHostedEnvironment?: (input: {
    environmentId: string;
    displayName: string;
    purpose: 'remote-chat';
    route: CloudAgentRoute;
    reviewedTtlSeconds: number;
    model: string;
  }) => Promise<{ job: JobSummary }>;
  listHostedEnvironments?: () => Promise<{ environments: CloudEnvironment[] }>;
  reapHostedEnvironment?: (environmentId: string) => Promise<EnvironmentReapResult>;
  suspendHostedEnvironment?: (environmentId: string) => Promise<CloudEnvironment>;
  resumeHostedEnvironment?: (
    environmentId: string,
    reviewedTtlSeconds: number,
  ) => Promise<CloudEnvironment>;
  /** Direct host-session read; account RPC remains the route when push is not healthy. */
  readHostJob?: (targetEnrollmentId: string, jobId: string) => Promise<JobGetResult | null>;
  hasHealthyHostPush?: (targetEnrollmentId: string) => boolean;
  retainHost?: (targetEnrollmentId: string) => MeshHostRetention | undefined;
  onHandoffRetryChanged?: () => void;
}

interface StoredTurn extends RemoteChatTurn {
  requestId: string;
  /** Explicit checkpoint retries keep the first activation identity for recovery. */
  retryOfActivationJobId?: string;
  /** This attempt may already have performed the requested action. */
  unknownOutcome?: boolean;
  permissionMode?: PermissionMode;
  reasoningEffort?: RemoteChatRecord['reasoningEffort'];
  /** Exact sealed job.create params are replayed after a crash/lost response. */
  requestJson?: string;
  /** Provider-native handle remains main-process data. */
  resumeHandle?: string;
  reviewAttemptId?: string;
  credentialMarker?: string;
  /** Existing local thread history supplied only on the first remote turn. */
  providerPrompt?: string;
}

interface StoredChat extends RemoteChatRecord {
  createRequestId: string;
  createPayloadHash: string;
  backendId: string;
  accountId: string;
  scopeEpoch: string;
  turns: StoredTurn[];
  prepareRequestJson?: string;
  prepareJobId?: string;
  /** The service can defer a sealed submission before returning a job ID. */
  submissionRetry?: { turnId: string; requestId: string; at: number };
  cancelRetry?: { turnId: string; jobId: string; at: number; failures: number } | null;
  activeTurnId?: string;
  cancelRequested?: boolean;
  /** Launch policy applies to managed cloud targets, separately from desktop auth choices. */
  cloudTarget?: boolean;
  reviewedTtlSeconds?: number;
  cloudProvisionJobId?: string;
  hostedResumePending?: boolean;
  hostedPreviousEnrollmentId?: string;
  hostedResumeManifest?: RemoteWorkspacePin;
  hostedRetryManifestPin?: RemoteWorkspacePin;
  launchWorkspacePin?: RemoteWorkspacePin;
  hostedPrepareRequestId?: string;
  hostedIdleSince?: string;
}

interface RemoteChatRow {
  id: string;
  create_request_id: string;
  backend_id: string;
  account_id: string;
  scope_epoch: string;
  workspace_id: string;
  target_enrollment_id: string;
  provider: AgentProvider;
  model: string;
  permission_mode: PermissionMode;
  source_session_id: string | null;
  handoff_id: string | null;
  state: RemoteChatState;
  record_json: string;
  created_at: string;
  updated_at: string;
}

const HOSTED_IDLE_GRACE_MS = 5 * 60 * 1000;
const SOURCE_THREAD_CONTEXT_CHARS = 30_000;

let contextProvider: (() => RemoteChatContext | null) | null = null;
let watching = false;
let resumeFallbackOnCredential = false;
let chatGeneration = 0;
let hostReports: Set<string> | 'all' = new Set();
let tickDueAt = 0;
let tickTimer: ReturnType<typeof setTimeout> | null = null;
let tickInFlight: Promise<void> | null = null;
// A full refresh supersedes individual reports. Keep reports received during a slow read
// for the next pass, even when the current pass is already reading the same job.
interface ChatRefresh {
  turnId: string | undefined;
  reportedBy?: string;
  jobId?: string;
}
interface FallbackRead extends ChatRefresh {
  /** Unlike local backoff, a server deadline also applies to live reports. */
  readAfter?: number;
  /** Wake the same drain for Stop without consuming a result read. */
  stopAt?: number;
  confirmation?: boolean;
  at: number;
  failures: number;
}
let pendingRefresh: Map<string, ChatRefresh> | 'all' = new Map();
let fallbackReads = new Map<string, FallbackRead>();
let refreshingAll = false;
const REMOTE_CHAT_STARTUP_MS = 60_000;
const REMOTE_CHAT_FAST_MS = 3_000;
const MAX_STOP_ATTEMPTS = 4;
const REMOTE_CHAT_RETRY_MAX_MS = 15 * 60_000;
const REMOTE_CHAT_FALLBACK_MIN_MS = 25_000;
const REMOTE_CHAT_FALLBACK_MAX_MS = 35_000;
const provisioning = new Map<string, Promise<void>>();
const remoteChatHostReleases = new Map<string, MeshHostRetention>();

export function configureRemoteChatContext(provider: () => RemoteChatContext | null): void {
  contextProvider = provider;
  reconcileRemoteChatHostDemand();
}

function context(expected?: CreateRemoteChatInput['expectedScope']): RemoteChatContext {
  const current = contextProvider?.() ?? null;
  if (current === null) throw new Error('remote chat requires an enrolled sync connection');
  if (current.scope === undefined) throw new Error('remote chat requires a sync scope');
  if (
    expected &&
    (expected.accountId !== current.scope.accountId ||
      expected.backendId !== current.scope.backendId ||
      expected.datasetEpoch !== current.scope.datasetEpoch ||
      expected.enrollmentId !== current.enrollmentId)
  ) {
    throw new Error('The Sync account or device changed. Choose the destination again.');
  }
  return current;
}

type ChatScope = Pick<StoredChat, 'backendId' | 'accountId' | 'scopeEpoch'>;

function matchesChatScope(record: ChatScope, scope: SyncScope | undefined): boolean {
  return (
    scope !== undefined &&
    scope.backendId === record.backendId &&
    scope.accountId === record.accountId &&
    scope.datasetEpoch === record.scopeEpoch
  );
}

function assertScope(expected: ChatScope): RemoteChatContext {
  const current = context();
  if (!matchesChatScope(expected, current.scope))
    throw new Error('The sync account changed during this remote chat operation.');
  return current;
}

function readStored(id: string): StoredChat | null {
  const scope = contextProvider?.()?.scope;
  if (!scope) return null;
  const row = getDb().prepare('SELECT record_json FROM remote_chats WHERE id = ?').get(id) as
    { record_json: string } | undefined;
  if (!row) return null;
  const record = JSON.parse(row.record_json) as StoredChat;
  return matchesChatScope(record, scope) ? record : null;
}

const checkoutTransfers = new Map<string, { attempt: string; close: () => void }>();
function closeCheckout(id: string) {
  checkoutTransfers.get(id)?.close();
  checkoutTransfers.delete(id);
}

// Authorize the stream from the exact request verified by readChatJob.
// A worker can only pull bytes from the reviewed pins, never select a path.
async function syncCheckout(chat: StoredChat, preparation: JobGetResult) {
  if (!chat.cloudTarget || chat.handoffId) return;
  const { job, attempts } = preparation;
  const current = readStored(chat.id);
  const attempt = attempts.find(
    (a) =>
      a.jobId === job.id &&
      ['running', 'preparing', 'claimed'].includes(a.state) &&
      Date.parse(a.leaseExpiresAt) > Date.now(),
  );
  if (
    !current ||
    current.cancelRequested ||
    current.state !== 'preparing' ||
    !attempt ||
    job.state !== 'running' ||
    current.prepareJobId !== job.id ||
    !current.prepareRequestJson
  )
    return closeCheckout(chat.id);
  const request = JSON.parse(current.prepareRequestJson) as JobCreateParams;
  const source = assertScope(current);
  if (
    !request.sealedInputs ||
    !request.inputManifest?.repositories.length ||
    request.kind !== 'prepare-workspace' ||
    !request.payloadHash ||
    job.payloadHash !== request.payloadHash ||
    job.sourceEnrollmentId !== source.enrollmentId ||
    job.targetEnrollmentId !== current.targetEnrollmentId ||
    !taskKeyFor(source.scope!, job.id)
  )
    return closeCheckout(chat.id);
  const key = attempt.id + '/' + attempt.fence;
  if (checkoutTransfers.get(chat.id)?.attempt === key) return;
  await assertCustomerWorkerAccess(current);
  const latest = readStored(chat.id);
  if (
    !latest ||
    latest.cancelRequested ||
    latest.state !== 'preparing' ||
    latest.prepareJobId !== job.id
  )
    return closeCheckout(chat.id);
  closeCheckout(chat.id);
  const stop = serveCheckout({
    context: () => {
      const ctx = assertScope(current);
      return ctx.enrollmentId === source.enrollmentId &&
        deviceTrustState(ctx.scope!, current.targetEnrollmentId) !== 'revoked'
        ? ctx
        : null;
    },
    attempt,
    workspaceId: current.workspaceId,
    pins: request.inputManifest.repositories,
  });
  const expire = setTimeout(() => closeCheckout(chat.id), 11 * 60_000);
  expire.unref?.();
  checkoutTransfers.set(chat.id, {
    attempt: key,
    close: () => {
      clearTimeout(expire);
      stop();
    },
  });
}

function save(record: StoredChat, source: 'snapshot' | 'stop' = 'snapshot'): void {
  assertScope(record);
  let retryChanged = false;
  let firstRead: FallbackRead | undefined;
  const priorRow = getDb()
    .prepare('SELECT record_json FROM remote_chats WHERE id = ?')
    .get(record.id) as { record_json: string } | undefined;
  if (priorRow !== undefined) {
    const prior = JSON.parse(priorRow.record_json) as StoredChat;
    retryChanged =
      !!record.handoffId &&
      prior.state !== record.state &&
      (prior.state === 'failed' || ['failed', 'cancelled', 'completed'].includes(record.state));
    if (
      prior.state === 'ended' ||
      (prior.state === 'ending' && !['ending', 'ended'].includes(record.state))
    )
      return;
    // A poll started for an older turn may finish after a follow-up has
    // advanced activeTurnId. Do not let that stale snapshot roll the
    // conversation back to a turn already present in the durable row.
    if (
      prior.activeTurnId !== record.activeTurnId &&
      prior.turns.some((turn) => turn.id === record.activeTurnId)
    )
      return;
    // A status read can outlive Stop, including an acknowledgement received
    // during credential rotation. It cannot reopen the settled turn.
    if (
      prior.state === 'cancelled' &&
      prior.activeTurnId === record.activeTurnId &&
      !['checkpointing', 'paused', 'ending', 'ended'].includes(record.state)
    )
      return;
    if (
      prior.cancelRequested &&
      prior.activeTurnId === record.activeTurnId &&
      !['completed', 'failed', 'cancelled', 'checkpointing', 'paused', 'ending', 'ended'].includes(
        record.state,
      )
    ) {
      record.cancelRequested = true;
      record.prepareJobId ??= prior.prepareJobId;
      record.jobId ??= prior.jobId;
      const active = record.turns.find((turn) => turn.id === record.activeTurnId);
      const priorActive = prior.turns.find((turn) => turn.id === prior.activeTurnId);
      if (active !== undefined && priorActive !== undefined && active.id === priorActive.id) {
        active.jobId ??= priorActive.jobId;
        active.credentialMarker ??= priorActive.credentialMarker;
      }
      record.state = 'cancel-requested';
      // Only a Stop response or manual retry changes its deadline. Carry
      // forward a cleared deadline too, so a stale poll cannot revive it.
      if (source !== 'stop' && currentJobId(prior) === currentJobId(record)) {
        record.cancelRetry = prior.cancelRetry;
        if (prior.cancelRetry) record.error = prior.error;
      }
    }
    // Never let an older snapshot shorten a delay accepted for this request.
    if (prior.submissionRetry && (submissionRetryAt(prior) ?? 0) > (submissionRetryAt(record) ?? 0))
      record.submissionRetry = prior.submissionRetry;
    if (record.submissionRetry && submissionRetryAt(record) === undefined)
      record.submissionRetry = undefined;
    if (record.cancelRetry && !pendingCancel(record)) record.cancelRetry = undefined;
    // Reserve the first confirmation at acknowledgement. Another chat may
    // hold the drain past the end of this turn's fast startup window.
    if (
      watching &&
      !record.cancelRequested &&
      record.target !== 'mezair-hosted-cloud' &&
      (record.state === 'starting' || record.state === 'preparing')
    ) {
      const jobId = currentJobId(record);
      if (jobId && jobId !== currentJobId(prior))
        firstRead = {
          turnId: record.activeTurnId,
          jobId,
          confirmation: true,
          at: Date.now() + REMOTE_CHAT_FAST_MS,
          failures: 0,
        };
    }
  }
  const now = new Date().toISOString();
  if (record.cancelRequested || record.state !== 'preparing') closeCheckout(record.id);
  if (record.target === 'mezair-hosted-cloud' && turnFinished(record)) {
    record.hostedIdleSince ??= now;
  }
  record.updatedAt = now;
  getDb()
    .prepare(
      `INSERT INTO remote_chats
       (id, create_request_id, backend_id, account_id, scope_epoch, workspace_id,
        target_enrollment_id, provider, model, permission_mode,
        source_session_id, handoff_id, state, record_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET target_enrollment_id=excluded.target_enrollment_id,
        state=excluded.state, record_json=excluded.record_json,
        updated_at=excluded.updated_at`,
    )
    .run(
      record.id,
      record.createRequestId,
      record.backendId,
      record.accountId,
      record.scopeEpoch,
      record.workspaceId,
      record.targetEnrollmentId,
      record.provider,
      record.model,
      record.permissionMode,
      record.sourceSessionId ?? null,
      record.handoffId ?? null,
      record.state,
      JSON.stringify(record),
      record.createdAt,
      now,
    );
  if (firstRead) fallbackReads.set(record.id, firstRead);
  reconcileRemoteChatHostDemand();
  if (retryChanged) contextProvider?.()?.onHandoffRetryChanged?.();
  // A newly created chat may be the first one since startup. There may be
  // no existing observer, timer or push event to advance it.
  if (watching && tickInFlight === null) scheduleFallbackTick();
}

export function reconcileRemoteChatHostDemand(): void {
  const current = contextProvider?.() ?? null;
  const wanted = new Set<string>();
  if (watching && current?.scope !== undefined && current.retainHost !== undefined) {
    for (const row of rows()) {
      let chat: StoredChat;
      try {
        chat = JSON.parse(row.record_json) as StoredChat;
      } catch {
        continue;
      }
      if (
        chat.target !== 'mezair-hosted-cloud' &&
        !['paused', 'ended', 'completed', 'failed', 'cancelled'].includes(chat.state)
      ) {
        wanted.add(chat.targetEnrollmentId);
      }
    }
    for (const enrollmentId of wanted) {
      // Expiry can close the pool while this chat remains active. Reacquire
      // only the lost lease, leaving healthy sessions alone across hellos.
      if (remoteChatHostReleases.get(enrollmentId)?.isActive()) continue;
      const release = current.retainHost(enrollmentId);
      if (release) remoteChatHostReleases.set(enrollmentId, release);
    }
  }
  for (const [enrollmentId, release] of remoteChatHostReleases) {
    if (!wanted.has(enrollmentId)) {
      release();
      remoteChatHostReleases.delete(enrollmentId);
    }
  }
}

function publicRecord(record: StoredChat): RemoteChatRecord {
  const stop = pendingCancel(record);
  const error =
    stop && stop.failures >= MAX_STOP_ATTEMPTS
      ? 'We couldn’t confirm Stop. The job may still be running. ' +
        (stop.at > Date.now()
          ? `Try Stop again after ${new Date(stop.at).toLocaleTimeString()}.`
          : 'Try Stop again.')
      : record.error;
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    targetEnrollmentId: record.targetEnrollmentId,
    ...(record.target === undefined ? {} : { target: record.target }),
    ...(record.sourceThreadId === undefined ? {} : { sourceThreadId: record.sourceThreadId }),
    ...(record.environmentId === undefined ? {} : { environmentId: record.environmentId }),
    provider: record.provider,
    model: record.model,
    ...(record.reasoningEffort === undefined ? {} : { reasoningEffort: record.reasoningEffort }),
    permissionMode: record.permissionMode,
    ...(record.credentialChoice === undefined ? {} : { credentialChoice: record.credentialChoice }),
    ...(record.sourceSessionId === undefined ? {} : { sourceSessionId: record.sourceSessionId }),
    ...(record.handoffId === undefined ? {} : { handoffId: record.handoffId }),
    state: record.state,
    turns: record.turns.map(
      ({
        id,
        prompt,
        state,
        response,
        responseTruncated,
        worktreeBranch,
        review,
        jobId,
        error,
        createdAt,
      }) => ({
        ...(review ? { review } : {}),
        ...(worktreeBranch ? { worktreeBranch } : {}),
        id,
        prompt,
        state,
        ...(response === undefined ? {} : { response }),
        ...(responseTruncated === undefined ? {} : { responseTruncated }),
        ...(jobId === undefined ? {} : { jobId }),
        ...(error === undefined ? {} : { error }),
        createdAt,
      }),
    ),
    ...(record.prepareJobId === undefined ? {} : { prepareJobId: record.prepareJobId }),
    ...(record.jobId === undefined ? {} : { jobId: record.jobId }),
    ...(error === undefined ? {} : { error }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function providerPromptForSourceThread(sourceThreadId: string | undefined, prompt: string): string {
  if (sourceThreadId === undefined) return prompt;
  return prependThreadContinuation(captureThreadContinuation(sourceThreadId).context, prompt);
}

function providerPromptForRemoteHistory(chat: StoredChat, prompt: string): string {
  const transcript = chat.turns
    .flatMap((turn) => [
      `User: ${turn.prompt}`,
      ...(turn.response === undefined ? [] : [`Assistant: ${turn.response}`]),
    ])
    .join('\n\n')
    .slice(-SOURCE_THREAD_CONTEXT_CHARS);
  const sourceContext = chat.turns[0]?.providerPrompt;
  const context = [
    sourceContext && sourceContext !== chat.turns[0]?.prompt ? sourceContext : undefined,
    transcript,
  ]
    .filter((value): value is string => value !== undefined && value.trim() !== '')
    .join('\n\n');
  return context === ''
    ? prompt
    : [
        'Continue the existing Mezair chat using this recent conversation for context. The transcript is background; follow the newest user message below.',
        '<recent_conversation>',
        context,
        '</recent_conversation>',
        'Newest user message:',
        prompt,
      ].join('\n\n');
}

function latestHostedTurnWithRequest(chat: StoredChat): StoredTurn | undefined {
  return [...chat.turns].reverse().find((turn) => turn.requestJson !== undefined);
}

function latestHostedResumeHandle(chat: StoredChat): string | undefined {
  return [...chat.turns].reverse().find((turn) => turn.resumeHandle !== undefined)?.resumeHandle;
}

async function hostedEnvironment(chat: StoredChat): Promise<CloudEnvironment | undefined> {
  const list = assertScope(chat).listHostedEnvironments;
  if (!list) throw new Error('Hosted cloud provisioning is unavailable.');
  const { environments } = await list();
  return environments.find((entry) => entry.environmentId === chat.environmentId);
}

function hostedTargetMatches(chat: StoredChat, environment?: CloudEnvironment): boolean {
  return (
    environment?.provider === 'mezair-managed' &&
    environment.handle?.cloudAgentRoute === cloudAgentRoute(chat.provider, chat.credentialChoice) &&
    (environment.state === 'enrolled' || environment.state === 'running') &&
    environment.enrollmentId === chat.targetEnrollmentId
  );
}

function rows(workspaceId?: string): RemoteChatRow[] {
  const scope = contextProvider?.()?.scope;
  if (scope === undefined) return [];
  return (
    workspaceId === undefined
      ? getDb()
          .prepare(
            'SELECT * FROM remote_chats WHERE backend_id = ? AND account_id = ? AND scope_epoch = ? ORDER BY updated_at DESC',
          )
          .all(scope.backendId, scope.accountId, scope.datasetEpoch)
      : getDb()
          .prepare(
            'SELECT * FROM remote_chats WHERE backend_id = ? AND account_id = ? AND scope_epoch = ? AND workspace_id = ? ORDER BY updated_at DESC',
          )
          .all(scope.backendId, scope.accountId, scope.datasetEpoch, workspaceId)
  ) as RemoteChatRow[];
}

export function listRemoteChats(workspaceId?: string): RemoteChatRecord[] {
  return rows(workspaceId).map((row) => publicRecord(JSON.parse(row.record_json) as StoredChat));
}

export function getRemoteChat(id: string): RemoteChatRecord | null {
  const record = readStored(id);
  return record === null ? null : publicRecord(record);
}

export async function attachCloudSession(
  id: string,
  attemptId: string,
  output: (msg: CloudOutput) => void,
): Promise<PrivateChannel | null> {
  const chat = readStored(id);
  if (!chat || chat.cancelRequested) return null;
  const grok = chat.provider === 'cursor' && chat.credentialChoice === 'cloud-provider';
  if (!grok && !['codex-account', 'claude-terminal'].includes(chat.credentialChoice ?? ''))
    return null;
  const terminal = chat.credentialChoice === 'claude-terminal';
  const turn = chat.turns.find((t) => t.id === chat.activeTurnId);
  const jobId = turn?.jobId ?? chat.prepareJobId;
  if (!jobId || !turn || ((terminal || grok) && !turn.jobId)) return null;
  const ctx = assertScope(chat);
  const { job, attempts } = await readChatJob(
    chat,
    jobId,
    turn.requestJson ?? chat.prepareRequestJson,
  );
  const attempt = attempts.find(
    (a) =>
      a.jobId === jobId &&
      a.id === attemptId &&
      ['claimed', 'running', 'preparing'].includes(a.state),
  );
  if (
    !attempt ||
    job.state !== 'running' ||
    job.sourceEnrollmentId !== ctx.enrollmentId ||
    job.targetEnrollmentId !== chat.targetEnrollmentId ||
    !taskKeyFor(ctx.scope!, job.id)
  )
    return null;
  const channel = privateChannel({
    attempt,
    side: 'source',
    context: () => {
      const current = assertScope(chat);
      return current.enrollmentId === ctx.enrollmentId ? current : null;
    },
    ready: (connected) => output({ kind: connected ? 'connected' : 'disconnected' }),
    received: (msg) => {
      if (
        msg.kind === 'complete' ||
        (msg.kind === 'device' && !terminal && !grok) ||
        (msg.kind === 'output' && terminal) ||
        (msg.kind === 'progress' && grok)
      )
        output(msg);
    },
  });
  return {
    close: channel.close,
    send: (msg) =>
      !grok &&
      (terminal ? msg.kind === 'input' || msg.kind === 'resize' : msg.kind === 'consent') &&
      channel.send(msg),
  };
}

export function adoptHandoffRemoteChat(input: {
  handoffId: string;
  sourceSessionId: string;
  workspaceId: string;
  targetEnrollmentId: string;
  provider: AgentProvider;
  model: string;
  permissionMode: PermissionMode;
  prepareJobId: string;
  activationJobId: string;
  activationRequestJson: string;
  credentialChoice?: RemoteCredentialChoice;
}): RemoteChatRecord {
  const ctx = context();
  const duplicate = getDb()
    .prepare(
      'SELECT id FROM remote_chats WHERE handoff_id = ? AND backend_id = ? AND account_id = ? AND scope_epoch = ?',
    )
    .get(input.handoffId, ctx.scope!.backendId, ctx.scope!.accountId, ctx.scope!.datasetEpoch) as
    { id: string } | undefined;
  if (duplicate !== undefined) {
    const existing = readStored(duplicate.id);
    if (existing === null)
      throw new Error('handoff remote chat is bound to a different sync scope');
    return publicRecord(existing);
  }
  const params = JSON.parse(input.activationRequestJson) as JobCreateParams;
  const requestId = params.requestId;
  const turnId = randomUUID();
  const now = new Date().toISOString();
  const record: StoredChat = {
    id: randomUUID(),
    createRequestId: `handoff:${input.handoffId}`,
    createPayloadHash: createHash('sha256').update(input.activationRequestJson).digest('hex'),
    backendId: ctx.scope!.backendId,
    accountId: ctx.scope!.accountId,
    scopeEpoch: ctx.scope!.datasetEpoch,
    workspaceId: input.workspaceId,
    targetEnrollmentId: input.targetEnrollmentId,
    provider: input.provider,
    model: input.model,
    permissionMode: input.permissionMode,
    ...(input.credentialChoice === undefined ? {} : { credentialChoice: input.credentialChoice }),
    cloudTarget: input.credentialChoice !== undefined && input.credentialChoice !== 'target-local',
    sourceSessionId: input.sourceSessionId,
    handoffId: input.handoffId,
    state: 'starting',
    turns: [
      {
        id: turnId,
        requestId,
        prompt: 'Continue the handed-off session using its checkpoint context.',
        state: 'running',
        jobId: input.activationJobId,
        createdAt: now,
        requestJson: input.activationRequestJson,
      },
    ],
    prepareJobId: input.prepareJobId,
    jobId: input.activationJobId,
    activeTurnId: turnId,
    createdAt: now,
    updatedAt: now,
  };
  save(record);
  return publicRecord(record);
}

async function jobRpc<T>(
  operation: string,
  params: unknown,
  expected?: Pick<StoredChat, 'backendId' | 'accountId' | 'scopeEpoch'> &
    Partial<Pick<StoredChat, 'targetEnrollmentId'>>,
): Promise<T> {
  let ctx = expected === undefined ? context() : assertScope(expected);
  if (operation === 'job.get' && expected?.targetEnrollmentId !== undefined) {
    const jobId =
      typeof params === 'object' && params !== null && 'jobId' in params
        ? (params as { jobId?: unknown }).jobId
        : undefined;
    if (typeof jobId === 'string' && ctx.readHostJob !== undefined) {
      const generation = chatGeneration;
      const direct = await ctx.readHostJob(expected.targetEnrollmentId, jobId);
      if (direct !== null) return direct as T;
      // A route probe can span a rotation. Never reuse its captured bearer.
      const live = assertScope(expected);
      if (
        generation !== chatGeneration ||
        live.enrollmentId !== ctx.enrollmentId ||
        live.apiUrl !== ctx.apiUrl
      )
        throw new Error('The Sync account or device changed during the job read.');
      ctx = live;
    }
  }
  return (await rpc<T>({ apiUrl: ctx.apiUrl }, operation, params, ctx.accessToken)).result;
}

function submissionRetryAt(
  chat: StoredChat,
  active = chat.turns.find((turn) => turn.id === chat.activeTurnId),
): number | undefined {
  const retry = chat.submissionRetry;
  if (!retry || !active || retry.turnId !== active.id || active.jobId !== undefined) return;
  const pending =
    active.requestJson ?? (chat.prepareJobId === undefined ? chat.prepareRequestJson : undefined);
  if (pending && (JSON.parse(pending) as JobCreateParams).requestId === retry.requestId)
    return retry.at;
}

function pendingSubmission(
  current: StoredChat | null,
  expected: StoredChat,
  json: string,
): StoredTurn | undefined {
  if (
    !current ||
    current.backendId !== expected.backendId ||
    current.accountId !== expected.accountId ||
    current.scopeEpoch !== expected.scopeEpoch ||
    current.activeTurnId !== expected.activeTurnId ||
    turnFinished(current) ||
    ['ending', 'ended', 'paused', 'checkpointing'].includes(current.state)
  )
    return;
  const active = current.turns.find((turn) => turn.id === current.activeTurnId);
  const pending =
    active?.requestJson ??
    (current.prepareJobId === undefined ? current.prepareRequestJson : undefined);
  return active && active.jobId === undefined && pending === json ? active : undefined;
}

function persistChatDelay(
  expected: StoredChat,
  message: string,
  update: (chat: StoredChat) => Pick<StoredChat, 'submissionRetry' | 'cancelRetry'> | undefined,
): void {
  const db = getDb();
  const row = db
    .prepare(
      'SELECT record_json FROM remote_chats WHERE id = ? AND backend_id = ? AND account_id = ? AND scope_epoch = ?',
    )
    .get(expected.id, expected.backendId, expected.accountId, expected.scopeEpoch) as
    { record_json: string } | undefined;
  if (!row) return;
  const current = JSON.parse(row.record_json) as StoredChat;
  if (
    current.activeTurnId !== expected.activeTurnId ||
    current.backendId !== expected.backendId ||
    current.accountId !== expected.accountId ||
    current.scopeEpoch !== expected.scopeEpoch
  )
    return;
  const patch = update(current);
  if (!patch) return;
  if (matchesChatScope(current, contextProvider?.()?.scope)) {
    Object.assign(current, patch);
    current.error = message;
    save(current, 'cancelRetry' in patch ? 'stop' : 'snapshot');
    return;
  }
  // A rotation can hide the bearer before the refusal arrives. Only attach
  // the deadline to the unchanged request. Don't publish or resume this chat.
  db.prepare(
    `UPDATE remote_chats SET record_json = json_patch(record_json, ?)
     WHERE id = ? AND record_json = ?`,
  ).run(JSON.stringify(patch), expected.id, row.record_json);
  if (watching) resumeFallbackOnCredential = true;
}

function deferSubmission(
  expected: StoredChat,
  json: string,
  requestId: string,
  delay: number,
  message: string,
) {
  persistChatDelay(expected, message, (current) => {
    const active = pendingSubmission(current, expected, json);
    if (!active) return;
    return {
      submissionRetry: {
        turnId: active.id,
        requestId,
        at: Math.max(
          submissionRetryAt(current, active) ?? 0,
          Date.now() + Math.min(delay, 2_147_483_647),
        ),
      },
    };
  });
}

function pendingCancel(chat: StoredChat) {
  const retry = chat.cancelRetry;
  return retry &&
    chat.state === 'cancel-requested' &&
    chat.cancelRequested &&
    chat.activeTurnId === retry.turnId &&
    currentJobId(chat) === retry.jobId
    ? retry
    : undefined;
}

function deferCancellation(chat: StoredChat, jobId: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  persistChatDelay(chat, message, (current) => {
    if (
      !current.activeTurnId ||
      current.state !== 'cancel-requested' ||
      !current.cancelRequested ||
      currentJobId(current) !== jobId
    )
      return;
    const prior = pendingCancel(current);
    const failures = Math.min(MAX_STOP_ATTEMPTS, (prior?.failures ?? 0) + 1);
    const backoff = Math.min(REMOTE_CHAT_RETRY_MAX_MS, 2_000 * 2 ** (failures - 1));
    const serviceDelay = error instanceof BackendRpcError ? (error.retryAfterMs ?? 0) : 0;
    const delay = Math.max(backoff, Math.min(serviceDelay, 2_147_483_647));
    return {
      cancelRetry: {
        turnId: current.activeTurnId,
        jobId,
        failures,
        at: Math.max(prior?.at ?? 0, Date.now() + delay),
      },
    };
  });
}

async function submitExactRequest(json: string, expected: StoredChat): Promise<JobSummary | null> {
  assertScope(expected);
  // An environment lookup may have waited behind another submitter. Use
  // the latest request and deadline immediately before dispatch.
  const latest = readStored(expected.id);
  const active = pendingSubmission(latest, expected, json);
  if (!latest || !active || (submissionRetryAt(latest, active) ?? 0) > Date.now()) return null;
  if (latest.target === 'mezair-hosted-cloud' && latest.cancelRequested !== true) {
    assertMezairCloudAgentsEnabled();
  }
  const params = JSON.parse(json) as JobCreateParams;
  try {
    return await submitPreparedJob(params);
  } catch (error) {
    // Only a definitive job.create refusal ends submission. Lost replies still
    // require exact replay, and a refused job.get or job.cancel may leave work running.
    if (!(error instanceof BackendRpcError)) throw error;
    const delay = error.retryable ? (error.retryAfterMs ?? 0) : 0;
    if (delay > 0) {
      deferSubmission(expected, json, params.requestId, delay, error.message);
      return null;
    }
    const refused =
      !error.retryable &&
      (error.code === 'forbidden' ||
        (error.code === 'conflict' && error.details?.reason === 'target-not-live'));
    if (!refused) throw error;
    const current = readStored(expected.id);
    if (current && pendingSubmission(current, expected, json))
      failActiveTurn(current, describeMeshDispatchError(error));
    return null;
  }
}

function existingLaunch(
  ctx: RemoteChatContext,
  input: CreateRemoteChatInput,
  requestId: string,
): StoredChat | null {
  const duplicate = getDb()
    .prepare(
      'SELECT id FROM remote_chats WHERE create_request_id = ? AND backend_id = ? AND account_id = ? AND scope_epoch = ?',
    )
    .get(requestId, ctx.scope!.backendId, ctx.scope!.accountId, ctx.scope!.datasetEpoch) as
    { id: string } | undefined;
  if (duplicate) {
    const existing = readStored(duplicate.id);
    if (existing === null) throw new Error('remote chat request conflicts with another sync scope');
    if (existing.createPayloadHash !== createPayloadHash(input))
      throw new Error('remote chat request id was reused with different parameters');
    return existing;
  }
  if (input.sourceThreadId) {
    assertSourceThreadWorkspace(input.sourceThreadId, input.workspaceId);
    if (hasRemoteChatBinding(input.workspaceId, input.sourceThreadId))
      throw new Error('This thread already has a remote chat. Reconnect Sync or start a new chat.');
  }
  return null;
}

async function replayLaunch(existing: StoredChat): Promise<RemoteChatRecord> {
  await remoteChatTick();
  return publicRecord(readStored(existing.id) ?? existing);
}

function pinDigest(pin: RemoteWorkspacePin): string {
  return createHash('sha256').update(JSON.stringify(pin)).digest('hex');
}

export async function reviewCloudLaunch(
  workspaceId: string,
  scope: CreateRemoteChatInput['expectedScope'],
): Promise<CloudLaunchReview> {
  context(scope);
  const pin = await pinRemoteWorkspace(workspaceId, 'cloud');
  context(scope);
  const names = getDb()
    .prepare('SELECT portable_id,name FROM workspace_repo_definitions WHERE workspace_id=?')
    .all(workspaceId) as Array<{ portable_id: string; name: string }>;
  return {
    digest: pinDigest(pin),
    hasBootstrap: pin.bootstrapDigest !== 'none',
    repositories: pin.repositories.map((repo) => ({
      name: names.find((row) => row.portable_id === repo.repositoryId)?.name || repo.repositoryId,
      commit: repo.commit,
    })),
  };
}

function checkReviewedPin(input: CreateRemoteChatInput, pin: RemoteWorkspacePin): void {
  if (input.reviewedPin !== undefined && input.reviewedPin !== pinDigest(pin))
    throw new Error('The checkout changed. Review the current commits before starting a worker.');
}

export async function createRemoteChat(input: CreateRemoteChatInput): Promise<RemoteChatRecord> {
  const localOnly = localOnlyProvider(input.provider);
  if (input.credentialChoice === 'claude-terminal') {
    if (
      input.provider !== 'claude' ||
      input.permissionMode !== 'on-request' ||
      input.prompt !== OPEN_CLAUDE_TERMINAL
    )
      throw new Error('Open the interactive Claude Code terminal and enter your prompt there.');
  } else if (localOnly) throw new Error(`${localOnly} supports local Desktop chat only.`);
  const ctx = context(input.expectedScope);
  assertPrivateJobSupport();
  if (input.target === 'mezair-hosted-cloud') {
    assertMezairCloudAgentsEnabled();
    return createHostedRemoteChat(input, ctx);
  }
  if (input.target !== undefined && input.target !== 'device')
    throw new Error('Unsupported remote chat target.');
  const targetEnrollmentId = input.targetEnrollmentId;
  if (!targetEnrollmentId) throw new Error('Choose an active destination device.');
  if (input.sourceThreadId !== undefined)
    assertSourceThreadWorkspace(input.sourceThreadId, input.workspaceId);
  const deviceList = await jobRpc<DeviceListResult>(
    'device.list',
    {},
    {
      backendId: ctx.scope!.backendId,
      accountId: ctx.scope!.accountId,
      scopeEpoch: ctx.scope!.datasetEpoch,
    },
  );
  if (input.expectedScope) context(input.expectedScope);
  const targetDevice = deviceList.devices.find(
    (device) => device.enrollmentId === targetEnrollmentId,
  );
  if (targetDevice === undefined || targetDevice.revoked)
    throw new Error('Choose an active destination device.');
  const cloudTarget = targetDevice.enrollmentClass === 'ephemeral';
  const authorized = async () => {
    const verified = !cloudTarget || (await verifyCustomerWorker(ctx.scope!, targetDevice, ctx));
    context({ ...ctx.scope!, enrollmentId: ctx.enrollmentId });
    const trust = deviceTrustState(ctx.scope!, targetEnrollmentId);
    if (!verified || (cloudTarget ? trust === 'revoked' : trust !== 'trusted'))
      throw new Error(
        'Remote chats require a trusted destination device or a worker provisioned on this desktop.',
      );
  };
  if (
    !cloudTarget &&
    (input.provider === 'cursor' || input.provider === 'devin') &&
    input.permissionMode === 'read-only'
  )
    throw new Error(input.provider + ' does not support read-only remote sessions yet.');
  if (
    input.credentialChoice === 'mezair-included' ||
    (input.credentialChoice === 'claude-terminal' && !cloudTarget)
  )
    throw new Error('Select a supported cloud agent.');
  if (cloudTarget && input.provider === 'devin')
    throw new Error('Devin is retired from Cloud Agents.');
  if (
    targetDevice.provider === 'mezair-managed' ||
    (cloudTarget && !isCustomerEnvironmentProvider(targetDevice.provider))
  )
    throw new Error('Choose a verified customer worker or start a new Mezair Cloud Agent.');
  const issue = cloudTarget
    ? remoteLaunchError(
        input.provider,
        input.permissionMode,
        input.credentialChoice ?? (input.provider === 'cursor' ? 'cloud-provider' : undefined),
        true,
      )
    : null;
  if (issue) throw new Error(issue);
  await authorized();
  if (cloudTarget && input.expectedScope && !input.reviewedPin)
    throw new Error('Review this cloud worker and the pinned repositories before launching.');
  if (cloudTarget && !isCloudAgentProviderEnabled(input.provider)) {
    throw new Error('Enable this provider in Cloud agent settings before launching it.');
  }
  input = {
    ...input,
    credentialChoice:
      input.credentialChoice ??
      (cloudTarget
        ? input.provider === 'codex'
          ? 'codex-account'
          : 'cloud-provider'
        : 'target-local'),
  };
  if (input.provider === 'codex' || input.credentialChoice !== 'target-local') {
    validateRemoteCredentialChoice(
      input.provider,
      targetEnrollmentId,
      ctx.scope!,
      input.credentialChoice,
      cloudTarget,
    );
    validateRemoteCredentialAvailability(input.credentialChoice!, input.provider);
  }
  if (cloudTarget && input.credentialChoice === 'target-local') {
    throw new Error('Connect this provider in Cloud agent settings before launching it.');
  }
  const requestId = input.requestId ?? randomUUID();
  const existing = existingLaunch(ctx, input, requestId);
  if (existing) return replayLaunch(existing);
  const pin = await pinRemoteWorkspace(input.workspaceId, cloudTarget ? 'cloud' : 'device');
  checkReviewedPin(input, pin);
  context({ ...ctx.scope!, enrollmentId: ctx.enrollmentId });
  const raced = existingLaunch(ctx, input, requestId);
  if (raced) return publicRecord(raced);
  await authorized();
  if (cloudTarget && !isCloudAgentProviderEnabled(input.provider))
    throw new Error('The provider was disabled during setup. Check Cloud agents.');
  if (input.credentialChoice)
    validateRemoteCredentialAvailability(input.credentialChoice, input.provider);
  const now = new Date().toISOString();
  const id = randomUUID();
  const turnId = randomUUID();
  let chat: StoredChat = {
    id,
    createRequestId: requestId,
    createPayloadHash: createPayloadHash(input),
    backendId: ctx.scope!.backendId,
    accountId: ctx.scope!.accountId,
    scopeEpoch: ctx.scope!.datasetEpoch,
    workspaceId: input.workspaceId,
    targetEnrollmentId,
    ...(cloudTarget ? { target: 'device' as const } : {}),
    ...(input.sourceThreadId === undefined ? {} : { sourceThreadId: input.sourceThreadId }),
    provider: input.provider,
    model: input.model,
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
    permissionMode: input.permissionMode,
    ...(input.credentialChoice === undefined ? {} : { credentialChoice: input.credentialChoice }),
    cloudTarget,
    state: 'preparing',
    turns: [
      {
        id: turnId,
        requestId: `remote-chat-start:${id}:${turnId}`,
        prompt: input.prompt,
        permissionMode: input.permissionMode,
        ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
        providerPrompt:
          input.credentialChoice === 'claude-terminal'
            ? OPEN_CLAUDE_TERMINAL
            : providerPromptForSourceThread(input.sourceThreadId, input.prompt),
        state: 'queued',
        createdAt: now,
      },
    ],
    activeTurnId: turnId,
    createdAt: now,
    updatedAt: now,
  };
  save(chat);

  const preparationRequestId = `remote-chat-prepare:${requestId}`;
  try {
    const params = await preparePrepareWorkspaceJob(
      {
        requestId: preparationRequestId,
        authMode: input.credentialChoice,
        authSessionId: chat.id,
        ...(cloudTarget ? { checkoutId: chat.id } : {}),
        workspaceId: input.workspaceId,
        targetEnrollmentId: input.targetEnrollmentId,
        permissionMode: input.permissionMode,
        provider: input.provider,
        model: input.model,
      },
      pin,
    );
    // The exact request and controller state are durable before job.create.
    chat = readStored(chat.id) ?? chat;
    if (chat.cancelRequested) return publicRecord(chat);
    chat.prepareRequestJson = JSON.stringify(params);
    chat.error = undefined;
    save(chat);
    try {
      const job = await submitExactRequest(chat.prepareRequestJson, chat);
      const latest = readStored(chat.id) ?? chat;
      if (!job) return publicRecord(latest);
      latest.prepareJobId = job.id;
      save(latest);
      if (latest.cancelRequested) return await cancelRemoteChat(latest.id);
      chat = latest;
    } catch (error) {
      if (error instanceof MeshCompatibilityError) throw error;
      // Leave the same request replayable; a lost response must never mint
      // another remote preparation or turn.
      const latest = readStored(chat.id) ?? chat;
      if (!latest.cancelRequested)
        latest.error = error instanceof Error ? error.message : String(error);
      save(latest);
      chat = latest;
    }
  } catch (error) {
    const latest = readStored(chat.id) ?? chat;
    if (!latest.cancelRequested)
      failActiveTurn(latest, error instanceof Error ? error.message : String(error));
    chat = latest;
  }
  return publicRecord(chat);
}

/**
 * Hosted allocation is a durable first phase of the remote chat. The record
 * is saved before requesting capacity, and the stable environment id makes
 * retries safe if the desktop exits after the backend accepts the request.
 */
async function createHostedRemoteChat(
  input: CreateRemoteChatInput,
  ctx: RemoteChatContext,
): Promise<RemoteChatRecord> {
  if (input.sourceThreadId === undefined || input.sourceThreadId.trim() === '')
    throw new Error('Hosted cloud chats must be linked to a source chat thread.');
  assertSourceThreadWorkspace(input.sourceThreadId, input.workspaceId);
  if (input.provider === 'devin') throw new Error('Devin is retired from Cloud Agents.');
  if (!isCloudAgentProviderEnabled(input.provider))
    throw new Error('Enable this provider in Cloud agent settings before launching it.');
  const choice =
    input.credentialChoice ?? (input.provider === 'codex' ? 'codex-account' : 'cloud-provider');
  const issue = remoteLaunchError(input.provider, input.permissionMode, choice, true);
  if (issue) throw new Error(issue);
  if (!cloudAgentRoute(input.provider, choice))
    throw new Error('Choose worker sign-in or an approved API connection for a Mezair worker.');
  if (choice === 'target-local')
    throw new Error('Hosted cloud chats need a source or cloud-managed credential choice.');
  validateRemoteCredentialAvailability(choice, input.provider);
  const requestId = input.requestId ?? randomUUID();
  const normalized = {
    ...input,
    target: 'mezair-hosted-cloud' as const,
    requestId,
    credentialChoice: choice,
  };
  const existing = existingLaunch(ctx, normalized, requestId);
  if (existing) return replayLaunch(existing);
  const launchWorkspacePin = await pinRemoteWorkspace(input.workspaceId, 'cloud');
  checkReviewedPin(input, launchWorkspacePin);
  context({ ...ctx.scope!, enrollmentId: ctx.enrollmentId });
  const raced = existingLaunch(ctx, normalized, requestId);
  if (raced) return publicRecord(raced);
  assertMezairCloudAgentsEnabled();
  if (!isCloudAgentProviderEnabled(input.provider))
    throw new Error('The provider was disabled during setup. Check Cloud agents.');
  validateRemoteCredentialAvailability(choice, input.provider);
  const now = new Date().toISOString();
  const id = randomUUID();
  const environmentId = `remote-${id}`;
  const turnId = randomUUID();
  const chat: StoredChat = {
    id,
    createRequestId: requestId,
    createPayloadHash: createPayloadHash(normalized),
    backendId: ctx.scope!.backendId,
    accountId: ctx.scope!.accountId,
    scopeEpoch: ctx.scope!.datasetEpoch,
    workspaceId: input.workspaceId,
    launchWorkspacePin,
    reviewedTtlSeconds: input.reviewedTtlSeconds,
    targetEnrollmentId: `pending:${environmentId}`,
    target: 'mezair-hosted-cloud',
    sourceThreadId: input.sourceThreadId,
    environmentId,
    provider: input.provider,
    model: input.model,
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
    permissionMode: input.permissionMode,
    credentialChoice: choice,
    cloudTarget: true,
    state: 'provisioning',
    turns: [
      {
        id: turnId,
        requestId: `remote-chat-start:${id}:${turnId}`,
        prompt: input.prompt,
        permissionMode: input.permissionMode,
        ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
        providerPrompt:
          input.credentialChoice === 'claude-terminal'
            ? OPEN_CLAUDE_TERMINAL
            : providerPromptForSourceThread(input.sourceThreadId, input.prompt),
        state: 'queued',
        createdAt: now,
      },
    ],
    activeTurnId: turnId,
    createdAt: now,
    updatedAt: now,
  };
  save(chat);
  await requestProvisioning(chat);
  return publicRecord(readStored(id) ?? chat);
}

function assertSourceThreadWorkspace(sourceThreadId: string, workspaceId: string): void {
  const row = getDb()
    .prepare('SELECT workspace_id, title FROM chat_threads WHERE id = ?')
    .get(sourceThreadId) as { workspace_id: string } | undefined;
  if (row === undefined || row.workspace_id !== workspaceId)
    throw new Error('The source chat thread does not belong to this workspace.');
}

function requestProvisioning(chat: StoredChat): Promise<void> {
  const pending = provisioning.get(chat.id);
  if (pending) return pending;
  const request = provisionHostedChat(chat).finally(() => provisioning.delete(chat.id));
  provisioning.set(chat.id, request);
  return request;
}

async function provisionHostedChat(chat: StoredChat): Promise<void> {
  if (chat.target === 'mezair-hosted-cloud') assertMezairCloudAgentsEnabled();
  if (chat.environmentId === undefined)
    throw new Error('Hosted remote chat lost its environment id.');
  const current = readStored(chat.id);
  if (
    !current ||
    current.activeTurnId !== chat.activeTurnId ||
    current.cancelRequested ||
    current.state !== 'provisioning'
  )
    return;
  const callback = assertScope(chat).requestHostedEnvironment;
  if (callback === undefined) throw new Error('Hosted cloud provisioning is unavailable.');
  const route = cloudAgentRoute(chat.provider, chat.credentialChoice);
  if (!route)
    throw new Error('This cloud provider or login method has been retired. Start a new session.');
  const result = await callback({
    route,
    model: chat.model,
    reviewedTtlSeconds: chat.reviewedTtlSeconds ?? 1800,
    environmentId: chat.environmentId,
    displayName: `Chat ${chat.sourceThreadId ?? chat.id}`,
    purpose: 'remote-chat',
  });
  const latest = readStored(chat.id);
  if (
    !latest ||
    latest.activeTurnId !== chat.activeTurnId ||
    latest.cancelRequested ||
    latest.state !== 'provisioning'
  )
    return;
  latest.cloudProvisionJobId = result.job.id;
  latest.error = undefined;
  save(latest);
}

async function assertCustomerWorkerAccess(chat: StoredChat) {
  if (chat.cloudTarget && chat.target === 'device') {
    const active = assertScope(chat);
    const roster = await jobRpc<DeviceListResult>('device.list', {}, chat);
    const target = roster.devices.find((device) => device.enrollmentId === chat.targetEnrollmentId);
    if (
      !target ||
      !(await verifyCustomerWorker(active.scope!, target, active)) ||
      deviceTrustState(active.scope!, target.enrollmentId) === 'revoked'
    )
      throw new Error('This cloud worker is no longer authorized. Start a new session.');
    assertScope(chat);
  }
}

export async function sendRemoteChat(input: SendRemoteChatInput): Promise<RemoteChatRecord> {
  context(input.expectedScope);
  const chat = readStored(input.sessionId);
  if (chat === null) throw new Error(`remote chat not found: ${input.sessionId}`);
  if (chat.target === 'mezair-hosted-cloud') assertMezairCloudAgentsEnabled();
  const duplicate = chat.turns.find((turn) => turn.requestId === input.requestId);
  if (duplicate !== undefined) {
    if (
      duplicate.prompt !== input.prompt ||
      (input.permissionMode !== undefined && duplicate.permissionMode !== input.permissionMode) ||
      (input.reasoningEffort !== undefined && duplicate.reasoningEffort !== input.reasoningEffort)
    )
      throw new Error('remote chat turn request id was reused with a different prompt');
    await remoteChatTick();
    return publicRecord(readStored(input.sessionId) ?? chat);
  }
  if (
    (chat.cloudTarget && chat.provider === 'devin') ||
    (chat.target === 'mezair-hosted-cloud' &&
      !cloudAgentRoute(chat.provider, chat.credentialChoice))
  )
    throw new Error('This cloud provider or login method has been retired. Start a new session.');
  if (chat.cloudTarget && !isCloudAgentProviderEnabled(chat.provider))
    throw new Error('Enable this provider in Cloud agent settings before continuing it.');
  if (chat.credentialChoice === 'cloud-provider')
    validateRemoteCredentialAvailability(chat.credentialChoice, chat.provider);
  await assertCustomerWorkerAccess(chat);
  const nextPermissionMode = input.permissionMode ?? chat.permissionMode;
  if (chat.credentialChoice === 'claude-terminal')
    throw new Error('Open a new Claude Code terminal to continue.');
  const accessIssue = remoteLaunchError(
    chat.provider,
    nextPermissionMode,
    chat.credentialChoice,
    chat.cloudTarget,
  );
  if (accessIssue) throw new Error(accessIssue);
  const nextReasoningEffort = input.reasoningEffort ?? chat.reasoningEffort;
  const retryHandoffFromCheckpoint = chat.state === 'failed' && chat.handoffId !== undefined;
  if (retryHandoffFromCheckpoint) {
    const active = chat.turns.find((turn) => turn.id === chat.activeTurnId);
    if (active?.error === UNREADABLE_TURN_FAILURE) throw new Error(UNREADABLE_TURN_FAILURE);
    if (active?.unknownOutcome || active?.error === UNKNOWN_TURN_FAILURE)
      throw new Error(UNKNOWN_TURN_FAILURE);
  }
  if (
    chat.target === 'mezair-hosted-cloud' &&
    (chat.state === 'paused' || chat.state === 'checkpointing')
  ) {
    const previous = latestHostedTurnWithRequest(chat);
    const previousParams =
      previous?.requestJson === undefined
        ? undefined
        : (JSON.parse(previous.requestJson) as JobCreateParams);
    const prepareParams =
      previousParams === undefined && chat.prepareRequestJson !== undefined
        ? (JSON.parse(chat.prepareRequestJson) as JobCreateParams)
        : undefined;
    const resumeManifest =
      previousParams?.inputManifest ?? prepareParams?.inputManifest ?? chat.hostedResumeManifest;
    const resumeHandle = latestHostedResumeHandle(chat);
    const current = readStored(chat.id);
    if (current === null) throw new Error(`remote chat not found: ${chat.id}`);
    const existingTurn = current.turns.find((turn) => turn.requestId === input.requestId);
    if (existingTurn !== undefined) {
      if (
        existingTurn.prompt !== input.prompt ||
        (input.permissionMode !== undefined &&
          existingTurn.permissionMode !== input.permissionMode) ||
        (input.reasoningEffort !== undefined &&
          existingTurn.reasoningEffort !== input.reasoningEffort)
      )
        throw new Error('remote chat turn request id was reused with a different prompt');
      return publicRecord(current);
    }
    if (current.state !== 'paused' && current.state !== 'checkpointing')
      throw new Error(`remote chat is not ready for a follow-up (${current.state})`);
    const turn: StoredTurn = {
      id: randomUUID(),
      requestId: input.requestId,
      prompt: input.prompt,
      ...(resumeHandle === undefined
        ? { providerPrompt: providerPromptForRemoteHistory(chat, input.prompt) }
        : {}),
      permissionMode: nextPermissionMode,
      ...(nextReasoningEffort === undefined ? {} : { reasoningEffort: nextReasoningEffort }),
      state: 'queued',
      createdAt: new Date().toISOString(),
      ...(resumeHandle === undefined ? {} : { resumeHandle }),
    };
    current.turns.push(turn);
    current.activeTurnId = turn.id;
    current.permissionMode = nextPermissionMode;
    current.reasoningEffort = nextReasoningEffort;
    current.cancelRequested = false;
    current.jobId = undefined;
    current.hostedResumePending = true;
    current.hostedPreviousEnrollmentId = current.targetEnrollmentId;
    if (previousParams !== undefined) {
      current.hostedResumeManifest = {
        workspaceDefinitionRevision: previousParams.inputManifest.workspaceDefinitionRevision,
        repositories: previousParams.inputManifest.repositories,
        bootstrapDigest: previousParams.inputManifest.bootstrapDigest,
      };
      current.hostedRetryManifestPin = undefined;
      current.hostedPrepareRequestId = undefined;
    } else {
      current.hostedResumeManifest = undefined;
      current.hostedRetryManifestPin =
        resumeManifest === undefined
          ? undefined
          : {
              workspaceDefinitionRevision: resumeManifest.workspaceDefinitionRevision,
              repositories: resumeManifest.repositories,
              bootstrapDigest: resumeManifest.bootstrapDigest,
            };
      current.hostedPrepareRequestId = `remote-chat-prepare:${current.id}:${turn.id}`;
      current.prepareJobId = undefined;
      current.prepareRequestJson = undefined;
    }
    current.state = 'provisioning';
    current.error = undefined;
    save(current);
    await remoteChatTick();
    return publicRecord(readStored(current.id) ?? current);
  }
  const hostedFinalTurn =
    chat.target === 'mezair-hosted-cloud' && ['failed', 'cancelled'].includes(chat.state);
  if (chat.state !== 'completed' && !retryHandoffFromCheckpoint && !hostedFinalTurn)
    throw new Error(`remote chat is not ready for a follow-up (${chat.state})`);
  const previous = chat.turns.at(-1);
  if (previous === undefined) throw new Error('remote chat has no previous turn to continue');
  const manifestTurn =
    chat.target === 'mezair-hosted-cloud' ? latestHostedTurnWithRequest(chat) : previous;
  const resumeHandle =
    chat.target === 'mezair-hosted-cloud' ? latestHostedResumeHandle(chat) : previous.resumeHandle;
  if (!retryHandoffFromCheckpoint && resumeHandle === undefined && !hostedFinalTurn) {
    throw new Error('The remote provider session cannot be resumed on this target.');
  }
  if (manifestTurn?.requestJson === undefined)
    throw new Error('The original remote checkout pins are unavailable.');
  const previousParams = JSON.parse(manifestTurn.requestJson) as JobCreateParams;
  let handoffCheckpoint: SessionCheckpoint | undefined;
  if (retryHandoffFromCheckpoint && chat.handoffId !== undefined) {
    const ctx = context();
    if (ctx.scope === undefined)
      throw new Error('The handoff checkpoint is unavailable for this sync scope.');
    const taskKey = taskKeyFor(ctx.scope, `req:${previousParams.requestId}`);
    if (taskKey === null)
      throw new Error('The handoff checkpoint key is unavailable on this device.');
    const privateInputs = unsealTaskInputs(
      ctx.scope,
      previousParams.requestId,
      taskKey,
      previousParams.sealedInputs,
    );
    const checkpoint = privateInputs['handoffCheckpoint'];
    if (checkpoint === undefined || checkpoint === null || typeof checkpoint !== 'object')
      throw new Error('The original handoff checkpoint is unavailable.');
    handoffCheckpoint = checkpoint as SessionCheckpoint;
  }
  const manifestPin = {
    workspaceDefinitionRevision: previousParams.inputManifest.workspaceDefinitionRevision,
    repositories: previousParams.inputManifest.repositories,
    bootstrapDigest: previousParams.inputManifest.bootstrapDigest,
  };
  const turn: StoredTurn = {
    id: randomUUID(),
    requestId: input.requestId,
    prompt: input.prompt,
    ...(retryHandoffFromCheckpoint ? { retryOfActivationJobId: chat.turns[0]?.jobId } : {}),
    permissionMode: nextPermissionMode,
    ...(nextReasoningEffort === undefined ? {} : { reasoningEffort: nextReasoningEffort }),
    state: 'queued',
    createdAt: new Date().toISOString(),
    ...(resumeHandle === undefined ? {} : { resumeHandle }),
    ...(hostedFinalTurn && resumeHandle === undefined
      ? { providerPrompt: providerPromptForRemoteHistory(chat, input.prompt) }
      : {}),
  };
  const params = await prepareStartSessionJob({
    requestId: input.requestId,
    workspaceId: chat.workspaceId,
    targetEnrollmentId: chat.targetEnrollmentId,
    provider: chat.provider,
    model: chat.model,
    reasoningEffort: nextReasoningEffort,
    permissionMode: nextPermissionMode,
    ...(chat.credentialChoice === undefined ? {} : { authMode: chat.credentialChoice }),
    authSessionId: chat.sourceSessionId ?? chat.id,
    ...(chat.cloudTarget && !chat.handoffId ? { checkoutId: chat.id } : {}),
    prompt: turn.providerPrompt ?? turn.prompt,
    manifestPin,
    ...(retryHandoffFromCheckpoint && chat.handoffId !== undefined
      ? { handoffId: chat.handoffId }
      : {}),
    ...(handoffCheckpoint === undefined ? {} : { handoffCheckpoint }),
    ...(turn.resumeHandle === undefined ? {} : { resumeThreadId: turn.resumeHandle }),
  });
  const current = readStored(chat.id);
  if (current === null) throw new Error(`remote chat not found: ${chat.id}`);
  if (
    current.state !== 'completed' &&
    !(retryHandoffFromCheckpoint && current.state === 'failed') &&
    !(hostedFinalTurn && ['failed', 'cancelled'].includes(current.state))
  )
    throw new Error(`remote chat is not ready for a follow-up (${current.state})`);
  turn.requestJson = JSON.stringify(params);
  current.turns.push(turn);
  current.activeTurnId = turn.id;
  current.permissionMode = nextPermissionMode;
  current.reasoningEffort = nextReasoningEffort;
  current.cancelRequested = false;
  current.jobId = undefined;
  current.hostedIdleSince = undefined;
  current.state = 'starting';
  current.error = undefined;
  // Persist sealed create params before issuing network effects.
  save(current);
  const beforeSubmit = readStored(current.id) ?? current;
  if (beforeSubmit.cancelRequested) return publicRecord(beforeSubmit);
  const job = await submitExactRequest(turn.requestJson, beforeSubmit);
  const latest = readStored(chat.id) ?? beforeSubmit;
  if (!job) return publicRecord(latest);
  const activeTurn = latest.turns.find((candidate) => candidate.id === turn.id);
  if (activeTurn !== undefined) activeTurn.jobId = job.id;
  latest.jobId = job.id;
  save(latest);
  if (latest.cancelRequested) return await cancelRemoteChat(latest.id);
  return publicRecord(latest);
}

function createPayloadHash(input: CreateRemoteChatInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        workspaceId: input.workspaceId,
        target: input.target ?? 'device',
        targetEnrollmentId: input.targetEnrollmentId,
        sourceThreadId: input.sourceThreadId ?? null,
        provider: input.provider,
        model: input.model,
        reasoningEffort: input.reasoningEffort ?? null,
        permissionMode: input.permissionMode,
        credentialChoice: input.credentialChoice ?? null,
        reviewedPin: input.reviewedPin,
        reviewedTtlSeconds: input.reviewedTtlSeconds,
        prompt: input.prompt,
      }),
    )
    .digest('hex');
}

interface StopReceipt extends ChatScope {
  enrollmentId: string;
  turnId: string | undefined;
  jobId: string;
  cancelled: boolean;
}

const stopReceipts = new Map<string, StopReceipt>();
const stopsInFlight = new Map<string, Promise<RemoteChatRecord>>();

// A reply can arrive while a bearer is hidden. Keep only the outcome
// and its exact identity, never a credential, output or permission.
function flushStopReceipts(): void {
  if (!stopReceipts.size) return;
  const ctx = contextProvider?.();
  if (!ctx?.scope) return;
  for (const [id, receipt] of stopReceipts) {
    stopReceipts.delete(id);
    if (ctx.enrollmentId !== receipt.enrollmentId || !matchesChatScope(receipt, ctx.scope))
      continue;
    const current = readStored(id);
    if (
      !current ||
      current.state !== 'cancel-requested' ||
      current.activeTurnId !== receipt.turnId ||
      currentJobId(current) !== receipt.jobId
    )
      continue;
    current.cancelRetry = undefined;
    current.error = undefined;
    if (receipt.cancelled) {
      const turn = current.turns.find((t) => t.id === receipt.turnId);
      if (turn) turn.state = 'cancelled';
      current.state = 'cancelled';
    } else {
      // A completed job still needs its authenticated result. Recover
      // only that job without resending Stop.
      rememberHostReport(current.targetEnrollmentId, receipt.jobId);
    }
    save(current, 'stop');
  }
}

function sendJobCancellation(chat: StoredChat, jobId: string): Promise<RemoteChatRecord> {
  const { enrollmentId } = assertScope(chat);
  const key = JSON.stringify([
    chat.backendId,
    chat.accountId,
    chat.scopeEpoch,
    enrollmentId,
    chat.id,
    chat.activeTurnId,
    jobId,
  ]);
  const pending = stopsInFlight.get(key);
  if (pending) return pending;
  const request = cancelJob(chat, jobId, enrollmentId).finally(() => {
    if (stopsInFlight.get(key) === request) stopsInFlight.delete(key);
  });
  stopsInFlight.set(key, request);
  return request;
}

async function cancelJob(
  chat: StoredChat,
  jobId: string,
  enrollmentId: string,
): Promise<RemoteChatRecord> {
  const generation = chatGeneration;
  let job: JobSummary;
  try {
    ({ job } = await jobRpc<{ job: JobSummary }>('job.cancel', { jobId }, chat));
    if (job.id !== jobId) throw new Error('Stop returned a different job.');
  } catch (error) {
    if (generation !== chatGeneration) return publicRecord(chat);
    if (error instanceof BackendRpcError && !error.retryable) {
      // A definitive failure must retire the due timer, even across rotation.
      persistChatDelay(chat, error.message, (current) => {
        const retry = pendingCancel(current);
        if (retry?.jobId !== jobId) return;
        // A definitive refusal ends automatic retries for this job. Leave
        // the deadline and manual Stop available, even after another failure.
        return { cancelRetry: { ...retry, failures: MAX_STOP_ATTEMPTS } };
      });
      throw error;
    }
    deferCancellation(chat, jobId, error);
    return publicRecord(readStored(chat.id) ?? chat);
  }
  if (generation !== chatGeneration) return publicRecord(chat);
  const ctx = contextProvider?.();
  if (!ctx?.scope) {
    if (watching)
      stopReceipts.set(chat.id, {
        backendId: chat.backendId,
        accountId: chat.accountId,
        scopeEpoch: chat.scopeEpoch,
        enrollmentId,
        turnId: chat.activeTurnId,
        jobId,
        cancelled: job.state === 'cancelled',
      });
    return publicRecord(chat);
  }
  if (ctx.enrollmentId !== enrollmentId || !matchesChatScope(chat, ctx.scope))
    return publicRecord(chat);
  const current = readStored(chat.id);
  if (
    !current ||
    current.activeTurnId !== chat.activeTurnId ||
    currentJobId(current) !== jobId ||
    current.state !== 'cancel-requested'
  )
    return publicRecord(current ?? chat);
  const active = current.turns.find((turn) => turn.id === current.activeTurnId);
  current.cancelRetry = undefined;
  current.error = undefined;
  if (job.state === 'cancelled') {
    if (active) active.state = 'cancelled';
    current.state = 'cancelled';
  } else if (['completed', 'failed', 'unknown-outcome'].includes(job.state)) {
    // The stop is acknowledged. A later result read must not resend it.
    if (active?.jobId !== undefined) {
      save(current, 'stop');
      if (watching) {
        // Use the normal result drain, including its targeted read retry.
        // A Stop from this drain must not wait on itself.
        const idle = tickInFlight === null;
        rememberHostReport(current.targetEnrollmentId, jobId);
        flushHostReports();
        if (idle) await tickInFlight;
        return publicRecord(readStored(chat.id) ?? current);
      }
      await observeJob(current, active, active.jobId);
    } else recordPreparationStop(current, active, { job, attempts: [] });
  }
  save(current, 'stop');
  return publicRecord(current);
}

export async function cancelRemoteChat(id: string): Promise<RemoteChatRecord> {
  context();
  const chat = readStored(id);
  if (chat === null) throw new Error(`remote chat not found: ${id}`);
  if (
    turnFinished(chat) ||
    chat.state === 'ending' ||
    chat.state === 'ended' ||
    chat.state === 'paused'
  )
    return publicRecord(chat);
  const retry = pendingCancel(chat);
  // A manual attempt may extend the server delay but never renews the
  // automatic retry budget for this job. Only an acknowledgement clears it.
  if (retry && (retry.failures < MAX_STOP_ATTEMPTS || retry.at > Date.now()))
    return publicRecord(chat);
  chat.cancelRequested = true;
  chat.state = 'cancel-requested';
  save(chat, 'stop');
  // The refresh drain owns a deferred replay, including the interval
  // between sending it and receiving its ID. It will cancel on receipt.
  if (submissionRetryAt(chat) !== undefined) return publicRecord(chat);
  const active = chat.turns.find((turn) => turn.id === chat.activeTurnId);
  const jobId = currentJobId(chat, active);
  if (jobId !== undefined) return sendJobCancellation(chat, jobId);
  const exactRequest = active?.requestJson ?? chat.prepareRequestJson;
  if (exactRequest !== undefined) {
    // Submission may still be in flight, or the process may have stopped
    // after persisting the sealed request and before recording its reply.
    // Replay the same idempotent request, then cancel the resulting job.
    const job = await submitExactRequest(exactRequest, chat);
    const latest = readStored(chat.id) ?? chat;
    if (!job) return publicRecord(latest);
    if (active?.requestJson !== undefined) {
      const latestActive = latest.turns.find((turn) => turn.id === latest.activeTurnId);
      if (latestActive !== undefined) latestActive.jobId = job.id;
      latest.jobId = job.id;
    } else {
      latest.prepareJobId = job.id;
    }
    save(latest);
    return await cancelRemoteChat(latest.id);
  }
  chat.state = 'cancelled';
  if (active !== undefined) active.state = 'cancelled';
  save(chat);
  return publicRecord(chat);
}

/** Stop a hosted environment permanently and release its provider allocation. */
export async function endRemoteChat(id: string): Promise<RemoteChatRecord> {
  context();
  let chat = readStored(id);
  if (chat === null) throw new Error(`remote chat not found: ${id}`);
  if (chat.target !== 'mezair-hosted-cloud' || chat.environmentId === undefined)
    throw new Error('Only Mezair hosted cloud chats can be ended from here.');
  if (!['completed', 'failed', 'cancelled', 'paused', 'ending', 'ended'].includes(chat.state)) {
    await cancelRemoteChat(id);
    chat = readStored(id);
    if (chat === null) throw new Error(`remote chat not found: ${id}`);
    if (!['completed', 'failed', 'cancelled', 'paused', 'ended'].includes(chat.state))
      throw new Error('Wait for the active hosted turn to stop before ending this chat.');
  }
  if (chat.state === 'ended') return publicRecord(chat);
  return releaseHostedWorker(chat);
}

/** Durable intent survives a lost reply, restart, or a late provisioning response.
 * Only a receipt for this managed environment can release the local binding. */
async function releaseHostedWorker(chat: StoredChat): Promise<RemoteChatRecord> {
  const reap = assertScope(chat).reapHostedEnvironment;
  const environmentId = chat.environmentId;
  if (!reap || !environmentId) throw new Error('Hosted environment termination is unavailable.');
  chat.state = 'ending';
  chat.cancelRequested = false;
  chat.hostedResumePending = false;
  chat.hostedIdleSince = undefined;
  save(chat);
  const { environment } = await reap(environmentId);
  const latest = readStored(chat.id);
  if (!latest) throw new Error('The hosted chat is unavailable.');
  if (latest.state !== 'ending') return publicRecord(latest);
  if (environment.environmentId !== environmentId || environment.provider !== 'mezair-managed')
    throw new Error('The provider response did not match this worker.');
  if (environment.state === 'terminated' && environment.reapedAt) {
    latest.state = 'ended';
    latest.error = undefined;
    save(latest);
  }
  return publicRecord(latest);
}

function stateForJob(state: JobSummary['state']): RemoteChatState {
  if (state === 'awaiting-approval') return 'awaiting-approval';
  if (state === 'completed') return 'completed';
  if (state === 'failed' || state === 'unknown-outcome') return 'failed';
  if (state === 'cancelled') return 'cancelled';
  if (state === 'cancel-requested') return 'cancel-requested';
  if (state === 'running') return 'running';
  return 'starting';
}

async function readChatJob(
  chat: StoredChat,
  jobId: string,
  requestJson?: string,
): Promise<JobGetResult> {
  const before = assertScope(chat);
  const result = await jobRpc<JobGetResult>('job.get', { jobId }, chat);
  const { job } = result;
  const ctx = assertScope(chat);
  const request = requestJson ? (JSON.parse(requestJson) as JobCreateParams) : undefined;
  // A handoff may have only a pinned activation job id. Locally submitted
  // requests also have the hash and original destination for confirmation.
  if (
    ctx.enrollmentId !== before.enrollmentId ||
    job.id !== jobId ||
    (request?.payloadHash !== undefined &&
      (job.requestId !== request.requestId ||
        job.payloadHash !== request.payloadHash ||
        job.kind !== request.kind ||
        job.sourceEnrollmentId !== ctx.enrollmentId ||
        job.targetEnrollmentId !== chat.targetEnrollmentId ||
        job.requestedTarget?.kind !== 'device' ||
        job.requestedTarget.enrollmentId !== chat.targetEnrollmentId))
  )
    throw new MeshCompatibilityError(
      'The worker response does not match this chat. Check the selected device and start a new chat.',
    );
  return result;
}

function recordPreparationStop(
  chat: StoredChat,
  active: StoredTurn | undefined,
  result: JobGetResult,
): void {
  chat.state =
    result.job.state === 'cancelled' || result.job.state === 'completed' ? 'cancelled' : 'failed';
  chat.error =
    chat.state === 'failed'
      ? remoteFailure(assertScope(chat).scope!, result, 'prepare')
      : undefined;
  if (active) {
    active.state = chat.state;
    if (result.job.state === 'unknown-outcome') active.unknownOutcome = true;
    active.error = chat.error;
  }
}

async function observeJob(
  chat: StoredChat,
  turn: StoredTurn,
  jobId: string,
  knownResult?: JobGetResult,
): Promise<void> {
  const result = knownResult ?? (await readChatJob(chat, jobId, turn.requestJson));
  const { job } = result;
  if (job.keyDelivery === 'pending' && !chat.cancelRequested) await ensureTaskKeyDelivery(job);
  if (
    !chat.cancelRequested &&
    job.state === 'running' &&
    chat.credentialChoice !== undefined &&
    chat.credentialChoice !== 'target-local'
  ) {
    if (
      chat.target === 'mezair-hosted-cloud' &&
      !hostedTargetMatches(chat, await hostedEnvironment(chat))
    )
      throw new Error('The hosted environment no longer matches this remote chat.');
    assertJobCompatibility(job);
    const current = readStored(chat.id);
    if (
      !current ||
      current.cancelRequested ||
      current.state === 'ended' ||
      current.activeTurnId !== turn.id
    )
      return;
    const credential = await ensureRemoteCredentialGrant({
      choice: chat.credentialChoice,
      cloudTarget: chat.cloudTarget,
      provider: chat.provider,
      targetEnrollmentId: chat.targetEnrollmentId,
      scope: assertScope(chat).scope!,
      context: { apiUrl: context().apiUrl, accessToken: context().accessToken },
      result,
      ...(chat.target === 'mezair-hosted-cloud' && chat.environmentId !== undefined
        ? { hostedEnvironmentId: chat.environmentId }
        : {}),
      ...(turn.credentialMarker === undefined ? {} : { deliveredMarker: turn.credentialMarker }),
    });
    if (credential.delivered && credential.marker !== undefined)
      turn.credentialMarker = credential.marker;
  }
  turn.state =
    job.state === 'awaiting-approval'
      ? 'awaiting-approval'
      : job.state === 'completed'
        ? 'completed'
        : job.state === 'failed' || job.state === 'unknown-outcome'
          ? 'failed'
          : job.state === 'cancelled'
            ? 'cancelled'
            : 'running';
  chat.state = stateForJob(job.state);
  chat.error = undefined;
  if (job.state === 'completed') {
    let record: Record<string, unknown> | undefined;
    try {
      record = openAttemptResult(assertScope(chat).scope!, result);
    } catch {
      // An unauthenticated or expired response must not become a successful
      // empty turn. Do not silently resend a potentially side-effecting task.
    }
    if (typeof record?.['assistantOutput'] !== 'string') {
      chat.state = turn.state = 'failed';
      turn.unknownOutcome = true;
      chat.error = turn.error = UNREADABLE_TURN_FAILURE;
      return;
    }
    turn.response = record['assistantOutput'];
    if (
      !chat.cloudTarget &&
      !chat.handoffId &&
      typeof record.worktreeBranch === 'string' &&
      /^mesh\/chat\/[a-f0-9]{32}$/.test(record.worktreeBranch)
    ) {
      turn.worktreeBranch = record.worktreeBranch;
    }
    if (chat.cloudTarget) {
      const attempt = result.attempts.findLast(
        (item) => item.state === 'completed' && item.jobId === job.id,
      );
      if (attempt && validReview(record.review, job.inputManifest)) {
        turn.review = record.review;
        turn.reviewAttemptId = attempt.id;
      }
    }
    if (record['assistantOutputTruncated'] === true) turn.responseTruncated = true;
    const resumeHandle = record['resumeHandle'];
    if (typeof resumeHandle === 'string' && resumeHandle.length > 0)
      turn.resumeHandle = resumeHandle;
  }
  if (job.state === 'failed' || job.state === 'unknown-outcome') {
    if (job.state === 'unknown-outcome') turn.unknownOutcome = true;
    turn.error = remoteFailure(assertScope(chat).scope!, result);
    chat.error = turn.error;
  }
}

function validReview(
  review: unknown,
  manifest: JobCreateParams['inputManifest'],
): review is CloudTurnReview {
  if (!review || typeof review !== 'object' || !manifest?.repositories) return false;
  const { patches, omitted, checks } = review as CloudTurnReview;
  return (
    Array.isArray(patches) &&
    patches.length <= 12 &&
    Number.isSafeInteger(omitted) &&
    omitted === manifest.repositories.length - patches.length &&
    omitted >= 0 &&
    patches.every(
      (p, i) =>
        p &&
        typeof p.repositoryId === 'string' &&
        p.repositoryId === manifest.repositories[i]?.repositoryId &&
        p.commit === manifest.repositories[i]?.commit &&
        Number.isSafeInteger(p.files) &&
        p.files >= 0 &&
        p.files <= 256 &&
        typeof p.partial === 'boolean' &&
        (p.files === 0
          ? p.artifactId === undefined
          : typeof p.artifactId === 'string' && /^[a-f0-9-]{36}$/i.test(p.artifactId)),
    ) &&
    Array.isArray(checks) &&
    checks.length <= 20 &&
    checks.every(
      (check) =>
        check &&
        typeof check.runner === 'string' &&
        /^[a-z0-9 :.\-]{1,72}$/i.test(check.runner) &&
        Number.isSafeInteger(check.exitCode),
    )
  );
}

/** The caller selects a turn, never an arbitrary backend artifact or filesystem path. */
export async function readRemoteCloudPatch(request: CloudPatchRequest) {
  const chat = readStored(request.chatId);
  const turn = chat?.turns.find((item) => item.id === request.turnId);
  const repo = turn?.review?.patches.find((item) => item.repositoryId === request.repositoryId);
  if (!chat?.cloudTarget || !turn?.jobId || !repo?.artifactId || !turn.reviewAttemptId)
    throw new Error('This turn has no saved patch for the selected repository.');
  assertScope(chat);
  const patch = await downloadCloudPatch(
    repo.artifactId,
    turn.jobId,
    turn.reviewAttemptId,
    repo.repositoryId,
  );
  assertScope(chat);
  return patch;
}

function failActiveTurn(
  chat: StoredChat,
  message: string,
  state: 'failed' | 'ended' = 'failed',
): void {
  chat.state = state;
  chat.error = message;
  if (state === 'ended') chat.hostedIdleSince = undefined;
  const active = chat.turns.find((turn) => turn.id === chat.activeTurnId);
  if (active && !['completed', 'failed', 'cancelled'].includes(active.state)) {
    active.state = 'failed';
    active.error = message;
  }
  save(chat);
}

async function reconcileSuspendedHostedChat(chat: StoredChat): Promise<void> {
  if (turnFinished(chat) || chat.state === 'checkpointing') {
    chat.state = 'paused';
    chat.hostedIdleSince = undefined;
    chat.cancelRequested = false;
    chat.error = undefined;
    save(chat);
    return;
  }

  const active = chat.turns.find((turn) => turn.id === chat.activeTurnId);
  if (active?.jobId !== undefined) {
    await observeJob(chat, active, active.jobId);
    if (turnFinished(chat)) {
      chat.state = 'paused';
      chat.hostedIdleSince = undefined;
      chat.cancelRequested = false;
      chat.error = undefined;
      save(chat);
    }
    return;
  }

  if (chat.prepareJobId !== undefined) {
    const preparation = await readChatJob(chat, chat.prepareJobId, chat.prepareRequestJson);
    const { job } = preparation;
    if (['completed', 'failed', 'cancelled', 'unknown-outcome'].includes(job.state)) {
      if (job.state === 'failed' || job.state === 'cancelled' || job.state === 'unknown-outcome') {
        recordPreparationStop(chat, active, preparation);
      }
      chat.state = 'paused';
      chat.hostedIdleSince = undefined;
      chat.cancelRequested = false;
      save(chat);
    }
    return;
  }

  // The worker may have suspended before a preparation job id was recorded.
  // A follow-up can wake the same environment and use the original pins.
  chat.state = 'paused';
  chat.hostedIdleSince = undefined;
  chat.cancelRequested = false;
  save(chat);
}

function turnFinished(chat: StoredChat): boolean {
  return ['completed', 'failed', 'cancelled'].includes(chat.state);
}

function checkpointImmediately(chat: StoredChat): boolean {
  if (chat.state !== 'cancelled' && chat.state !== 'failed') return false;
  const turn = chat.turns.find((candidate) => candidate.id === chat.activeTurnId);
  return (
    !turn?.jobId ||
    chat.credentialChoice === 'claude-terminal' ||
    chat.credentialChoice === 'codex-account'
  );
}

function isCurrentTurn(chat: StoredChat): boolean {
  const current = readStored(chat.id);
  return (
    current !== null &&
    current.activeTurnId === chat.activeTurnId &&
    current.state === chat.state &&
    current.cancelRequested === chat.cancelRequested
  );
}

async function advanceHostedChat(chat: StoredChat): Promise<boolean> {
  if (!chat.environmentId) throw new Error('Hosted remote chat lost its environment id.');
  if (chat.state === 'ending') {
    await releaseHostedWorker(chat);
    return false;
  }
  if (turnFinished(chat) && !checkpointImmediately(chat)) {
    const idleSince = Date.parse(chat.hostedIdleSince ?? '');
    if (!Number.isFinite(idleSince) || idleSince > Date.now()) {
      chat.hostedIdleSince = new Date().toISOString();
      save(chat);
      return false;
    }
    if (Date.now() - idleSince < HOSTED_IDLE_GRACE_MS) return false;
  }
  const environment = await hostedEnvironment(chat);
  if (!isCurrentTurn(chat)) return false;
  if (environment && environment.provider !== 'mezair-managed') {
    failActiveTurn(chat, 'The environment is no longer a Mezair hosted worker.', 'ended');
    return false;
  }
  if (environment && ['terminated', 'expired', 'failed'].includes(environment.state)) {
    failActiveTurn(
      chat,
      `Hosted environment ${environment.state}. Start a new chat to continue.`,
      'ended',
    );
    return false;
  }
  if (
    environment &&
    environment.handle?.cloudAgentRoute !== cloudAgentRoute(chat.provider, chat.credentialChoice)
  ) {
    failActiveTurn(chat, 'The cloud worker billing route changed. Start a new chat.', 'ended');
    return false;
  }
  if (environment?.state === 'suspended' && !chat.hostedResumePending) {
    await reconcileSuspendedHostedChat(chat);
    return false;
  }
  if (turnFinished(chat) || chat.state === 'checkpointing') {
    if (checkpointImmediately(chat) && (!environment || environment.state === 'provisioning')) {
      if (chat.state === 'cancelled' && environment) await releaseHostedWorker(chat);
      return false;
    }
    await checkpointHostedChat(chat);
    return false;
  }
  if (chat.targetEnrollmentId.startsWith('pending:') || chat.hostedResumePending === true) {
    if (chat.cancelRequested) return false;
    if (environment === undefined) {
      if (isMezairCloudAgentsEnabled() && !chat.hostedResumePending)
        await requestProvisioning(chat);
      return false;
    }
    if (environment.state === 'suspended' && chat.hostedResumePending === true) {
      if (!isMezairCloudAgentsEnabled()) return false;
      const resume = context().resumeHostedEnvironment;
      if (resume === undefined) throw new Error('Hosted environment resume is unavailable.');
      await resume(chat.environmentId, chat.reviewedTtlSeconds ?? 1800);
      return false;
    }
    if (
      (environment.state !== 'enrolled' && environment.state !== 'running') ||
      environment.enrollmentId === undefined ||
      (chat.hostedResumePending === true &&
        environment.enrollmentId === chat.hostedPreviousEnrollmentId)
    ) {
      chat.state = 'provisioning';
      save(chat);
      return false;
    }
    const devices = await jobRpc<DeviceListResult>('device.list', {}, chat);
    if (!isCurrentTurn(chat)) return false;
    const target = devices.devices.find(
      (device) => device.enrollmentId === environment.enrollmentId,
    );
    if (
      target === undefined ||
      target.revoked ||
      target.enrollmentClass !== 'ephemeral' ||
      target.provider !== 'mezair-managed' ||
      !target.issuedBySelf ||
      target.environmentId !== environment.environmentId
    ) {
      chat.state = 'provisioning';
      save(chat);
      return false;
    }
    // Binding this target to the environment record is the execution-only
    // authorization. It intentionally does not promote the enrollment in the
    // account keyring, where trusted means eligible for account-key delivery.
    chat.targetEnrollmentId = environment.enrollmentId;
    chat.hostedResumePending = false;
    chat.hostedPreviousEnrollmentId = undefined;
    chat.state = 'preparing';
    save(chat);
  }
  if (!hostedTargetMatches(chat, environment)) {
    failActiveTurn(chat, 'The hosted environment no longer matches this remote chat.');
    return false;
  }
  return true;
}

function currentJobId(
  chat: StoredChat,
  active = chat.turns.find((turn) => turn.id === chat.activeTurnId),
): string | undefined {
  // A saved start still awaiting acknowledgement cannot receive host events
  // for its new job. A completed preparation is no longer the active job.
  return active?.jobId ?? (active?.requestJson === undefined ? chat.prepareJobId : undefined);
}

// During a replay, a live worker may have reported completion before the
// controller knew its job ID. Join any matching report in this refresh drain.
function queueRecoveredJobRead(chat: StoredChat, jobId: string): void {
  // Reconnecting can disarm a fallback timer before it fires. Keep this
  // one read independent of the current transport.
  if (watching && pendingRefresh !== 'all' && chat.target !== 'mezair-hosted-cloud')
    pendingRefresh.set(chat.id, {
      turnId: chat.activeTurnId,
      jobId,
      reportedBy: chat.targetEnrollmentId,
    });
}

async function submitSavedPreparation(chat: StoredChat, json: string): Promise<void> {
  const job = await submitExactRequest(json, chat);
  if (!job) return;
  const latest = readStored(chat.id);
  if (!latest || !pendingSubmission(latest, chat, json)) return;
  latest.prepareJobId = job.id;
  latest.error = undefined;
  save(latest);
  if (latest.cancelRequested) await cancelRemoteChat(latest.id);
  else queueRecoveredJobRead(latest, job.id);
}

async function submitSavedStart(
  chat: StoredChat,
  turn: StoredTurn,
  source: 'prepared' | 'replay',
): Promise<void> {
  if (turn.requestJson === undefined) throw new Error('remote chat lost exact job.create request');
  const started = await submitExactRequest(turn.requestJson, chat);
  if (!started) return;
  const latest = readStored(chat.id);
  if (
    !latest ||
    latest.activeTurnId !== turn.id ||
    turnFinished(latest) ||
    latest.state === 'ended' ||
    latest.state === 'paused'
  )
    return;
  const active = latest.turns.find((candidate) => candidate.id === turn.id);
  if (!active || active.jobId !== undefined || active.requestJson !== turn.requestJson) return;
  active.jobId = started.id;
  latest.jobId = started.id;
  latest.hostedIdleSince = undefined;
  latest.error = undefined;
  if (!latest.cancelRequested) latest.state = 'starting';
  save(latest);
  if (latest.cancelRequested) await cancelRemoteChat(latest.id);
  else if (
    source === 'replay' ||
    Date.now() - Date.parse(active.createdAt) >= REMOTE_CHAT_STARTUP_MS - REMOTE_CHAT_FAST_MS
  )
    queueRecoveredJobRead(latest, started.id);
}

async function tickChat(chat: StoredChat, target?: ChatRefresh): Promise<void> {
  const { id } = chat;
  if (['paused', 'ended'].includes(chat.state)) return;
  if (target && (chat.activeTurnId !== target.turnId || currentJobId(chat) !== target.jobId))
    return;
  const prior = fallbackReads.get(id);
  const previous =
    prior && prior.turnId === chat.activeTurnId && prior.jobId === currentJobId(chat)
      ? prior
      : undefined;
  const readAfter = previous?.readAfter;
  const now = Date.now();
  // A full snapshot also covers any reports folded into it. Only an
  // explicit refresh can supersede local backoff, never a Stop timer.
  const refreshResult = !target || !!target.reportedBy;
  const deferredRead = readAfter !== undefined && readAfter > now;
  if (previous && deferredRead && refreshResult) {
    previous.at = readAfter;
    previous.reportedBy ??= target?.reportedBy;
  }
  // A failed Stop already has a job ID. Its deadline is independent of a
  // throttled result read for the same job.
  const stop = pendingCancel(chat);
  if (
    stop &&
    stop.failures < MAX_STOP_ATTEMPTS &&
    stop.at <= now &&
    stop.at <= (previous?.at ?? Infinity)
  ) {
    // After sleep both may be due. Read an earlier result first, since it
    // can settle the job without another Stop. Stop wins only a tie.
    if (refreshResult) {
      fallbackReads.set(id, {
        turnId: stop.turnId,
        jobId: stop.jobId,
        // A Stop is not a read. Carry the live hint until the first read.
        reportedBy: target?.reportedBy ?? previous?.reportedBy,
        at: readAfter ?? now,
        readAfter,
        confirmation: true,
        failures: previous?.failures ?? 0,
      });
    }
    try {
      await sendJobCancellation(chat, stop.jobId);
    } catch (error) {
      // cancelJob already recorded a definitive refusal. It is not a
      // failed result read and must not replace that read's deadline.
      if (!(error instanceof BackendRpcError) || error.retryable) throw error;
    }
    return;
  }
  // A full refresh or a reconnect must respect a deferred submission too.
  if (deferredRead || (submissionRetryAt(chat) ?? 0) > Date.now()) return;
  // A queued report for the previous job cannot consume this job's confirmation.
  fallbackReads.delete(id);
  if (chat.target === 'mezair-hosted-cloud') {
    if (!(await advanceHostedChat(chat))) return;
  } else if (turnFinished(chat)) {
    return;
  }
  const active = chat.turns.find((turn) => turn.id === chat.activeTurnId);
  if (active === undefined) return;
  // Resume the exact start (including a pending cancellation) without
  // polling a preparation that already finished.
  if (active.jobId === undefined && active.requestJson !== undefined)
    return submitSavedStart(chat, active, 'replay');
  if (chat.cancelRequested) {
    const activeJobId = active.jobId ?? chat.prepareJobId;
    if (activeJobId === undefined && chat.prepareRequestJson) {
      await submitSavedPreparation(chat, chat.prepareRequestJson);
    } else if (activeJobId === undefined) {
      chat.state = 'cancelled';
      active.state = 'cancelled';
      save(chat);
    } else {
      const result = await readChatJob(
        chat,
        activeJobId,
        active.requestJson ?? chat.prepareRequestJson,
      );
      const { job } = result;
      if (job.state === 'cancelled') {
        chat.state = 'cancelled';
        active.state = 'cancelled';
      } else if (['completed', 'failed', 'unknown-outcome'].includes(job.state)) {
        if (active.jobId === undefined) recordPreparationStop(chat, active, result);
        else await observeJob(chat, active, activeJobId, result);
      } else {
        chat.state = 'cancel-requested';
        if (active.state !== 'completed') active.state = 'running';
      }
      save(chat);
    }
    return;
  }
  if (chat.hostedResumeManifest !== undefined && active.requestJson === undefined) {
    const params = await prepareStartSessionJob({
      requestId: active.requestId,
      workspaceId: chat.workspaceId,
      targetEnrollmentId: chat.targetEnrollmentId,
      provider: chat.provider,
      model: chat.model,
      reasoningEffort: active.reasoningEffort ?? chat.reasoningEffort,
      permissionMode: chat.permissionMode,
      ...(chat.credentialChoice === undefined ? {} : { authMode: chat.credentialChoice }),
      authSessionId: chat.sourceSessionId ?? chat.id,
      ...(chat.cloudTarget && !chat.handoffId ? { checkoutId: chat.id } : {}),
      prompt: active.providerPrompt ?? active.prompt,
      manifestPin: chat.hostedResumeManifest,
      ...(active.resumeHandle === undefined ? {} : { resumeThreadId: active.resumeHandle }),
    });
    const latest = readStored(chat.id);
    if (
      latest === null ||
      latest.cancelRequested ||
      latest.state === 'ended' ||
      latest.activeTurnId !== chat.activeTurnId
    )
      return;
    const latestActive = latest.turns.find((turn) => turn.id === latest.activeTurnId);
    if (latestActive === undefined) throw new Error('remote chat lost its queued continuation');
    latestActive.requestJson = JSON.stringify(params);
    latest.hostedResumeManifest = undefined;
    latest.state = 'starting';
    save(latest);
    return submitSavedStart(latest, latestActive, 'prepared');
  }
  if (chat.prepareJobId === undefined) {
    if (
      chat.target === 'mezair-hosted-cloud' &&
      chat.prepareRequestJson === undefined &&
      chat.targetEnrollmentId !== ''
    ) {
      const params = await preparePrepareWorkspaceJob(
        {
          authMode: chat.credentialChoice,
          authSessionId: chat.sourceSessionId ?? chat.id,
          ...(chat.cloudTarget && !chat.handoffId ? { checkoutId: chat.id } : {}),
          requestId: chat.hostedPrepareRequestId ?? `remote-chat-prepare:${chat.createRequestId}`,
          workspaceId: chat.workspaceId,
          targetEnrollmentId: chat.targetEnrollmentId,
          permissionMode: chat.permissionMode,
          provider: chat.provider,
          model: chat.model,
        },
        chat.hostedRetryManifestPin ?? chat.launchWorkspacePin,
      );
      const latest = readStored(chat.id);
      if (
        latest === null ||
        latest.cancelRequested ||
        latest.state === 'ended' ||
        latest.activeTurnId !== chat.activeTurnId
      )
        return;
      latest.launchWorkspacePin = undefined;
      latest.prepareRequestJson = JSON.stringify(params);
      save(latest);
      return;
    }
    if (chat.prepareRequestJson === undefined) return;
    return submitSavedPreparation(chat, chat.prepareRequestJson);
  }
  if (active.jobId === undefined) {
    const preparation = await readChatJob(chat, chat.prepareJobId, chat.prepareRequestJson);
    const { job } = preparation;
    if (job.keyDelivery === 'pending' && !chat.cancelRequested) await ensureTaskKeyDelivery(job);
    await syncCheckout(chat, preparation);
    chat.error = undefined;
    if (job.state === 'completed') {
      const prepared = JSON.parse(chat.prepareRequestJson ?? '') as JobCreateParams;
      if (prepared.inputManifest === undefined)
        throw new Error('remote workspace preparation lost its target manifest pins');
      const params = await prepareStartSessionJob({
        requestId: `remote-chat-start:${chat.id}:${active.id}`,
        workspaceId: chat.workspaceId,
        targetEnrollmentId: chat.targetEnrollmentId,
        provider: chat.provider,
        model: chat.model,
        reasoningEffort: active.reasoningEffort ?? chat.reasoningEffort,
        permissionMode: chat.permissionMode,
        ...(chat.credentialChoice === undefined ? {} : { authMode: chat.credentialChoice }),
        authSessionId: chat.sourceSessionId ?? chat.id,
        ...(chat.cloudTarget && !chat.handoffId ? { checkoutId: chat.id } : {}),
        prompt: active.providerPrompt ?? active.prompt,
        manifestPin: chat.hostedRetryManifestPin ?? {
          workspaceDefinitionRevision: prepared.inputManifest.workspaceDefinitionRevision,
          repositories: prepared.inputManifest.repositories,
          bootstrapDigest: prepared.inputManifest.bootstrapDigest,
        },
      });
      const latest = readStored(chat.id);
      if (latest === null) throw new Error(`remote chat not found: ${chat.id}`);
      if (latest.cancelRequested || latest.state === 'ended' || latest.activeTurnId !== active.id)
        return;
      const latestActive = latest.turns.find((turn) => turn.id === active.id);
      if (latestActive === undefined) throw new Error('remote chat lost its active turn');
      latestActive.requestJson = JSON.stringify(params);
      latest.hostedRetryManifestPin = undefined;
      latest.hostedPrepareRequestId = undefined;
      save(latest);
      return submitSavedStart(latest, latestActive, 'prepared');
    } else if (
      job.state === 'failed' ||
      job.state === 'cancelled' ||
      job.state === 'unknown-outcome'
    ) {
      recordPreparationStop(chat, active, preparation);
      save(chat);
    } else {
      chat.state =
        stateForJob(job.state) === 'awaiting-approval' ? 'awaiting-approval' : 'preparing';
      save(chat);
    }
    return;
  }
  await observeJob(chat, active, active.jobId);
  save(chat);
}

async function checkpointHostedChat(chat: StoredChat): Promise<void> {
  if (chat.environmentId === undefined)
    throw new Error('Hosted remote chat lost its environment id.');
  const suspend = context().suspendHostedEnvironment;
  if (suspend === undefined) throw new Error('Hosted environment suspension is unavailable.');
  const current = readStored(chat.id);
  if (current === null) return;
  if (current.state !== 'checkpointing') {
    if (
      !['completed', 'failed', 'cancelled'].includes(current.state) ||
      current.activeTurnId !== chat.activeTurnId
    )
      return;
    const idleSince =
      current.hostedIdleSince === undefined ? Number.NaN : Date.parse(current.hostedIdleSince);
    if (
      !checkpointImmediately(current) &&
      (!Number.isFinite(idleSince) || Date.now() - idleSince < HOSTED_IDLE_GRACE_MS)
    )
      return;
    current.state = 'checkpointing';
    current.cancelRequested = false;
    save(current);
  }
  const environment = await suspend(chat.environmentId);
  if (environment.state !== 'suspended')
    throw new Error(`Hosted environment suspension returned ${environment.state}.`);
  const latest = readStored(chat.id);
  if (latest === null) return;
  if (latest.state !== 'checkpointing' || latest.activeTurnId !== current.activeTurnId) return;
  latest.state = 'paused';
  latest.hostedIdleSince = undefined;
  latest.error = undefined;
  save(latest);
}

export function remoteChatOnReady(): void {
  watching = true;
  flushStopReceipts();
  reconcileRemoteChatHostDemand();
  if (tickTimer === null && !tickInFlight) void remoteChatTick();
  flushHostReports();
}

/** HTTP recovery can precede the socket hello or never receive one. */
export function remoteChatOnCredentialReady(): void {
  flushStopReceipts();
  if (resumeFallbackOnCredential) scheduleFallbackTick();
  flushHostReports();
}

export function remoteChatOnGone(): void {
  watching = false;
  chatGeneration += 1;
  stopReceipts.clear();
  stopsInFlight.clear();
  resumeFallbackOnCredential = false;
  hostReports = new Set();
  pendingRefresh = new Map();
  fallbackReads.clear();
  if (tickTimer !== null) clearTimeout(tickTimer);
  tickTimer = null;
  for (const release of remoteChatHostReleases.values()) release();
  remoteChatHostReleases.clear();
  for (const id of checkoutTransfers.keys()) closeCheckout(id);
}

/** Only lifecycle changes need a durable job refresh; activity frames are already the live view. */
export function remoteChatOnHostEvent(event?: {
  eventKind?: string;
  enrollmentId?: string;
  jobId?: string;
}): void {
  if (!watching || event?.eventKind === 'activity') return;
  if (event?.eventKind !== 'attempt.reported' || !event.jobId || !event.enrollmentId) {
    hostReports = 'all';
  } else rememberHostReport(event.enrollmentId, event.jobId);
  flushHostReports();
}

function rememberHostReport(enrollmentId: string, jobId: string): void {
  if (hostReports === 'all') return;
  // A peer may continue to send reports while rotation hides the bearer.
  // Keep only routing hints. On overflow use the existing resnapshot path.
  hostReports.add(JSON.stringify([enrollmentId, jobId]));
  if (hostReports.size > 64) hostReports = 'all';
}

function flushHostReports(): void {
  if (hostReports !== 'all' && !hostReports.size) return;
  if (!contextProvider?.()?.scope) return;
  const reports = hostReports;
  hostReports = new Set();
  if (reports === 'all') pendingRefresh = 'all';
  else if (pendingRefresh !== 'all') {
    for (const row of rows()) {
      if (['completed', 'failed', 'cancelled', 'paused', 'ended'].includes(row.state)) continue;
      const chat = JSON.parse(row.record_json) as StoredChat;
      const jobId = currentJobId(chat);
      if (jobId && reports.has(JSON.stringify([row.target_enrollment_id, jobId])))
        pendingRefresh.set(row.id, {
          turnId: chat.activeTurnId,
          jobId,
          reportedBy: row.target_enrollment_id,
        });
    }
    if (!pendingRefresh.size) return;
  }
  void drainRefreshes();
}

export function remoteChatOnHostConnectivityChanged(): void {
  scheduleFallbackTick();
}

function fallbackDelay(): number {
  return (
    REMOTE_CHAT_FALLBACK_MIN_MS +
    Math.floor(Math.random() * (REMOTE_CHAT_FALLBACK_MAX_MS - REMOTE_CHAT_FALLBACK_MIN_MS + 1))
  );
}

function scheduleFallbackTick(): void {
  // The active drain reschedules once after its last batch.
  if (tickInFlight !== null) return;
  const current = watching ? contextProvider?.() : null;
  if (watching && !current) {
    // Preserve existing per-turn deadlines while the bearer is unavailable.
    resumeFallbackOnCredential = true;
    return;
  }
  const resuming = resumeFallbackOnCredential;
  resumeFallbackOnCredential = false;
  const now = Date.now();
  const fallback = fallbackDelay();
  const next = new Map<string, FallbackRead>();
  let earliest = Infinity;
  for (const row of current ? rows() : []) {
    if (row.state === 'paused' || row.state === 'ended') continue;
    const chat = JSON.parse(row.record_json) as StoredChat;
    const hosted = chat.target === 'mezair-hosted-cloud';
    const active = chat.turns.find((turn) => turn.id === chat.activeTurnId);
    const jobId = currentJobId(chat, active);
    const turnId = chat.activeTurnId;
    const prior = fallbackReads.get(row.id);
    const previous = prior && prior.turnId === turnId && prior.jobId === jobId ? prior : undefined;
    const stop = pendingCancel(chat);
    if (stop && stop.failures < MAX_STOP_ATTEMPTS) {
      // Only the next wake is shared. A result can become available while
      // Stop backs off, and either operation may have its own Retry-After.
      const read = previous ?? { turnId, jobId, at: Infinity, failures: 0 };
      read.stopAt = stop.at;
      next.set(row.id, read);
      earliest = Math.min(earliest, stop.at, read.at);
      continue;
    }
    if (previous) previous.stopAt = undefined;
    const submissionAt = submissionRetryAt(chat, active);
    if (submissionAt !== undefined && (resuming || submissionAt > now) && !turnFinished(chat)) {
      const at = Math.max(now, submissionAt);
      next.set(row.id, { turnId, at, failures: 0 });
      earliest = Math.min(earliest, at);
      continue;
    }
    let delay: number;
    if (turnFinished(chat)) {
      if (!hosted) continue;
      // Finished hosted turns still owe a checkpoint.
      const left = checkpointImmediately(chat)
        ? 0
        : Date.parse(chat.hostedIdleSince ?? '') + HOSTED_IDLE_GRACE_MS - now;
      delay = left > 0 && left <= HOSTED_IDLE_GRACE_MS ? left : fallback;
    } else if (
      previous &&
      (previous.readAfter || previous.confirmation || (previous.failures && chat.error))
    ) {
      // Keep a server deadline even when a Stop acknowledgement cleared the error.
      if (previous.readAfter) previous.at = Math.max(previous.at, previous.readAfter);
      next.set(row.id, previous);
      earliest = Math.min(earliest, previous.at);
      continue;
    } else {
      const needsGrant =
        active?.jobId !== undefined &&
        !active.credentialMarker &&
        ['openai-api-key', 'codex-host-auth', 'cloud-provider'].includes(
          chat.credentialChoice ?? '',
        );
      const healthy =
        !hosted &&
        jobId !== undefined &&
        current?.hasHealthyHostPush?.(chat.targetEnrollmentId) === true;
      // A sealed start without an ID may still be in flight. Fast reads
      // confirm an acknowledged job, they must not replay the create.
      const starting =
        ['provisioning', 'preparing', 'starting'].includes(chat.state) &&
        (jobId !== undefined || !active?.requestJson);
      const age = now - Date.parse(active?.createdAt ?? chat.createdAt);
      const fast =
        (starting || needsGrant) && age >= 0 && age < REMOTE_CHAT_STARTUP_MS && !chat.error;
      if (healthy && !fast && !needsGrant) continue;
      delay = fast ? REMOTE_CHAT_FAST_MS : fallback;
    }
    // Preserve earlier deadlines for the same turn across connectivity events.
    const at = Math.min(now + delay, previous?.at ?? Infinity);
    next.set(row.id, { turnId, jobId, at, failures: 0 });
    earliest = Math.min(earliest, at);
  }
  fallbackReads = next;
  if (tickTimer !== null) {
    if (tickDueAt === earliest) return;
    clearTimeout(tickTimer);
    tickTimer = null;
  }
  if (!Number.isFinite(earliest)) return;
  tickDueAt = earliest;
  tickTimer = setTimeout(
    () => {
      tickTimer = null;
      // A timer only wakes due turns. A full reconnect or explicit resnapshot
      // already includes them.
      if (pendingRefresh !== 'all') {
        const cutoff = Math.max(earliest, Date.now());
        for (const [id, target] of fallbackReads) {
          if (Math.min(target.at, target.stopAt ?? Infinity) <= cutoff && !pendingRefresh.has(id))
            pendingRefresh.set(id, target);
        }
      }
      void drainRefreshes();
    },
    Math.max(0, earliest - now),
  );
  tickTimer.unref?.();
}

export function remoteChatTick(): Promise<void> {
  // Do not manufacture a full catch-up for a tick requested while offline.
  // A resnapshot that actually started before the credential disappeared
  // still owns its reports until the drain can service them.
  if (!refreshingAll && contextProvider?.()?.scope) pendingRefresh = 'all';
  return drainRefreshes();
}

function drainRefreshes(): Promise<void> {
  if (tickInFlight !== null) return tickInFlight;
  // Keep unrelated deadlines, but do not enqueue a duplicate timer read
  // while a slow live update is already reading the same job.
  if (tickTimer !== null) clearTimeout(tickTimer);
  tickTimer = null;
  tickInFlight = Promise.resolve().then(async () => {
    try {
      while (pendingRefresh === 'all' || pendingRefresh.size > 0) {
        const batch = pendingRefresh;
        pendingRefresh = new Map();
        refreshingAll = batch === 'all';
        await refreshChats(batch);
      }
    } finally {
      refreshingAll = false;
      tickInFlight = null;
      scheduleFallbackTick();
    }
  });
  return tickInFlight;
}

async function refreshChats(batch: Map<string, ChatRefresh> | 'all'): Promise<void> {
  const generation = chatGeneration;
  if (!contextProvider?.()?.scope) {
    if (watching && batch === 'all') hostReports = 'all';
    else if (watching && batch !== 'all') {
      for (const target of batch.values())
        if (target.reportedBy && target.jobId) rememberHostReport(target.reportedBy, target.jobId);
    }
    return;
  }
  for (const row of rows()) {
    if (generation !== chatGeneration) return;
    if (batch !== 'all' && !batch.has(row.id)) continue;
    // Earlier rows may have waited on a slow host. Capture the job we are
    // about to read, not the job that was current when the batch started.
    const dispatched = readStored(row.id);
    const turnId = dispatched?.activeTurnId;
    const jobId = dispatched ? currentJobId(dispatched) : undefined;
    const previous = fallbackReads.get(row.id);
    const target = batch === 'all' ? undefined : batch.get(row.id);
    let delayed = false;
    try {
      if (dispatched) await tickChat(dispatched, target);
    } catch (error) {
      if (generation !== chatGeneration) return;
      const live = readStored(row.id);
      // A refusal may arrive during rotation. Retain only its scheduling
      // information for the original turn. Never save through a hidden scope.
      const retryAfter =
        error instanceof BackendRpcError ? Math.min(error.retryAfterMs ?? 0, 2_147_483_647) : 0;
      const chat = live ?? (retryAfter > 0 && !contextProvider?.()?.scope ? dispatched : null);
      if (
        chat !== null &&
        chat.state !== 'ended' &&
        chat.state !== 'paused' &&
        chat.activeTurnId === turnId &&
        currentJobId(chat) === jobId
      ) {
        chat.error = error instanceof Error ? error.message : String(error);
        if (
          error instanceof RemoteWorkspaceChangedError ||
          error instanceof MeshCompatibilityError
        ) {
          // A stale revision or incompatible worker cannot be repaired by resubmission.
          if (chat.cancelRequested) continue;
          failActiveTurn(chat, chat.error);
          continue;
        }
        if (
          watching &&
          jobId &&
          !turnFinished(chat) &&
          (retryAfter > 0 || chat.target !== 'mezair-hosted-cloud')
        ) {
          // A running host may have just sent its last report. Keep a retry
          // even if push stays healthy, and keep offline polling at its normal cadence.
          const backoff =
            ['preparing', 'starting'].includes(chat.state) ||
            contextProvider?.()?.hasHealthyHostPush?.(chat.targetEnrollmentId);
          const sameJob = previous && previous.turnId === turnId && previous.jobId === jobId;
          const failures = backoff && sameJob ? previous.failures + 1 : 1;
          const delay = Math.min(REMOTE_CHAT_RETRY_MAX_MS, fallbackDelay() * 2 ** (failures - 1));
          const now = Date.now();
          delayed = retryAfter > 0;
          // Once per live report, retry as soon as allowed. Timer-driven
          // failures thereafter use normal backoff even for a short delay.
          const firstReportRetry =
            delayed &&
            (target?.reportedBy !== undefined || (sameJob && previous.reportedBy !== undefined));
          fallbackReads.set(row.id, {
            turnId,
            jobId,
            failures,
            at: now + (firstReportRetry ? retryAfter : Math.max(delay, retryAfter)),
            readAfter: delayed ? now + retryAfter : undefined,
          });
        }
        if (live) save(chat);
      }
    } finally {
      // A second rotation can interrupt this or any later read in the batch.
      // Return unconsumed hints to the same bounded queue until a scoped read succeeds.
      if (
        generation === chatGeneration &&
        watching &&
        !contextProvider?.()?.scope &&
        !delayed &&
        !['completed', 'failed', 'cancelled', 'paused', 'ended'].includes(
          dispatched?.state ?? row.state,
        )
      ) {
        const interrupted =
          batch === 'all'
            ? (jobId ?? currentJobId(JSON.parse(row.record_json) as StoredChat))
            : batch.get(row.id)?.jobId;
        if (interrupted)
          rememberHostReport(
            dispatched?.targetEnrollmentId ?? row.target_enrollment_id,
            interrupted,
          );
      }
    }
  }
}

export function resetRemoteChatForTests(): void {
  remoteChatOnGone();
  provisioning.clear();
  contextProvider = null;
  tickInFlight = null;
}
