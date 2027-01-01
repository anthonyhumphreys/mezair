import { bootstrapManifestPolicy } from '../../../../cloud/contract/permissions';
import { computeBootstrapDigest, setWorkspaceBootstrap } from '../bootstrap-policy.service';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema';
import { DEFAULT_LIMITS, DESCRIPTOR_VERSION, PROTOCOL } from '../../../../cloud/contract/version';
import type {
  ExecutionAttempt,
  MeshJob,
  JobSummary,
  RequestedTarget,
} from '../../../../cloud/contract/jobs';
import type { AgentProvider } from '../../../shared/types';
import { REMOTE_REVIEW_CAPABILITY_REQUIREMENTS_FEATURE } from '../../../shared/remote-review-candidate';

const db = new Database(':memory:');
db.exec(SCHEMA_SQL);

const workerTestStorage = vi.hoisted(() => ({ dir: '/tmp' }));
const meshVerificationDialog = vi.hoisted(() => ({
  showMessageBox: vi.fn().mockResolvedValue({ response: 0 }),
}));
const browserSessionOwnership = vi.hoisted(() => ({
  interruptBrowserWorkspaceTurnsAbove: vi.fn(),
}));
const remoteReviewBackendState = vi.hoisted(() => ({
  activeBackend: undefined as unknown,
  discoveredBackend: undefined as unknown,
  onDiscover: undefined as (() => void) | undefined,
}));

vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('electron', () => ({
  app: { getPath: () => workerTestStorage.dir, getVersion: () => 'test', isReady: () => true },
  BrowserWindow: {
    getFocusedWindow: () => ({ isVisible: () => true, isMinimized: () => false }),
    getAllWindows: () => [{ isVisible: () => true, isMinimized: () => false }],
  },
  dialog: { showMessageBox: meshVerificationDialog.showMessageBox },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf-8'),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString('utf-8');
      if (!text.startsWith('enc:')) throw new Error('Error while decrypting the ciphertext.');
      return text.slice('enc:'.length);
    },
  },
}));

interface RpcCall {
  operation: string;
  params: unknown;
}

const rpcCalls: RpcCall[] = [];
let rpcHandler: (operation: string, params: unknown, token?: string) => unknown = () => ({});

vi.mock('../sync-backend-client.service.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../sync-backend-client.service.js')>();
  return {
    ...original,
    discover: async () => {
      remoteReviewBackendState.onDiscover?.();
      return remoteReviewBackendState.discoveredBackend;
    },
    rpc: async (
      _connection: unknown,
      operation: string,
      params: unknown,
      token: string,
    ): Promise<{ result: unknown; serverTime: string }> => {
      rpcCalls.push({ operation, params });
      const result = await rpcHandler(operation, params, token);
      // Scoped claims pull credential grants and task-key wraps — default
      // to empty collections unless the test's handler supplies its own.
      const normalized =
        result !== null && typeof result === 'object'
          ? {
              ...(operation === 'credential.pull' ? { grants: [] } : {}),
              ...(operation === 'taskkey.pull' ? { wraps: [] } : {}),
              ...result,
            }
          : result;
      return { result: normalized, serverTime: '' };
    },
  };
});
vi.mock('../sync-backend.service.js', () => ({
  getActiveBackend: () => remoteReviewBackendState.activeBackend,
}));

vi.mock('../mesh-artifact.service.js', () => ({
  uploadAttemptArtifact: vi.fn(async () => ({ id: 'art-test' })),
}));
vi.mock('../browser-session-ownership.service.js', () => browserSessionOwnership);

vi.mock('../sync-keyring.service.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../sync-keyring.service.js')>();
  return {
    ...original,
    unsealCredentialGrant: vi.fn(() => ({
      v: 1,
      kind: 'credential-name',
      env: { OPENAI_API_KEY: 'sealed-test-key' },
    })),
  };
});

vi.mock('../mesh-session.service.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../mesh-session.service.js')>();
  return {
    ...original,
    probeSessionCli: vi.fn(async () => '0.44.0'),
    runRemoteSessionTurn: vi.fn(),
  };
});

import {
  configureMeshWorkerContext,
  createCodeTaskJob,
  createPrepareWorkspaceJob,
  preparePrepareWorkspaceJob,
  pinRemoteWorkspace,
  createStartSessionJob,
  getMeshWorkerStatus,
  handleJobAvailable,
  isMeshWorkerEnabled,
  meshWorkerHeartbeatForTests,
  meshWorkerOnSyncGone,
  meshWorkerOnSyncReady,
  notifyMeshWorkerAttemptEvent,
  reconcileMeshAttemptsOnBoot,
  requestApprovalForTests,
  resetMeshWorkerForTests,
  setMeshWorkerEnabled,
  setMeshMaximumPermissionMode,
  buildDevicePolicy,
  assertRemoteReviewBackendBinding,
  captureRemoteReviewBackendBinding,
  prepareSealedJob,
  ensureTaskKeyDelivery,
  submitPreparedJob,
  workflowNodeJobRequest,
} from '../mesh-worker.service';
import { BackendRpcError } from '../sync-backend-client.service';
import {
  taskKeyFor,
  ensureDeviceIdentity,
  setDeviceTrust,
  unsealTaskKeyWrap,
  sealTaskKeyWrap,
  sealTaskInputs,
  unsealTaskInputs,
  storeTaskKey,
  unsealTaskResult,
} from '../sync-keyring.service';
import type { TaskKeyWrapPayload } from '../../../../cloud/contract/sealed';
import { workspaceDefinitionRevision } from '../sync-entity-domain';
import { unsealCredentialGrant } from '../sync-keyring.service';
import { probeSessionCli, runRemoteSessionTurn } from '../mesh-session.service';
import type { RemoteSessionHooks, RemoteSessionSpec } from '../mesh-session.service';
import { captureRemoteReviewCandidate } from '../remote-review-candidate.service';

const SCOPE = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' } as const;
const CTX = {
  backendFeatures: [REMOTE_REVIEW_CAPABILITY_REQUIREMENTS_FEATURE],
  apiUrl: 'https://backend.test/v1',
  backendUrl: 'https://backend.test/',
  accessToken: 'tok',
  enrollmentId: 'enr-1',
  scope: SCOPE,
};

function resetRemoteReviewBackendFixture(
  features = [REMOTE_REVIEW_CAPABILITY_REQUIREMENTS_FEATURE],
) {
  const descriptor = {
    descriptorVersion: DESCRIPTOR_VERSION,
    deploymentId: 'backend-1',
    displayName: 'Test backend',
    protocols: [PROTOCOL],
    apiPath: 'v1',
    socketPath: 'socket',
    authModes: ['enrollment-code'],
    auth: { issuer: 'https://auth.test', publicClientId: 'test-client', scopes: ['openid'] },
    limits: { ...DEFAULT_LIMITS },
    features: [...features],
  };
  remoteReviewBackendState.activeBackend = {
    id: 'backend-1',
    baseUrl: CTX.backendUrl,
    descriptor,
    state: 'active',
    identityReviewRequired: false,
  };
  remoteReviewBackendState.discoveredBackend = {
    baseUrl: CTX.backendUrl,
    apiUrl: CTX.apiUrl,
    socketUrl: 'wss://backend.test/socket',
    descriptor,
    limits: { ...DEFAULT_LIMITS },
  };
  remoteReviewBackendState.onDiscover = undefined;
}

function makeJob(id: string, kind = 'diagnostic'): MeshJob {
  return {
    id,
    requestId: `req-${id}`,
    payloadHash: 'h',
    kind: kind as MeshJob['kind'],
    sourceEnrollmentId: 'enr-source',
    requestedTarget: { kind: 'device', enrollmentId: 'enr-1' },
    targetEnrollmentId: 'enr-1',
    inputManifest: {
      workspaceDefinitionRevision: 'rev-1',
      repositories: [{ repositoryId: 'r1', commit: 'abc' }],
      bootstrapDigest: 'd',
      provider: 'p',
      model: 'm',
      configVersions: {},
      inputs: {},
    },
    state: 'running',
    queueDeadline: new Date(Date.now() + 600_000).toISOString(),
    retryPolicy: 'never',
  };
}

function makeAttempt(jobId: string): ExecutionAttempt {
  return {
    id: `att-${jobId}`,
    jobId,
    workerIncarnation: 'inc-1',
    fence: 1,
    leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(),
    state: 'claimed',
  };
}

beforeEach(() => {
  db.exec('DELETE FROM mesh_worker_state; DELETE FROM mesh_attempts; DELETE FROM mesh_task_keys;');
  rpcCalls.length = 0;
  rpcHandler = () => ({});
  meshVerificationDialog.showMessageBox.mockClear().mockResolvedValue({ response: 0 });
  resetMeshWorkerForTests();
  configureMeshWorkerContext(() => CTX);
  resetRemoteReviewBackendFixture();
});

describe('source task-key delivery', () => {
  beforeEach(() => {
    db.exec('DELETE FROM sync_device_keys; DELETE FROM sync_device_trust;');
    for (const id of ['target', 'reader', 'unexpected']) ensureDeviceIdentity(SCOPE, id);
  });

  function request(target: RequestedTarget = { kind: 'device', enrollmentId: 'target' }) {
    const base = makeJob('delivery', 'start-session');
    const params = prepareSealedJob({
      requestId: base.requestId,
      kind: base.kind,
      requestedTarget: target,
      manifest: base.inputManifest,
      privateInputs: { prompt: 'local-only-test-prompt' },
      resultRecipients: ['reader'],
    });
    const job: JobSummary = {
      ...base,
      ...params,
      sourceEnrollmentId: CTX.enrollmentId,
      targetEnrollmentId: target.enrollmentId,
      placementExplanation: null,
      state: 'queued',
      keyDelivery: 'pending',
    };
    rpcHandler = (op) => (op === 'job.create' ? { job } : {});
    return { params, job };
  }

  function delivered() {
    return rpcCalls
      .filter((call) => call.operation === 'taskkey.deliver')
      .flatMap((call) => (call.params as { wraps: TaskKeyWrapPayload[] }).wraps);
  }

  it('binds a local request before sending, preserves read access and refuses changes on observation', async () => {
    const { params, job } = request();
    await ensureTaskKeyDelivery(job);
    expect(delivered()).toHaveLength(0);
    await submitPreparedJob(params);
    const key = taskKeyFor(SCOPE, 'req:' + job.requestId);
    expect(key).not.toBeNull();
    expect(taskKeyFor(SCOPE, job.id)).toEqual(key);
    expect(
      delivered()
        .map((wrap) => wrap.targetEnrollmentId)
        .sort(),
    ).toEqual(['reader', 'target']);
    for (const wrap of delivered())
      expect(unsealTaskKeyWrap(SCOPE, wrap.targetEnrollmentId, wrap)).toEqual(key);
    expect(
      JSON.stringify(db.prepare('SELECT delivery_json FROM mesh_task_keys').all()),
    ).not.toContain('local-only-test-prompt');
    rpcCalls.length = 0;
    const replacements: Partial<JobSummary>[] = [
      { id: 'different' },
      { id: 'req:' + job.requestId },
      { requestId: 'different' },
      { payloadHash: 'different' },
      { kind: 'diagnostic' },
      { sourceEnrollmentId: 'unexpected' },
      { targetEnrollmentId: 'unexpected' },
      { resultRecipients: ['reader', 'unexpected'] },
      {
        requestedTarget: { ...job.requestedTarget, enrollmentId: 'unexpected' },
        targetEnrollmentId: 'unexpected',
      },
      { state: 'cancel-requested' },
      { state: 'cancelled' },
      { state: 'failed' },
      { state: 'completed' },
    ];
    for (const replacement of replacements) await ensureTaskKeyDelivery({ ...job, ...replacement });
    configureMeshWorkerContext(() => ({ ...CTX, scope: { ...SCOPE, datasetEpoch: '2' } }));
    await ensureTaskKeyDelivery(job);
    configureMeshWorkerContext(() => ({ ...CTX, enrollmentId: 'unexpected' }));
    await ensureTaskKeyDelivery({ ...job, sourceEnrollmentId: 'unexpected' });
    expect(delivered()).toHaveLength(0);
    configureMeshWorkerContext(() => CTX);
    setDeviceTrust(SCOPE, 'reader', 'revoked');
    await ensureTaskKeyDelivery(job);
    expect(delivered().map((wrap) => wrap.targetEnrollmentId)).toEqual(['target']);
  });

  it.each([
    { kind: 'auto' },
    { kind: 'environment', environmentId: 'worker-env' },
  ] as RequestedTarget[])(
    'pins a late $kind target even before its identity arrives',
    async (target) => {
      const { params, job } = request(target);
      await submitPreparedJob(params);
      expect(delivered().map((wrap) => wrap.targetEnrollmentId)).toEqual(['reader']);
      await ensureTaskKeyDelivery({ ...job, targetEnrollmentId: 'late' });
      rpcCalls.length = 0;
      await ensureTaskKeyDelivery({ ...job, targetEnrollmentId: 'unexpected' });
      expect(delivered()).toHaveLength(0);
      ensureDeviceIdentity(SCOPE, 'late');
      await ensureTaskKeyDelivery({ ...job, targetEnrollmentId: 'late' });
      expect(
        delivered()
          .map((wrap) => wrap.targetEnrollmentId)
          .sort(),
      ).toEqual(['late', 'reader']);
    },
  );

  it.each(['rotation', 'session', 'storage', 'locked'] as const)(
    'binds a confirmed job only in the submitting session and permits exact replay (%s)',
    async (change) => {
      const { params, job } = request();
      const original = { ...CTX, generation: 4, storageGeneration: 8 };
      configureMeshWorkerContext(() => original);
      const tokens: Array<string | undefined> = [];
      const refreshed = {
        ...original,
        accessToken: 'new-token',
        generation: change === 'session' ? 5 : 4,
        storageGeneration: change === 'storage' || change === 'locked' ? 9 : 8,
      };
      let first = true;
      rpcHandler = (op, _params, token) => {
        if (op === 'job.create') {
          if (first) {
            first = false;
            configureMeshWorkerContext(() => (change === 'locked' ? null : refreshed));
          }
          return { job };
        }
        if (op === 'taskkey.deliver') tokens.push(token);
        return {};
      };
      if (change !== 'rotation') {
        await expect(submitPreparedJob(params)).rejects.toMatchObject({
          code: 'unavailable',
          retryable: true,
        });
        expect(taskKeyFor(SCOPE, job.id)).toBeNull();
        configureMeshWorkerContext(() => refreshed);
        // An observation alone must never authorize a previously unbound job.
        await ensureTaskKeyDelivery(job);
        expect(tokens).toEqual([]);
      }
      await expect(submitPreparedJob(params)).resolves.toEqual(job);
      expect(
        rpcCalls.filter((call) => call.operation === 'job.create').map((call) => call.params),
      ).toEqual(change === 'rotation' ? [params] : [params, params]);
      expect(tokens).toEqual(['new-token']);
      expect(delivered()).toHaveLength(2);
      expect(taskKeyFor(SCOPE, job.id)).toEqual(taskKeyFor(SCOPE, 'req:' + job.requestId));
    },
  );

  it.each(['before', 'during'])(
    'waits for a locked task key %s create even with a readable session',
    async (when) => {
      const storage = await import('../auth.service');
      const dir = mkdtempSync(join(tmpdir(), 'mezair-worker-key-'));
      workerTestStorage.dir = dir;
      const passphrase = 'test vault passphrase';
      try {
        await storage.configureSecretVault({ mode: 'passphrase', passphrase });
        storage.selectSecretStorageProvider('vault');
        const { params, job } = request();
        storage.selectSecretStorageProvider('keychain');
        if (when === 'before') storage.lockSecretVault();
        rpcHandler = (op) => {
          if (op === 'job.create') {
            storage.lockSecretVault();
            return { job };
          }
          return {};
        };
        await expect(submitPreparedJob(params)).rejects.toMatchObject({
          code: 'unavailable',
          retryable: true,
        });
        await expect(submitPreparedJob(params)).rejects.toMatchObject({
          code: 'unavailable',
          retryable: true,
        });
        expect(rpcCalls.map((call) => call.operation)).toEqual(
          when === 'before' ? [] : ['job.create'],
        );
        await storage.unlockSecretVault(passphrase);
        rpcHandler = (op) => (op === 'job.create' ? { job } : {});
        await expect(submitPreparedJob(params)).resolves.toEqual(job);
        expect(delivered()).toHaveLength(2);
        expect(taskKeyFor(SCOPE, job.id)).toEqual(taskKeyFor(SCOPE, 'req:' + job.requestId));
      } finally {
        storage.resetSecretStorageForTests();
        workerTestStorage.dir = '/tmp';
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('refuses replay under a replacement enrollment without creating another job', async () => {
    const { params, job } = request();
    rpcHandler = () => {
      configureMeshWorkerContext(() => ({ ...CTX, enrollmentId: 'replacement' }));
      return { job };
    };
    await expect(submitPreparedJob(params)).rejects.toMatchObject({ retryable: true });
    await expect(submitPreparedJob(params)).rejects.toMatchObject({
      retryable: false,
      details: { reason: 'job-source-changed' },
    });
    expect(rpcCalls.map((call) => call.operation)).toEqual(['job.create']);
    expect(taskKeyFor(SCOPE, job.id)).toBeNull();
  });

  it('keeps the exact request replayable when local key binding rolls back', async () => {
    const { params, job } = request();
    db.exec(`CREATE TEMP TRIGGER fail_binding BEFORE UPDATE OF delivery_json ON mesh_task_keys
      BEGIN SELECT RAISE(ABORT, 'binding interrupted'); END`);
    try {
      await expect(submitPreparedJob(params)).rejects.toThrow('binding interrupted');
    } finally {
      db.exec('DROP TRIGGER fail_binding');
    }
    expect(taskKeyFor(SCOPE, job.id)).toBeNull();
    expect(delivered()).toHaveLength(0);
    await expect(submitPreparedJob(params)).resolves.toEqual(job);
    expect(delivered()).toHaveLength(2);
    expect(taskKeyFor(SCOPE, job.id)).toEqual(taskKeyFor(SCOPE, 'req:' + job.requestId));
  });

  it('retries only delivery when the key was bound before a lost delivery reply', async () => {
    const { params, job } = request();
    rpcHandler = (op) => {
      if (op === 'job.create') return { job };
      throw new Error('delivery reply lost');
    };
    await expect(submitPreparedJob(params)).resolves.toEqual(job);
    expect(taskKeyFor(SCOPE, job.id)).toEqual(taskKeyFor(SCOPE, 'req:' + job.requestId));
    rpcHandler = () => ({});
    await ensureTaskKeyDelivery(job);
    expect(rpcCalls.map((call) => call.operation)).toEqual([
      'job.create',
      'taskkey.deliver',
      'taskkey.deliver',
    ]);
  });

  it('rejects a changed create reply or an account switch before acknowledgement', async () => {
    const { params, job } = request();
    rpcHandler = () => ({ job: { ...job, resultRecipients: ['unexpected'] } });
    await submitPreparedJob(params);
    await ensureTaskKeyDelivery(job);
    rpcHandler = () => {
      configureMeshWorkerContext(() => ({ ...CTX, scope: { ...SCOPE, accountId: 'different' } }));
      return { job };
    };
    await expect(submitPreparedJob(params)).rejects.toMatchObject({
      code: 'unavailable',
      retryable: true,
    });
    expect(delivered()).toHaveLength(0);
    expect(taskKeyFor(SCOPE, job.id)).toBeNull();
  });

  it('requires a local replay for legacy rows and never forwards a received job key', async () => {
    const { params, job } = request();
    db.exec('UPDATE mesh_task_keys SET delivery_json = NULL');
    await ensureTaskKeyDelivery(job);
    expect(delivered()).toHaveLength(0);
    await submitPreparedJob(params);
    expect(delivered()).toHaveLength(2);
    rpcCalls.length = 0;
    db.prepare('DELETE FROM mesh_task_keys WHERE job_id = ?').run('req:' + job.requestId);
    expect(taskKeyFor(SCOPE, job.id)).not.toBeNull();
    await ensureTaskKeyDelivery(job);
    expect(delivered()).toHaveLength(0);
  });
});

describe('node permission ceiling', () => {
  it('defaults to approval and persists independently of worker opt-in', async () => {
    expect(getMeshWorkerStatus().maxPermissionMode).toBe('on-request');
    await setMeshMaximumPermissionMode('full-access');
    await setMeshWorkerEnabled(false);
    expect(getMeshWorkerStatus().maxPermissionMode).toBe('full-access');
  });
  it('saves the local ceiling when the coordinator is unreachable', async () => {
    rpcHandler = (operation) =>
      operation === 'worker.connect'
        ? {
            workerIncarnation: 'inc-1',
            leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
          }
        : {};
    await setMeshWorkerEnabled(true);
    rpcHandler = () => {
      throw new Error('offline');
    };
    expect(await setMeshMaximumPermissionMode('read-only')).toMatchObject({
      maxPermissionMode: 'read-only',
      lastError: expect.stringContaining('saved locally'),
    });
  });
  it('stops active work when the maximum is lowered', async () => {
    await setMeshMaximumPermissionMode('full-access');
    db.prepare(
      `INSERT INTO mesh_attempts (id, job_id, enrollment_id, incarnation, fence, kind, state, manifest_json, journal_json, created_at, updated_at)
      VALUES ('att-policy', 'job-policy', 'enr-1', 'inc-1', 1, 'code-task', 'running', '{}', '[]', datetime('now'), datetime('now'))`,
    ).run();
    await setMeshMaximumPermissionMode('read-only');
    expect(
      db.prepare('SELECT cancel_requested FROM mesh_attempts WHERE id = ?').get('att-policy'),
    ).toEqual({ cancel_requested: 1 });
    expect(rpcCalls).toContainEqual({ operation: 'job.cancel', params: { jobId: 'job-policy' } });
    expect(browserSessionOwnership.interruptBrowserWorkspaceTurnsAbove).toHaveBeenCalledWith(
      'read-only',
    );
  });
});

describe('mesh worker opt-in', () => {
  it('publishes an allowing policy, connects, and publishes capabilities on enable', async () => {
    rpcHandler = (op) => {
      if (op === 'worker.connect') {
        return {
          workerIncarnation: 'inc-1',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      }
      return {};
    };
    const status = await setMeshWorkerEnabled(true);
    expect(status.enabled).toBe(true);
    expect(status.connected).toBe(true);
    expect(status.workerIncarnation).toBe('inc-1');
    const ops = rpcCalls.map((c) => c.operation);
    expect(ops).toEqual(['device.policy.publish', 'worker.connect', 'worker.capabilities.publish']);
    const policy = rpcCalls[0].params as { worker: { allowJobs: boolean } };
    expect(policy.worker.allowJobs).toBe(true);
    const advertised = rpcCalls[2].params as { capabilities: string[] };
    expect(advertised.capabilities).toContain('remote-review-candidate/v1');
    expect(advertised.capabilities).toContain('sealed-results-only/v1');
  });

  it('keeps a retryable failed opt-in enabled and reconnects on heartbeat', async () => {
    let unavailable = true;
    rpcHandler = (operation) => {
      if (operation === 'worker.connect') {
        if (unavailable) throw new BackendRpcError({ code: 'unavailable', retryable: true });
        return {
          workerIncarnation: 'inc-recovered',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      }
      return {};
    };

    const first = await setMeshWorkerEnabled(true);
    expect(first.enabled).toBe(true);
    expect(first.connected).toBe(false);
    expect(first.lastError).toContain('unavailable');

    unavailable = false;
    rpcCalls.length = 0;
    await meshWorkerHeartbeatForTests();
    expect(rpcCalls.map((call) => call.operation)).toEqual([
      'worker.connect',
      'worker.capabilities.publish',
    ]);
    expect(getMeshWorkerStatus()).toMatchObject({
      enabled: true,
      connected: true,
      lastError: null,
    });
  });

  it.each([
    'storage',
    'session',
    'failed list',
    'between claims',
    'failed claim',
    'accepted claim',
    'replaced session claim',
  ])('fences deferred worker queue results across %s changes', async (change) => {
    vi.useFakeTimers();
    const original = { ...CTX, generation: 5, storageGeneration: 2 };
    configureMeshWorkerContext(() => original);
    const held = Promise.withResolvers<void>();
    let reads = 0;
    let claims = 0;
    const blocked = () =>
      new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 60_000 });
    const holdClaim = change.includes('claim');
    const replaceSession = change === 'session' || change === 'replaced session claim';
    rpcHandler = async (op) => {
      if (op === 'worker.connect')
        return {
          workerIncarnation: 'inc-1',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      if (op === 'job.list') {
        reads++;
        if (reads === 1) throw blocked();
        if (reads === 2 && !holdClaim) {
          await held.promise;
          if (change === 'failed list') throw blocked();
        }
        return { jobs: [makeJob('a'), makeJob('b')] };
      }
      if (op === 'job.claim') {
        claims++;
        if (holdClaim && claims === 1) {
          await held.promise;
          if (change === 'failed claim') throw blocked();
          if (change === 'accepted claim' || change === 'replaced session claim') {
            const job = makeJob('a');
            return { job, attempt: makeAttempt('a'), fence: 1, manifest: job.inputManifest };
          }
        }
        throw new BackendRpcError({ code: 'conflict', retryable: false });
      }
      return {};
    };
    try {
      await setMeshWorkerEnabled(true);
      await meshWorkerOnSyncReady();
      await meshWorkerOnSyncReady();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads).toBe(2);
      expect(claims).toBe(holdClaim ? 1 : 0);
      configureMeshWorkerContext(() => null);
      configureMeshWorkerContext(() => ({
        ...original,
        generation: replaceSession ? 6 : 5,
        storageGeneration: replaceSession ? 2 : 3,
      }));
      held.resolve();
      await vi.advanceTimersByTimeAsync(1);
      expect(claims).toBe(holdClaim ? 1 : 0);
      // Even a successful claim is authority for the issuing session alone.
      expect(db.prepare("SELECT id FROM mesh_attempts WHERE job_id = 'a'").get()).toBeUndefined();
      expect(rpcCalls.some((call) => call.operation === 'attempt.report')).toBe(false);
      // A stale throttle cannot hold the new session's own read.
      await meshWorkerOnSyncReady();
      expect(reads).toBe(3);
      expect(claims).toBe(holdClaim ? 3 : 2);
    } finally {
      held.resolve();
      resetMeshWorkerForTests();
      vi.useRealTimers();
    }
  });

  it('schedules one server delay first received on the replacement queue read', async () => {
    vi.useFakeTimers();
    let reads = 0;
    rpcHandler = (op) => {
      if (op === 'worker.connect')
        return {
          workerIncarnation: 'inc-1',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      if (op === 'job.list') {
        if (++reads === 1) throw new Error('offline');
        throw new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 60_000 });
      }
      return {};
    };
    try {
      await setMeshWorkerEnabled(true);
      expect(await meshWorkerOnSyncReady()).toBe(false);
      await meshWorkerOnSyncReady();
      await vi.advanceTimersByTimeAsync(59_999);
      expect(reads).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(reads).toBe(3);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(reads).toBe(3);
    } finally {
      resetMeshWorkerForTests();
      vi.useRealTimers();
    }
  });

  it('catches up queued jobs on socket reconnect without repeating acknowledged metadata', async () => {
    const id = 'metadata-reconnect';
    db.prepare(
      "INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))",
    ).run(id, 'Metadata reconnect');
    db.prepare(
      `INSERT INTO cloud_environments
         (environment_id,backend_id,account_id,provider,state,handle_json,created_at,updated_at)
       VALUES (?,?,?,'vercel-sandbox','enrolled','{}',datetime('now'),datetime('now'))`,
    ).run(id, SCOPE.backendId, SCOPE.accountId);
    rpcHandler = (op) => {
      if (op === 'worker.connect') {
        return {
          workerIncarnation: 'inc-1',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      }
      if (op === 'job.list') return { jobs: [] };
      if (op === 'environment.list') return { environments: [] };
      return {};
    };
    try {
      await setMeshWorkerEnabled(true);
      await vi.waitFor(() =>
        expect(rpcCalls.filter((c) => c.operation === 'worker.replica.publish')).toHaveLength(1),
      );
      rpcCalls.length = 0;
      meshWorkerOnSyncReady();
      await vi.waitFor(() =>
        expect(rpcCalls.map((c) => c.operation)).toEqual(['job.list', 'environment.list']),
      );

      db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run('Changed', id);
      rpcCalls.length = 0;
      meshWorkerOnSyncReady();
      await vi.waitFor(() =>
        expect(rpcCalls.map((c) => c.operation)).toEqual([
          'worker.replica.publish',
          'job.list',
          'environment.list',
        ]),
      );
      // An online provisioner must still see remote stop requests without
      // requiring a socket reconnect. Other devices need no extra polling.
      rpcCalls.length = 0;
      await meshWorkerHeartbeatForTests();
      expect(rpcCalls.map((c) => c.operation)).toEqual(['environment.list']);
      db.prepare("UPDATE cloud_environments SET state = 'terminated' WHERE environment_id = ?").run(
        id,
      );
      rpcCalls.length = 0;
      await meshWorkerHeartbeatForTests();
      expect(rpcCalls).toEqual([]);
    } finally {
      db.prepare('DELETE FROM cloud_environments WHERE environment_id = ?').run(id);
      db.prepare('DELETE FROM workspaces WHERE id = ?').run(id);
    }
  });

  it('renews an idle worker every minute without metadata, job or environment reads over a day', async () => {
    rpcHandler = (operation) => {
      if (operation === 'worker.connect')
        return {
          workerIncarnation: 'idle',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      if (operation === 'job.list') return { jobs: [] };
      return {};
    };
    await setMeshWorkerEnabled(true);
    expect(rpcCalls.some((call) => call.operation === 'worker.capabilities.publish')).toBe(true);
    rpcCalls.length = 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const start = Date.now();
      for (let i = 1; i <= 24 * 120; i++) {
        vi.setSystemTime(start + i * 30_000);
        await meshWorkerHeartbeatForTests();
      }
      expect(rpcCalls.map((call) => call.operation)).toEqual(Array(1440).fill('worker.connect'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed capability publication while reusing its live lease', async () => {
    let failCapabilities = true;
    rpcHandler = (operation) => {
      if (operation === 'worker.connect') {
        return {
          workerIncarnation: 'inc-1',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      }
      if (operation === 'worker.capabilities.publish' && failCapabilities) {
        throw new BackendRpcError({ code: 'unavailable', retryable: true });
      }
      return {};
    };
    await setMeshWorkerEnabled(true);
    failCapabilities = false;
    rpcCalls.length = 0;
    await meshWorkerHeartbeatForTests();
    expect(rpcCalls.map((c) => c.operation)).toEqual(['worker.capabilities.publish']);
  });

  it('publishes a denying policy and drops the incarnation on disable', async () => {
    db.prepare(
      `INSERT INTO mesh_worker_state (id, enabled, incarnation, lease_expires_at, connected_at, updated_at)
       VALUES (1, 1, 'inc-1', ?, ?, ?)`,
    ).run(
      new Date(Date.now() + 90_000).toISOString(),
      new Date().toISOString(),
      new Date().toISOString(),
    );
    const status = await setMeshWorkerEnabled(false);
    expect(status.enabled).toBe(false);
    expect(status.workerIncarnation).toBeNull();
    expect(rpcCalls[0].operation).toBe('device.policy.publish');
    expect((rpcCalls[0].params as { worker: { allowJobs: boolean } }).worker.allowJobs).toBe(false);
  });

  it('sends the pending opt-out to its original session after sign-out', async () => {
    const allow = Promise.withResolvers<unknown>();
    rpcHandler = (_operation, params) =>
      (params as { worker: { allowJobs: boolean } }).worker.allowJobs ? allow.promise : {};
    const enabling = setMeshWorkerEnabled(true);
    const disabling = setMeshWorkerEnabled(false);
    configureMeshWorkerContext(() => null);
    expect(rpcCalls).toHaveLength(1);
    allow.resolve({});
    await Promise.all([enabling, disabling]);
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[1]).toEqual({
      operation: 'device.policy.publish',
      params: { worker: { allowJobs: false } },
    });
    expect(isMeshWorkerEnabled()).toBe(false);
  });

  it('serializes repeated disables before the next enable', async () => {
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    const pendingDenials = [first, second];
    rpcHandler = (operation, params) => {
      if (
        operation === 'device.policy.publish' &&
        !(params as { worker: { allowJobs: boolean } }).worker.allowJobs
      ) {
        return pendingDenials.shift()?.promise;
      }
      if (operation === 'worker.connect') {
        return {
          workerIncarnation: 'inc-1',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      }
      return {};
    };
    const disabling = setMeshWorkerEnabled(false);
    const disablingAgain = setMeshWorkerEnabled(false);
    const enabling = setMeshWorkerEnabled(true);
    expect(rpcCalls).toHaveLength(1);
    first.resolve({});
    await disabling;
    expect(rpcCalls).toHaveLength(2);
    second.resolve({});
    await Promise.all([disablingAgain, enabling]);
    expect(rpcCalls.map((c) => c.operation)).toEqual([
      'device.policy.publish',
      'device.policy.publish',
      'device.policy.publish',
      'worker.connect',
      'worker.capabilities.publish',
    ]);
    expect(getMeshWorkerStatus()).toMatchObject({ enabled: true, connected: true });
  });
});

describe('job claim + diagnostic execution', () => {
  beforeEach(async () => {
    rpcHandler = (op) => {
      if (op === 'worker.connect') {
        return {
          workerIncarnation: 'inc-1',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      }
      return {};
    };
    await setMeshWorkerEnabled(true);
    rpcCalls.length = 0;
  });

  it.each(['available', 'cancelled', 'rejected', 'opt-out', 'new session', 'wrong job', 'expired'])(
    'waits on the original claim when the task key is delayed (%s)',
    async (scenario) => {
      const job = makeJob('delayed');
      const attempt = makeAttempt(job.id);
      const taskKey = Buffer.alloc(32, 19);
      const identity = ensureDeviceIdentity(SCOPE, CTX.enrollmentId);
      const wrap = sealTaskKeyWrap({
        scope: SCOPE,
        jobId: scenario === 'wrong job' ? 'some-other-job' : job.id,
        targetEnrollmentId: CTX.enrollmentId,
        recipientPubB64: identity.pub,
        taskKey,
      });
      const sealedInputs = sealTaskInputs(SCOPE, job.requestId, taskKey, { message: 'private' });
      let pulls = 0;
      rpcHandler = async (operation, params) => {
        if (operation === 'job.claim') {
          if (scenario === 'expired') attempt.leaseExpiresAt = new Date(0).toISOString();
          return { job, attempt, manifest: job.inputManifest, sealedInputs, fence: attempt.fence };
        }
        if (operation === 'taskkey.pull') {
          if (++pulls === 1) return { wraps: [] };
          if (scenario === 'opt-out') await setMeshWorkerEnabled(false);
          if (scenario === 'new session')
            configureMeshWorkerContext(() => ({ ...CTX, enrollmentId: 'another-device' }));
          return { wraps: [wrap] };
        }
        if (operation === 'attempt.renew') {
          expect(params).toEqual({
            renewals: [
              {
                attemptId: attempt.id,
                incarnation: attempt.workerIncarnation,
                fence: attempt.fence,
              },
            ],
          });
          return {
            results: [
              {
                attemptId: attempt.id,
                status: scenario === 'rejected' ? 'rejected' : 'renewed',
                cancelRequested: scenario === 'cancelled',
              },
            ],
          };
        }
        if (operation === 'attempt.report') return { status: 'applied' };
        return {};
      };
      await handleJobAvailable(job.id);
      expect(rpcCalls.filter((call) => call.operation === 'job.claim')).toHaveLength(1);
      expect(pulls).toBe(scenario === 'expired' ? 0 : 2);
      const ops = rpcCalls.map((call) => call.operation);
      if (scenario === 'available') {
        expect(ops.indexOf('attempt.renew')).toBeGreaterThan(ops.lastIndexOf('taskkey.pull'));
        expect(ops.indexOf('credential.pull')).toBeGreaterThan(ops.indexOf('attempt.renew'));
        const reports = rpcCalls.filter((call) => call.operation === 'attempt.report');
        expect(reports).toHaveLength(1);
        expect(reports[0].params).toMatchObject({
          outcome: 'completed',
          sealedResult: expect.anything(),
        });
        expect(taskKeyFor(SCOPE, job.id)).toEqual(taskKey);
      } else {
        expect(ops).not.toContain('credential.pull');
        expect(ops).not.toContain('attempt.report');
        expect(taskKeyFor(SCOPE, job.id)).toBeNull();
        expect(db.prepare('SELECT state FROM mesh_attempts WHERE id = ?').get(attempt.id)).toEqual({
          state: 'unknown-outcome',
        });
      }
    },
  );

  it('journals before work, runs the diagnostic, and reports completed', async () => {
    rpcHandler = (op) => {
      if (op === 'job.claim') {
        const job = makeJob('job-1');
        return {
          job,
          attempt: makeAttempt('job-1'),
          fence: 1,
          manifest: job.inputManifest,
        };
      }
      if (op === 'attempt.report') {
        return { status: 'applied' };
      }
      return {};
    };
    await handleJobAvailable('job-1');

    const row = db.prepare('SELECT * FROM mesh_attempts WHERE id = ?').get('att-job-1') as {
      state: string;
      journal_json: string;
      result_json: string;
    };
    expect(row.state).toBe('completed');
    const journal = JSON.parse(row.journal_json) as Array<{ event: string }>;
    // Journal shows claim → preparing → running → artifact → completed ordering.
    expect(journal.map((j) => j.event)).toEqual([
      'claimed',
      'preparing',
      'running',
      'diagnostic.manifest',
      'diagnostic.environment',
      'artifact-uploaded',
      'completed',
    ]);
    expect(JSON.parse(row.result_json)).toMatchObject({ ok: true });

    const report = rpcCalls.find((c) => c.operation === 'attempt.report');
    expect(report).toBeDefined();
    expect((report!.params as { outcome: string }).outcome).toBe('completed');
    expect((report!.params as { fence: number }).fence).toBe(1);
  });

  it('does nothing when the claim is not granted', async () => {
    rpcHandler = (op, _params) => {
      if (op === 'job.claim') {
        throw new BackendRpcError({ code: 'conflict', retryable: false });
      }
      return {};
    };
    await handleJobAvailable('job-x');
    expect(db.prepare('SELECT COUNT(*) AS n FROM mesh_attempts').get()).toEqual({ n: 0 });
  });

  it('reports failure for an unsupported job kind', async () => {
    rpcHandler = (op, params) => {
      if (op === 'job.claim') {
        const job = makeJob('job-2', 'workflow-node');
        return {
          job,
          attempt: makeAttempt('job-2'),
          fence: 1,
          manifest: job.inputManifest,
        };
      }
      if (op === 'attempt.report') {
        return { status: 'applied' };
      }
      if (op === 'event.append') {
        const events = (params as { events: Array<{ streamId: string; sequence: number }> }).events;
        return {
          results: events.map((event) => ({ ...event, status: 'journaled' })),
        };
      }
      return {};
    };
    await handleJobAvailable('job-2');
    const row = db.prepare('SELECT state FROM mesh_attempts WHERE id = ?').get('att-job-2') as {
      state: string;
    };
    expect(row.state).toBe('failed');
    const report = rpcCalls.find((c) => c.operation === 'attempt.report');
    expect((report!.params as { outcome: string }).outcome).toBe('failed');
  });

  it('recovers a queued job via the durable sweep when the frame was missed', async () => {
    const job = makeJob('job-rec');
    job.state = 'queued';
    rpcHandler = (op) => {
      if (op === 'worker.connect') {
        return {
          workerIncarnation: 'inc-1',
          leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
        };
      }
      if (op === 'job.list') {
        return { jobs: [{ ...job, placementExplanation: 'explicit-target' }] };
      }
      if (op === 'job.claim') {
        return { job, attempt: makeAttempt('job-rec'), fence: 1, manifest: job.inputManifest };
      }
      if (op === 'attempt.report') {
        return { status: 'applied' };
      }
      return {};
    };
    meshWorkerOnSyncReady();
    const deadline = Date.now() + 5_000;
    let state: string | null = null;
    while (Date.now() < deadline) {
      const row = db.prepare('SELECT state FROM mesh_attempts WHERE job_id = ?').get('job-rec') as
        { state: string } | undefined;
      state = row?.state ?? null;
      if (state === 'completed') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(state).toBe('completed');
    expect(rpcCalls.some((c) => c.operation === 'job.list')).toBe(true);
  });

  it('respects the capacity bound — a second claim while one is active is skipped', async () => {
    db.prepare(
      `INSERT INTO mesh_attempts (id, job_id, enrollment_id, incarnation, fence, kind, state, manifest_json, created_at, updated_at)
       VALUES ('att-busy', 'job-busy', 'enr-1', 'inc-1', 1, 'diagnostic', 'running', '{}', ?, ?)`,
    ).run(new Date().toISOString(), new Date().toISOString());
    rpcHandler = () => ({});
    await handleJobAvailable('job-3');
    expect(rpcCalls.find((c) => c.operation === 'job.claim')).toBeUndefined();
  });

  it('emits bounded activity frames over the live socket, per-attempt sequenced', async () => {
    const sentFrames: Array<Record<string, unknown>> = [];
    configureMeshWorkerContext(() => ({
      ...CTX,
      sendFrame: (frame: unknown) => sentFrames.push(frame as Record<string, unknown>),
    }));
    rpcHandler = (op, params) => {
      if (op === 'job.claim') {
        const job = makeJob('job-act');
        return {
          job,
          attempt: makeAttempt('job-act'),
          fence: 1,
          manifest: job.inputManifest,
        };
      }
      if (op === 'attempt.report') {
        return { status: 'applied' };
      }
      if (op === 'event.append') {
        const events = (params as { events: Array<{ streamId: string; sequence: number }> }).events;
        return { results: events.map((event) => ({ ...event, status: 'journaled' })) };
      }
      return {};
    };
    await handleJobAvailable('job-act');
    const activities = sentFrames.filter((f) => f.type === 'activity');
    expect(activities.length).toBeGreaterThanOrEqual(2);
    activities.forEach((frame, i) => {
      expect(frame.attemptId).toBe('att-job-act');
      expect(frame.streamId).toBe('attempt:att-job-act');
      expect(frame.generation).toBe(1);
      expect(frame.sequence).toBe(i + 1);
      const payload = frame.payload as { kind: string; text: string; byteLength: number };
      expect(payload.kind).toBe('status');
      expect(payload.byteLength).toBe(payload.text.length);
    });
    const appends = rpcCalls.filter((call) => call.operation === 'event.append');
    expect(appends).toHaveLength(1);
    expect((appends[0]!.params as { events: unknown[] }).events).toHaveLength(activities.length);
  });

  it('treats a failing frame sender as best-effort — execution still completes', async () => {
    configureMeshWorkerContext(() => ({
      ...CTX,
      sendFrame: () => {
        throw new Error('socket gone');
      },
    }));
    rpcHandler = (op) => {
      if (op === 'job.claim') {
        const job = makeJob('job-noframe');
        return {
          job,
          attempt: makeAttempt('job-noframe'),
          fence: 1,
          manifest: job.inputManifest,
        };
      }
      if (op === 'attempt.report') {
        return { status: 'applied' };
      }
      return {};
    };
    await handleJobAvailable('job-noframe');
    const row = db
      .prepare('SELECT state FROM mesh_attempts WHERE id = ?')
      .get('att-job-noframe') as { state: string };
    expect(row.state).toBe('completed');
  });
});

describe('boot reconciliation', () => {
  it('marks interrupted active attempts unknown-outcome', async () => {
    db.prepare(
      `INSERT INTO mesh_attempts (id, job_id, enrollment_id, incarnation, fence, kind, state, manifest_json, created_at, updated_at)
       VALUES ('att-dead', 'job-dead', 'enr-1', 'inc-old', 5, 'diagnostic', 'running', '{}', ?, ?)`,
    ).run(new Date().toISOString(), new Date().toISOString());
    await reconcileMeshAttemptsOnBoot();
    const row = db
      .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
      .get('att-dead') as { state: string; journal_json: string };
    expect(row.state).toBe('unknown-outcome');
    expect(row.journal_json).toContain('reconciled-on-boot');
  });
});

describe('attempt heartbeat', () => {
  beforeEach(async () => {
    rpcHandler = (op) =>
      op === 'worker.connect'
        ? {
            workerIncarnation: 'inc-1',
            leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
          }
        : {};
    await setMeshWorkerEnabled(true);
    rpcCalls.length = 0;
    db.prepare(
      `INSERT INTO mesh_attempts (id, job_id, enrollment_id, incarnation, fence, kind, state, manifest_json, created_at, updated_at)
       VALUES ('att-live', 'job-live', 'enr-1', 'inc-1', 3, 'diagnostic', 'running', '{}', ?, ?)`,
    ).run(new Date().toISOString(), new Date().toISOString());
  });

  it('observes a cancel-requested job from the fenced renewal and avoids a job.get per attempt', async () => {
    rpcHandler = (op) => {
      if (op === 'attempt.renew') {
        return {
          results: [{ attemptId: 'att-live', status: 'renewed', cancelRequested: true }],
        };
      }
      return {};
    };
    await meshWorkerHeartbeatForTests();
    const row = db
      .prepare('SELECT state, cancel_requested FROM mesh_attempts WHERE id = ?')
      .get('att-live') as { state: string; cancel_requested: number };
    expect(row.state).toBe('stopping');
    expect(row.cancel_requested).toBe(1);
    expect(rpcCalls.filter((call) => call.operation === 'job.get')).toHaveLength(0);
  });

  it('marks an attempt unknown-outcome when its lease renewal is rejected', async () => {
    rpcHandler = (op) => {
      if (op === 'attempt.renew') {
        return {
          results: [
            {
              attemptId: 'att-live',
              status: 'rejected',
              reason: 'stale-fence',
              cancelRequested: false,
            },
          ],
        };
      }
      if (op === 'job.get') {
        return { job: makeJob('job-live'), attempts: [] };
      }
      return {};
    };
    await meshWorkerHeartbeatForTests();
    const row = db
      .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
      .get('att-live') as { state: string; journal_json: string };
    expect(row.state).toBe('unknown-outcome');
    expect(row.journal_json).toContain('lease-renewal-rejected');
  });
});

describe('createPrepareWorkspaceJob (SESSION-02)', () => {
  it('requires repositories and rejects unsafe remote metadata before allocation', async () => {
    db.prepare(
      `INSERT INTO workspaces (id,name,created_at,updated_at) VALUES ('w-cloud','W',datetime('now'),'rev')`,
    ).run();
    await expect(pinRemoteWorkspace('w-cloud', 'cloud')).rejects.toThrow('Add a repository');
    await expect(pinRemoteWorkspace('w-cloud', 'device')).rejects.toThrow('Add a repository');
    db.prepare(
      `INSERT INTO workspace_repo_definitions (workspace_id, portable_id, name, created_at, updated_at) VALUES ('w-cloud','p1','test',datetime('now'),'now')`,
    ).run();
    for (const url of ['/private/source', 'https://key@example.test/repo.git']) {
      db.prepare(
        `UPDATE workspace_repo_definitions SET remote_url=? WHERE workspace_id='w-cloud'`,
      ).run(url);
      await expect(pinRemoteWorkspace('w-cloud', 'cloud')).rejects.toThrow('Git remote');
    }
    expect(rpcCalls).toHaveLength(0);
  });

  it('rejects when a definition has no resolved commit on this device', async () => {
    db.prepare(
      `INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('w1', 'W', datetime('now'), 'rev-1')`,
    ).run();
    db.prepare(
      `INSERT INTO workspace_repo_definitions (workspace_id, portable_id, name, created_at, updated_at)
       VALUES ('w1', 'p1', 'repo', datetime('now'), datetime('now'))`,
    ).run();
    await expect(
      createPrepareWorkspaceJob({ requestId: 'req-1', workspaceId: 'w1' }),
    ).rejects.toThrow('no resolved commit');
    expect(rpcCalls.find((c) => c.operation === 'job.create')).toBeUndefined();
  });

  it('pins resolved HEAD commits and the definition revision in the manifest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mezair-mesh-prepare-'));
    try {
      execFileSync('git', ['init'], { cwd: dir });
      execFileSync(
        'git',
        ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'],
        { cwd: dir },
      );
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim();
      db.prepare(
        `INSERT INTO repos (id, name, path, status, created_at, updated_at)
         VALUES ('repo-1', 'repo', ?, 'connected', datetime('now'), datetime('now'))`,
      ).run(dir);
      db.prepare(
        `INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('w2', 'W', datetime('now'), 'rev-2')`,
      ).run();
      db.prepare(
        `INSERT INTO workspace_repo_definitions (workspace_id, portable_id, name, mapped_repo_id, created_at, updated_at)
         VALUES ('w2', 'p1', 'repo', 'repo-1', datetime('now'), datetime('now'))`,
      ).run();

      rpcHandler = (op) =>
        op === 'job.create' ? { job: { id: 'job-p', kind: 'prepare-workspace' } } : {};
      const job = await createPrepareWorkspaceJob({
        requestId: 'req-2',
        workspaceId: 'w2',
        targetEnrollmentId: 'enr-9',
      });
      expect(job.id).toBe('job-p');
      const create = rpcCalls.find((c) => c.operation === 'job.create');
      expect(create).toBeDefined();
      const params = create!.params as {
        kind: string;
        requestedTarget: { kind: string; enrollmentId?: string };
        inputManifest: {
          workspaceDefinitionRevision: string;
          repositories: Array<{ repositoryId: string; commit: string }>;
          bootstrapDigest: string;
          inputs: Record<string, unknown>;
        };
      };
      expect(params.kind).toBe('prepare-workspace');
      expect(params.requestedTarget).toEqual({
        kind: 'device',
        enrollmentId: 'enr-9',
        requirements: { capabilities: ['sealed-results-only/v1'] },
      });
      // The revision pin is the canonical payload content digest — both
      // sides recompute it; `updated_at` is a local clock and can't pin.
      expect(params.inputManifest.workspaceDefinitionRevision).toMatch(/^[0-9a-f]{64}$/);
      expect(params.inputManifest.workspaceDefinitionRevision).toBe(
        workspaceDefinitionRevision('w2'),
      );
      expect(params.inputManifest.repositories).toEqual([{ repositoryId: 'p1', commit: head }]);
      expect(params.inputManifest.bootstrapDigest).toBe('none');
      expect(params.inputManifest.inputs['workspaceId']).toBe('w2');
      db.prepare(
        "UPDATE workspace_repo_definitions SET remote_url = 'https://example.test/repo.git' WHERE workspace_id='w2'",
      ).run();
      const pin = await pinRemoteWorkspace('w2', 'cloud');
      execFileSync(
        'git',
        ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'next'],
        { cwd: dir },
      );
      const input = { requestId: 'original-pins', workspaceId: 'w2', targetEnrollmentId: 'enr-9' };
      const prepared = await preparePrepareWorkspaceJob(input, pin);
      expect(prepared.inputManifest.repositories).toEqual([{ repositoryId: 'p1', commit: head }]);
      db.prepare("UPDATE workspaces SET name='Renamed' WHERE id='w2'").run();
      await expect(preparePrepareWorkspaceJob(input, pin)).rejects.toThrow('workspace changed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('remote approval wait (SESSION-02)', () => {
  const sentFrames: unknown[] = [];
  const LIVE_CTX = {
    ...CTX,
    sendFrame: (frame: unknown) => {
      sentFrames.push(frame);
    },
    isLive: () => true,
  };

  function insertAttempt(id = 'att-approval'): void {
    db.prepare(
      `INSERT INTO mesh_attempts (id, job_id, enrollment_id, incarnation, fence, kind, state, manifest_json, created_at, updated_at)
       VALUES (?, 'job-approval', 'enr-1', 'inc-1', 1, 'prepare-workspace', 'running', '{}', ?, ?)`,
    ).run(id, new Date().toISOString(), new Date().toISOString());
  }

  beforeEach(() => {
    sentFrames.length = 0;
    configureMeshWorkerContext(() => LIVE_CTX);
  });

  function workerSnapshot() {
    return {
      enrollmentId: LIVE_CTX.enrollmentId,
      workerIncarnation: 'inc-1',
      available: true,
      policy: { worker: { allowJobs: true } },
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
  }

  function approvalSnapshot(state = 'running') {
    return {
      job: { id: 'job-approval', state },
      attempts: [{ ...makeAttempt('job-approval'), id: 'att-approval' }],
    };
  }

  it.each([
    'cancelled',
    'cancel-requested',
    'expired',
    'replaced',
    'legacy-cancelled',
    'legacy-replaced',
    'worker-expired',
    'legacy-worker-expired',
    'legacy-worker-unavailable',
    'legacy-worker-denied',
    'legacy-worker-replaced',
    'legacy-worker-foreign',
  ])('rejects an approved row once the attempt is %s', async (reason) => {
    insertAttempt();
    const state = reason.replace('legacy-', '');
    const snapshot = approvalSnapshot(state.startsWith('cancel') ? state : 'running');
    const attempt = snapshot.attempts[0]!;
    if (state === 'replaced') attempt.workerIncarnation = 'other-worker';
    const worker = workerSnapshot();
    if (state === 'worker-expired') worker.leaseExpiresAt = new Date(0).toISOString();
    if (state === 'worker-denied') worker.policy.worker.allowJobs = false;
    if (state === 'worker-unavailable') worker.available = false;
    if (state === 'worker-replaced') worker.workerIncarnation = 'later-incarnation';
    if (state === 'worker-foreign') worker.enrollmentId = 'other';
    if (reason === 'expired') attempt.leaseExpiresAt = new Date(0).toISOString();
    const legacy = reason.startsWith('legacy-');
    rpcHandler = (op) =>
      op === 'approval.get'
        ? {
            ...(!legacy && {
              jobState: snapshot.job.state,
              activeAttempt: attempt,
              workerLeaseExpiresAt: worker.leaseExpiresAt,
            }),
            approvals: [
              {
                id: 'ap-late',
                jobId: 'job-approval',
                attemptId: 'att-approval',
                generation: 1,
                actionDigest: 'digest-1',
                state: 'approved',
              },
            ],
          }
        : op === 'worker.describe'
          ? worker
          : snapshot;
    await expect(
      requestApprovalForTests(
        makeJob('job-approval'),
        { ...makeAttempt('job-approval'), id: 'att-approval' },
        'digest-1',
        10,
        150,
      ),
    ).resolves.toBe('denied');
    expect(rpcCalls.filter((call) => call.operation === 'job.get')).toHaveLength(legacy ? 1 : 0);
  });

  it('sends the request on the reserved control stream and approves on a decided row', async () => {
    insertAttempt();
    rpcHandler = (op, _params) => {
      if (op === 'approval.get') {
        return {
          approvals: [
            {
              id: 'ap-1',
              jobId: 'job-approval',
              attemptId: 'att-approval',
              actionDigest: 'digest-1',
              generation: 1,
              approverRole: 'user',
              state: 'approved',
              expiresAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          ],
        };
      }
      if (op === 'worker.describe') return workerSnapshot();
      if (op === 'job.get') return approvalSnapshot();
      return {};
    };
    const decision = await requestApprovalForTests(
      makeJob('job-approval', 'prepare-workspace'),
      { ...makeAttempt('job-approval'), id: 'att-approval' },
      'digest-1',
      5,
      500,
    );
    expect(decision).toBe('approved');
    expect(rpcCalls.filter((call) => call.operation === 'worker.describe')).toHaveLength(1);
    const control = sentFrames.find((f) => (f as { streamId: string }).streamId === 'control') as {
      type: string;
      streamId: string;
      payload: { kind: string; text: string };
    };
    expect(control).toBeDefined();
    expect(control.type).toBe('activity');
    expect(JSON.parse(control.payload.text)).toEqual({
      request: 'approval',
      actionDigest: 'digest-1',
    });
    const row = db
      .prepare('SELECT journal_json FROM mesh_attempts WHERE id = ?')
      .get('att-approval') as { journal_json: string };
    expect(row.journal_json).toContain('approval-requested');
    expect(row.journal_json).toContain('approval-approved');
  });

  it('keeps a wake during the first read, then checks for a decision before any resend', async () => {
    insertAttempt();
    let reads = 0;
    rpcHandler = (op) => {
      if (op !== 'approval.get') return { job: { state: 'running' } };
      if (++reads === 1) {
        notifyMeshWorkerAttemptEvent('att-approval');
        return { approvals: [], jobState: 'running' };
      }
      return {
        approvals: [
          {
            id: 'ap-late',
            jobId: 'job-approval',
            attemptId: 'att-approval',
            generation: 1,
            actionDigest: 'digest-1',
            state: 'approved',
          },
        ],
        jobState: 'running',
        activeAttempt: approvalSnapshot().attempts[0],
        workerLeaseExpiresAt: workerSnapshot().leaseExpiresAt,
      };
    };
    await expect(
      requestApprovalForTests(
        makeJob('job-approval'),
        { ...makeAttempt('job-approval'), id: 'att-approval' },
        'digest-1',
        500,
        150,
      ),
    ).resolves.toBe('approved');
    expect(
      sentFrames.filter((frame) => (frame as { streamId: string }).streamId === 'control'),
    ).toHaveLength(1);
    expect(reads).toBe(2);
    expect(
      rpcCalls.filter(
        (call) => call.operation === 'job.get' || call.operation === 'worker.describe',
      ),
    ).toHaveLength(0);
  });

  it('does not accept an old generation or an approval for a different attempt', async () => {
    insertAttempt();
    rpcHandler = (op) =>
      op === 'approval.get'
        ? {
            jobState: 'failed',
            approvals: [
              {
                jobId: 'job-approval',
                attemptId: 'att-old',
                generation: 1,
                actionDigest: 'digest-1',
                state: 'approved',
              },
              {
                jobId: 'job-approval',
                attemptId: 'att-approval',
                generation: 2,
                actionDigest: 'digest-1',
                state: 'approved',
              },
            ],
          }
        : { job: { state: 'failed' } };
    await expect(
      requestApprovalForTests(
        makeJob('job-approval'),
        { ...makeAttempt('job-approval'), id: 'att-approval' },
        'digest-1',
        5,
        100,
      ),
    ).resolves.toBe('denied');
  });

  it('uses a scoped push event to wake the durable approval read before its fallback', async () => {
    insertAttempt();
    let state: 'pending' | 'approved' = 'pending';
    let approvalReads = 0;
    rpcHandler = (op) => {
      if (op === 'approval.get') {
        approvalReads += 1;
        return {
          approvals: [
            {
              id: 'ap-push',
              jobId: 'job-approval',
              attemptId: 'att-approval',
              actionDigest: 'digest-1',
              generation: 1,
              approverRole: 'user',
              state,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              createdAt: new Date().toISOString(),
            },
          ],
        };
      }
      if (op === 'worker.describe') return workerSnapshot();
      return approvalSnapshot(state === 'pending' ? 'awaiting-approval' : 'running');
    };
    const decisionPromise = requestApprovalForTests(
      makeJob('job-approval'),
      { ...makeAttempt('job-approval'), id: 'att-approval' },
      'digest-1',
      1_000,
      2_000,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    state = 'approved';
    notifyMeshWorkerAttemptEvent('att-approval');
    await expect(decisionPromise).resolves.toBe('approved');
    expect(approvalReads).toBe(2);
  });

  it('denies on a denied/expired approval row', async () => {
    insertAttempt();
    rpcHandler = (op) => {
      if (op === 'approval.get') {
        return {
          approvals: [
            {
              id: 'ap-1',
              jobId: 'job-approval',
              attemptId: 'att-approval',
              actionDigest: 'digest-1',
              generation: 1,
              approverRole: 'user',
              state: 'denied',
              expiresAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          ],
        };
      }
      return { job: { state: 'failed' } };
    };
    const decision = await requestApprovalForTests(
      makeJob('job-approval'),
      { ...makeAttempt('job-approval'), id: 'att-approval' },
      'digest-1',
      5,
      500,
    );
    expect(decision).toBe('denied');
  });

  it('denies when the job leaves running/awaiting-approval while still pending', async () => {
    insertAttempt();
    rpcHandler = (op) =>
      op === 'approval.get' ? { approvals: [] } : { job: { state: 'cancelled' } };
    const decision = await requestApprovalForTests(
      makeJob('job-approval'),
      { ...makeAttempt('job-approval'), id: 'att-approval' },
      'digest-1',
      5,
      500,
    );
    expect(decision).toBe('denied');
  });

  it.each(['approval.get', 'job.get'])(
    'records expiry without another send when %s crosses the deadline',
    async (delayed) => {
      insertAttempt();
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const start = Date.now();
        const reads: string[] = [];
        rpcHandler = (op) => {
          reads.push(op);
          if (op === delayed && (delayed === 'approval.get' || reads.length === 4)) {
            vi.setSystemTime(start + 501);
          }
          return op === 'approval.get' ? { approvals: [] } : { job: { state: 'running' } };
        };
        expect(
          await requestApprovalForTests(
            makeJob('job-approval'),
            { ...makeAttempt('job-approval'), id: 'att-approval' },
            'digest-1',
            5,
            500,
          ),
        ).toBe('denied');
        expect(reads).toHaveLength(delayed === 'approval.get' ? 1 : 4);
        expect(
          sentFrames.filter((frame) => (frame as { streamId: string }).streamId === 'control'),
        ).toHaveLength(1);
        const row = db
          .prepare('SELECT journal_json FROM mesh_attempts WHERE id = ?')
          .get('att-approval') as { journal_json: string };
        expect(row.journal_json).toContain('approval-expired');
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('fails closed when the request never lands (job still running, no approval row)', async () => {
    insertAttempt();
    rpcHandler = (op) =>
      op === 'approval.get' ? { approvals: [] } : { job: { state: 'running' } };
    const decision = await requestApprovalForTests(
      makeJob('job-approval'),
      { ...makeAttempt('job-approval'), id: 'att-approval' },
      'digest-1',
      5,
      60,
    );
    expect(decision).toBe('denied');
    const row = db
      .prepare('SELECT journal_json FROM mesh_attempts WHERE id = ?')
      .get('att-approval') as { journal_json: string };
    expect(row.journal_json).toContain('approval-expired');
  });

  it('fails closed without sending when the socket never comes up', async () => {
    insertAttempt();
    configureMeshWorkerContext(() => ({
      ...CTX,
      sendFrame: (frame: unknown) => {
        sentFrames.push(frame);
      },
      isLive: () => false,
    }));
    rpcHandler = (op) =>
      op === 'approval.get' ? { approvals: [] } : { job: { state: 'running' } };
    const decision = await requestApprovalForTests(
      makeJob('job-approval'),
      { ...makeAttempt('job-approval'), id: 'att-approval' },
      'digest-1',
      5,
      60,
    );
    expect(decision).toBe('denied');
    // Status activity may still be emitted; the CONTROL request must not be.
    expect(
      sentFrames.filter((f) => (f as { streamId: string }).streamId === 'control'),
    ).toHaveLength(0);
  });

  it('retries the control send until the approval row proves it landed', async () => {
    insertAttempt();
    let approvalReads = 0;
    rpcHandler = (op) => {
      if (op === 'approval.get') {
        approvalReads += 1;
        // Row appears only on the third read — earlier sends "missed".
        if (approvalReads < 3) return { approvals: [] };
        return {
          approvals: [
            {
              id: 'ap-1',
              jobId: 'job-approval',
              attemptId: 'att-approval',
              actionDigest: 'digest-1',
              generation: 1,
              approverRole: 'user',
              state: 'approved',
              expiresAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          ],
        };
      }
      if (op === 'worker.describe') return workerSnapshot();
      return approvalSnapshot(approvalReads < 3 ? 'awaiting-approval' : 'running');
    };
    const decision = await requestApprovalForTests(
      makeJob('job-approval'),
      { ...makeAttempt('job-approval'), id: 'att-approval' },
      'digest-1',
      5,
      500,
    );
    expect(decision).toBe('approved');
    // One send per poll until the row was seen — idempotent on the backend.
    const controlSends = sentFrames.filter(
      (f) => (f as { streamId: string }).streamId === 'control',
    );
    expect(controlSends.length).toBeGreaterThanOrEqual(2);
  });
});

describe('sync lifecycle hooks', () => {
  it('meshWorkerOnSyncGone drops the live incarnation but keeps the opt-in', async () => {
    rpcHandler = (op) =>
      op === 'worker.connect'
        ? {
            workerIncarnation: 'inc-1',
            leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
          }
        : {};
    await setMeshWorkerEnabled(true);
    meshWorkerOnSyncGone();
    const status = getMeshWorkerStatus();
    expect(status.enabled).toBe(true);
    expect(status.connected).toBe(false);
    expect(status.workerIncarnation).toBeNull();
    expect(isMeshWorkerEnabled()).toBe(true);
  });
});

const runTurnMock = vi.mocked(runRemoteSessionTurn);
const probeMock = vi.mocked(probeSessionCli);

describe('start-session executor (SESSION-02)', () => {
  it.each(['on-request', 'workspace-auto', 'full-access', 'read-only'] as const)(
    'caps a full-access request at the node maximum %s',
    async (mode) => {
      const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace(`cap-${mode}`);
      try {
        await setMeshMaximumPermissionMode(mode);
        const job = makeSessionJob('job-cap', workspaceId, portableId, head, {
          permissionMode: 'full-access',
        });
        claimWith(job);
        await handleJobAvailable(job.id);
        expect(runTurnMock.mock.calls.at(-1)?.[0]).toMatchObject({
          permissionMode: mode,
          sandbox:
            mode === 'full-access'
              ? 'danger-full-access'
              : mode === 'read-only'
                ? 'read-only'
                : 'workspace-write',
        });
        expect(buildDevicePolicy().worker.maxPermissionMode).toBe(mode);
      } finally {
        rmSync(repoDir, { recursive: true, force: true });
      }
    },
  );

  function seedSessionWorkspace(
    suffix: string,
    mapped = true,
  ): {
    workspaceId: string;
    portableId: string;
    repoDir: string;
    head: string;
  } {
    const repoDir = mkdtempSync(join(tmpdir(), `mezair-mesh-sess-${suffix}-`));
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'],
      { cwd: repoDir },
    );
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir }).toString().trim();
    const workspaceId = `w-sess-${suffix}`;
    const portableId = `p-${suffix}`;
    db.prepare(
      `INSERT INTO repos (id, name, path, status, created_at, updated_at)
       VALUES (?, 'repo', ?, 'connected', datetime('now'), datetime('now'))`,
    ).run(`repo-${suffix}`, repoDir);
    db.prepare(
      `INSERT INTO workspaces (id, name, created_at, updated_at)
       VALUES (?, 'W', datetime('now'), datetime('now'))`,
    ).run(workspaceId);
    db.prepare(
      `INSERT INTO workspace_repo_definitions
       (workspace_id, portable_id, name, mapped_repo_id, created_at, updated_at)
       VALUES (?, ?, 'repo', ?, datetime('now'), datetime('now'))`,
    ).run(workspaceId, portableId, mapped ? `repo-${suffix}` : null);
    return { workspaceId, portableId, repoDir, head };
  }

  function makeSessionJob(
    id: string,
    workspaceId: string,
    portableId: string,
    commit: string,
    inputs: Record<string, unknown> = {},
  ): MeshJob {
    const job = makeJob(id, 'start-session');
    job.inputManifest = {
      workspaceDefinitionRevision: workspaceDefinitionRevision(workspaceId)!,
      repositories: [{ repositoryId: portableId, commit }],
      bootstrapDigest: 'none',
      provider: (inputs['provider'] as AgentProvider | undefined) ?? 'codex',
      model: 'gpt-5',
      configVersions: {},
      inputs: { workspaceId, prompt: 'do the thing', ...inputs },
    };
    return job;
  }

  function claimWith(
    job: MeshJob,
    extra?: (operation: string, params: unknown) => unknown,
    attemptOverrides: Partial<ExecutionAttempt> = {},
  ): void {
    rpcHandler = (op, params) => {
      if (op === 'job.claim') {
        return {
          job,
          attempt: { ...makeAttempt(job.id), ...attemptOverrides },
          fence: 1,
          manifest: job.inputManifest,
        };
      }
      if (op === 'attempt.report') {
        return { status: 'applied' };
      }
      if (extra !== undefined) return extra(op, params);
      return {};
    };
  }

  function insertPriorAttempt(jobId: string, journal: Array<Record<string, unknown>>): void {
    db.prepare(
      `INSERT INTO mesh_attempts
       (id, job_id, enrollment_id, incarnation, fence, kind, state, manifest_json, journal_json, created_at, updated_at)
       VALUES (?, ?, 'enr-1', 'inc-1', 1, 'start-session', 'failed', '{}', ?, ?, ?)`,
    ).run(
      `prior-${jobId}`,
      jobId,
      JSON.stringify(journal),
      new Date(Date.now() - 60_000).toISOString(),
      new Date().toISOString(),
    );
  }

  beforeEach(async () => {
    db.exec('DELETE FROM mesh_session_ownership; DELETE FROM mesh_handoff_journal;');
    probeMock.mockReset().mockResolvedValue('0.44.0');
    vi.mocked(unsealCredentialGrant).mockReturnValue({
      v: 1,
      kind: 'credential-name',
      env: { OPENAI_API_KEY: 'sealed-test-key' },
    });
    runTurnMock.mockReset();
    runTurnMock.mockImplementation(async (_spec: RemoteSessionSpec, hooks: RemoteSessionHooks) => {
      hooks.onThreadStarted('thr-mock');
      return {
        providerThreadId: 'thr-mock',
        turnId: 'turn-1',
        turnStatus: 'completed' as const,
        cliVersion: '0.44.0',
        cancelled: false,
        assistantOutput: 'answer',
        resumeHandle: 'thr-mock',
      };
    });
    rpcHandler = (op) =>
      op === 'worker.connect'
        ? {
            workerIncarnation: 'inc-1',
            leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
          }
        : {};
    await setMeshWorkerEnabled(true);
    rpcCalls.length = 0;
  });

  it('spawns the provider, journals the lifecycle, and reports completed', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('ok');
    try {
      const job = makeSessionJob('job-sess', workspaceId, portableId, head);
      claimWith(job);
      await handleJobAvailable('job-sess');

      const row = db
        .prepare('SELECT state, journal_json, result_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-sess') as { state: string; journal_json: string; result_json: string };
      expect(row.state).toBe('completed');
      const journal = JSON.parse(row.journal_json) as Array<{ event: string }>;
      const events = journal.map((j) => j.event);
      // Spawn intent precedes the thread record; turn markers bracket the run.
      expect(events).toContain('provider-spawn');
      expect(events).toContain('provider-thread');
      expect(events.indexOf('provider-spawn')).toBeLessThan(events.indexOf('provider-thread'));
      const result = JSON.parse(row.result_json) as Record<string, unknown>;
      expect(result).toMatchObject({
        ok: true,
        providerThreadId: 'thr-mock',
        turnId: 'turn-1',
        cliVersion: '0.44.0',
      });

      const spec = runTurnMock.mock.calls[0]?.[0];
      expect(spec).toMatchObject({
        provider: 'codex',
        model: 'gpt-5',
        cwd: repoDir,
        prompt: 'do the thing',
        sandbox: 'workspace-write',
      });
      const report = rpcCalls.find((c) => c.operation === 'attempt.report');
      expect((report!.params as { outcome: string }).outcome).toBe('completed');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it.each(['independent', 'linked'])(
    'bootstraps the isolated primary repository and resumes both %s checkouts',
    async (kind) => {
      const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('pair-' + kind);
      const userDataDir = mkdtempSync(join(tmpdir(), 'mezair-paired-chat-'));
      const primary = join(userDataDir, 'original');
      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      try {
        if (kind === 'linked') git(repoDir, 'worktree', 'add', '--detach', primary, head);
        else git(repoDir, 'clone', '--quiet', repoDir, primary);
        db.prepare(
          "INSERT INTO repos (id, name, path, status) VALUES (?, 'primary', ?, 'connected')",
        ).run('primary-' + kind, primary);
        db.prepare(
          `INSERT INTO workspace_repo_definitions
           (workspace_id, portable_id, name, mapped_repo_id, created_at, updated_at)
           VALUES (?, 'a-primary', 'primary', ?, datetime('now'), datetime('now'))`,
        ).run(workspaceId, 'primary-' + kind);
        configureMeshWorkerContext(() => ({ ...CTX, userDataDir }));
        await setMeshMaximumPermissionMode('full-access');
        const recipe = {
          schemaVersion: 1 as const,
          steps: [
            {
              id: 'setup',
              kind: 'command' as const,
              workingDirectory: '.',
              argv: ['sh', '-c', 'test -f .git && printf ready > prepared.txt'],
              timeoutMs: 5000,
              envNames: [],
              retry: 'safe' as const,
            },
          ],
        };
        setWorkspaceBootstrap(workspaceId, recipe);
        for (const id of ['prepare', 'first', 'followup']) {
          const job = makeSessionJob(id, workspaceId, portableId, head);
          if (id === 'prepare') job.kind = 'prepare-workspace';
          job.inputManifest.repositories.push({ repositoryId: 'a-primary', commit: head });
          job.inputManifest.bootstrapDigest = computeBootstrapDigest({
            recipe,
            repositoryCommits: { [portableId]: head, 'a-primary': head },
            executionPolicy: bootstrapManifestPolicy(),
          });
          job.inputManifest.inputs = { workspaceId };
          const key = Buffer.alloc(32, 17);
          storeTaskKey(SCOPE, job.id, key);
          const sealedInputs = sealTaskInputs(SCOPE, job.requestId, key, {
            authMode: 'target-local',
            authSessionId: '36ab3c00-5747-4c41-96f0-ea34bd0aaaab',
            permissionMode: 'full-access',
            ...(id === 'followup' ? { resumeThreadId: 'thr-mock' } : {}),
            prompt: 'paired chat',
          });
          rpcHandler = (op) => {
            if (op === 'job.claim')
              return {
                job,
                attempt: makeAttempt(job.id),
                manifest: job.inputManifest,
                sealedInputs,
                fence: 1,
              };
            if (op === 'attempt.report') return { status: 'applied' };
            return {};
          };
          await handleJobAvailable(id);
          const row = db
            .prepare('SELECT state, result_json FROM mesh_attempts WHERE job_id = ?')
            .get(id) as { state: string; result_json: string };
          expect(row.state, row.result_json).toBe('completed');
        }
        const cwd = runTurnMock.mock.calls[0][0].cwd;
        expect(runTurnMock.mock.calls[1][0].cwd).toBe(cwd);
        expect(readFileSync(join(cwd, '1-repo1', 'prepared.txt'), 'utf8')).toBe('ready');
        for (const root of [cwd, join(cwd, '0-repo0'), primary, repoDir])
          expect(existsSync(join(root, 'prepared.txt'))).toBe(false);
      } finally {
        rmSync(repoDir, { recursive: true, force: true });
        rmSync(userDataDir, { recursive: true, force: true });
      }
    },
  );

  it.each(['other commit', 'local edits'])(
    'keeps sealed device chat work separate through resume with %s',
    async (mode) => {
      const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace(
        'device-' + mode.replace(' ', '-'),
      );
      const userDataDir = mkdtempSync(join(tmpdir(), 'mezair-chat-data-'));
      configureMeshWorkerContext(() => ({ ...CTX, userDataDir }));
      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      const authSessionId = '36ab3c00-5747-4c41-96f0-ea34bd0aaaab';
      const run = async (id: string, resume = false, source = 'enr-source') => {
        const job = makeSessionJob(id, workspaceId, portableId, head);
        job.sourceEnrollmentId = source;
        if (id === 'prepare') job.kind = 'prepare-workspace';
        job.inputManifest.inputs = { workspaceId };
        const key = Buffer.alloc(32, 17);
        storeTaskKey(SCOPE, job.id, key);
        const sealedInputs = sealTaskInputs(SCOPE, job.requestId, key, {
          authMode: 'target-local',
          authSessionId,
          permissionMode: 'on-request',
          ...(resume ? { resumeThreadId: 'thr-mock' } : {}),
          prompt: 'private example',
        });
        rpcHandler = (op) => {
          if (op === 'job.claim')
            return {
              job,
              attempt: makeAttempt(job.id),
              manifest: job.inputManifest,
              sealedInputs,
              fence: 1,
            };
          if (op === 'attempt.report') return { status: 'applied' };
          return {};
        };
        await handleJobAvailable(job.id);
        return db
          .prepare('SELECT state, result_json FROM mesh_attempts WHERE job_id = ?')
          .get(id) as { state: string; result_json: string };
      };
      try {
        if (mode === 'other commit')
          git(
            repoDir,
            '-c',
            'user.email=t@t',
            '-c',
            'user.name=t',
            'commit',
            '--allow-empty',
            '-m',
            'new local commit',
          );
        else writeFileSync(join(repoDir, 'unsaved'), 'keep this');
        const original = git(repoDir, 'rev-parse', 'HEAD');
        const status = git(repoDir, 'status', '--porcelain');
        const prep = await run('prepare');
        expect(prep.state, prep.result_json).toBe('completed');
        const start = await run('first');
        expect(start.state, start.result_json).toBe('completed');
        const cwd = runTurnMock.mock.calls[0][0].cwd;
        expect(cwd).toContain('mesh-chat-worktrees');
        expect(git(cwd, 'branch', '--show-current')).toMatch(/^mesh\/chat\//);
        expect(git(cwd, 'rev-parse', 'HEAD')).toBe(head);
        expect(existsSync(join(cwd, 'unsaved'))).toBe(false);
        writeFileSync(join(cwd, 'result.txt'), 'session only');
        git(cwd, 'add', 'result.txt');
        git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'agent work');
        const followup = await run('next', true);
        expect(followup.state, followup.result_json).toBe('completed');
        expect(runTurnMock.mock.calls[1][0].cwd).toBe(cwd);
        expect(readFileSync(join(cwd, 'result.txt'), 'utf8')).toBe('session only');
        expect(existsSync(join(repoDir, 'result.txt'))).toBe(false);
        expect(git(repoDir, 'rev-parse', 'HEAD')).toBe(original);
        expect(git(repoDir, 'status', '--porcelain')).toBe(status);
        expect((await run('another-source', true, 'unrelated-device')).state).toBe('failed');
        git(cwd, 'switch', '-c', 'unrelated');
        expect((await run('replaced', true)).state).toBe('failed');
        expect(runTurnMock).toHaveBeenCalledTimes(2);
      } finally {
        rmSync(repoDir, { recursive: true, force: true });
        rmSync(userDataDir, { recursive: true, force: true });
      }
    },
  );

  it('resumes a provider session in its persisted checkout after the provider commits changes', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('resume-checkout');
    try {
      let turn = 0;
      runTurnMock.mockImplementation(async (spec, hooks) => {
        turn += 1;
        hooks.onThreadStarted('thr-resume-checkout');
        if (turn === 1) {
          writeFileSync(join(repoDir, 'provider-work.txt'), 'kept across turns');
          execFileSync('git', ['add', 'provider-work.txt'], { cwd: repoDir });
          execFileSync(
            'git',
            ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'provider work'],
            { cwd: repoDir },
          );
        }
        return {
          providerThreadId: spec.resumeThreadId ?? 'thr-resume-checkout',
          turnId: `turn-${turn}`,
          turnStatus: 'completed' as const,
          cliVersion: '0.44.0',
          cancelled: false,
          assistantOutput: `answer ${turn}`,
          resumeHandle: 'thr-resume-checkout',
        };
      });

      const first = makeSessionJob('job-resume-first', workspaceId, portableId, head);
      claimWith(first);
      await handleJobAvailable(first.id);
      const changedHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir })
        .toString()
        .trim();
      expect(changedHead).not.toBe(head);

      const followup = makeSessionJob('job-resume-followup', workspaceId, portableId, head, {
        resumeThreadId: 'thr-resume-checkout',
      });
      claimWith(followup);
      await handleJobAvailable(followup.id);

      expect(runTurnMock).toHaveBeenCalledTimes(2);
      expect(runTurnMock.mock.calls[1]?.[0]).toMatchObject({
        cwd: repoDir,
        resumeThreadId: 'thr-resume-checkout',
      });
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir }).toString().trim()).toBe(
        changedHead,
      );
      expect(readFileSync(join(repoDir, 'provider-work.txt'), 'utf8')).toBe('kept across turns');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('waits for a late API-key grant before probing or starting the provider', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('late-grant');
    try {
      const job = makeSessionJob('job-late-grant', workspaceId, portableId, head, {
        authMode: 'openai-api-key',
      });
      vi.mocked(unsealCredentialGrant).mockReturnValue({
        v: 1,
        kind: 'remote-codex-api-key',
        env: { OPENAI_API_KEY: 'real-api-key-grant' },
      });
      let pulls = 0;
      claimWith(job, (operation) => {
        if (operation === 'credential.pull') {
          pulls += 1;
          return {
            grants:
              pulls >= 3
                ? [
                    {
                      jobId: job.id,
                      attemptId: `att-${job.id}`,
                      fence: 1,
                      targetEnrollmentId: 'enr-1',
                      expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    },
                  ]
                : [],
          };
        }
        return {};
      });

      await handleJobAvailable(job.id);
      expect(pulls).toBeGreaterThanOrEqual(3);
      expect(probeMock).toHaveBeenCalledTimes(1);
      expect(runTurnMock.mock.calls[0]?.[0].extraEnv).toMatchObject({
        OPENAI_API_KEY: 'real-api-key-grant',
      });
      const row = db
        .prepare('SELECT journal_json FROM mesh_attempts WHERE id = ?')
        .get(`att-${job.id}`) as { journal_json: string };
      expect(row.journal_json).toContain('credential-grants-applied');
      expect(row.journal_json).not.toContain('real-api-key-grant');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('retires Devin cloud jobs before credential exchange or provider execution', async () => {
    const { workspaceId, portableId, repoDir, head } =
      seedSessionWorkspace('retired-cloud-provider');
    try {
      const job = makeSessionJob('job-retired', workspaceId, portableId, head, {
        provider: 'devin',
        authMode: 'cloud-provider',
        authSessionId: 'retired-session',
      });
      claimWith(job, () => ({}));
      await handleJobAvailable(job.id);
      expect(runTurnMock).not.toHaveBeenCalled();
      const row = db
        .prepare('SELECT journal_json FROM mesh_attempts WHERE id=?')
        .get('att-' + job.id) as { journal_json: string };
      expect(row.journal_json).toContain('retired');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('rejects a cloud provider grant bound to a different provider before provider startup', async () => {
    const { workspaceId, portableId, repoDir, head } =
      seedSessionWorkspace('provider-auth-mismatch');
    try {
      const job = makeSessionJob('job-provider-auth-mismatch', workspaceId, portableId, head, {
        provider: 'cursor',
        authMode: 'cloud-provider',
        authSessionId: 'stable-cursor-session',
      });
      vi.mocked(unsealCredentialGrant).mockReturnValue({
        v: 1,
        kind: 'remote-provider-auth',
        provider: 'openai',
        env: { OPENAI_API_KEY: 'secret' },
      });
      claimWith(job, (operation) =>
        operation === 'credential.pull'
          ? {
              grants: [
                {
                  jobId: job.id,
                  attemptId: `att-${job.id}`,
                  fence: 1,
                  targetEnrollmentId: 'enr-1',
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                },
              ],
            }
          : {},
      );

      await handleJobAvailable(job.id);

      expect(probeMock).not.toHaveBeenCalled();
      expect(runTurnMock).not.toHaveBeenCalled();
      const journal = (
        db.prepare('SELECT journal_json FROM mesh_attempts WHERE id = ?').get(`att-${job.id}`) as {
          journal_json: string;
        }
      ).journal_json;
      expect(journal).toContain('provider-auth-grant-provider-mismatch');
      expect(journal).not.toContain('private-token');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('accepts only supported LLMGateway billing modes from a cloud provider grant', async () => {
    const { workspaceId, portableId, repoDir, head } =
      seedSessionWorkspace('provider-auth-gateway');
    try {
      const job = makeSessionJob('job-provider-auth-gateway', workspaceId, portableId, head, {
        provider: 'llmgateway',
        authMode: 'cloud-provider',
        authSessionId: 'stable-gateway-session',
      });
      vi.mocked(unsealCredentialGrant).mockReturnValue({
        v: 1,
        kind: 'remote-provider-auth',
        provider: 'llmgateway',
        env: {
          LLMGATEWAY_API_KEY: 'private-gateway-key',
          LLMGATEWAY_BILLING_MODE: 'devpass',
        },
      });
      claimWith(job, (operation) =>
        operation === 'credential.pull'
          ? {
              grants: [
                {
                  jobId: job.id,
                  attemptId: `att-${job.id}`,
                  fence: 1,
                  targetEnrollmentId: 'enr-1',
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                },
              ],
            }
          : {},
      );

      await handleJobAvailable(job.id);

      expect(runTurnMock.mock.calls[0]?.[0]).toMatchObject({
        provider: 'llmgateway',
        authMode: 'cloud-provider',
        extraEnv: {
          LLMGATEWAY_API_KEY: 'private-gateway-key',
          LLMGATEWAY_BILLING_MODE: 'devpass',
        },
      });
      const journal = (
        db.prepare('SELECT journal_json FROM mesh_attempts WHERE id = ?').get(`att-${job.id}`) as {
          journal_json: string;
        }
      ).journal_json;
      expect(journal).not.toContain('private-gateway-key');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('stops waiting for an API-key grant when the claimed job is cancelled', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('grant-cancel');
    try {
      const job = makeSessionJob('job-grant-cancel', workspaceId, portableId, head, {
        authMode: 'openai-api-key',
      });
      let pulls = 0;
      claimWith(job, (operation) => {
        if (operation === 'credential.pull') {
          pulls += 1;
          return { grants: [] };
        }
        return {};
      });

      const executing = handleJobAvailable(job.id);
      await vi.waitFor(() => expect(pulls).toBeGreaterThanOrEqual(2));
      db.prepare('UPDATE mesh_attempts SET cancel_requested = 1 WHERE id = ?').run(`att-${job.id}`);
      await executing;
      expect(probeMock).not.toHaveBeenCalled();
      expect(runTurnMock).not.toHaveBeenCalled();
      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get(`att-${job.id}`) as { state: string; journal_json: string };
      expect(row.state).toBe('failed');
      expect(row.journal_json).toContain('provider-credential-wait-cancelled');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('waits for a late launch-host Codex auth grant and passes a stable private home to the runner', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('codex-host-auth');
    const userDataDir = mkdtempSync(join(tmpdir(), 'mezair-codex-auth-home-'));
    try {
      configureMeshWorkerContext(() => ({ ...CTX, userDataDir }));
      const job = makeSessionJob('job-codex-host-auth', workspaceId, portableId, head, {
        authMode: 'codex-host-auth',
        authSessionId: 'remote-session-stable',
      });
      const privateAuthJson = '{"tokens":{"access_token":"host-secret"},"accountId":"acct-1"}';
      vi.mocked(unsealCredentialGrant).mockReturnValue({
        v: 1,
        kind: 'remote-codex-host-auth',
        env: {},
        codexAuthJson: privateAuthJson,
      });
      let pulls = 0;
      claimWith(job, (operation) => {
        if (operation === 'credential.pull') {
          pulls += 1;
          return {
            grants:
              pulls >= 3
                ? [
                    {
                      jobId: job.id,
                      attemptId: `att-${job.id}`,
                      fence: 1,
                      targetEnrollmentId: 'enr-1',
                      expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    },
                  ]
                : [],
          };
        }
        return {};
      });

      await handleJobAvailable(job.id);

      expect(pulls).toBeGreaterThanOrEqual(3);
      expect(probeMock).toHaveBeenCalledTimes(1);
      expect(runTurnMock.mock.calls[0]?.[0]).toMatchObject({
        authMode: 'codex-host-auth',
        codexAuthJson: privateAuthJson,
        codexAuthHome: expect.stringMatching(/\/mesh-codex-auth\/[a-f0-9]{64}$/),
      });
      const authHome = runTurnMock.mock.calls[0]?.[0].codexAuthHome;
      expect(authHome).toBeDefined();
      expect(authHome?.startsWith(join(userDataDir, 'mesh-codex-auth'))).toBe(true);
      expect(existsSync(authHome!)).toBe(true);
      const row = db
        .prepare('SELECT journal_json FROM mesh_attempts WHERE id = ?')
        .get(`att-${job.id}`) as { journal_json: string };
      expect(row.journal_json).not.toContain('host-secret');
      expect(row.journal_json).not.toContain(privateAuthJson);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('does not let an API-key credential grant satisfy launch-host Codex auth', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace(
      'codex-host-auth-wrong-kind',
    );
    try {
      const job = makeSessionJob('job-codex-host-auth-wrong-kind', workspaceId, portableId, head, {
        authMode: 'codex-host-auth',
        authSessionId: 'remote-session-wrong-kind',
      });
      vi.mocked(unsealCredentialGrant).mockReturnValue({
        v: 1,
        kind: 'remote-codex-api-key',
        env: { OPENAI_API_KEY: 'api-key-secret' },
      });
      claimWith(
        job,
        (operation) => {
          if (operation === 'credential.pull') {
            return {
              grants: [
                {
                  jobId: job.id,
                  attemptId: `att-${job.id}`,
                  fence: 1,
                  targetEnrollmentId: 'enr-1',
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                },
              ],
            };
          }
          return {};
        },
        { leaseExpiresAt: new Date(Date.now() + 100).toISOString() },
      );

      await handleJobAvailable(job.id);

      expect(probeMock).not.toHaveBeenCalled();
      expect(runTurnMock).not.toHaveBeenCalled();
      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get(`att-${job.id}`) as { state: string; journal_json: string };
      expect(row.state).toBe('failed');
      expect(row.journal_json).toContain('provider-codex-host-auth-grant-not-delivered');
      expect(row.journal_json).not.toContain('api-key-secret');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it.each(['attempt-id', 'expired'] as const)(
    'rejects Codex host-auth grants with an invalid %s before unsealing',
    async (invalidBinding) => {
      const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace(
        `codex-host-auth-${invalidBinding}`,
      );
      try {
        const job = makeSessionJob(
          `job-codex-host-auth-${invalidBinding}`,
          workspaceId,
          portableId,
          head,
          { authMode: 'codex-host-auth', authSessionId: `session-${invalidBinding}` },
        );
        const opened = vi.mocked(unsealCredentialGrant);
        opened.mockClear().mockReturnValue({
          v: 1,
          kind: 'remote-codex-host-auth',
          env: {},
          codexAuthJson: '{"tokens":{}}',
        });
        claimWith(
          job,
          (operation) => {
            if (operation !== 'credential.pull') return {};
            return {
              grants: [
                {
                  jobId: job.id,
                  attemptId: invalidBinding === 'attempt-id' ? `other-${job.id}` : `att-${job.id}`,
                  fence: 1,
                  targetEnrollmentId: 'enr-1',
                  expiresAt:
                    invalidBinding === 'expired'
                      ? new Date(Date.now() - 1_000).toISOString()
                      : new Date(Date.now() + 60_000).toISOString(),
                },
              ],
            };
          },
          { leaseExpiresAt: new Date(Date.now() + 100).toISOString() },
        );

        await handleJobAvailable(job.id);

        expect(opened).not.toHaveBeenCalled();
        expect(probeMock).not.toHaveBeenCalled();
        expect(runTurnMock).not.toHaveBeenCalled();
        const row = db
          .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
          .get(`att-${job.id}`) as { state: string; journal_json: string };
        expect(row.state).toBe('failed');
        expect(row.journal_json).toContain('binding-or-expiry-mismatch');
      } finally {
        rmSync(repoDir, { recursive: true, force: true });
      }
    },
  );

  it('fails before provider probing when a launch-host Codex auth grant is missing', async () => {
    const { workspaceId, portableId, repoDir, head } =
      seedSessionWorkspace('codex-host-auth-missing');
    // Expire the lease at the second pull, independent of checkout latency.
    vi.useFakeTimers({ toFake: ['Date'] });
    const expires = Date.now() + 60_000;
    try {
      const job = makeSessionJob('job-codex-host-auth-missing', workspaceId, portableId, head, {
        authMode: 'codex-host-auth',
        authSessionId: 'remote-session-missing',
      });
      vi.mocked(unsealCredentialGrant).mockReturnValue({
        v: 1,
        kind: 'remote-codex-host-auth',
        env: {},
        codexAuthJson: '{"tokens":{}}',
      });
      let pulls = 0;
      claimWith(
        job,
        (operation) => {
          if (operation === 'credential.pull') {
            pulls += 1;
            if (pulls === 2) vi.setSystemTime(expires + 1);
            return { grants: [] };
          }
          return {};
        },
        { leaseExpiresAt: new Date(expires).toISOString() },
      );

      await handleJobAvailable(job.id);

      expect(pulls).toBeGreaterThanOrEqual(2);
      expect(probeMock).not.toHaveBeenCalled();
      expect(runTurnMock).not.toHaveBeenCalled();
      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get(`att-${job.id}`) as { state: string; journal_json: string };
      expect(row.state).toBe('failed');
      expect(row.journal_json).toContain('provider-codex-host-auth-grant-not-delivered');
    } finally {
      vi.useRealTimers();
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('reuses the same Codex auth home across native follow-up attempts', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace(
      'codex-host-auth-followup',
    );
    const userDataDir = mkdtempSync(join(tmpdir(), 'mezair-codex-auth-followup-'));
    try {
      configureMeshWorkerContext(() => ({ ...CTX, userDataDir }));
      const stableSessionId = 'remote-followup-session';
      const authJson = '{"tokens":{"access_token":"session-secret"},"accountId":"acct-1"}';
      vi.mocked(unsealCredentialGrant).mockReturnValue({
        v: 1,
        kind: 'remote-codex-host-auth',
        env: {},
        codexAuthJson: authJson,
      });
      const firstJob = makeSessionJob(
        'job-codex-host-auth-followup-a',
        workspaceId,
        portableId,
        head,
        {
          authMode: 'codex-host-auth',
          authSessionId: stableSessionId,
        },
      );
      claimWith(firstJob, (operation) =>
        operation === 'credential.pull'
          ? {
              grants: [
                {
                  jobId: firstJob.id,
                  attemptId: `att-${firstJob.id}`,
                  fence: 1,
                  targetEnrollmentId: 'enr-1',
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                },
              ],
            }
          : {},
      );
      await handleJobAvailable(firstJob.id);
      const firstHome = runTurnMock.mock.calls[0]?.[0].codexAuthHome;

      const secondJob = makeSessionJob(
        'job-codex-host-auth-followup-b',
        workspaceId,
        portableId,
        head,
        {
          authMode: 'codex-host-auth',
          authSessionId: stableSessionId,
          resumeThreadId: 'thr-mock',
        },
      );
      claimWith(secondJob, (operation) =>
        operation === 'credential.pull'
          ? {
              grants: [
                {
                  jobId: secondJob.id,
                  attemptId: `att-${secondJob.id}`,
                  fence: 1,
                  targetEnrollmentId: 'enr-1',
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                },
              ],
            }
          : {},
      );
      await handleJobAvailable(secondJob.id);
      const secondSpec = runTurnMock.mock.calls[1]?.[0];

      expect(firstHome).toBeDefined();
      expect(secondSpec?.codexAuthHome).toBe(firstHome);
      expect(secondSpec?.resumeThreadId).toBe('thr-mock');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('refuses a second spawn when a prior attempt journaled spawn without a thread', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('orphan');
    try {
      insertPriorAttempt('job-sess', [{ event: 'provider-spawn', detail: {} }]);
      const job = makeSessionJob('job-sess', workspaceId, portableId, head);
      claimWith(job);
      await handleJobAvailable('job-sess');

      expect(runTurnMock).not.toHaveBeenCalled();
      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-sess') as { state: string; journal_json: string };
      expect(row.state).toBe('failed');
      expect(row.journal_json).toContain('prior-spawn-unresolved');
      const report = rpcCalls.find((c) => c.operation === 'attempt.report');
      expect((report!.params as { outcome: string }).outcome).toBe('failed');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('resumes the provider thread recorded by a prior attempt', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('resume');
    try {
      insertPriorAttempt('job-sess', [
        { event: 'provider-spawn', detail: {} },
        { event: 'provider-thread', detail: { threadId: 'thr-9' } },
      ]);
      const job = makeSessionJob('job-sess', workspaceId, portableId, head);
      claimWith(job);
      await handleJobAvailable('job-sess');

      const spec = runTurnMock.mock.calls[0]?.[0];
      expect(spec?.resumeThreadId).toBe('thr-9');
      const row = db
        .prepare('SELECT state FROM mesh_attempts WHERE id = ?')
        .get('att-job-sess') as { state: string };
      expect(row.state).toBe('completed');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('fails closed when the installed CLI is below the pinned minimum', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('clipin');
    try {
      const job = makeSessionJob('job-sess', workspaceId, portableId, head, {
        cliMinVersion: '99.0.0',
      });
      claimWith(job);
      await handleJobAvailable('job-sess');

      expect(runTurnMock).not.toHaveBeenCalled();
      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-sess') as { state: string; journal_json: string };
      expect(row.state).toBe('failed');
      expect(row.journal_json).toContain('cli-version-pin-violation');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('fails workspace-not-prepared when an unmapped repo has no managed checkout', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('unmapped', false);
    try {
      const job = makeSessionJob('job-sess', workspaceId, portableId, head);
      claimWith(job);
      await handleJobAvailable('job-sess');

      expect(runTurnMock).not.toHaveBeenCalled();
      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-sess') as { state: string; journal_json: string };
      expect(row.state).toBe('failed');
      expect(row.journal_json).toContain('workspace-not-prepared');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('activates a transferred handoff and records local ownership', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('ho');
    const extraRepos: Array<{ portableId: string; repoDir: string; head: string }> = [];
    try {
      for (const suffix of ['ho-extra-a', 'ho-extra-b']) {
        const extraDir = mkdtempSync(join(tmpdir(), `mezair-mesh-sess-${suffix}-`));
        execFileSync('git', ['init'], { cwd: extraDir });
        execFileSync(
          'git',
          ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'],
          { cwd: extraDir },
        );
        const extraHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: extraDir })
          .toString()
          .trim();
        const extraPortableId = `p-${suffix}`;
        db.prepare(
          `INSERT INTO repos (id, name, path, status, created_at, updated_at)
           VALUES (?, 'repo', ?, 'connected', datetime('now'), datetime('now'))`,
        ).run(`repo-${suffix}`, extraDir);
        db.prepare(
          `INSERT INTO workspace_repo_definitions
           (workspace_id, portable_id, name, mapped_repo_id, created_at, updated_at)
           VALUES (?, ?, 'repo', ?, datetime('now'), datetime('now'))`,
        ).run(workspaceId, extraPortableId, `repo-${suffix}`);
        extraRepos.push({ portableId: extraPortableId, repoDir: extraDir, head: extraHead });
      }
      const job = makeSessionJob('job-sess', workspaceId, portableId, head, {
        handoffId: 'ho-1',
        handoffCheckpoint: {
          sessionId: 'sess-logical',
          schemaVersion: 1,
          sourceGeneration: 1,
          // Source session pin order differs from the workspace manifest,
          // and the source only used a subset of the workspace repositories.
          repositories: [
            { repositoryId: extraRepos[0]!.portableId, commit: extraRepos[0]!.head },
            { repositoryId: portableId, commit: head },
          ],
          provider: 'codex',
          model: 'gpt-5',
          summary: 'private cloud checkpoint',
          artifactRefs: [],
          unresolvedApprovals: [],
        },
      });
      job.inputManifest.repositories = [
        { repositoryId: portableId, commit: head },
        ...extraRepos.map(({ portableId: repositoryId, head: commit }) => ({
          repositoryId,
          commit,
        })),
      ];
      const handoff: Record<string, unknown> = {
        id: 'ho-1',
        sessionId: 'sess-logical',
        state: 'ownership-transferred',
        sourceEnrollmentId: 'enr-source',
        targetEnrollmentId: 'enr-1',
        sourceGeneration: 1,
        targetGeneration: 2,
        // Cloud ephemeral workers do not receive the account data key.
        // The checkpoint must come from the task-key sealed private inputs.
        checkpoint: null,
        cancelledFrom: null,
        cancelReason: null,
        createdAt: '',
        updatedAt: '',
      };
      rpcHandler = (op, rawParams) => {
        const params = rawParams as Record<string, unknown>;
        if (op === 'job.claim') {
          return { job, attempt: makeAttempt(job.id), fence: 1, manifest: job.inputManifest };
        }
        if (op === 'attempt.report') return { status: 'applied' };
        if (op === 'handoff.get') return { handoff };
        if (op === 'handoff.advance') {
          handoff['state'] = params['to'];
          return { handoff };
        }
        return {};
      };
      await handleJobAvailable('job-sess');

      // The executor advanced ownership-transferred → target-activating → completed.
      const advances = rpcCalls
        .filter((c) => c.operation === 'handoff.advance')
        .map((c) => (c.params as { to: string }).to);
      expect(advances).toEqual(['target-activating', 'completed']);

      // The continuation prompt carries the checkpoint summary.
      const spec = runTurnMock.mock.calls[0]?.[0];
      expect(spec?.prompt).toContain('private cloud checkpoint');
      expect(spec?.prompt).toContain('do the thing');

      // Local ownership mirror now shows this device owning generation 2.
      const ownership = db
        .prepare('SELECT generation, state FROM mesh_session_ownership WHERE session_id = ?')
        .get('sess-logical') as { generation: number; state: string };
      expect(ownership).toEqual({ generation: 2, state: 'owned' });

      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-sess') as { state: string; journal_json: string };
      expect(row.state).toBe('completed');
      expect(row.journal_json).toContain('handoff-activating');
      expect(row.journal_json).toContain('handoff-completed');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      for (const extra of extraRepos) rmSync(extra.repoDir, { recursive: true, force: true });
    }
  });

  it('fails closed when the handoff has not transferred ownership', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('ho-gate');
    try {
      const job = makeSessionJob('job-sess', workspaceId, portableId, head, {
        handoffId: 'ho-2',
      });
      rpcHandler = (op) => {
        if (op === 'job.claim') {
          return { job, attempt: makeAttempt(job.id), fence: 1, manifest: job.inputManifest };
        }
        if (op === 'attempt.report') return { status: 'applied' };
        if (op === 'handoff.get') {
          return {
            handoff: {
              id: 'ho-2',
              sessionId: 'sess-x',
              state: 'source-quiescing',
              sourceEnrollmentId: 'enr-source',
              targetEnrollmentId: 'enr-1',
              sourceGeneration: 1,
              targetGeneration: null,
              checkpoint: null,
              cancelledFrom: null,
              cancelReason: null,
              createdAt: '',
              updatedAt: '',
            },
          };
        }
        return {};
      };
      await handleJobAvailable('job-sess');

      expect(runTurnMock).not.toHaveBeenCalled();
      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-sess') as { state: string; journal_json: string };
      expect(row.state).toBe('failed');
      expect(row.journal_json).toContain('handoff-not-transferred');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('keeps target ownership and allows a fresh checkpoint retry after activation fails', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('ho-fail');
    try {
      let job = makeSessionJob('job-sess', workspaceId, portableId, head, {
        handoffId: 'ho-3',
      });
      let turn = 0;
      const handoff: Record<string, unknown> = {
        id: 'ho-3',
        sessionId: 'sess-y',
        state: 'ownership-transferred',
        sourceEnrollmentId: 'enr-source',
        targetEnrollmentId: 'enr-1',
        sourceGeneration: 1,
        targetGeneration: 2,
        checkpoint: null,
        cancelledFrom: null,
        cancelReason: null,
        createdAt: '',
        updatedAt: '',
      };
      runTurnMock.mockImplementation(async (spec, hooks) => {
        turn += 1;
        hooks.onThreadStarted(turn === 1 ? 'thr-failed' : 'thr-retry');
        if (turn === 1) {
          writeFileSync(join(repoDir, 'partial-work.txt'), 'preserved for retry');
          execFileSync('git', ['add', 'partial-work.txt'], { cwd: repoDir });
          execFileSync(
            'git',
            ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'partial provider work'],
            { cwd: repoDir },
          );
        }
        return {
          providerThreadId: spec.resumeThreadId ?? (turn === 1 ? 'thr-failed' : 'thr-retry'),
          turnId: `turn-${turn}`,
          turnStatus: turn === 1 ? ('failed' as const) : ('completed' as const),
          cliVersion: '0.44.0',
          cancelled: false,
          assistantOutput: 'answer',
          resumeHandle: turn === 1 ? 'thr-failed' : 'thr-retry',
        };
      });
      rpcHandler = (op, rawParams) => {
        const params = rawParams as Record<string, unknown>;
        if (op === 'job.claim') {
          return { job, attempt: makeAttempt(job.id), fence: 1, manifest: job.inputManifest };
        }
        if (op === 'attempt.report') return { status: 'applied' };
        if (op === 'handoff.get') return { handoff };
        if (op === 'handoff.advance') {
          handoff['state'] = params['to'];
          return { handoff };
        }
        return {};
      };
      await handleJobAvailable('job-sess');

      const advances = rpcCalls
        .filter((c) => c.operation === 'handoff.advance')
        .map((c) => (c.params as { to: string }).to);
      expect(advances).toEqual(['target-activating']);
      const row = db
        .prepare('SELECT state FROM mesh_attempts WHERE id = ?')
        .get('att-job-sess') as { state: string };
      expect(row.state).toBe('failed');
      // The target ownership mirror is durable before provider startup.
      const ownership = db
        .prepare(
          'SELECT state, generation, owner_enrollment_id FROM mesh_session_ownership WHERE session_id = ?',
        )
        .get('sess-y') as { state: string; generation: number; owner_enrollment_id: string };
      expect(ownership).toEqual({ state: 'owned', generation: 2, owner_enrollment_id: 'enr-1' });

      const partialHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir })
        .toString()
        .trim();
      expect(partialHead).not.toBe(head);
      job = makeSessionJob('job-sess-retry', workspaceId, portableId, head, {
        handoffId: 'ho-3',
      });
      rpcHandler = (op, rawParams) => {
        const params = rawParams as Record<string, unknown>;
        if (op === 'job.claim') {
          return { job, attempt: makeAttempt(job.id), fence: 1, manifest: job.inputManifest };
        }
        if (op === 'attempt.report') return { status: 'applied' };
        if (op === 'handoff.get') return { handoff };
        if (op === 'handoff.advance') {
          handoff['state'] = params['to'];
          return { handoff };
        }
        return {};
      };
      await handleJobAvailable(job.id);
      expect(runTurnMock).toHaveBeenCalledTimes(2);
      expect(runTurnMock.mock.calls[1]?.[0]).toMatchObject({ cwd: repoDir });
      expect(runTurnMock.mock.calls[1]?.[0].resumeThreadId).toBeUndefined();
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir }).toString().trim()).toBe(
        partialHead,
      );
      expect(readFileSync(join(repoDir, 'partial-work.txt'), 'utf8')).toBe('preserved for retry');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('pins commits, provider, model, and inputs in the created job manifest', async () => {
    const { workspaceId, portableId, repoDir, head } = seedSessionWorkspace('create');
    try {
      rpcHandler = (op) =>
        op === 'job.create' ? { job: { id: 'job-s', kind: 'start-session' } } : {};
      const job = await createStartSessionJob({
        requestId: 'req-s',
        workspaceId,
        prompt: 'review the diff',
        targetEnrollmentId: 'enr-9',
        provider: 'codex',
        model: 'gpt-5',
        cliMinVersion: '0.40.0',
        turnTimeoutMs: 120_000,
      });
      expect(job.id).toBe('job-s');
      const create = rpcCalls.find((c) => c.operation === 'job.create');
      const params = create!.params as {
        kind: string;
        inputManifest: {
          workspaceDefinitionRevision: string;
          repositories: Array<{ repositoryId: string; commit: string }>;
          provider: string;
          model: string;
          inputs: Record<string, unknown>;
        };
      };
      expect(params.kind).toBe('start-session');
      expect(params.inputManifest.workspaceDefinitionRevision).toBe(
        workspaceDefinitionRevision(workspaceId),
      );
      expect(params.inputManifest.repositories).toEqual([
        { repositoryId: portableId, commit: head },
      ]);
      expect(params.inputManifest.provider).toBe('codex');
      expect(params.inputManifest.model).toBe('gpt-5');
      // Disclosure: the public manifest carries only allowlisted routing
      // keys — the prompt and execution context seal under the job TCK.
      expect(Object.keys(params.inputManifest.inputs)).toEqual(['workspaceId']);
      const sealed = (params as { sealedInputs?: { enc: string; nonce: string; ct: string } })
        .sealedInputs;
      expect(sealed?.enc).toBe('aes-256-gcm');
      const taskKey = taskKeyFor(SCOPE, 'req:req-s');
      expect(taskKey).not.toBeNull();
      const opened = unsealTaskInputs(SCOPE, 'req-s', taskKey!, sealed);
      expect(opened['cliMinVersion']).toBe('0.40.0');
      expect(opened['turnTimeoutMs']).toBe(120_000);
      expect(opened['prompt']).toBe('review the diff');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});

describe('code-task executor (FLOW-01)', () => {
  let userDataDir = '';

  function seedTaskWorkspace(suffix: string): {
    workspaceId: string;
    portableId: string;
    repoDir: string;
    head: string;
  } {
    const repoDir = mkdtempSync(join(tmpdir(), `mezair-mesh-task-${suffix}-`));
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'],
      { cwd: repoDir },
    );
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir }).toString().trim();
    const workspaceId = `w-task-${suffix}`;
    const portableId = `p-${suffix}`;
    db.prepare(
      `INSERT INTO repos (id, name, path, status, created_at, updated_at)
       VALUES (?, 'repo', ?, 'connected', datetime('now'), datetime('now'))`,
    ).run(`repo-task-${suffix}`, repoDir);
    db.prepare(
      `INSERT INTO workspaces (id, name, created_at, updated_at)
       VALUES (?, 'W', datetime('now'), datetime('now'))`,
    ).run(workspaceId);
    db.prepare(
      `INSERT INTO workspace_repo_definitions
       (workspace_id, portable_id, name, mapped_repo_id, created_at, updated_at)
       VALUES (?, ?, 'repo', ?, datetime('now'), datetime('now'))`,
    ).run(workspaceId, portableId, `repo-task-${suffix}`);
    return { workspaceId, portableId, repoDir, head };
  }

  function makeCodeTaskJob(
    id: string,
    workspaceId: string,
    portableId: string,
    commit: string,
    inputs: Record<string, unknown> = {},
  ): MeshJob {
    const job = makeJob(id, 'code-task');
    job.inputManifest = {
      workspaceDefinitionRevision: workspaceDefinitionRevision(workspaceId)!,
      repositories: [{ repositoryId: portableId, commit }],
      bootstrapDigest: 'none',
      provider: 'codex',
      model: 'gpt-5',
      configVersions: {},
      inputs: { workspaceId, prompt: 'implement the thing', ...inputs },
    };
    return job;
  }

  function claimWith(job: MeshJob): void {
    rpcHandler = (op) => {
      if (op === 'job.claim') {
        return {
          job,
          attempt: makeAttempt(job.id),
          fence: 1,
          manifest: job.inputManifest,
        };
      }
      if (op === 'attempt.report') {
        return { status: 'applied' };
      }
      return {};
    };
  }

  beforeEach(async () => {
    db.exec('DELETE FROM mesh_session_ownership; DELETE FROM mesh_handoff_journal;');
    userDataDir = mkdtempSync(join(tmpdir(), 'mezair-mesh-udata-'));
    configureMeshWorkerContext(() => ({ ...CTX, userDataDir }));
    probeMock.mockReset().mockResolvedValue('0.44.0');
    runTurnMock.mockReset();
    runTurnMock.mockImplementation(async (_spec: RemoteSessionSpec, hooks: RemoteSessionHooks) => {
      hooks.onThreadStarted('thr-mock');
      return {
        providerThreadId: 'thr-mock',
        turnId: 'turn-1',
        turnStatus: 'completed' as const,
        cliVersion: '0.44.0',
        cancelled: false,
        assistantOutput: 'answer',
        resumeHandle: 'thr-mock',
      };
    });
    rpcHandler = (op) =>
      op === 'worker.connect'
        ? {
            workerIncarnation: 'inc-1',
            leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
          }
        : {};
    await setMeshWorkerEnabled(true);
    rpcCalls.length = 0;
  });

  async function captureReviewCandidate(
    repoDir: string,
    repositoryId: string,
  ): Promise<{
    baseCommit: string;
    candidate: Awaited<ReturnType<typeof captureRemoteReviewCandidate>>;
  }> {
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    writeFileSync(join(repoDir, 'src', 'review.ts'), 'export const review = "base";\n');
    execFileSync('git', ['add', 'src/review.ts'], { cwd: repoDir });
    execFileSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'review base'],
      { cwd: repoDir },
    );
    const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir })
      .toString()
      .trim();
    writeFileSync(
      join(repoDir, 'src', 'review.ts'),
      'export const review = "candidate-only-source-marker";\n',
    );
    const candidate = await captureRemoteReviewCandidate({
      repositoryId,
      repositoryPath: repoDir,
      selectedPaths: ['src/review.ts'],
      baseCommit,
    });
    return { baseCommit, candidate };
  }

  it('captures a backend binding only from a reviewed requirements-capable descriptor', () => {
    resetRemoteReviewBackendFixture([]);
    expect(() => captureRemoteReviewBackendBinding()).toThrow(
      'remote-review-backend-binding-invalid',
    );
    resetRemoteReviewBackendFixture();
    expect(captureRemoteReviewBackendBinding()).toEqual({
      backendId: 'backend-1',
      baseUrl: 'https://backend.test/',
      apiUrl: 'https://backend.test/v1',
      accountId: 'account-1',
      datasetEpoch: '1',
    });
  });

  it('keeps the named Mac and simulator constraints on the sealed workflow job', async () => {
    const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace('simulator');
    try {
      const baseJob = makeCodeTaskJob('simulator', workspaceId, portableId, head);
      const request = await workflowNodeJobRequest({
        dispatchId: 'disp-simulator',
        runId: 'run-simulator',
        nodeId: 'simulator',
        workspaceId,
        prompt: 'Run a simulator test',
        permissionMode: 'on-request',
        pinnedManifest: { ...baseJob.inputManifest, inputs: { workspaceId } },
        requestedTarget: {
          kind: 'device',
          enrollmentId: 'named-mac',
          requirements: { os: 'darwin', capabilities: ['workflow-node', 'ios-simulator'] },
        },
      }).build();
      const prepared = prepareSealedJob(request);
      expect(prepared.requestedTarget).toEqual({
        kind: 'device',
        enrollmentId: 'named-mac',
        requirements: {
          os: 'darwin',
          capabilities: ['workflow-node', 'ios-simulator', 'sealed-results-only/v1'],
        },
      });
      expect(prepared.inputManifest.repositories).toEqual([
        { repositoryId: portableId, commit: head },
      ]);
      expect(JSON.stringify(prepared.inputManifest)).not.toContain('Run a simulator test');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('seals candidate bytes, adds the worker capability requirement, and enforces both size bounds', async () => {
    const { workspaceId, portableId, repoDir } = seedTaskWorkspace('review-sealed');
    try {
      const backendBinding = captureRemoteReviewBackendBinding();
      const { baseCommit, candidate } = await captureReviewCandidate(repoDir, portableId);
      const baseJob = makeCodeTaskJob('job-review-sealed', workspaceId, portableId, baseCommit);
      const requestBuilder = workflowNodeJobRequest({
        dispatchId: 'disp-review-sealed',
        runId: 'run-review-sealed',
        nodeId: 'review',
        workspaceId,
        prompt: 'Review the selected source snapshot.',
        permissionMode: 'read-only',
        sandbox: 'read-only',
        pinnedManifest: { ...baseJob.inputManifest, inputs: { workspaceId } },
        requestedTarget: {
          kind: 'device',
          enrollmentId: 'enr-1',
          requirements: { capabilities: ['workflow-node'] },
        },
        remoteReviewCandidates: [candidate],
      });
      const request = await requestBuilder.build();
      expect(() => prepareSealedJob(request)).toThrow('remote-review-backend-binding-required');
      expect(taskKeyFor(SCOPE, `req:${request.requestId}`)).toBeNull();
      expect(request.requestedTarget.requirements?.capabilities).toEqual([
        'workflow-node',
        'remote-review-candidate/v1',
      ]);
      const prepared = prepareSealedJob(request, backendBinding);
      expect(prepared.requestedTarget.requirements?.capabilities).toEqual([
        'workflow-node',
        'remote-review-candidate/v1',
        'sealed-results-only/v1',
      ]);
      expect(Buffer.byteLength(JSON.stringify(prepared.sealedInputs), 'utf8')).toBeLessThanOrEqual(
        512 * 1024,
      );
      expect(prepared.inputManifest.inputs).toEqual({ workspaceId });
      expect(JSON.stringify(prepared.inputManifest)).not.toContain('candidate-only-source-marker');

      const taskKey = taskKeyFor(SCOPE, `req:${request.requestId}`);
      expect(taskKey).not.toBeNull();
      const opened = unsealTaskInputs(SCOPE, request.requestId, taskKey!, prepared.sealedInputs);
      expect(opened['remoteReviewCandidates']).toEqual([candidate]);
      expect(JSON.stringify(opened['remoteReviewCandidates'])).toContain(
        'candidate-only-source-marker',
      );

      expect(() =>
        prepareSealedJob(
          {
            ...request,
            privateInputs: { ...request.privateInputs, prompt: 'x'.repeat(450 * 1024) },
          },
          backendBinding,
        ),
      ).toThrow('remote-review-candidate-sealed-inputs-too-large');
      expect(() =>
        prepareSealedJob(
          {
            ...request,
            resultRecipients: ['x'.repeat(650 * 1024)],
          },
          backendBinding,
        ),
      ).toThrow('remote-review-candidate-rpc-body-too-large');
      expect(() =>
        prepareSealedJob(
          {
            ...request,
            requestedTarget: { kind: 'device', enrollmentId: 'enr-1' },
          },
          backendBinding,
        ),
      ).toThrow('remote-review-candidate-capability-unsupported');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('materializes a sealed review candidate before a read-only provider turn and reports its exact base', async () => {
    const {
      workspaceId,
      portableId,
      repoDir,
      head: initialHead,
    } = seedTaskWorkspace('review-execution');
    try {
      const backendBinding = captureRemoteReviewBackendBinding();
      const { baseCommit, candidate } = await captureReviewCandidate(repoDir, portableId);
      const baseJob = makeCodeTaskJob('job-review-execution', workspaceId, portableId, baseCommit);
      const request = await workflowNodeJobRequest({
        dispatchId: 'disp-review-execution',
        runId: 'run-review-execution',
        nodeId: 'review',
        workspaceId,
        prompt: 'Review the candidate source snapshot.',
        permissionMode: 'read-only',
        sandbox: 'read-only',
        pinnedManifest: { ...baseJob.inputManifest, inputs: { workspaceId } },
        requestedTarget: { kind: 'device', enrollmentId: 'enr-1' },
        remoteReviewCandidates: [candidate],
      }).build();
      const prepared = prepareSealedJob(request, backendBinding);
      const job: MeshJob = {
        ...baseJob,
        kind: 'workflow-node',
        requestId: prepared.requestId,
        requestedTarget: prepared.requestedTarget,
        inputManifest: prepared.inputManifest,
        sealedInputs: prepared.sealedInputs,
      };
      const taskKey = taskKeyFor(SCOPE, `req:${prepared.requestId}`);
      expect(taskKey).not.toBeNull();
      // Mirrors successful taskkey delivery from the source after job.create.
      storeTaskKey(SCOPE, job.id, taskKey!);
      runTurnMock.mockImplementation(async (spec: RemoteSessionSpec, hooks: RemoteSessionHooks) => {
        hooks.onThreadStarted('thr-review');
        expect(spec.permissionMode).toBe('read-only');
        expect(spec.sandbox).toBe('read-only');
        expect(readFileSync(join(spec.cwd, 'src', 'review.ts'), 'utf8')).toContain(
          'candidate-only-source-marker',
        );
        return {
          providerThreadId: 'thr-review',
          turnId: 'turn-review',
          turnStatus: 'completed',
          cliVersion: '0.44.0',
          cancelled: false,
          assistantOutput: 'reviewed',
          resumeHandle: 'thr-review',
        };
      });
      claimWith(job);
      await handleJobAvailable(job.id);

      const row = db
        .prepare('SELECT state, result_json, journal_json FROM mesh_attempts WHERE id = ?')
        .get(`att-${job.id}`) as { state: string; result_json: string; journal_json: string };
      const result = JSON.parse(row.result_json) as {
        resultManifest: {
          repositories: Array<{ baseCommit: string; resultCommit: string; changed: boolean }>;
        };
      };
      expect(row.journal_json).toContain('review-candidate-materialized');
      expect(row.state).toBe('completed');
      expect(runTurnMock).toHaveBeenCalledOnce();
      expect(result.resultManifest.repositories[0]).toEqual({
        repositoryId: portableId,
        baseCommit: candidate.candidateCommit,
        resultCommit: candidate.candidateCommit,
        branch: `mesh/attempt/att-${job.id}`,
        changed: false,
      });
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir }).toString().trim()).toBe(
        baseCommit,
      );
      expect(execFileSync('git', ['status', '--porcelain'], { cwd: repoDir }).toString()).toBe(
        ' M src/review.ts\n',
      );
      expect(initialHead).not.toBe(baseCommit);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('rejects an approval replay after the active backend changes without resealing the request', async () => {
    const { workspaceId, portableId, repoDir } = seedTaskWorkspace('review-backend-switch');
    try {
      const binding = captureRemoteReviewBackendBinding();
      const { baseCommit, candidate } = await captureReviewCandidate(repoDir, portableId);
      const baseJob = makeCodeTaskJob(
        'job-review-backend-switch',
        workspaceId,
        portableId,
        baseCommit,
      );
      const request = await workflowNodeJobRequest({
        dispatchId: 'disp-review-backend-switch',
        runId: 'run-review-backend-switch',
        nodeId: 'review',
        workspaceId,
        prompt: 'Review this snapshot.',
        permissionMode: 'read-only',
        sandbox: 'read-only',
        pinnedManifest: { ...baseJob.inputManifest, inputs: { workspaceId } },
        requestedTarget: { kind: 'device', enrollmentId: 'enr-1' },
        remoteReviewCandidates: [candidate],
      }).build();
      const prepared = prepareSealedJob(request, binding);
      const frozen = {
        requestId: prepared.requestId,
        payloadHash: prepared.payloadHash,
        sealedInputs: prepared.sealedInputs,
      };

      configureMeshWorkerContext(() => ({
        ...CTX,
        scope: { ...SCOPE, backendId: 'backend-switched' },
      }));
      await expect(submitPreparedJob(prepared, binding)).rejects.toThrow(
        'remote-review-backend-binding-invalid',
      );
      expect(rpcCalls.some((call) => call.operation === 'job.create')).toBe(false);

      configureMeshWorkerContext(() => CTX);
      remoteReviewBackendState.onDiscover = () =>
        configureMeshWorkerContext(() => ({
          ...CTX,
          scope: { ...SCOPE, accountId: 'account-switched' },
        }));
      await expect(submitPreparedJob(prepared, binding)).rejects.toThrow(
        'remote-review-backend-binding-invalid',
      );
      expect(rpcCalls.some((call) => call.operation === 'job.create')).toBe(false);

      remoteReviewBackendState.onDiscover = undefined;
      configureMeshWorkerContext(() => CTX);
      rpcHandler = (operation) =>
        operation === 'job.create'
          ? {
              job: {
                id: 'job-review-backend-switch',
                requestId: prepared.requestId,
                keyDelivery: 'none',
              },
            }
          : {};
      await assertRemoteReviewBackendBinding(binding);
      await submitPreparedJob(prepared, binding);
      const created = rpcCalls.find((call) => call.operation === 'job.create')?.params;
      expect(created).toEqual(prepared);
      expect(prepared).toMatchObject(frozen);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('rejects refreshed backend capability loss before job.create', async () => {
    const { workspaceId, portableId, repoDir } = seedTaskWorkspace('review-feature-loss');
    try {
      const binding = captureRemoteReviewBackendBinding();
      const { baseCommit, candidate } = await captureReviewCandidate(repoDir, portableId);
      const baseJob = makeCodeTaskJob(
        'job-review-feature-loss',
        workspaceId,
        portableId,
        baseCommit,
      );
      const request = await workflowNodeJobRequest({
        dispatchId: 'disp-review-feature-loss',
        runId: 'run-review-feature-loss',
        nodeId: 'review',
        workspaceId,
        prompt: 'Review this snapshot.',
        permissionMode: 'read-only',
        sandbox: 'read-only',
        pinnedManifest: { ...baseJob.inputManifest, inputs: { workspaceId } },
        requestedTarget: { kind: 'device', enrollmentId: 'enr-1' },
        remoteReviewCandidates: [candidate],
      }).build();
      const prepared = prepareSealedJob(request, binding);
      const discovered = remoteReviewBackendState.discoveredBackend as {
        descriptor: { features?: string[] };
        [key: string]: unknown;
      };
      remoteReviewBackendState.discoveredBackend = {
        ...discovered,
        descriptor: { ...discovered.descriptor, features: [] },
      };

      await expect(submitPreparedJob(prepared, binding)).rejects.toThrow(
        'remote-review-backend-binding-invalid',
      );
      expect(rpcCalls.some((call) => call.operation === 'job.create')).toBe(false);
      expect(taskKeyFor(SCOPE, `req:${request.requestId}`)).not.toBeNull();
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it.each(['full-access', 'on-request'] as const)(
    'bootstraps ordinary and shell commands under %s authorization',
    async (permissionMode) => {
      const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace(
        `bootstrap-${permissionMode}`,
      );
      const recipe = {
        schemaVersion: 1 as const,
        steps: [
          {
            id: 'argv',
            kind: 'command' as const,
            workingDirectory: '.',
            argv: ['sh', '-c', 'printf argv > bootstrap-argv'],
            timeoutMs: 5_000,
            envNames: [],
            retry: 'safe' as const,
          },
          {
            id: 'shell',
            kind: 'command' as const,
            workingDirectory: '.',
            shell: 'printf shell > bootstrap-shell',
            timeoutMs: 5_000,
            envNames: [],
            retry: 'safe' as const,
          },
        ],
      };
      try {
        await setMeshMaximumPermissionMode(permissionMode);
        setWorkspaceBootstrap(workspaceId, recipe);
        const job = makeCodeTaskJob('job-bootstrap', workspaceId, portableId, head, {
          permissionMode,
        });
        job.kind = 'prepare-workspace';
        job.inputManifest.bootstrapDigest = computeBootstrapDigest({
          recipe,
          repositoryCommits: { [portableId]: head },
          executionPolicy: bootstrapManifestPolicy(),
        });
        storeTaskKey(SCOPE, job.id, Buffer.alloc(32, 9));
        claimWith(job);
        const previous = rpcHandler;
        let request: { actionDigest: string; sealedDetails: unknown } | undefined;
        configureMeshWorkerContext(() => ({
          ...CTX,
          userDataDir,
          sendFrame: (frame) => {
            const activity = frame as {
              type: string;
              streamId: string;
              payload: { kind: string; text: string };
            };
            if (
              activity.type === 'activity' &&
              activity.streamId === 'control' &&
              activity.payload.kind === 'status'
            )
              request = JSON.parse(activity.payload.text);
          },
        }));
        rpcHandler = (operation, params) =>
          operation === 'approval.get' && request !== undefined
            ? {
                jobState: 'running',
                activeAttempt: makeAttempt(job.id),
                workerLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
                approvals: [
                  {
                    id: 'approved-bootstrap',
                    jobId: job.id,
                    attemptId: 'att-job-bootstrap',
                    generation: 1,
                    sealedDetails: request.sealedDetails,
                    actionDigest: request.actionDigest,
                    state: 'approved',
                  },
                ],
              }
            : previous(operation, params);
        await handleJobAvailable(job.id);
        expect(
          db.prepare('SELECT state FROM mesh_attempts WHERE id = ?').get('att-job-bootstrap'),
        ).toEqual({ state: 'completed' });
        expect(existsSync(join(repoDir, 'bootstrap-argv'))).toBe(true);
        expect(existsSync(join(repoDir, 'bootstrap-shell'))).toBe(true);
        if (permissionMode === 'on-request') {
          expect(request).toBeDefined();
          expect(JSON.stringify(request)).not.toContain('printf');
          expect(
            unsealTaskResult(
              SCOPE,
              job.id,
              'att-job-bootstrap',
              Buffer.alloc(32, 9),
              request!.sealedDetails,
            ),
          ).toMatchObject({
            actionDigest: request!.actionDigest,
            details: expect.stringContaining('printf shell'),
          });
        } else expect(request).toBeUndefined();
      } finally {
        rmSync(repoDir, { recursive: true, force: true });
      }
    },
  );

  it('publishes cancellation before reporting a provider stopped by a ceiling downgrade', async () => {
    const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace('ceiling-stop');
    try {
      await setMeshMaximumPermissionMode('full-access');
      const job = makeCodeTaskJob('job-stop', workspaceId, portableId, head, {
        permissionMode: 'full-access',
      });
      claimWith(job);
      runTurnMock.mockImplementation(async () => {
        await setMeshMaximumPermissionMode('read-only');
        return {
          providerThreadId: 'thread-stop',
          turnId: null,
          turnStatus: 'interrupted',
          cliVersion: '0.44.0',
          cancelled: true,
          assistantOutput: '',
          resumeHandle: null,
        };
      });
      await handleJobAvailable(job.id);
      const cancellation = rpcCalls.findIndex((call) => call.operation === 'job.cancel');
      const report = rpcCalls.findIndex((call) => call.operation === 'attempt.report');
      expect(cancellation).toBeGreaterThanOrEqual(0);
      expect(report).toBeGreaterThan(cancellation);
      expect(
        db.prepare('SELECT state FROM mesh_attempts WHERE id = ?').get('att-job-stop'),
      ).toEqual({ state: 'cancelled' });
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('runs on the source pin even when the worker has a different branch and staged and unstaged edits', async () => {
    const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace('branch');
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' }).trim();
    try {
      git('switch', '-c', 'my-branch');
      writeFileSync(join(repoDir, 'mine.txt'), 'committed');
      git('add', '.');
      git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'local change');
      const tip = git('rev-parse', 'HEAD');
      writeFileSync(join(repoDir, 'mine.txt'), 'staged');
      git('add', '.');
      writeFileSync(join(repoDir, 'mine.txt'), 'unstaged');
      const job = makeCodeTaskJob('job-branch', workspaceId, portableId, head);
      claimWith(job);
      await handleJobAvailable(job.id);
      expect(runTurnMock).toHaveBeenCalledOnce();
      const cwd = runTurnMock.mock.calls[0][0].cwd;
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()).toBe(
        head,
      );
      expect(existsSync(join(cwd, 'mine.txt'))).toBe(false);
      expect(git('branch', '--show-current')).toBe('my-branch');
      expect(git('rev-parse', 'HEAD')).toBe(tip);
      expect(git('show', ':mine.txt')).toBe('staged');
      expect(readFileSync(join(repoDir, 'mine.txt'), 'utf8')).toBe('unstaged');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('refuses a missing task pin, including on a local-path origin', async () => {
    const { workspaceId, portableId, repoDir } = seedTaskWorkspace('missing');
    try {
      execFileSync('git', ['remote', 'add', 'origin', repoDir], { cwd: repoDir });
      db.prepare('UPDATE workspace_repo_definitions SET remote_url = ? WHERE workspace_id = ?').run(
        repoDir,
        workspaceId,
      );
      const job = makeCodeTaskJob('job-missing', workspaceId, portableId, 'a'.repeat(40));
      claimWith(job);
      await handleJobAvailable(job.id);
      expect(runTurnMock).not.toHaveBeenCalled();
      expect(existsSync(join(repoDir, '.git', 'FETCH_HEAD'))).toBe(false);
      const row = db
        .prepare('SELECT journal_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-missing') as { journal_json: string };
      expect(row.journal_json).toContain('commit aaaaaaaaaaaa is missing');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('runs the turn in a per-attempt worktree and publishes a result manifest', async () => {
    const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace('happy');
    try {
      const job = makeCodeTaskJob('job-task', workspaceId, portableId, head);
      // The "provider" edits the attempt worktree — executor must commit it.
      runTurnMock.mockImplementation(async (spec: RemoteSessionSpec, hooks: RemoteSessionHooks) => {
        hooks.onThreadStarted('thr-mock');
        writeFileSync(join(spec.cwd, 'feature.ts'), 'export const task = 1;');
        return {
          providerThreadId: 'thr-mock',
          turnId: 'turn-1',
          turnStatus: 'completed' as const,
          cliVersion: '0.44.0',
          cancelled: false,
          assistantOutput: 'answer',
          resumeHandle: 'thr-mock',
        };
      });
      claimWith(job);
      await handleJobAvailable('job-task');

      const row = db
        .prepare('SELECT state, journal_json, result_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-task') as {
        state: string;
        journal_json: string;
        result_json: string;
      };
      expect(row.state).toBe('completed');
      expect(row.journal_json).toContain('worktree-allocated');
      expect(row.journal_json).toContain('result-commit');
      expect(row.journal_json).toContain('result-manifest');

      const result = JSON.parse(row.result_json) as {
        resultManifest: {
          repositories: Array<{
            repositoryId: string;
            baseCommit: string;
            resultCommit: string;
            branch: string;
            changed: boolean;
          }>;
          provenance: { workerEnrollmentId: string };
        };
        worktrees: Array<{ worktreePath: string }>;
      };
      const repoResult = result.resultManifest.repositories[0]!;
      expect(repoResult.repositoryId).toBe(portableId);
      expect(repoResult.baseCommit).toBe(head);
      expect(repoResult.changed).toBe(true);
      expect(repoResult.branch).toBe('mesh/attempt/att-job-task');
      expect(result.resultManifest.provenance.workerEnrollmentId).toBe('enr-1');

      // The turn ran inside the attempt worktree, NOT the source checkout —
      // and the residue commit is inspectable on the source repo's refs.
      const spec = runTurnMock.mock.calls[0]?.[0];
      expect(spec?.cwd).toBe(
        join(userDataDir, 'mesh-worktrees', 'att-job-task', `0-${portableId}`),
      );
      expect(
        execFileSync('git', ['show', `${repoResult.resultCommit}:feature.ts`], {
          cwd: repoDir,
        }).toString(),
      ).toContain('export const task = 1');
      // Source checkout HEAD + tree untouched.
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir }).toString().trim()).toBe(
        head,
      );
      expect(execFileSync('git', ['status', '--porcelain'], { cwd: repoDir }).toString()).toBe('');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('records declared verification outcomes in full access without a desktop approval', async () => {
    await setMeshMaximumPermissionMode('full-access');
    const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace('verify');
    try {
      const job = makeCodeTaskJob('job-task', workspaceId, portableId, head, {
        verification: ['exit 0', 'exit 2'],
        permissionMode: 'full-access',
      });
      claimWith(job);
      await handleJobAvailable('job-task');

      const row = db
        .prepare('SELECT result_json, journal_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-task') as { result_json: string; journal_json: string };
      const result = JSON.parse(row.result_json) as {
        resultManifest: {
          verification: Array<{ command: string; exitCode: number | null; timedOut: boolean }>;
        };
      };
      expect(meshVerificationDialog.showMessageBox).not.toHaveBeenCalled();
      expect(result.resultManifest.verification).toMatchObject([
        { repositoryId: portableId, command: 'exit 0', exitCode: 0, timedOut: false },
        { repositoryId: portableId, command: 'exit 2', exitCode: 2, timedOut: false },
      ]);
      expect(row.journal_json).toContain('"verification"');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('preserves the attempt worktrees when the turn fails', async () => {
    const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace('fail');
    try {
      const job = makeCodeTaskJob('job-task', workspaceId, portableId, head);
      runTurnMock.mockImplementation(async () => ({
        providerThreadId: 'thr-mock',
        turnId: 'turn-1',
        turnStatus: 'failed' as const,
        cliVersion: '0.44.0',
        cancelled: false,
        assistantOutput: 'answer',
        resumeHandle: 'thr-mock',
      }));
      claimWith(job);
      await handleJobAvailable('job-task');

      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-task') as { state: string; journal_json: string };
      expect(row.state).toBe('failed');
      expect(row.journal_json).toContain('worktrees-preserved');
      // The tree + branch survive as inspectable evidence.
      const wtPath = join(userDataDir, 'mesh-worktrees', 'att-job-task', `0-${portableId}`);
      expect(existsSync(wtPath)).toBe(true);
      expect(
        execFileSync('git', ['branch', '--list', 'mesh/attempt/*'], { cwd: repoDir }).toString(),
      ).toContain('mesh/attempt/att-job-task');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('publishes bundle artifacts for a workflow-node dispatch', async () => {
    const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace('node');
    try {
      const job = makeCodeTaskJob('job-node', workspaceId, portableId, head, {
        resultTransfer: 'bundle-artifacts',
        dispatchId: 'disp-1',
      });
      job.kind = 'workflow-node';
      // A node that produced output has commits to transfer.
      runTurnMock.mockImplementation(async (spec: RemoteSessionSpec, hooks: RemoteSessionHooks) => {
        hooks.onThreadStarted('thr-mock');
        writeFileSync(join(spec.cwd, 'node-out.ts'), 'export const n = 1;');
        return {
          providerThreadId: 'thr-mock',
          turnId: 'turn-1',
          turnStatus: 'completed' as const,
          cliVersion: '0.44.0',
          cancelled: false,
          assistantOutput: 'answer',
          resumeHandle: 'thr-mock',
        };
      });
      claimWith(job);
      await handleJobAvailable('job-node');

      const row = db
        .prepare('SELECT state, journal_json, result_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-node') as {
        state: string;
        journal_json: string;
        result_json: string;
      };
      expect(row.state).toBe('completed');
      expect(row.journal_json).toContain('result-bundle-published');
      const result = JSON.parse(row.result_json) as {
        resultManifest: { artifacts: Array<{ artifactId: string; label: string }> };
      };
      expect(result.resultManifest.artifacts).toEqual([
        { artifactId: 'art-test', label: `bundle:${portableId}` },
      ]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('rejects a non-local ref policy — remote refs need explicit policy', async () => {
    const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace('policy');
    try {
      const job = makeCodeTaskJob('job-task', workspaceId, portableId, head, {
        refPolicy: 'push-to-origin',
      });
      claimWith(job);
      await handleJobAvailable('job-task');
      const row = db
        .prepare('SELECT state, journal_json FROM mesh_attempts WHERE id = ?')
        .get('att-job-task') as { state: string; journal_json: string };
      expect(row.state).toBe('failed');
      expect(row.journal_json).toContain('ref-policy-unsupported');
      expect(runTurnMock).not.toHaveBeenCalled();
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('pins commits, verification, and local-branches policy in the job manifest', async () => {
    const { workspaceId, portableId, repoDir, head } = seedTaskWorkspace('create');
    try {
      rpcHandler = (op) => (op === 'job.create' ? { job: { id: 'job-c', kind: 'code-task' } } : {});
      const job = await createCodeTaskJob({
        requestId: 'req-c',
        workspaceId,
        prompt: 'implement the thing',
        targetEnrollmentId: 'enr-9',
        verification: ['pnpm test'],
      });
      expect(job.id).toBe('job-c');
      const create = rpcCalls.find((c) => c.operation === 'job.create');
      const params = create!.params as {
        kind: string;
        inputManifest: {
          repositories: Array<{ repositoryId: string; commit: string }>;
          inputs: Record<string, unknown>;
        };
        retryPolicy: string;
      };
      expect(params.kind).toBe('code-task');
      expect(params.inputManifest.repositories).toEqual([
        { repositoryId: portableId, commit: head },
      ]);
      // Verification commands and ref policy are sensitive execution
      // context — they ride the sealed envelope, not the public manifest.
      expect(Object.keys(params.inputManifest.inputs)).toEqual(['workspaceId']);
      const sealed = (params as { sealedInputs?: { enc: string; nonce: string; ct: string } })
        .sealedInputs;
      expect(sealed?.enc).toBe('aes-256-gcm');
      const taskKey = taskKeyFor(SCOPE, 'req:req-c');
      expect(taskKey).not.toBeNull();
      const opened = unsealTaskInputs(SCOPE, 'req-c', taskKey!, sealed);
      expect(opened['verification']).toEqual(['pnpm test']);
      expect(opened['refPolicy']).toBe('local-branches');
      expect(opened['prompt']).toBe('implement the thing');
      expect(params.retryPolicy).toBe('inspect-before-retry');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
