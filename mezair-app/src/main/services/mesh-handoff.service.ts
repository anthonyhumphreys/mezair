import { verifyCustomerWorker } from './cloud-worker-access.service.js';
import { isCustomerEnvironmentProvider } from '../../../cloud/contract/environment.js';
import { localOnlyProvider } from '../../shared/remote-chat.js';
import { captureThreadContinuation } from './chat-continuation.service.js';
import { isCloudAgentProviderEnabled } from './cloud-agent-settings.service.js';
import type { RemoteCodexAccountAuthChoice } from '../../shared/remote-chat.js';
// Session handoff orchestration (SESSION-03, spec §11).
//
// Ownership rule: the backend's `mesh_sessions` row is the generation
// authority; this device's `mesh_session_ownership` row is its durable
// local mirror. The source writes `relinquished` BEFORE the backend
// advances the handoff past the transfer point, so a restart in between
// can never reactivate a session whose ownership already moved. Sessions
// with no ownership row are ordinary local sessions — no cloud lease.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

import { getDb } from '../db/database.js';
import { providerTargetExited } from './agent-process.js';
import { confirmedReboot, providerBootId } from './provider-boot.js';
import { UNKNOWN_TURN_FAILURE, UNREADABLE_TURN_FAILURE } from './mesh-attempt-result.js';
import type { HandoffActivationOutcome } from '../../shared/sync-runtime.js';
import { privateChannel, type PrivateChannel } from './cloud-live.service.js';
import type { CloudOutput } from '../../shared/cloud-live.js';
import { BackendRpcError, rpc } from './sync-backend-client.service.js';
import { getFullStatus } from './git.service.js';
import { detectUnsupportedCheckout } from './workspace-materialization.service.js';
import { readSessionOwnership, writeSessionOwnership } from './mesh-ownership.service.js';
import {
  getCodexSession,
  getCodexSessionModel,
  interruptTurn,
  sessionStopTarget,
  stopSessionAndWait,
} from './codex-session.service.js';
import type {
  HandoffAdvanceResult,
  HandoffCheckpoint,
  HandoffCreateResult,
  HandoffGetResult,
  HandoffRecord,
  SessionCheckpoint,
} from '../../../cloud/contract/handoff.js';
import type { SyncScope } from '../../shared/sync-mesh.js';
import { deviceTrustState, sealScopedJson } from './sync-keyring.service.js';
import {
  ensureTaskKeyDelivery,
  preparePrepareWorkspaceJob,
  prepareStartSessionJob,
  submitPreparedJob,
} from './mesh-worker.service.js';
import type { JobCreateParams, JobGetResult } from '../../../cloud/contract/jobs.js';
import type { AgentProvider } from '../../shared/types.js';
import { isAgentProvider } from '../../shared/agent-providers.js';
import { PERMISSION_MODES, type PermissionMode } from '../../../cloud/contract/permissions.js';
import type { DeviceListResult } from '../../../cloud/contract/auth.js';
import { adoptHandoffRemoteChat } from './remote-chat.service.js';
import { validateRemoteCredentialAvailability } from './remote-credentials.service.js';

const execFileAsync = promisify(execFile);
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---- context ---------------------------------------------------------------

export interface MeshHandoffContext {
  /** Fence in-flight work even while revocation still retains the old credentials. */
  generation?: number;
  storageGeneration?: number;
  apiUrl: string;
  accessToken: string;
  enrollmentId: string;
  /** Local progress is also observable when no remote view hints are available. */
  onPreparationChanged?: () => void;
  /** Sync scope for E2E checkpoint sealing; absent contexts send plaintext. */
  scope?: SyncScope;
}

let contextProvider: (() => MeshHandoffContext | null) | null = null;
const activeHandoffs = new Map<string, string>();

function handoffInProgress(handoffId: string, sessionId: string): boolean {
  return activeHandoffs.has(handoffId) || Array.from(activeHandoffs.values()).includes(sessionId);
}

export function configureMeshHandoffContext(provider: () => MeshHandoffContext | null): void {
  contextProvider = provider;
}

function handoffContext(): MeshHandoffContext {
  const ctx = contextProvider?.() ?? null;
  if (ctx === null) {
    throw new Error('handoff requires an enrolled sync connection');
  }
  return ctx;
}

export function resetMeshHandoffForTests(): void {
  contextProvider = null;
  activeHandoffs.clear();
  preparingLogins.clear();
}

// ---- ownership gate --------------------------------------------------------
//
// read/write live in mesh-ownership.service.js (leaf module shared with the
// chat turn-start gate — importing it here would make a codex-session ↔
// mesh-handoff cycle).

// ---- journal ---------------------------------------------------------------

// Pre-scope journals can be considered only on their original local enrollment.
// Live participant, session and ownership evidence must agree before we adopt one.
export const VISIBLE_HANDOFF = `((j.backend_id = ? AND j.account_id = ? AND j.scope_epoch = ?)
  OR (j.backend_id IS NULL AND j.account_id IS NULL AND j.scope_epoch IS NULL
      AND j.source_checkpoint_json IS NULL AND j.activation_request_json IS NULL
      AND EXISTS (SELECT 1 FROM mesh_session_ownership o
        WHERE o.session_id = j.session_id AND o.owner_enrollment_id = ?)))`;

export function bindLegacyHandoff(
  row: Omit<HandoffRecord, 'checkpoint'>,
  scope: SyncScope,
  enrollmentId: string,
): boolean {
  const source = row.sourceEnrollmentId === enrollmentId;
  if (!source && row.targetEnrollmentId !== enrollmentId) return false;
  const generation = source ? row.sourceGeneration : row.targetGeneration;
  const owner = readSessionOwnership(row.sessionId);
  if (!owner || owner.owner_enrollment_id !== enrollmentId || owner.generation !== generation)
    return false;
  const { backendId, accountId, datasetEpoch } = scope;
  const role = source ? 'source' : 'target';
  const changed = getDb()
    .prepare(
      `UPDATE mesh_handoff_journal SET backend_id = ?, account_id = ?, scope_epoch = ?
    WHERE handoff_id = ? AND session_id = ? AND role = ?
      AND backend_id IS NULL AND account_id IS NULL AND scope_epoch IS NULL
      AND source_checkpoint_json IS NULL AND activation_request_json IS NULL`,
    )
    .run(backendId, accountId, datasetEpoch, row.id, row.sessionId, role);
  if (changed.changes > 0) return true;
  // A concurrent history page and ownership chip can verify the same row.
  return !!getDb()
    .prepare(
      `SELECT 1 FROM mesh_handoff_journal WHERE handoff_id = ? AND session_id = ?
    AND role = ? AND backend_id = ? AND account_id = ? AND scope_epoch = ?`,
    )
    .get(row.id, row.sessionId, role, backendId, accountId, datasetEpoch);
}

const EMPTY_SOURCE = `role = 'source' AND preparation_request_json IS NULL
  AND preparation_request_id IS NULL AND preparation_job_id IS NULL
  AND source_checkpoint_json IS NULL AND activation_request_json IS NULL
  AND activation_request_id IS NULL AND activation_job_id IS NULL`;
const UNSTARTED_SOURCE = `state = 'requested' AND ${EMPTY_SOURCE}`;
const CANCEL_PENDING = 'cancel-pending';

interface HandoffJournalRow {
  unstarted?: number;
  checkpointed: number;
  source_stop_target: number | null;
  source_stop_boot_id: string | null;
  handoff_id: string;
  session_id: string;
  role: 'source' | 'target';
  state: string;
  backend_id?: string | null;
  account_id?: string | null;
  scope_epoch?: string | null;
}

function journalHandoff(
  handoffId: string,
  sessionId: string,
  role: 'source' | 'target',
  ctx: MeshHandoffContext,
): void {
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO mesh_handoff_journal
       (handoff_id, session_id, role, state, created_at, updated_at, backend_id, account_id, scope_epoch)
       VALUES (?, ?, ?, 'requested', ?, ?, ?, ?, ?)
       ON CONFLICT(handoff_id) DO NOTHING`,
    )
    .run(
      handoffId,
      sessionId,
      role,
      now,
      now,
      ctx.scope?.backendId ?? null,
      ctx.scope?.accountId ?? null,
      ctx.scope?.datasetEpoch ?? null,
    );
  const existing = getDb()
    .prepare(
      'SELECT backend_id, account_id, scope_epoch FROM mesh_handoff_journal WHERE handoff_id = ?',
    )
    .get(handoffId) as
    | { backend_id: string | null; account_id: string | null; scope_epoch: string | null }
    | undefined;
  if (
    existing === undefined ||
    existing.backend_id !== (ctx.scope?.backendId ?? null) ||
    existing.account_id !== (ctx.scope?.accountId ?? null) ||
    existing.scope_epoch !== (ctx.scope?.datasetEpoch ?? null)
  ) {
    throw new Error('handoff journal belongs to a different sync scope');
  }
}

function journalHandoffState(handoffId: string, state: string): void {
  getDb()
    .prepare(
      'UPDATE mesh_handoff_journal SET state = ?, updated_at = ? WHERE handoff_id = ? AND state <> ?',
    )
    .run(state, new Date().toISOString(), handoffId, state);
}

function journalJobRequest(
  handoffId: string,
  phase: 'preparation' | 'activation',
  requestId: string,
  params: JobCreateParams,
): void {
  const column = phase === 'preparation' ? 'preparation' : 'activation';
  getDb()
    .prepare(
      `UPDATE mesh_handoff_journal SET ${column}_request_json = ?, ${column}_request_id = ?, updated_at = ?
       WHERE handoff_id = ?`,
    )
    .run(JSON.stringify(params), requestId, new Date().toISOString(), handoffId);
}

function journalJobId(handoffId: string, phase: 'preparation' | 'activation', jobId: string): void {
  const column = phase === 'preparation' ? 'preparation' : 'activation';
  getDb()
    .prepare(
      `UPDATE mesh_handoff_journal SET ${column}_job_id = ?, updated_at = ? WHERE handoff_id = ?`,
    )
    .run(jobId, new Date().toISOString(), handoffId);
}

// A zero is an explicit observation that the source has no OS process.
// NULL in an old journal means the source may have crashed before observing it.
const NO_SOURCE_PROCESS = 0;

function relinquishSource(
  handoffId: string,
  sessionId: string,
  generation: number,
  enrollmentId: string,
  bootId: string | null,
): number {
  const target = sessionStopTarget(sessionId) ?? NO_SOURCE_PROCESS;
  getDb().transaction(() => {
    const saved = getDb()
      .prepare(
        `UPDATE mesh_handoff_journal SET source_stop_target = ?, source_stop_boot_id = ?, updated_at = ?
        WHERE handoff_id = ? AND session_id = ? AND role = 'source'
          AND state = 'target-prepared-without-execution'`,
      )
      .run(target, bootId, new Date().toISOString(), handoffId, sessionId);
    if (saved.changes !== 1) throw new Error('The source handoff changed before quiescence.');
    writeSessionOwnership(sessionId, generation, enrollmentId, 'relinquished');
  })();
  return target;
}

async function stopHandoffSource(
  handoffId: string,
  sessionId: string,
  bootId: string | null,
  savedTarget = NO_SOURCE_PROCESS,
): Promise<void> {
  // Capture a concurrent stop too. The durable identity must survive
  // a failed teardown or a Desktop restart.
  const target = sessionStopTarget(sessionId);
  if (target !== null && target !== savedTarget && !sourceStopConfirmed(savedTarget))
    throw new Error('provider-process-group-did-not-stop');
  if (target !== null && target !== savedTarget) {
    getDb()
      .prepare(
        'UPDATE mesh_handoff_journal SET source_stop_target = ?, source_stop_boot_id = ?, updated_at = ? WHERE handoff_id = ?',
      )
      .run(target, bootId, new Date().toISOString(), handoffId);
  }
  try {
    interruptTurn(sessionId);
  } catch {
    // A closed input pipe can reject a graceful interrupt. Always proceed
    // to process teardown and require proof of exit before continuing.
  }
  await stopSessionAndWait(sessionId);
  // The process may have disappeared from the registry during the advance.
  if (target === null && !sourceStopConfirmed(savedTarget))
    throw new Error('provider-process-group-did-not-stop');
}

function sourceStopConfirmed(target: number): boolean {
  return target === NO_SOURCE_PROCESS || providerTargetExited(target);
}

function needsSourceExitEvidence(row: HandoffJournalRow): boolean {
  return (
    row.role === 'source' &&
    !row.checkpointed &&
    row.source_stop_target !== NO_SOURCE_PROCESS &&
    (row.source_stop_target !== null ||
      ['target-prepared-without-execution', 'source-quiescing', CANCEL_PENDING].includes(row.state))
  );
}

function pendingSourceStopped(row: HandoffJournalRow, bootId: string | null): boolean {
  if (!needsSourceExitEvidence(row)) return true;
  const target = row.source_stop_target;
  if (target !== null && sourceStopConfirmed(target)) return true;
  if (readSessionOwnership(row.session_id)?.state !== 'relinquished') return target === null;
  if (!bootId) return false;

  // Older profiles have no trusted boot marker. Record the first observation
  // once, without treating it (or any wall-clock timestamp) as proof of exit.
  if (row.source_stop_boot_id === null) {
    getDb()
      .prepare(
        `UPDATE mesh_handoff_journal SET source_stop_boot_id = ?
      WHERE handoff_id = ? AND session_id = ? AND role = 'source'
        AND source_stop_boot_id IS NULL AND source_stop_target IS ? AND source_checkpoint_json IS NULL`,
      )
      .run(bootId, row.handoff_id, row.session_id, target);
    return false;
  }
  return (
    confirmedReboot(row.source_stop_boot_id, bootId) && sessionStopTarget(row.session_id) === null
  );
}

function journalSourceCheckpoint(handoffId: string, checkpoint: SessionCheckpoint): void {
  getDb()
    .prepare(
      // A stored checkpoint proves process exit, not permission to transfer.
      // Only a reply accepted in the original context clears rollback intent.
      'UPDATE mesh_handoff_journal SET source_checkpoint_json = ?, source_stop_target = NULL, source_stop_boot_id = NULL, state = ?, updated_at = ? WHERE handoff_id = ?',
    )
    .run(JSON.stringify(checkpoint), CANCEL_PENDING, new Date().toISOString(), handoffId);
}

interface SourceRepositoryPin {
  repositoryId: string;
  sourceRepositoryId: string;
  path: string;
  commit: string;
}

async function captureSourceRepositoryPins(
  sessionId: string,
  workspaceId: string,
): Promise<SourceRepositoryPin[]> {
  const pins: SourceRepositoryPin[] = [];
  for (const repo of sessionRepositories(sessionId)) {
    const commit = await gitHead(repo.path);
    if (commit === null) throw new Error(`cannot resolve HEAD for ${repo.repositoryId}`);
    const definition = getDb()
      .prepare(
        `SELECT portable_id FROM workspace_repo_definitions
         WHERE workspace_id = ? AND mapped_repo_id = ? LIMIT 1`,
      )
      .get(workspaceId, repo.repositoryId) as { portable_id: string } | undefined;
    pins.push({
      repositoryId: definition?.portable_id ?? repo.repositoryId,
      sourceRepositoryId: repo.repositoryId,
      path: repo.path,
      commit,
    });
  }
  return pins;
}

async function assertSourceRepositoryPins(
  sessionId: string,
  pins: SourceRepositoryPin[],
): Promise<void> {
  const readiness = await evaluateHandoffReadiness(sessionId);
  if (!readiness.ok) throw new Error('source checkout changed during target preparation');
  for (const pin of pins) {
    if ((await gitHead(pin.path)) !== pin.commit)
      throw new Error(`source HEAD changed during target preparation: ${pin.sourceRepositoryId}`);
  }
}

function assertCheckpointPins(checkpoint: SessionCheckpoint, pins: SourceRepositoryPin[]): void {
  for (const pin of pins) {
    const checkpointRepo = checkpoint.repositories.find(
      (repo) => repo.repositoryId === pin.sourceRepositoryId,
    );
    if (checkpointRepo?.commit !== pin.commit)
      throw new Error(`checkpoint HEAD differs from prepared target: ${pin.sourceRepositoryId}`);
  }
}

function journalActivationMetadata(input: {
  handoffId: string;
  workspaceId: string;
  targetEnrollmentId: string;
  provider: AgentProvider;
  model: string;
  permissionMode: PermissionMode;
  authMode: 'target-local' | 'codex-host-auth' | 'codex-account' | 'cloud-provider';
}): void {
  getDb()
    .prepare(
      `UPDATE mesh_handoff_journal SET activation_workspace_id = ?, activation_target_enrollment_id = ?,
       activation_provider = ?, activation_model = ?, activation_permission_mode = ?, activation_auth_mode = ?, updated_at = ?
       WHERE handoff_id = ?`,
    )
    .run(
      input.workspaceId,
      input.targetEnrollmentId,
      input.provider,
      input.model,
      input.permissionMode,
      input.authMode,
      new Date().toISOString(),
      input.handoffId,
    );
}

// During preparation the source still owns the session. A channel must
// be available before activation creates the durable remote-chat binding.
const preparingLogins = new Map<
  string,
  { attempt: JobGetResult['attempts'][number]; context: MeshHandoffContext }
>();
export function handoffSignInAttempt(sessionId: string): string | undefined {
  const entry = preparingLogins.get(sessionId);
  if (!entry) return;
  assertHandoffContext(entry.context);
  return entry.attempt.id;
}
export function attachHandoffSignIn(
  sessionId: string,
  attemptId: string,
  output: (msg: CloudOutput) => void,
): PrivateChannel | null {
  const entry = preparingLogins.get(sessionId);
  if (!entry || entry.attempt.id !== attemptId) return null;
  const channel = privateChannel({
    side: 'source',
    attempt: entry.attempt,
    context: () => {
      if (preparingLogins.get(sessionId) !== entry) return null;
      return assertHandoffContext(entry.context);
    },
    ready: (online) => output({ kind: online ? 'connected' : 'disconnected' }),
    received: (msg) => {
      if (msg.kind === 'device' || msg.kind === 'complete') output(msg);
    },
  });
  return { send: (msg) => msg.kind === 'consent' && channel.send(msg), close: channel.close };
}

async function waitForPreparation(
  jobId: string,
  expected: MeshHandoffContext,
  signIn?: { sessionId: string; target: string },
): Promise<void> {
  for (;;) {
    const result = await handoffRpc<JobGetResult>('job.get', { jobId }, expected);
    if (result.job.state === 'completed') return;
    if (result.job.keyDelivery === 'pending') await ensureTaskKeyDelivery(result.job);
    if (
      signIn &&
      result.job.state === 'running' &&
      result.job.targetEnrollmentId === signIn.target &&
      result.job.sourceEnrollmentId === expected.enrollmentId
    ) {
      const attempt = result.attempts.find(
        (a) => a.jobId === jobId && ['running', 'preparing', 'claimed'].includes(a.state),
      );
      if (attempt && preparingLogins.get(signIn.sessionId)?.attempt.id !== attempt.id) {
        assertHandoffContext(expected);
        preparingLogins.set(signIn.sessionId, { attempt, context: expected });
        expected.onPreparationChanged?.();
      }
    }
    if (
      result.job.state === 'failed' ||
      result.job.state === 'cancelled' ||
      result.job.state === 'unknown-outcome'
    ) {
      throw new Error(
        `target workspace preparation ${result.job.state}: ${result.job.stateReason ?? 'no details'}`,
      );
    }
    await delay(2_000);
  }
}

// ---- readiness gate (G4) ---------------------------------------------------

export interface HandoffBlocker {
  repositoryId?: string;
  code:
    | 'dirty-tree'
    | 'untracked-inputs'
    | 'unpushed-commits'
    | 'no-upstream'
    | 'submodules'
    | 'lfs'
    | 'shallow'
    | 'provider-local-only'
    | 'no-checkout';
  remediation: string;
}

interface SessionRepoRef {
  repositoryId: string;
  path: string;
}

/** The repos a session's thread actually spans (thread repo_ids first). */
function sessionRepositories(sessionId: string): SessionRepoRef[] {
  const row = getDb()
    .prepare(
      `SELECT t.repo_ids_json
       FROM chat_sessions s JOIN chat_threads t ON t.id = s.thread_id
       WHERE s.id = ?`,
    )
    .get(sessionId) as { repo_ids_json: string | null } | undefined;
  if (row === undefined) return [];
  let repoIds: string[] = [];
  try {
    const parsed = JSON.parse(row.repo_ids_json ?? '[]') as unknown;
    if (Array.isArray(parsed)) repoIds = parsed.filter((r): r is string => typeof r === 'string');
  } catch {
    return [];
  }
  const out: SessionRepoRef[] = [];
  for (const repoId of repoIds) {
    const repo = getDb().prepare('SELECT id, path FROM repos WHERE id = ?').get(repoId) as
      { id: string; path: string } | undefined;
    if (repo !== undefined) out.push({ repositoryId: repoId, path: repo.path });
  }
  return out;
}

async function gitHead(path: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', path, 'rev-parse', 'HEAD'], {
      timeout: 10_000,
    });
    return String(stdout).trim() || null;
  } catch {
    return null;
  }
}

/**
 * G4 readiness: clean tracked state, explicit untracked-input treatment,
 * commits reachable through an upstream remote, no LFS/submodule/shallow
 * checkouts. Every blocker carries a concrete remediation.
 */
export async function evaluateHandoffReadiness(
  sessionId: string,
): Promise<{ ok: boolean; blockers: HandoffBlocker[] }> {
  const provider =
    getCodexSession(sessionId)?.provider ?? sessionCheckpointContext(sessionId)?.provider;
  if (localOnlyProvider(provider)) {
    return {
      ok: false,
      blockers: [
        {
          code: 'provider-local-only',
          remediation: `${localOnlyProvider(provider)} supports local Desktop chat only.`,
        },
      ],
    };
  }
  const blockers: HandoffBlocker[] = [];
  const repos = sessionRepositories(sessionId);
  if (repos.length === 0) {
    blockers.push({
      code: 'no-checkout',
      remediation: 'The session has no resolved repository checkouts to checkpoint.',
    });
    return { ok: false, blockers };
  }
  for (const repo of repos) {
    const unsupported = await detectUnsupportedCheckout(repo.path);
    if (unsupported !== null) {
      blockers.push({
        repositoryId: repo.repositoryId,
        code: unsupported,
        remediation:
          unsupported === 'submodules'
            ? 'Repositories with submodules cannot be handed off; detach or vendor them first.'
            : unsupported === 'lfs'
              ? 'LFS-backed checkouts cannot be handed off; the target would not have the objects.'
              : 'Shallow checkouts cannot be handed off; fetch full history first.',
      });
      continue;
    }
    const status = await getFullStatus(repo.path);
    const modified = status.files.filter((f) => f.status !== 'untracked');
    if (modified.length > 0) {
      blockers.push({
        repositoryId: repo.repositoryId,
        code: 'dirty-tree',
        remediation: `Commit or discard ${modified.length} tracked change(s) before handoff.`,
      });
    }
    const untracked = status.files.filter((f) => f.status === 'untracked');
    if (untracked.length > 0) {
      blockers.push({
        repositoryId: repo.repositoryId,
        code: 'untracked-inputs',
        remediation: `${untracked.length} untracked file(s) do not transfer — add, ignore, or remove them.`,
      });
    }
    if (status.tracking === undefined) {
      blockers.push({
        repositoryId: repo.repositoryId,
        code: 'no-upstream',
        remediation: 'Set an upstream remote so checkpoint commits are reachable on the target.',
      });
    } else if (status.ahead > 0) {
      blockers.push({
        repositoryId: repo.repositoryId,
        code: 'unpushed-commits',
        remediation: `Push ${status.ahead} local commit(s) — handoff transfers refs, not objects.`,
      });
    }
  }
  return { ok: blockers.length === 0, blockers };
}

// ---- checkpoint capture ----------------------------------------------------

const CHECKPOINT_MAX_MESSAGES = 20;

function sessionCheckpointContext(sessionId: string): {
  threadId: string;
  workspaceId: string | null;
  provider: string;
  model: string | null;
} | null {
  const row = getDb()
    .prepare(
      `SELECT s.thread_id, s.provider, t.workspace_id, t.provider_thread_provider
       FROM chat_sessions s JOIN chat_threads t ON t.id = s.thread_id
       WHERE s.id = ?`,
    )
    .get(sessionId) as
    | {
        thread_id: string;
        workspace_id: string | null;
        provider: string | null;
        provider_thread_provider: string | null;
      }
    | undefined;
  if (row === undefined) return null;
  return {
    threadId: row.thread_id,
    workspaceId: row.workspace_id,
    provider: row.provider_thread_provider ?? row.provider ?? 'codex',
    model: null,
  };
}

/**
 * Exact-commit manifest + bounded transferable context. Provider thread ids
 * are NOT portability proof (SESSION-01 audit): cross-device continuation is
 * summary/messages, never a remote resume claim.
 */
export async function captureSessionCheckpoint(
  sessionId: string,
  sourceGeneration: number,
  permissionMode?: PermissionMode,
): Promise<SessionCheckpoint> {
  const context = sessionCheckpointContext(sessionId);
  if (context === null) {
    throw new Error(`session not found: ${sessionId}`);
  }
  const repositories: SessionCheckpoint['repositories'] = [];
  for (const repo of sessionRepositories(sessionId)) {
    const head = await gitHead(repo.path);
    if (head === null) {
      throw new Error(`cannot resolve HEAD for ${repo.repositoryId} at ${repo.path}`);
    }
    repositories.push({ repositoryId: repo.repositoryId, commit: head });
  }
  const continuation = captureThreadContinuation(context.threadId, CHECKPOINT_MAX_MESSAGES);
  return {
    sessionId,
    schemaVersion: 1,
    sourceGeneration,
    repositories,
    provider: context.provider,
    model: getCodexSessionModel(sessionId) ?? context.model ?? 'default',
    permissionMode: permissionMode ?? getCodexSession(sessionId)?.mode ?? 'on-request',
    messages: continuation.messages,
    summary: continuation.context,
    ...(continuation.planGoalState ? { planGoalState: continuation.planGoalState } : {}),
    artifactRefs: continuation.artifactRefs,
    unresolvedApprovals: [],
  };
}

// ---- orchestration ---------------------------------------------------------

function handoffRpc<R>(
  operation: string,
  params: unknown,
  expected: MeshHandoffContext,
): Promise<R> {
  // A long preparation can span routine access-token rotation. Resolve the
  // current credential within the original session before every request.
  const current = assertHandoffContext(expected);
  return rpc<R>({ apiUrl: current.apiUrl }, operation, params, current.accessToken).then((r) => {
    assertHandoffContext(expected);
    return r.result;
  });
}

function assertHandoffContext(expected: MeshHandoffContext): MeshHandoffContext {
  const current = handoffContext();
  if (
    current.apiUrl !== expected.apiUrl ||
    current.generation !== expected.generation ||
    current.storageGeneration !== expected.storageGeneration ||
    current.enrollmentId !== expected.enrollmentId ||
    current.scope?.backendId !== expected.scope?.backendId ||
    current.scope?.accountId !== expected.scope?.accountId ||
    current.scope?.datasetEpoch !== expected.scope?.datasetEpoch
  )
    throw new Error('sync account changed during handoff');
  return current;
}

async function prepareHandoffTarget(input: {
  handoffId: string;
  sessionId: string;
  authMode: 'target-local' | 'codex-host-auth' | 'codex-account' | 'cloud-provider';
  workspaceId: string;
  targetEnrollmentId: string;
  provider: AgentProvider;
  model?: string;
  permissionMode: PermissionMode;
  context: MeshHandoffContext;
}): Promise<JobCreateParams> {
  const requestId = `handoff-prepare:${input.handoffId}`;
  const params = await preparePrepareWorkspaceJob({
    authMode: input.authMode,
    authSessionId: input.sessionId,
    requestId,
    workspaceId: input.workspaceId,
    targetEnrollmentId: input.targetEnrollmentId,
    provider: input.provider,
    model: input.model,
    permissionMode: input.permissionMode,
  });
  assertHandoffContext(input.context);
  journalJobRequest(input.handoffId, 'preparation', requestId, params);
  const job = await submitPreparedJob(params);
  assertHandoffContext(input.context);
  journalJobId(input.handoffId, 'preparation', job.id);
  try {
    await waitForPreparation(
      job.id,
      input.context,
      input.authMode === 'codex-account'
        ? { sessionId: input.sessionId, target: input.targetEnrollmentId }
        : undefined,
    );
  } finally {
    if (preparingLogins.get(input.sessionId)?.attempt.jobId === job.id) {
      preparingLogins.delete(input.sessionId);
      input.context.onPreparationChanged?.();
    }
  }
  return params;
}

// A failed source move is a terminal transition in the existing protocol.
// Compare the exact state the source saw, even on older coordinators. A
// concurrent ownership transfer makes this fail instead of stopping a target.
async function failInterruptedMove(
  ctx: MeshHandoffContext,
  record: HandoffRecord,
): Promise<HandoffRecord | null> {
  if (
    record.sourceEnrollmentId !== ctx.enrollmentId ||
    record.targetGeneration !== null ||
    ![
      'requested',
      'target-prepared-without-execution',
      'source-quiescing',
      'source-relinquished-and-checkpointed',
    ].includes(record.state)
  )
    return null;
  const result = await handoffRpc<HandoffAdvanceResult>(
    'handoff.advance',
    {
      handoffId: record.id,
      from: record.state,
      to: 'failed',
    },
    ctx,
  ).catch(() => null);
  const stopped = result?.handoff;
  return stopped &&
    stopped.state === 'failed' &&
    stopped.targetGeneration === null &&
    stopped.id === record.id &&
    stopped.sessionId === record.sessionId &&
    stopped.sourceGeneration === record.sourceGeneration &&
    stopped.sourceEnrollmentId === record.sourceEnrollmentId &&
    stopped.targetEnrollmentId === record.targetEnrollmentId
    ? stopped
    : null;
}

// A timed-out create can arrive after a definitive missing read. Resolve
// only the conflicting, locally retired reservation, once, on demand.
async function clearDelayedCreate(
  ctx: MeshHandoffContext,
  error: unknown,
  sessionId: string,
  generation: number,
): Promise<boolean> {
  const scope = ctx.scope;
  if (
    !scope ||
    !(error instanceof BackendRpcError) ||
    error.code !== 'conflict' ||
    error.details?.reason !== 'handoff-in-flight'
  )
    return false;
  const id = error.details.handoffId;
  if (typeof id !== 'string' || activeHandoffs.has(id)) return false;
  assertHandoffContext(ctx);
  const retired = () =>
    getDb()
      .prepare(
        `SELECT 1 FROM mesh_handoff_journal WHERE handoff_id = ? AND session_id = ?
       AND backend_id = ? AND account_id = ? AND scope_epoch = ? AND state = 'cancelled' AND ${EMPTY_SOURCE}`,
      )
      .get(id, sessionId, scope.backendId, scope.accountId, scope.datasetEpoch);
  if (!retired()) return false;
  const { handoff } = await handoffRpc<HandoffGetResult>('handoff.get', { handoffId: id }, ctx);
  const owner = readSessionOwnership(sessionId);
  if (
    handoff.id !== id ||
    handoff.sessionId !== sessionId ||
    handoff.state !== 'requested' ||
    handoff.sourceGeneration !== generation ||
    !retired() ||
    (owner
      ? owner.state !== 'owned' ||
        owner.owner_enrollment_id !== ctx.enrollmentId ||
        owner.generation !== generation
      : generation !== 1)
  )
    return false;
  return (await failInterruptedMove(ctx, handoff)) !== null;
}

function isLatestSourceMove(record: HandoffRecord, ctx: MeshHandoffContext): boolean {
  // A cancelled move does not increment the generation. A subsequent
  // move can already have relinquished that same generation.
  const latest = getDb()
    .prepare(
      `SELECT handoff_id FROM mesh_handoff_journal
         WHERE session_id = ? AND role = 'source' AND
           (backend_id IS NULL OR (backend_id = ? AND account_id = ? AND scope_epoch = ?))
         ORDER BY rowid DESC LIMIT 1`,
    )
    .get(
      record.sessionId,
      ctx.scope?.backendId ?? null,
      ctx.scope?.accountId ?? null,
      ctx.scope?.datasetEpoch ?? null,
    ) as { handoff_id: string } | undefined;
  return latest?.handoff_id === record.id;
}

// A missing reply is never proof that a transfer failed. Only a verified
// terminal record may reopen a relinquished source. Commit both local state
// changes together so a restart cannot strand it behind a terminal journal.
function recordSourceTermination(record: HandoffRecord, ctx: MeshHandoffContext): void {
  assertHandoffContext(ctx);
  if (record.state !== 'cancelled' && record.state !== 'failed') return;
  getDb().transaction(() => {
    const owner = readSessionOwnership(record.sessionId);
    if (
      owner?.owner_enrollment_id !== record.sourceEnrollmentId ||
      owner.generation !== record.sourceGeneration
    )
      return;
    if (
      owner.state === 'relinquished' &&
      record.targetGeneration === null &&
      record.cancelledFrom !== 'ownership-transferred' &&
      record.cancelledFrom !== 'target-activating'
    ) {
      if (isLatestSourceMove(record, ctx))
        writeSessionOwnership(
          record.sessionId,
          owner.generation,
          owner.owner_enrollment_id,
          'owned',
        );
    }
    getDb()
      .prepare(
        'UPDATE mesh_handoff_journal SET state = ?, source_stop_target = NULL, source_stop_boot_id = NULL, updated_at = ? WHERE handoff_id = ?',
      )
      .run(record.state, new Date().toISOString(), record.id);
  })();
}

export type InitiateHandoffResult =
  { ok: true; handoff: HandoffRecord } | { ok: false; blockers: HandoffBlocker[] };

/**
 * Source-side orchestration. Durable writes precede backend advances at
 * every step so a crash is reconstructable from the journal + ownership
 * rows, never from memory. Restore the source only on confirmed pre-transfer
 * cancellation. Leave ambiguous transfer attempts to durable recovery.
 */
export function initiateHandoff(input: {
  sessionId: string;
  targetEnrollmentId: string;
  handoffId?: string;
  cloudAuthChoice?: RemoteCodexAccountAuthChoice;
  grantApproved?: boolean;
}): Promise<InitiateHandoffResult> {
  const handoffId = input.handoffId ?? randomUUID();
  if (handoffInProgress(handoffId, input.sessionId))
    throw new Error(`handoff already active: ${handoffId}`);
  activeHandoffs.set(handoffId, input.sessionId);
  return initiateHandoffWithId({ ...input, handoffId }).finally(() => {
    activeHandoffs.delete(handoffId);
  });
}

async function initiateHandoffWithId(input: {
  sessionId: string;
  targetEnrollmentId: string;
  handoffId: string;
  cloudAuthChoice?: RemoteCodexAccountAuthChoice;
  grantApproved?: boolean;
}): Promise<InitiateHandoffResult> {
  const readiness = await evaluateHandoffReadiness(input.sessionId);
  if (!readiness.ok) {
    return { ok: false, blockers: readiness.blockers };
  }
  const ctx = handoffContext();
  const ownership = readSessionOwnership(input.sessionId);
  if (ownership !== null && ownership.state !== 'owned') {
    throw new Error(`session-relinquished: ${input.sessionId} is not owned by this device`);
  }
  if (ownership !== null && ownership.owner_enrollment_id !== ctx.enrollmentId) {
    throw new Error(`session-not-owned: ${input.sessionId} is owned by another enrollment`);
  }
  const generation = ownership?.generation ?? 1;
  const handoffId = input.handoffId;
  const sourceContext = sessionCheckpointContext(input.sessionId);
  if (sourceContext?.workspaceId === null || sourceContext === null) {
    throw new Error('handoff session has no workspace mapping');
  }
  const activeSession = getCodexSession(input.sessionId);
  const provider = activeSession?.provider ?? sourceContext.provider;
  if (!isAgentProvider(provider) || localOnlyProvider(provider)) {
    throw new Error(`handoff provider cannot start remotely: ${provider}`);
  }
  const model = getCodexSessionModel(input.sessionId) ?? sourceContext.model ?? 'default';
  const permissionMode = activeSession?.mode ?? 'on-request';
  const sourcePins = await captureSourceRepositoryPins(input.sessionId, sourceContext.workspaceId);
  const devices = await handoffRpc<DeviceListResult>('device.list', {}, ctx);
  const target = devices.devices.find((device) => device.enrollmentId === input.targetEnrollmentId);
  if (target === undefined || target.revoked)
    throw new Error('handoff target is not an active enrolled device');
  if (
    ctx.scope !== undefined &&
    target.enrollmentClass !== 'ephemeral' &&
    deviceTrustState(ctx.scope, input.targetEnrollmentId) !== 'trusted'
  )
    throw new Error('handoff target device must be trusted before activation');
  if (target.enrollmentClass === 'ephemeral' && provider === 'devin')
    throw new Error('Devin is retired from Cloud Agents.');
  if (target.enrollmentClass === 'ephemeral' && !isCloudAgentProviderEnabled(provider)) {
    throw new Error('Enable this provider in Cloud agent settings before handing off to it.');
  }
  const authMode =
    target.enrollmentClass === 'ephemeral'
      ? provider === 'codex'
        ? (input.cloudAuthChoice ?? 'codex-account')
        : 'cloud-provider'
      : 'target-local';

  if (target.enrollmentClass === 'ephemeral') {
    if (permissionMode !== 'read-only' && permissionMode !== 'on-request')
      throw new Error('Choose read-only or approval on request before moving to a cloud worker.');
    if (
      !ctx.scope ||
      !isCustomerEnvironmentProvider(target.provider) ||
      !(await verifyCustomerWorker(ctx.scope, target, assertHandoffContext(ctx))) ||
      deviceTrustState(ctx.scope, input.targetEnrollmentId) === 'revoked'
    )
      throw new Error(
        'Move only to your own verified cloud worker. Start a new chat for a Mezair worker.',
      );
    assertHandoffContext(ctx);
    if ((authMode === 'cloud-provider' || authMode === 'codex-host-auth') && !input.grantApproved)
      throw new Error('Confirm the worker credential before transferring this session.');
  }
  validateRemoteCredentialAvailability(authMode, provider);

  const bootId = await providerBootId();
  assertHandoffContext(ctx);
  journalHandoff(handoffId, input.sessionId, 'source', ctx);
  const create = () =>
    handoffRpc<HandoffCreateResult>(
      'handoff.create',
      {
        handoffId,
        sessionId: input.sessionId,
        sourceEnrollmentId: ctx.enrollmentId,
        targetEnrollmentId: input.targetEnrollmentId,
        sourceGeneration: generation,
      },
      ctx,
    );
  const created = await create().catch(async (error: unknown) => {
    if (!(await clearDelayedCreate(ctx, error, input.sessionId, generation))) throw error;
    return create();
  });
  assertHandoffContext(ctx);
  journalHandoffState(handoffId, created.handoff.state);
  if (created.handoff.state !== 'requested') {
    // Idempotent replay of an already-advanced handoff — rejoin the flow.
    return { ok: true, handoff: created.handoff };
  }
  if (ownership === null) {
    writeSessionOwnership(input.sessionId, generation, ctx.enrollmentId, 'owned');
  }
  ctx.onPreparationChanged?.();

  const advance = (from: string, to: string, checkpoint?: SessionCheckpoint) => {
    // E2E: the checkpoint body is sealed under the ADK when this session
    // carries a sync scope; sessionId/sourceGeneration stay clear for the
    // backend's CAS assertions. Without a scope the legacy plaintext shape
    // is sent (self-host, or pre-key bootstrap).
    const wireCheckpoint: HandoffCheckpoint | undefined =
      checkpoint === undefined
        ? undefined
        : ctx.scope !== undefined
          ? {
              ...sealScopedJson(ctx.scope, `mezair/checkpoint/v1:${handoffId}`, checkpoint),
              sessionId: checkpoint.sessionId,
              sourceGeneration: checkpoint.sourceGeneration,
            }
          : checkpoint;
    return handoffRpc<HandoffAdvanceResult>(
      'handoff.advance',
      {
        handoffId,
        from,
        to,
        ...(wireCheckpoint === undefined ? {} : { checkpoint: wireCheckpoint }),
      },
      ctx,
    );
  };

  const matchesSource = (record: HandoffRecord): boolean => {
    assertHandoffContext(ctx);
    const owner = readSessionOwnership(input.sessionId);
    return (
      record.id === handoffId &&
      record.sessionId === input.sessionId &&
      record.sourceEnrollmentId === ctx.enrollmentId &&
      record.targetEnrollmentId === input.targetEnrollmentId &&
      record.sourceGeneration === generation &&
      owner?.generation === generation &&
      owner.owner_enrollment_id === ctx.enrollmentId
    );
  };
  let rollbackFrom: HandoffRecord = { ...created.handoff };
  let stopUnconfirmed = false;
  let stopTarget = NO_SOURCE_PROCESS;
  let activationRequest: JobCreateParams;
  try {
    // The backend remains at `requested` until the target has actually
    // materialised this workspace at its pinned commits.
    const preparationRequest = await prepareHandoffTarget({
      handoffId,
      sessionId: input.sessionId,
      authMode,
      workspaceId: sourceContext.workspaceId,
      targetEnrollmentId: input.targetEnrollmentId,
      provider,
      model,
      permissionMode,
      context: ctx,
    });
    const preparationManifest = preparationRequest.inputManifest;
    for (const sourcePin of sourcePins) {
      const targetPin = preparationManifest.repositories.find(
        (repo) => repo.repositoryId === sourcePin.repositoryId,
      );
      if (targetPin?.commit !== sourcePin.commit)
        throw new Error(
          `target preparation does not match source HEAD: ${sourcePin.sourceRepositoryId}`,
        );
    }
    await assertSourceRepositoryPins(input.sessionId, sourcePins);
    assertHandoffContext(ctx);
    journalActivationMetadata({
      handoffId,
      workspaceId: sourceContext.workspaceId,
      targetEnrollmentId: input.targetEnrollmentId,
      provider,
      model,
      permissionMode,
      authMode,
    });

    const prepared = await advance('requested', 'target-prepared-without-execution');
    rollbackFrom = { ...prepared.handoff };
    journalHandoffState(handoffId, prepared.handoff.state);
    await assertSourceRepositoryPins(input.sessionId, sourcePins);

    if (target.enrollmentClass === 'ephemeral') {
      const fresh = (await handoffRpc<DeviceListResult>('device.list', {}, ctx)).devices.find(
        (entry) => entry.enrollmentId === input.targetEnrollmentId,
      );
      const current = assertHandoffContext(ctx);
      if (
        !fresh ||
        fresh.revoked ||
        fresh.enrollmentClass !== 'ephemeral' ||
        fresh.provider !== target.provider ||
        fresh.environmentId !== target.environmentId ||
        !ctx.scope ||
        !(await verifyCustomerWorker(ctx.scope, fresh, current)) ||
        deviceTrustState(ctx.scope, input.targetEnrollmentId) === 'revoked' ||
        !isCloudAgentProviderEnabled(provider)
      )
        throw new Error('The cloud worker or its authorization changed during preparation.');
      assertHandoffContext(ctx);
      validateRemoteCredentialAvailability(authMode, provider);
    }
    assertHandoffContext(ctx);
    // Durable reject-new-messages BEFORE interrupt/quiesce (spec ordering).
    stopTarget = relinquishSource(handoffId, input.sessionId, generation, ctx.enrollmentId, bootId);
    const quiescing = await advance('target-prepared-without-execution', 'source-quiescing');
    rollbackFrom = { ...quiescing.handoff };
    journalHandoffState(handoffId, quiescing.handoff.state);

    // Interrupt any running turn, then verify child-process quiescence by
    // tearing the session process down — nothing left running means proven
    // stopped.
    stopUnconfirmed = true;
    await stopHandoffSource(handoffId, input.sessionId, bootId, stopTarget);
    stopTarget = NO_SOURCE_PROCESS;
    stopUnconfirmed = false;

    const checkpoint = {
      ...(await captureSessionCheckpoint(input.sessionId, generation, permissionMode)),
      provider,
      model,
    };
    assertHandoffContext(ctx);
    assertCheckpointPins(checkpoint, sourcePins);
    journalSourceCheckpoint(handoffId, checkpoint);
    const activationRequestId = `handoff-start:${handoffId}`;
    activationRequest = await prepareStartSessionJob({
      requestId: activationRequestId,
      workspaceId: sourceContext.workspaceId,
      targetEnrollmentId: input.targetEnrollmentId,
      provider,
      model,
      permissionMode,
      prompt: 'Continue the handed-off session using its checkpoint context.',
      handoffId,
      authMode,
      authSessionId: input.sessionId,
      handoffCheckpoint: {
        ...checkpoint,
        repositories: sourcePins.map(({ repositoryId, commit }) => ({ repositoryId, commit })),
      },
      manifestPin: {
        workspaceDefinitionRevision: preparationManifest.workspaceDefinitionRevision,
        repositories: preparationManifest.repositories,
        bootstrapDigest: preparationManifest.bootstrapDigest,
      },
    });
    assertHandoffContext(ctx);
    journalJobRequest(handoffId, 'activation', activationRequestId, activationRequest);
    const relinquished = await advance(
      'source-quiescing',
      'source-relinquished-and-checkpointed',
      checkpoint,
    );
    if (
      !matchesSource(relinquished.handoff) ||
      relinquished.handoff.state !== 'source-relinquished-and-checkpointed' ||
      relinquished.handoff.targetGeneration !== null
    )
      throw new Error('The source checkpoint was not acknowledged.');
    journalHandoffState(handoffId, relinquished.handoff.state);
  } catch (error) {
    // Persist rollback intent before attempting cleanup. A lost checkpoint
    // reply must not make recovery advance a move the source abandoned.
    assertHandoffContext(ctx);
    journalHandoffState(handoffId, CANCEL_PENDING);
    if (stopUnconfirmed) throw error;
    if (stopTarget !== NO_SOURCE_PROCESS) {
      // A lost quiescence reply can leave the original provider attached.
      // Confirm its exit even if the rollback reply is also lost.
      await stopHandoffSource(handoffId, input.sessionId, bootId, stopTarget);
    }
    if (matchesSource(rollbackFrom)) {
      const failed = await failInterruptedMove(ctx, rollbackFrom);
      if (failed && matchesSource(failed)) recordSourceTermination(failed, ctx);
    }
    throw error;
  }

  // The ownership CAS may have committed even if the connection dropped.
  // Read once on error only. Never send a blind cancellation across this boundary.
  const transferred = await advance(
    'source-relinquished-and-checkpointed',
    'ownership-transferred',
  ).catch(() => handoffRpc<HandoffGetResult>('handoff.get', { handoffId }, ctx).catch(() => null));
  if (!transferred || !matchesSource(transferred.handoff)) {
    throw new Error('Checking session ownership after an interrupted transfer.');
  }
  const record = transferred.handoff;
  if (record.state === 'cancelled' || record.state === 'failed') {
    recordSourceTermination(record, ctx);
    throw new Error('The session transfer was interrupted.');
  }
  if (
    record.targetGeneration !== generation + 1 ||
    !['ownership-transferred', 'target-activating', 'completed'].includes(record.state) ||
    readSessionOwnership(input.sessionId)?.state !== 'relinquished'
  ) {
    throw new Error('Checking session ownership after an interrupted transfer.');
  }
  journalHandoffState(handoffId, record.state);
  try {
    assertHandoffContext(ctx);
    const activationJob = await submitPreparedJob(activationRequest);
    assertHandoffContext(ctx);
    journalJobId(handoffId, 'activation', activationJob.id);
    const preparationJobId = (
      getDb()
        .prepare('SELECT preparation_job_id FROM mesh_handoff_journal WHERE handoff_id = ?')
        .get(handoffId) as { preparation_job_id: string | null } | undefined
    )?.preparation_job_id;
    if (preparationJobId !== undefined && preparationJobId !== null) {
      adoptHandoffRemoteChat({
        handoffId,
        sourceSessionId: input.sessionId,
        workspaceId: sourceContext.workspaceId,
        targetEnrollmentId: input.targetEnrollmentId,
        provider,
        model,
        permissionMode,
        prepareJobId: preparationJobId,
        activationJobId: activationJob.id,
        activationRequestJson: JSON.stringify(activationRequest),
        credentialChoice: authMode,
      });
    }
  } catch {
    // The exact request is already in the journal. Boot reconciliation
    // replays it idempotently without restoring source ownership.
  }
  return { ok: true, handoff: record };
}

// Completed moves can outlive a later move of the same session.
const CURRENT_SOURCE_CHECKPOINT = `CASE WHEN json_valid(j.source_checkpoint_json) THEN
  json_type(j.source_checkpoint_json, '$.sourceGeneration') = 'integer' AND
  json_extract(j.source_checkpoint_json, '$.sourceGeneration') BETWEEN 1 AND 9007199254740991 AND
  json_extract(j.source_checkpoint_json, '$.sourceGeneration') = o.generation AND
  json_type(j.source_checkpoint_json, '$.sessionId') = 'text' AND
  json_extract(j.source_checkpoint_json, '$.sessionId') = j.session_id
  ELSE 0 END`;

// A failed first turn leaves the target in charge until the user retries from the
// checkpoint. Missing, malformed, superseded or cross-scope cards still need recovery.
const ACTIVATION_OUTCOME = `(SELECT CASE
    WHEN c.state = 'cancelled' THEN 'cancelled'
    WHEN c.state = 'completed' THEN 'completed'
    WHEN json_extract(c.record_json,'$.turns[#-1].unknownOutcome') = 1 OR
         json_extract(c.record_json,'$.turns[#-1].error') IN (?, ?) THEN 'uncertain'
    ELSE 'retry' END
  FROM remote_chats c JOIN mesh_session_ownership o ON o.session_id = j.session_id
  WHERE j.role = 'source' AND j.state = 'target-activating' AND c.backend_id = j.backend_id AND c.account_id = j.account_id AND c.scope_epoch = j.scope_epoch
    AND c.handoff_id = j.handoff_id AND c.source_session_id = j.session_id
    AND c.target_enrollment_id = j.activation_target_enrollment_id
    AND o.owner_enrollment_id = ? AND o.state = 'relinquished'
    AND c.state IN ('failed', 'cancelled', 'completed')
    AND ${CURRENT_SOURCE_CHECKPOINT}
    AND CASE WHEN json_valid(c.record_json) THEN
      json_extract(c.record_json,'$.turns[0].jobId') = j.activation_job_id AND
      (json_extract(c.record_json,'$.jobId') = j.activation_job_id OR
        json_extract(c.record_json,'$.turns[#-1].retryOfActivationJobId') = j.activation_job_id) AND
      json_extract(c.record_json,'$.turns[#-1].jobId') IS json_extract(c.record_json,'$.jobId') AND
      json_extract(c.record_json,'$.turns[#-1].id') = json_extract(c.record_json,'$.activeTurnId')
    ELSE 0 END
)`;

export function handoffActivationOutcome(
  scope: SyncScope,
  enrollmentId: string,
  handoffId: string,
): HandoffActivationOutcome | undefined {
  const row = getDb()
    .prepare(
      `SELECT ${ACTIVATION_OUTCOME} AS outcome FROM mesh_handoff_journal j
      WHERE j.backend_id = ? AND j.account_id = ? AND j.scope_epoch = ? AND j.handoff_id = ?`,
    )
    .get(
      UNKNOWN_TURN_FAILURE,
      UNREADABLE_TURN_FAILURE,
      enrollmentId,
      scope.backendId,
      scope.accountId,
      scope.datasetEpoch,
      handoffId,
    ) as { outcome: HandoffActivationOutcome | null } | undefined;
  return row?.outcome ?? undefined;
}

// Validate the original local checkpoint before scheduling a completed move.
// Both recovery queries use this predicate, without fetching messages into JS.
// SQLite extracts JSON booleans as 0/1, so compare field types explicitly.
const VALID_COMPLETED_CHECKPOINT = `CASE WHEN json_valid(j.source_checkpoint_json) THEN
  json_type(j.source_checkpoint_json, '$.enc') IS NULL
  AND json_type(j.source_checkpoint_json, '$.schemaVersion') = 'integer'
  AND json_extract(j.source_checkpoint_json, '$.schemaVersion') >= 1
  AND length(j.session_id) BETWEEN 1 AND 128
  AND json_type(j.source_checkpoint_json, '$.provider') = 'text'
  AND length(json_extract(j.source_checkpoint_json, '$.provider')) BETWEEN 1 AND 128
  AND json_type(j.source_checkpoint_json, '$.model') = 'text'
  AND length(json_extract(j.source_checkpoint_json, '$.model')) BETWEEN 1 AND 128
  AND (json_type(j.source_checkpoint_json, '$.permissionMode') IS NULL OR
    json_extract(j.source_checkpoint_json, '$.permissionMode') IN (${PERMISSION_MODES.map((mode) => `'${mode}'`).join(', ')}))
  AND coalesce(json_type(j.source_checkpoint_json, '$.messages'), 'array') = 'array'
  AND coalesce(json_type(j.source_checkpoint_json, '$.summary'), 'text') = 'text'
  AND coalesce(json_type(j.source_checkpoint_json, '$.planGoalState'), 'text') = 'text'
  AND json_type(j.source_checkpoint_json, '$.repositories') = 'array'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(j.source_checkpoint_json, '$.repositories') r
    WHERE CASE WHEN r.type = 'object' THEN
      json_type(r.value, '$.repositoryId') IS NOT 'text'
      OR length(json_extract(r.value, '$.repositoryId')) NOT BETWEEN 1 AND 128
      OR json_type(r.value, '$.commit') IS NOT 'text'
      OR length(json_extract(r.value, '$.commit')) NOT BETWEEN 1 AND 128
    ELSE 1 END
  )
  AND json_type(j.source_checkpoint_json, '$.artifactRefs') = 'array'
  AND json_type(j.source_checkpoint_json, '$.unresolvedApprovals') = 'array'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(j.source_checkpoint_json, '$.artifactRefs')
      WHERE type != 'text' OR length(value) NOT BETWEEN 1 AND 128
    UNION ALL
    SELECT 1 FROM json_each(j.source_checkpoint_json, '$.unresolvedApprovals')
      WHERE type != 'text' OR length(value) NOT BETWEEN 1 AND 128
  )
  ELSE 0 END`;

// A completed transfer can still lack its local chat if the activation
// reply was lost. Reuse the exact request only for its original owner.
// Build the scoped set once, before parsing saved payloads. Ordinary chats
// have a NULL handoff ID, which must never suppress unrelated recovery.
const NEEDS_HANDOFF_RECOVERY = `(j.state NOT IN ('completed', 'cancelled', 'failed')
  OR (j.state = 'completed' AND j.role = 'source' AND j.activation_replay_blocked = 0
    AND j.handoff_id NOT IN (
      SELECT handoff_id FROM remote_chats
      WHERE backend_id = ? AND account_id = ? AND scope_epoch = ? AND handoff_id IS NOT NULL
    )
    AND j.activation_request_json IS NOT NULL AND json_valid(j.activation_request_json)
    AND j.preparation_job_id IS NOT NULL AND j.activation_workspace_id IS NOT NULL
    AND j.activation_target_enrollment_id IS NOT NULL AND j.activation_provider IS NOT NULL
    AND j.activation_model IS NOT NULL AND j.activation_permission_mode IS NOT NULL
    AND j.activation_auth_mode IS NOT NULL AND EXISTS (
      SELECT 1 FROM mesh_session_ownership o WHERE o.session_id = j.session_id
        AND o.owner_enrollment_id = ? AND o.state = 'relinquished'
        AND ${CURRENT_SOURCE_CHECKPOINT}
    ) AND ${VALID_COMPLETED_CHECKPOINT}))`;

function recoveryBindings(scope: SyncScope, enrollmentId: string): string[] {
  const participant = [scope.backendId, scope.accountId, scope.datasetEpoch, enrollmentId];
  // VISIBLE_HANDOFF and NEEDS_HANDOFF_RECOVERY use the same participant.
  return [...participant, ...participant];
}

export function hasAutomaticHandoffRecovery(scope: SyncScope, enrollmentId: string): boolean {
  return (
    getDb()
      .prepare(
        `SELECT 1 FROM mesh_handoff_journal j
      WHERE ${VISIBLE_HANDOFF}
      AND ${NEEDS_HANDOFF_RECOVERY}
      AND ${ACTIVATION_OUTCOME} IS NOT 'retry' LIMIT 1`,
      )
      .get(
        ...recoveryBindings(scope, enrollmentId),
        UNKNOWN_TURN_FAILURE,
        UNREADABLE_TURN_FAILURE,
        enrollmentId,
      ) !== undefined
  );
}

/**
 * Boot reconciliation: local journal rows for non-terminal handoffs are
 * re-checked against the backend authority. A source whose handoff never
 * reached `ownership-transferred` and ended cancelled/failed resumes under
 * its still-valid ownership; post-transfer states keep the relinquish.
 */
export async function reconcileHandoffsOnBoot(
  reason: 'ready' | 'timer' = 'ready',
): Promise<boolean> {
  const ctx = contextProvider?.() ?? null;
  if (ctx === null) return false;
  let progressed = false;
  const rows = getDb()
    .prepare(
      ctx.scope === undefined
        ? `SELECT handoff_id, session_id, role, state, source_stop_boot_id, source_stop_target, source_checkpoint_json IS NOT NULL AS checkpointed FROM mesh_handoff_journal
           WHERE backend_id IS NULL AND account_id IS NULL AND scope_epoch IS NULL
             AND state NOT IN ('completed', 'cancelled', 'failed')`
        : `SELECT handoff_id, session_id, role, state, backend_id, account_id, scope_epoch,
                   source_stop_boot_id, source_stop_target, source_checkpoint_json IS NOT NULL AS checkpointed, (${UNSTARTED_SOURCE}) AS unstarted
           FROM mesh_handoff_journal j
           WHERE ${VISIBLE_HANDOFF}
             AND ${NEEDS_HANDOFF_RECOVERY}`,
    )
    .all(
      ...(ctx.scope ? recoveryBindings(ctx.scope, ctx.enrollmentId) : []),
    ) as HandoffJournalRow[];
  const bootId = rows.some(needsSourceExitEvidence) ? await providerBootId() : null;
  for (const row of rows) {
    assertHandoffContext(ctx);
    if (handoffInProgress(row.handoff_id, row.session_id)) continue;
    if (
      ctx.scope !== undefined &&
      row.backend_id !== null &&
      row.backend_id !== undefined &&
      (row.backend_id !== ctx.scope.backendId ||
        row.account_id !== ctx.scope.accountId ||
        row.scope_epoch !== ctx.scope.datasetEpoch)
    )
      continue;
    if (
      reason === 'timer' &&
      ctx.scope &&
      row.state === 'target-activating' &&
      handoffActivationOutcome(ctx.scope, ctx.enrollmentId, row.handoff_id) === 'retry'
    )
      continue;
    // Even a remote cancellation cannot reopen a still-running source.
    const stopped = pendingSourceStopped(row, bootId);
    const attached =
      !stopped &&
      row.source_stop_target !== null &&
      !confirmedReboot(row.source_stop_boot_id, bootId) &&
      row.source_stop_target === sessionStopTarget(row.session_id, 'attached');
    if (!stopped && !attached) continue;
    let remote: HandoffRecord;
    const empty = row.unstarted === 1 && ctx.scope && row.backend_id === ctx.scope.backendId;
    const retireEmpty = (state: 'failed' | 'cancelled' = 'cancelled'): boolean => {
      assertHandoffContext(ctx);
      if (!ctx.scope || !empty || handoffInProgress(row.handoff_id, row.session_id)) return false;
      return (
        getDb()
          .prepare(
            `UPDATE mesh_handoff_journal SET state = ?, updated_at = ?
          WHERE handoff_id = ? AND session_id = ? AND backend_id = ? AND account_id = ?
            AND scope_epoch = ? AND ${UNSTARTED_SOURCE}`,
          )
          .run(
            state,
            new Date().toISOString(),
            row.handoff_id,
            row.session_id,
            ctx.scope.backendId,
            ctx.scope.accountId,
            ctx.scope.datasetEpoch,
          ).changes > 0
      );
    };
    try {
      remote = (
        await handoffRpc<HandoffGetResult>('handoff.get', { handoffId: row.handoff_id }, ctx)
      ).handoff;
      assertHandoffContext(ctx);
    } catch (error) {
      // A rejected create can leave only an empty local reservation. Never
      // retire it on a transport error or infer ownership from a missing row.
      if (
        error instanceof BackendRpcError &&
        error.code === 'not-found' &&
        !error.retryable &&
        error.details?.reason === 'handoff' &&
        retireEmpty()
      )
        progressed = true;
      continue;
    }
    // The create may have committed without delivering its reply. An empty,
    // inactive reservation has no job to resume. Release only our own, with
    // no ownership write, so the next move is not blocked by this request.
    if (empty) {
      const owner = readSessionOwnership(row.session_id);
      const ours = (record: HandoffRecord) =>
        record.id === row.handoff_id &&
        record.sessionId === row.session_id &&
        record.sourceEnrollmentId === ctx.enrollmentId &&
        record.targetGeneration === null &&
        (owner
          ? owner.owner_enrollment_id === ctx.enrollmentId &&
            owner.state === 'owned' &&
            owner.generation === record.sourceGeneration
          : record.sourceGeneration === 1);
      if (!ours(remote) || handoffInProgress(row.handoff_id, row.session_id)) continue;
      if (remote.state === 'requested') {
        const failed = await failInterruptedMove(ctx, remote);
        if (!failed || !ours(failed)) continue;
        remote = failed;
      }
      if ((remote.state === 'cancelled' || remote.state === 'failed') && retireEmpty(remote.state))
        progressed = true;
      continue;
    }
    const current = (record: HandoffRecord): boolean => {
      assertHandoffContext(ctx);
      if (
        record.id !== row.handoff_id ||
        record.sessionId !== row.session_id ||
        handoffInProgress(row.handoff_id, row.session_id)
      )
        return false;
      const source = row.role === 'source';
      const participant = source ? record.sourceEnrollmentId : record.targetEnrollmentId;
      const generation = source ? record.sourceGeneration : record.targetGeneration;
      const owner = readSessionOwnership(row.session_id);
      return (
        participant === ctx.enrollmentId &&
        owner?.owner_enrollment_id === participant &&
        owner.generation === generation
      );
    };
    if (!current(remote)) continue;
    if (
      row.backend_id === null &&
      ctx.scope &&
      !bindLegacyHandoff(remote, ctx.scope, ctx.enrollmentId)
    )
      continue;
    if (attached) {
      // A vault lock can interrupt the original advance before teardown.
      // Stop only the same still-registered provider under current authority.
      if (
        remote.targetGeneration !== null ||
        !isLatestSourceMove(remote, ctx) ||
        readSessionOwnership(row.session_id)?.state !== 'relinquished' ||
        sessionStopTarget(row.session_id, 'attached') !== row.source_stop_target
      )
        continue;
      try {
        await stopHandoffSource(row.handoff_id, row.session_id, bootId, row.source_stop_target!);
      } catch {
        continue;
      }
      if (!current(remote) || !isLatestSourceMove(remote, ctx)) continue;
    }
    if (
      row.role === 'source' &&
      !row.checkpointed &&
      row.source_stop_target !== NO_SOURCE_PROCESS &&
      readSessionOwnership(row.session_id)?.state === 'relinquished'
    ) {
      // Keep exit evidence if rollback itself is interrupted.
      getDb()
        .prepare(
          'UPDATE mesh_handoff_journal SET source_stop_target = 0, source_stop_boot_id = NULL WHERE handoff_id = ?',
        )
        .run(row.handoff_id);
    }
    // A crashed preparation cannot resume without its initiating call.
    // Preserve explicit rollback intent even when a checkpoint was written
    // before a failed advance. Never move a partially cancelled session.
    const needsStop = remote.state === 'source-quiescing' && !row.checkpointed;
    if (
      row.role === 'source' &&
      remote.targetGeneration === null &&
      (remote.state === 'requested' ||
        remote.state === 'target-prepared-without-execution' ||
        needsStop ||
        (row.state === CANCEL_PENDING &&
          (remote.state === 'source-quiescing' ||
            remote.state === 'source-relinquished-and-checkpointed')))
    ) {
      journalHandoffState(row.handoff_id, CANCEL_PENDING);
      if (needsStop && !attached) {
        if (
          readSessionOwnership(row.session_id)?.state !== 'relinquished' ||
          !isLatestSourceMove(remote, ctx)
        )
          continue;
        try {
          await stopHandoffSource(row.handoff_id, row.session_id, bootId);
        } catch {
          continue;
        }
        if (!current(remote) || !isLatestSourceMove(remote, ctx)) continue;
      }
      const failed = await failInterruptedMove(ctx, remote);
      if (failed && current(failed)) {
        recordSourceTermination(failed, ctx);
        progressed = true;
      }
      continue;
    }
    if (remote.state !== row.state || (row.backend_id === null && ctx.scope)) progressed = true;
    if (row.role === 'source' && (remote.state === 'cancelled' || remote.state === 'failed')) {
      recordSourceTermination(remote, ctx);
      continue;
    }
    journalHandoffState(row.handoff_id, remote.state);
    if (row.role !== 'source') continue;
    if (
      remote.state === 'source-quiescing' ||
      remote.state === 'source-relinquished-and-checkpointed'
    ) {
      const recovery = getDb()
        .prepare(
          `SELECT source_checkpoint_json, preparation_request_json, preparation_job_id,
                  activation_request_json, activation_workspace_id, activation_target_enrollment_id,
                  activation_provider, activation_model, activation_permission_mode, activation_auth_mode
           FROM mesh_handoff_journal WHERE handoff_id = ?`,
        )
        .get(row.handoff_id) as
        | {
            source_checkpoint_json: string | null;
            preparation_request_json: string | null;
            preparation_job_id: string | null;
            activation_request_json: string | null;
            activation_workspace_id: string | null;
            activation_target_enrollment_id: string | null;
            activation_provider: AgentProvider | null;
            activation_model: string | null;
            activation_permission_mode: PermissionMode | null;
            activation_auth_mode:
              'target-local' | 'codex-host-auth' | 'codex-account' | 'cloud-provider' | null;
          }
        | undefined;
      // source_checkpoint_json is written only after stopSessionAndWait
      // proves the source process group has exited. Without that durable
      // proof, recovery must leave source-quiescing untouched.
      if (
        recovery?.source_checkpoint_json !== null &&
        recovery?.source_checkpoint_json !== undefined &&
        recovery.preparation_request_json !== null &&
        recovery.preparation_job_id !== null &&
        recovery.activation_workspace_id !== null &&
        recovery.activation_target_enrollment_id !== null &&
        recovery.activation_provider !== null &&
        recovery.activation_model !== null &&
        recovery.activation_permission_mode !== null &&
        recovery.activation_auth_mode !== null
      ) {
        try {
          const checkpoint = JSON.parse(recovery.source_checkpoint_json) as SessionCheckpoint;
          if (
            checkpoint.sessionId !== row.session_id ||
            checkpoint.sourceGeneration !== remote.sourceGeneration
          )
            continue;
          const preparation = JSON.parse(recovery.preparation_request_json) as JobCreateParams;
          const activationRequestId = `handoff-start:${row.handoff_id}`;
          const activationRequest =
            recovery.activation_request_json === null
              ? await prepareStartSessionJob({
                  requestId: activationRequestId,
                  workspaceId: recovery.activation_workspace_id,
                  targetEnrollmentId: recovery.activation_target_enrollment_id,
                  provider: recovery.activation_provider,
                  model: recovery.activation_model,
                  permissionMode: recovery.activation_permission_mode,
                  prompt: 'Continue the handed-off session using its checkpoint context.',
                  handoffId: row.handoff_id,
                  authMode: recovery.activation_auth_mode,
                  authSessionId: row.session_id,
                  handoffCheckpoint: {
                    ...checkpoint,
                    repositories: preparation.inputManifest.repositories.map(
                      ({ repositoryId, commit }) => ({
                        repositoryId,
                        commit,
                      }),
                    ),
                  },
                  manifestPin: {
                    workspaceDefinitionRevision:
                      preparation.inputManifest.workspaceDefinitionRevision,
                    repositories: preparation.inputManifest.repositories,
                    bootstrapDigest: preparation.inputManifest.bootstrapDigest,
                  },
                })
              : (JSON.parse(recovery.activation_request_json) as JobCreateParams);
          if (!current(remote)) continue;
          journalJobRequest(row.handoff_id, 'activation', activationRequestId, activationRequest);
          if (remote.state === 'source-quiescing') {
            // Older journals may already hold the checkpoint but lack
            // rollback intent. Apply the same fence as the original send.
            journalHandoffState(row.handoff_id, CANCEL_PENDING);
            const checkpointed = await handoffRpc<HandoffAdvanceResult>(
              'handoff.advance',
              {
                handoffId: row.handoff_id,
                from: 'source-quiescing',
                to: 'source-relinquished-and-checkpointed',
                checkpoint:
                  ctx.scope === undefined
                    ? checkpoint
                    : {
                        ...sealScopedJson(
                          ctx.scope,
                          `mezair/checkpoint/v1:${row.handoff_id}`,
                          checkpoint,
                        ),
                        sessionId: checkpoint.sessionId,
                        sourceGeneration: checkpoint.sourceGeneration,
                      },
              },
              ctx,
            );
            if (
              !current(checkpointed.handoff) ||
              checkpointed.handoff.targetEnrollmentId !== remote.targetEnrollmentId ||
              checkpointed.handoff.state !== 'source-relinquished-and-checkpointed' ||
              checkpointed.handoff.targetGeneration !== null
            )
              continue;
            journalHandoffState(row.handoff_id, checkpointed.handoff.state);
            progressed = true;
          }
          remote = (
            await handoffRpc<HandoffAdvanceResult>(
              'handoff.advance',
              {
                handoffId: row.handoff_id,
                from: 'source-relinquished-and-checkpointed',
                to: 'ownership-transferred',
              },
              ctx,
            )
          ).handoff;
          if (!current(remote)) continue;
          journalHandoffState(row.handoff_id, remote.state);
          progressed = true;
        } catch {
          continue;
        }
      } else {
        continue;
      }
    }
    if (
      remote.targetGeneration === remote.sourceGeneration + 1 &&
      ['ownership-transferred', 'target-activating', 'completed'].includes(remote.state) &&
      readSessionOwnership(row.session_id)?.state === 'relinquished'
    ) {
      const activation = getDb()
        .prepare(
          `SELECT activation_request_json, activation_job_id, preparation_job_id,
                  activation_workspace_id, activation_target_enrollment_id, activation_provider,
                  activation_model, activation_permission_mode, activation_auth_mode
           FROM mesh_handoff_journal WHERE handoff_id = ?`,
        )
        .get(row.handoff_id) as
        | {
            activation_request_json: string | null;
            activation_job_id: string | null;
            preparation_job_id: string | null;
            activation_workspace_id: string | null;
            activation_target_enrollment_id: string | null;
            activation_provider: AgentProvider | null;
            activation_model: string | null;
            activation_permission_mode: PermissionMode | null;
            activation_auth_mode:
              'target-local' | 'codex-host-auth' | 'codex-account' | 'cloud-provider' | null;
          }
        | undefined;
      if (activation?.activation_request_json != null) {
        try {
          let activationJobId = activation.activation_job_id;
          if (activationJobId === null) {
            const job = await submitPreparedJob(
              JSON.parse(activation.activation_request_json) as JobCreateParams,
            );
            if (!current(remote)) continue;
            activationJobId = job.id;
            journalJobId(row.handoff_id, 'activation', job.id);
            progressed = true;
          }
          if (
            activationJobId !== null &&
            activation.preparation_job_id !== null &&
            activation.activation_workspace_id !== null &&
            activation.activation_target_enrollment_id !== null &&
            activation.activation_provider !== null &&
            activation.activation_model !== null &&
            activation.activation_permission_mode !== null &&
            activation.activation_auth_mode !== null
          ) {
            adoptHandoffRemoteChat({
              handoffId: row.handoff_id,
              sourceSessionId: row.session_id,
              workspaceId: activation.activation_workspace_id,
              targetEnrollmentId: activation.activation_target_enrollment_id,
              provider: activation.activation_provider,
              model: activation.activation_model,
              permissionMode: activation.activation_permission_mode,
              prepareJobId: activation.preparation_job_id,
              activationJobId,
              activationRequestJson: activation.activation_request_json,
              credentialChoice: activation.activation_auth_mode,
            });
            if (remote.state === 'completed') progressed = true;
          }
        } catch (error) {
          // A different source or payload can never replay this request.
          // Keep the evidence, and park only a definitive, scoped refusal.
          if (
            remote.state === 'completed' &&
            error instanceof BackendRpcError &&
            !error.retryable &&
            ((error.code === 'forbidden' && error.details?.reason === 'job-source-changed') ||
              (error.code === 'conflict' &&
                error.details?.reason === 'request-id-hash-mismatch')) &&
            current(remote)
          ) {
            getDb()
              .prepare(
                `UPDATE mesh_handoff_journal SET activation_replay_blocked = 1
              WHERE handoff_id = ? AND state = 'completed' AND activation_job_id IS NULL
                AND activation_request_json = ?`,
              )
              .run(row.handoff_id, activation.activation_request_json);
          }
        }
      }
    }
  }
  return progressed;
}
