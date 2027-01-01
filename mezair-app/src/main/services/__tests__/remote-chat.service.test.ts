vi.mock('../cloud-worker-access.service.js', () => ({
  verifyCustomerWorker: vi.fn(async () => true),
}));
import { verifyCustomerWorker } from '../cloud-worker-access.service.js';
import { BackendRpcError } from '../sync-backend-client.service.js';
import { randomUUID } from 'node:crypto';
import {
  sealMeshMachineFrame,
  type MeshMachineSessionConnection,
} from '../mesh-host-client.service';
import type { MeshMachineHost } from '../../../../cloud/contract/machine.js';
import { MeshHostRuntimePool } from '../mesh-host-runtime.service.js';
import type { JobGetResult } from '../../../../cloud/contract/jobs';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema';

const db = new Database(':memory:');
db.exec(SCHEMA_SQL);

const pinWorkspace = vi.fn(async () => ({
  workspaceDefinitionRevision: 'prepared-revision',
  repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
  bootstrapDigest: 'prepared-bootstrap',
}));
const calls: unknown[] = [];
const rpcCalls: Array<{ operation: string; params: unknown }> = [];
let submit: (params: unknown) => Promise<{ id: string }> = async () => ({ id: 'prep-job-1' });
let prepare: (input: unknown) => Promise<unknown> = async (input) => ({
  requestId: (input as { requestId: string }).requestId,
  inputManifest: {
    workspaceDefinitionRevision: 'prepared-revision',
    repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
    bootstrapDigest: 'prepared-bootstrap',
  },
  sealedInputs: 'sealed',
});
let resolveDevice: () => unknown = () => ({
  devices: [{ enrollmentId: 'enr-target', revoked: false, enrollmentClass: 'device' }],
});
let rpcHandler: (
  operation: string,
  params: unknown,
  token: string,
) => unknown | Promise<unknown> = () => ({});
let prepareStart: (input: unknown) => Promise<unknown> = async (input) => ({
  requestId: (input as { requestId: string }).requestId,
  inputManifest: {
    workspaceDefinitionRevision: 'workspace-rev-1',
    repositories: [{ repositoryId: 'repo-a', commit: 'commit-a' }],
    bootstrapDigest: 'bootstrap-a',
  },
  sealedInputs: 'start-sealed',
});
let openedTaskResult: unknown = {
  assistantOutput: 'The answer.',
  resumeHandle: 'provider-thread-1',
};
let cloudProviderEnabled = true;
function releaseReceipt(environmentId: string, confirmed = true) {
  const now = new Date().toISOString();
  return {
    environment: {
      environmentId,
      provider: 'mezair-managed' as const,
      createdBy: 'managed',
      createdAt: now,
      updatedAt: now,
      ...(confirmed
        ? { state: 'terminated' as const, reapedAt: now }
        : { state: 'reap-requested' as const, reapRequestedAt: now }),
    },
  };
}
const environmentRequests: Array<{ environmentId: string; displayName: string }> = [];
let hostedEnvironments: Array<{
  environmentId: string;
  provider: 'mezair-managed';
  handle: { cloudAgentRoute: string };
  state: 'provisioning' | 'enrolled' | 'running' | 'suspended' | 'expired';
  enrollmentId?: string;
}> = [];
vi.mock('../cloud-agent-settings.service.js', () => ({
  isCloudAgentProviderEnabled: () => cloudProviderEnabled,
}));
let credentialAvailabilityError: Error | null = null;
let targetTrustState: 'trusted' | 'pending' | 'revoked' | null = 'trusted';

vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('../sync-backend-client.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sync-backend-client.service.js')>()),
  rpc: async (_connection: unknown, operation: string, params: unknown, token: string) => {
    if (operation === 'device.list') return { result: resolveDevice(), serverTime: '' };
    rpcCalls.push({ operation, params });
    return { result: await rpcHandler(operation, params, token), serverTime: '' };
  },
}));
vi.mock('../mesh-worker.service.js', () => ({
  RemoteWorkspaceChangedError: class extends Error {},
  MeshCompatibilityError: class extends Error {},
  assertJobCompatibility: vi.fn(),
  assertPrivateJobSupport: vi.fn(),
  ensureTaskKeyDelivery: vi.fn(),
  pinRemoteWorkspace: () => pinWorkspace(),
  preparePrepareWorkspaceJob: (input: unknown) => prepare(input),
  prepareStartSessionJob: (input: unknown) => prepareStart(input),
  submitPreparedJob: (params: unknown) => {
    calls.push(params);
    return submit(params);
  },
}));
vi.mock('../sync-keyring.service.js', () => ({
  deviceTrustState: () => targetTrustState,
  taskKeyFor: vi.fn(() => Buffer.from('task-key')),
  unsealTaskInputs: vi.fn(() => ({
    handoffCheckpoint: {
      sessionId: 'session-a',
      schemaVersion: 1,
      sourceGeneration: 1,
      repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
      provider: 'codex',
      model: 'test-model',
      artifactRefs: [],
      unresolvedApprovals: [],
    },
  })),
  unsealTaskResult: vi.fn(() => openedTaskResult),
}));
vi.mock('../remote-credentials.service.js', () => ({
  ensureRemoteCredentialGrant: vi.fn(async () => ({ delivered: false })),
  validateRemoteCredentialChoice: vi.fn(),
  validateRemoteCredentialAvailability: vi.fn(() => {
    if (credentialAvailabilityError) throw credentialAvailabilityError;
  }),
}));

import {
  adoptHandoffRemoteChat,
  cancelRemoteChat,
  configureRemoteChatContext,
  createRemoteChat,
  getRemoteChat,
  listRemoteChats,
  remoteChatTick,
  remoteChatOnReady,
  remoteChatOnCredentialReady,
  remoteChatOnHostEvent,
  remoteChatOnGone,
  remoteChatOnHostConnectivityChanged,
  resetRemoteChatForTests,
  endRemoteChat,
  sendRemoteChat,
} from '../remote-chat.service';
import { hasRemoteChatBinding } from '../remote-chat-binding';

const scope = { backendId: 'backend-a', accountId: 'account-a', datasetEpoch: '1' };
const context = {
  apiUrl: 'https://sync.test',
  accessToken: 'token',
  enrollmentId: 'enr-source',
  scope,
};

beforeEach(() => {
  vi.stubEnv('MEZAIR_CLOUD_AGENTS_ENABLED', 'true');
  db.exec('DELETE FROM remote_chats; DELETE FROM mesh_remote_provider_sessions;');
  pinWorkspace.mockClear();
  calls.length = 0;
  rpcCalls.length = 0;
  submit = async () => ({ id: 'prep-job-1' });
  prepare = async (input) => ({
    requestId: (input as { requestId: string }).requestId,
    inputManifest: {
      workspaceDefinitionRevision: 'prepared-revision',
      repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
      bootstrapDigest: 'prepared-bootstrap',
    },
    sealedInputs: 'sealed',
  });
  prepareStart = async (input) => ({
    requestId: (input as { requestId: string }).requestId,
    inputManifest: {
      workspaceDefinitionRevision: 'workspace-rev-1',
      repositories: [{ repositoryId: 'repo-a', commit: 'commit-a' }],
      bootstrapDigest: 'bootstrap-a',
    },
    sealedInputs: 'start-sealed',
  });
  openedTaskResult = { assistantOutput: 'The answer.', resumeHandle: 'provider-thread-1' };
  targetTrustState = 'trusted';
  environmentRequests.length = 0;
  hostedEnvironments = [];
  credentialAvailabilityError = null;
  cloudProviderEnabled = true;
  rpcHandler = () => ({});
  resolveDevice = () => ({
    devices: [{ enrollmentId: 'enr-target', revoked: false, enrollmentClass: 'device' }],
  });
  resetRemoteChatForTests();
  configureRemoteChatContext(() => ({
    ...context,
    requestHostedEnvironment: async (request) => {
      environmentRequests.push(request);
      return { job: { id: 'managed-provision-job', state: 'queued' } as never };
    },
    listHostedEnvironments: async () => ({ environments: hostedEnvironments as never }),
    suspendHostedEnvironment: async (environmentId) => {
      const row = hostedEnvironments.find(
        (environment) => environment.environmentId === environmentId,
      );
      if (row === undefined) throw new Error('missing environment');
      row.state = 'suspended';
      return row as never;
    },
    resumeHostedEnvironment: async (environmentId) => {
      const row = hostedEnvironments.find(
        (environment) => environment.environmentId === environmentId,
      );
      if (row === undefined) throw new Error('missing environment');
      row.state = 'provisioning';
      return row as never;
    },
    reapHostedEnvironment: async (environmentId) => {
      hostedEnvironments = hostedEnvironments.filter((row) => row.environmentId !== environmentId);
      return releaseReceipt(environmentId);
    },
  }));
});

afterEach(() => {
  resetRemoteChatForTests();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const input = {
  workspaceId: 'workspace-a',
  targetEnrollmentId: 'enr-target',
  provider: 'cursor' as const,
  model: 'cursor-small',
  permissionMode: 'on-request' as const,
  prompt: 'Inspect the project',
  requestId: 'create-request-1',
};

describe('remote chat controller', () => {
  it.each(['accountId', 'backendId', 'datasetEpoch', 'enrollmentId'])(
    'rejects a stale renderer %s before any device or hosted operation',
    async (field) => {
      const expectedScope = { ...scope, enrollmentId: context.enrollmentId, [field]: 'changed' };
      await expect(createRemoteChat({ ...input, expectedScope })).rejects.toThrow(
        /account or device changed/,
      );
      await expect(
        createRemoteChat({ ...input, target: 'mezair-hosted-cloud', expectedScope }),
      ).rejects.toThrow(/account or device changed/);
      await expect(
        sendRemoteChat({ sessionId: 'id', prompt: 'test', requestId: 'id', expectedScope }),
      ).rejects.toThrow(/account or device changed/);
      expect(environmentRequests).toHaveLength(0);
      expect(calls).toHaveLength(0);
    },
  );

  it.each([
    ['forbidden', 'target-not-eligible', 'Allow this device to run Mesh jobs'],
    ['forbidden', 'job-source-changed', 'original device'],
    ['forbidden', 'device-limit-exceeded', 'device limit'],
    ['forbidden', 'unknown-reason', 'backend refused'],
    ['conflict', 'target-not-live', 'offline'],
  ])(
    'stops a refused preparation (%s, %s) without replay on tick or Stop',
    async (code, reason, hint) => {
      submit = async () => {
        throw new BackendRpcError({
          code,
          retryable: false,
          details: { reason, message: 'private detail' },
        });
      };
      const chat = await createRemoteChat(input);
      expect(chat).toMatchObject({
        state: 'failed',
        turns: [{ state: 'failed', error: expect.stringContaining(hint) }],
      });
      expect(chat.error).not.toContain('private detail');
      await remoteChatTick();
      expect(await cancelRemoteChat(chat.id)).toEqual(chat);
      expect(calls).toHaveLength(1);
      expect(rpcCalls).toHaveLength(0);
    },
  );

  it('stops if placement is denied after successful preparation', async () => {
    const chat = await createRemoteChat(input);
    rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
    submit = async () => {
      throw new BackendRpcError({
        code: 'forbidden',
        retryable: false,
        details: { reason: 'source-not-allowed' },
      });
    };
    await remoteChatTick();
    await remoteChatTick();
    expect(getRemoteChat(chat.id)).toMatchObject({
      state: 'failed',
      turns: [{ state: 'failed', error: expect.stringContaining('worker policy') }],
    });
    expect(calls).toHaveLength(2);
  });

  it('recovers a preparation accepted before Stop lost its reply without a retry delay', async () => {
    submit = async () => {
      throw new BackendRpcError({ code: 'unavailable', retryable: true });
    };
    const chat = await createRemoteChat(input);
    await expect(cancelRemoteChat(chat.id)).rejects.toMatchObject({ retryable: true });
    expect(getRemoteChat(chat.id)?.state).toBe('cancel-requested');
    submit = async () => ({ id: 'accepted' });
    rpcHandler = () => ({ job: { id: 'accepted', state: 'cancelled' } });
    await remoteChatTick();
    expect(calls).toEqual([calls[0], calls[0], calls[0]]);
    expect(rpcCalls).toEqual([{ operation: 'job.cancel', params: { jobId: 'accepted' } }]);
    expect(getRemoteChat(chat.id)?.state).toBe('cancelled');
  });

  it('handles a denied replay during Stop without claiming a job was cancelled', async () => {
    submit = async () => {
      throw new Error('lost reply');
    };
    const chat = await createRemoteChat(input);
    submit = async () => {
      throw new BackendRpcError({
        code: 'forbidden',
        retryable: false,
        details: { reason: 'target-not-eligible' },
      });
    };
    expect(await cancelRemoteChat(chat.id)).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('enable the worker'),
    });
    await remoteChatTick();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
  });

  it('stops a denied worker launch without replaying the request or granting credentials', async () => {
    const { MeshCompatibilityError } = await import('../mesh-worker.service');
    submit = async () => {
      throw new MeshCompatibilityError('Update the destination worker');
    };
    const chat = await createRemoteChat(input);
    expect(chat).toMatchObject({
      state: 'failed',
      turns: [{ state: 'failed', error: 'Update the destination worker' }],
    });
    await remoteChatTick();
    expect(calls).toHaveLength(1);
    expect(rpcCalls).toHaveLength(0);
  });

  it('retries pending task keys when a worker identity arrives after submission', async () => {
    const { ensureTaskKeyDelivery } = await import('../mesh-worker.service');
    rpcHandler = () => ({
      job: { id: 'prep-job-1', state: 'queued', keyDelivery: 'pending' },
      attempts: [],
    });
    await createRemoteChat(input);
    await remoteChatTick();
    expect(ensureTaskKeyDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'prep-job-1' }),
    );
  });

  it.each([
    ['mapped-checkout-diverged: private-path', 'checkout changed'],
    ['definition-not-converged: private-path', 'finished syncing'],
    ['bootstrap-digest-mismatch: private-path', 'bootstrap steps'],
    ['clone failed for private-path', 'Git access'],
    ['provider-cli-unavailable: private-path', 'provider CLI'],
    ['provider-credential-grant-not-delivered', 'selected credential'],
    ['private-provider-error', 'repository mapping'],
  ])(
    'explains a sealed worker failure (%s) without publishing worker text',
    async (reason, notice) => {
      openedTaskResult = { error: reason };
      rpcHandler = () => ({
        job: { id: 'prep-job-1', state: 'failed', stateReason: 'private-backend-reason' },
        attempts: [{ id: 'attempt', state: 'failed', sealedResult: 'sealed' }],
      });
      const { id } = await createRemoteChat(input);
      await remoteChatTick();
      const chat = getRemoteChat(id)!;
      expect(chat.state).toBe('failed');
      expect(chat.error).toContain(notice);
      expect(chat.turns[0]).toMatchObject({ state: 'failed', error: chat.error });
      expect(JSON.stringify(chat)).not.toContain('private-');
      await remoteChatTick();
      expect(calls).toHaveLength(1);
    },
  );

  it('cancels the waiting prompt when only the checkout finished before cancellation', async () => {
    const { id } = await createRemoteChat(input);
    rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' } });
    expect(await cancelRemoteChat(id)).toMatchObject({
      state: 'cancelled',
      turns: [{ state: 'cancelled' }],
    });
    await remoteChatTick();
    expect(calls).toHaveLength(1);
  });

  it.each(['missing', 'unreadable', 'malformed', 'wrong job'])(
    'does not silently complete or resend a turn with a %s encrypted reply',
    async (problem) => {
      const { unsealTaskResult } = await import('../sync-keyring.service');
      if (problem === 'unreadable')
        vi.mocked(unsealTaskResult).mockImplementationOnce(() => {
          throw new Error('private-integrity-detail');
        });
      if (problem === 'malformed') openedTaskResult = { resumeHandle: 'private-handle' };
      submit = async (params) => ({
        id: (params as { requestId: string }).requestId.includes('remote-chat-start:')
          ? 'run-job-1'
          : 'prep-job-1',
      });
      rpcHandler = (_operation, params) => {
        const id = (params as { jobId: string }).jobId;
        return {
          job: { id, state: 'completed', requestId: 'turn' },
          attempts:
            id === 'prep-job-1'
              ? []
              : [
                  {
                    jobId: problem === 'wrong job' ? 'another' : id,
                    id: 'attempt-a',
                    state: 'completed',
                    result: { assistantOutput: 'private-unsealed-fallback' },
                    ...(problem === 'missing' ? {} : { sealedResult: 'ciphertext' }),
                  },
                ],
        };
      };
      const { id } = await createRemoteChat(input);
      await remoteChatTick();
      await remoteChatTick();
      const chat = getRemoteChat(id)!;
      expect(chat.state).toBe('failed');
      expect(chat.turns[0].error).toMatch(/encrypted reply/);
      expect(JSON.stringify(chat)).not.toContain('private-');
      await remoteChatTick();
      expect(calls).toHaveLength(2);
    },
  );

  it('stops a substituted job before retrying a key or issuing a grant', async () => {
    const { ensureRemoteCredentialGrant } = await import('../remote-credentials.service');
    const { ensureTaskKeyDelivery } = await import('../mesh-worker.service');
    vi.mocked(ensureRemoteCredentialGrant).mockClear();
    vi.mocked(ensureTaskKeyDelivery).mockClear();
    const original = prepareStart;
    prepareStart = async (params) => ({
      ...((await original(params)) as object),
      payloadHash: 'expected',
      kind: 'start-session',
    });
    submit = async (params) => ({
      id: (params as { requestId: string }).requestId.includes('remote-chat-start:')
        ? 'run-job-1'
        : 'prep-job-1',
    });
    rpcHandler = (_operation, params) => {
      const id = (params as { jobId: string }).jobId;
      if (id === 'prep-job-1') return { job: { id, state: 'completed' }, attempts: [] };
      return {
        job: {
          id,
          state: 'running',
          kind: 'start-session',
          keyDelivery: 'pending',
          sourceEnrollmentId: context.enrollmentId,
          requestedTarget: { kind: 'device', enrollmentId: input.targetEnrollmentId },
          targetEnrollmentId: input.targetEnrollmentId,
          requestId: (calls.at(-1) as { requestId: string }).requestId,
          payloadHash: 'substituted',
        },
        attempts: [],
      };
    };
    const { id } = await createRemoteChat({
      ...input,
      provider: 'codex',
      credentialChoice: 'openai-api-key',
    });
    await remoteChatTick();
    await remoteChatTick();
    expect(getRemoteChat(id)).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('does not match'),
    });
    expect(ensureTaskKeyDelivery).not.toHaveBeenCalled();
    expect(ensureRemoteCredentialGrant).not.toHaveBeenCalled();
  });

  it('leaves no worker, job or thread binding when a workspace cannot be prepared', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a','A',datetime('now'),datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id,workspace_id,persona_id,title) VALUES ('thread-a','workspace-a','codex','A')`,
    ).run();
    for (const target of ['device', 'mezair-hosted-cloud'] as const) {
      pinWorkspace.mockRejectedValueOnce(new Error('Review repository setup'));
      await expect(
        createRemoteChat({ ...input, sourceThreadId: 'thread-a', target }),
      ).rejects.toThrow('Review repository setup');
    }
    expect(listRemoteChats()).toEqual([]);
    expect(environmentRequests).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('binds a single hosted allocation when duplicate submissions finish local preflight together', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a','A',datetime('now'),datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id,workspace_id,persona_id,title) VALUES ('thread-a','workspace-a','codex','A')`,
    ).run();
    const launch = () =>
      createRemoteChat({ ...input, sourceThreadId: 'thread-a', target: 'mezair-hosted-cloud' });
    const [first, second] = await Promise.all([launch(), launch()]);
    expect(first.id).toEqual(second.id);
    expect(environmentRequests).toHaveLength(1);
    expect(listRemoteChats()).toHaveLength(1);
    expect(first).not.toHaveProperty('launchWorkspacePin');
  });

  it('restores a retained peer after its credential expires without recycling healthy connections', async () => {
    vi.useFakeTimers();
    runningChats(1);
    let valid = true;
    const id = input.targetEnrollmentId;
    const close = vi.fn();
    const connect = vi.fn(
      async () => ({ routeKind: 'private', close }) as unknown as MeshMachineSessionConnection,
    );
    const host: MeshMachineHost = {
      enrollmentId: id,
      machineId: 'peer-machine',
      endpointGeneration: 'g',
      protocolVersion: 2,
      capabilities: ['machine.session/2', 'machine.stream/1'],
      operations: ['read.job'],
      online: true,
      lastSeenAt: new Date().toISOString(),
      reachableUntil: new Date(Date.now() + 300_000).toISOString(),
      routes: [
        {
          kind: 'private',
          url: 'http://100.64.1.2:4312',
          machineId: 'peer-machine',
          endpointGeneration: 'g',
          reachableUntil: new Date(Date.now() + 300_000).toISOString(),
        },
      ],
      allocationState: 'ready',
    };
    const pool = new MeshHostRuntimePool(
      () => (valid ? { ...context, ...scope } : null),
      { discover: async () => [host], connect },
      { random: () => 0 },
    );
    const retainHost = vi.fn((target: string) => pool.retain(target));
    configureRemoteChatContext(() =>
      valid
        ? {
            ...context,
            retainHost,
            hasHealthyHostPush: (target) => pool.hasHealthyPush(target),
            readHostJob: async (target, jobId) => chatJob(target, jobId, 'running'),
          }
        : null,
    );
    try {
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(59_900);
      expect(pool.hasHealthyPush(id)).toBe(true);
      valid = false;
      await vi.advanceTimersByTimeAsync(101);
      expect(close).toHaveBeenCalledTimes(1);
      expect(pool.hasActiveDemand()).toBe(false);
      valid = true;
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(1);
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(1);
      expect(pool.hasHealthyPush(id)).toBe(true);
      expect(retainHost).toHaveBeenCalledTimes(2);
      expect(connect).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledTimes(1);
      remoteChatOnGone();
      expect(pool.hasActiveDemand()).toBe(false);
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      pool.stop();
    }
  });

  it('advances a first chat without a push and disarms polling on disconnect', async () => {
    vi.useFakeTimers();
    remoteChatOnReady();
    await remoteChatTick();
    expect(vi.getTimerCount()).toBe(0);
    rpcHandler = async () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
    await createRemoteChat(input);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2500);
    remoteChatOnHostConnectivityChanged();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(2);
    remoteChatOnGone();
    remoteChatOnHostConnectivityChanged();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(rpcCalls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retires an expired allocation without repeated provisioning or suspension attempts', async () => {
    vi.useFakeTimers();
    remoteChatOnReady();
    await remoteChatTick();
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    const created = await createRemoteChat({
      ...input,
      provider: 'codex',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
    });
    hostedEnvironments = [
      {
        environmentId: created.environmentId!,
        provider: 'mezair-managed',
        handle: { cloudAgentRoute: 'codex-account' },
        state: 'expired',
      },
    ];
    await vi.advanceTimersByTimeAsync(7 * 60_000);
    expect(getRemoteChat(created.id)).toMatchObject({
      state: 'ended',
      turns: [{ state: 'failed', error: expect.stringContaining('expired') }],
    });
    expect(environmentRequests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never resurrects an ended chat when a provisioning reply arrives late', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    const started = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<{ job: never }>();
    configureRemoteChatContext(() => ({
      ...context,
      requestHostedEnvironment: async () => {
        started.resolve();
        return reply.promise;
      },
      reapHostedEnvironment: async (environmentId) => releaseReceipt(environmentId),
    }));
    const creating = createRemoteChat({
      ...input,
      provider: 'codex',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
    });
    await started.promise;
    const id = listRemoteChats()[0]!.id;
    expect((await endRemoteChat(id)).state).toBe('ended');
    reply.resolve({ job: { id: 'late' } as never });
    expect((await creating).state).toBe('ended');
    await remoteChatTick();
    expect(getRemoteChat(id)?.state).toBe('ended');
    expect(calls).toHaveLength(0);
  });

  it('fails a changed workspace once and still suspends the unused worker', async () => {
    vi.useFakeTimers();
    remoteChatOnReady();
    await remoteChatTick();
    const { RemoteWorkspaceChangedError } = await import('../mesh-worker.service');
    const mismatch = vi.fn(async () => {
      throw new RemoteWorkspaceChangedError('Review the repositories');
    });
    prepare = mismatch;
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    const created = await createRemoteChat({
      ...input,
      provider: 'codex',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
    });
    hostedEnvironments = [
      {
        environmentId: created.environmentId!,
        provider: 'mezair-managed',
        handle: { cloudAgentRoute: 'codex-account' },
        state: 'running',
        enrollmentId: 'enr-hosted',
      },
    ];
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-hosted',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
          issuedBySelf: true,
          environmentId: hostedEnvironments[0]?.environmentId,
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(getRemoteChat(created.id)).toMatchObject({
      state: 'failed',
      turns: [{ state: 'failed', error: 'Review the repositories' }],
    });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(hostedEnvironments[0]?.state).toBe('suspended');
    expect(mismatch).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a session closed to new work until the provider confirms the right deletion', async () => {
    db.prepare(
      "INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a','A',datetime('now'),datetime('now'))",
    ).run();
    db.prepare(
      "INSERT OR IGNORE INTO chat_threads (id,workspace_id,persona_id,title) VALUES ('thread-a','workspace-a','codex','Thread A')",
    ).run();
    const created = await createRemoteChat({
      ...input,
      provider: 'codex',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
    });
    let phase = 0;
    configureRemoteChatContext(() => ({
      ...context,
      reapHostedEnvironment: async (id) => {
        if (++phase === 1) return releaseReceipt(id, false);
        if (phase === 2) return releaseReceipt('other-environment');
        return releaseReceipt(id);
      },
    }));
    expect((await endRemoteChat(created.id)).state).toBe('ending');
    expect((await cancelRemoteChat(created.id)).state).toBe('ending');
    await remoteChatTick();
    expect(getRemoteChat(created.id)?.state).toBe('ending');
    await remoteChatTick();
    expect(getRemoteChat(created.id)).toMatchObject({ state: 'ended' });
    expect(phase).toBe(3);
  });

  it('ends a hosted chat, reaps its environment, and rejects future turns', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    const created = await createRemoteChat({
      workspaceId: 'workspace-a',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
      provider: 'codex',
      model: 'gpt-test',
      permissionMode: 'on-request',
      prompt: 'Start',
      requestId: 'end-hosted-request',
    });
    hostedEnvironments = [
      {
        environmentId: created.environmentId!,
        provider: 'mezair-managed',
        handle: { cloudAgentRoute: 'codex-account' },
        state: 'provisioning',
      },
    ];
    const ended = await endRemoteChat(created.id);
    expect(hasRemoteChatBinding('workspace-a', 'thread-a')).toBe(true);
    expect(hasRemoteChatBinding('workspace-b', 'thread-a')).toBe(false);
    expect(hasRemoteChatBinding('workspace-a', 'another-thread')).toBe(false);
    expect(ended.state).toBe('ended');
    expect(hostedEnvironments).toEqual([]);
    await expect(
      sendRemoteChat({ sessionId: created.id, requestId: 'after-end', prompt: 'Again' }),
    ).rejects.toThrow(/not ready for a follow-up/);
  });

  it('persists hosted provisioning before allocation and reuses its stable environment id on retry', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    const hostedInput = {
      workspaceId: 'workspace-a',
      target: 'mezair-hosted-cloud' as const,
      sourceThreadId: 'thread-a',
      provider: 'codex' as const,
      model: 'gpt-test',
      permissionMode: 'on-request' as const,
      prompt: 'Continue this thread',
      requestId: 'hosted-request-1',
    };
    const first = await createRemoteChat(hostedInput);
    expect(first).toMatchObject({
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
      environmentId: expect.stringMatching(/^remote-/),
      state: 'provisioning',
    });
    expect(environmentRequests).toHaveLength(1);
    const persisted = db
      .prepare('SELECT record_json FROM remote_chats WHERE id = ?')
      .get(first.id) as { record_json: string };
    expect(JSON.parse(persisted.record_json)).toMatchObject({
      state: 'provisioning',
      environmentId: first.environmentId,
      sourceThreadId: 'thread-a',
    });

    const replay = await createRemoteChat(hostedInput);
    expect(replay.id).toBe(first.id);
    await expect(
      createRemoteChat({ ...hostedInput, requestId: 'different-request' }),
    ).rejects.toThrow(/already has a remote chat/);
    expect(environmentRequests.map((request) => request.environmentId)).toEqual([
      first.environmentId,
      first.environmentId,
    ]);
  });

  it('blocks Mezair-hosted chat launches while disabled but preserves BYO runs and cleanup', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    const hosted = await createRemoteChat({
      workspaceId: 'workspace-a',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
      provider: 'codex',
      model: 'gpt-test',
      permissionMode: 'on-request',
      prompt: 'Start hosted run',
      requestId: 'hosted-create-before-disable',
    });

    vi.stubEnv('MEZAIR_CLOUD_AGENTS_ENABLED', 'false');
    await expect(
      createRemoteChat({
        workspaceId: 'workspace-a',
        target: 'mezair-hosted-cloud',
        sourceThreadId: 'thread-a',
        provider: 'codex',
        model: 'gpt-test',
        permissionMode: 'on-request',
        prompt: 'Start another hosted run',
      }),
    ).rejects.toThrow('Mezair Cloud Agents are unavailable.');
    await expect(
      sendRemoteChat({ sessionId: hosted.id, requestId: 'hosted-follow-up', prompt: 'Continue' }),
    ).rejects.toThrow('Mezair Cloud Agents are unavailable.');
    await remoteChatTick();
    expect(environmentRequests).toHaveLength(1);

    const ended = await endRemoteChat(hosted.id);
    expect(ended.state).toBe('ended');
    expect(hostedEnvironments).toEqual([]);

    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-byovm',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'vercel-sandbox',
        },
      ],
    });
    const customerOwnedRun = await createRemoteChat({
      ...input,
      target: 'device',
      targetEnrollmentId: 'enr-byovm',
      provider: 'codex',
      requestId: 'byo-run-while-hosted-disabled',
    });
    expect(customerOwnedRun.targetEnrollmentId).toBe('enr-byovm');
    expect(calls).toHaveLength(1);
  });

  it('rejects a hosted run whose source thread belongs to another workspace', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-b', 'B', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-b', 'workspace-b', 'codex', 'Thread B')`,
    ).run();
    await expect(
      createRemoteChat({
        workspaceId: 'workspace-a',
        target: 'mezair-hosted-cloud',
        sourceThreadId: 'thread-b',
        provider: 'codex',
        model: 'gpt-test',
        permissionMode: 'on-request',
        prompt: 'Run this remotely',
      }),
    ).rejects.toThrow(/does not belong to this workspace/);
    expect(environmentRequests).toEqual([]);
  });

  it('adopts only the environment-bound ephemeral enrollment and resumes durable startup after provisioning', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    const hostedInput = {
      workspaceId: 'workspace-a',
      target: 'mezair-hosted-cloud' as const,
      sourceThreadId: 'thread-a',
      provider: 'codex' as const,
      model: 'gpt-test',
      permissionMode: 'on-request' as const,
      prompt: 'Continue this thread',
      requestId: 'hosted-request-ready',
    };
    const created = await createRemoteChat(hostedInput);
    hostedEnvironments = [
      {
        environmentId: created.environmentId!,
        provider: 'mezair-managed',
        handle: { cloudAgentRoute: 'codex-account' },
        state: 'enrolled',
        enrollmentId: 'enr-hosted',
      },
    ];
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-hosted',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
          issuedBySelf: true,
          environmentId: hostedEnvironments[0]?.environmentId,
        },
      ],
    });
    await remoteChatTick();
    expect(getRemoteChat(created.id)).toMatchObject({
      state: 'preparing',
      targetEnrollmentId: 'enr-hosted',
      environmentId: created.environmentId,
    });
    const stored = db
      .prepare('SELECT record_json FROM remote_chats WHERE id = ?')
      .get(created.id) as { record_json: string };
    expect(JSON.parse(stored.record_json).prepareRequestJson).toBeTypeOf('string');
    expect(calls).toEqual([]);
    await remoteChatTick();
    expect(calls).toHaveLength(1);
  });

  async function completedHostedChat() {
    vi.useFakeTimers();
    remoteChatOnReady();
    await remoteChatTick();
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_messages (id, thread_id, kind, role, content, timestamp) VALUES ('old-user', 'thread-a', 'user', 'user', 'Earlier request', datetime('now', '-2 minutes'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_messages (id, thread_id, kind, role, content, timestamp) VALUES ('old-assistant', 'thread-a', 'assistant', 'assistant', 'Earlier answer', datetime('now', '-1 minute'))`,
    ).run();
    const startInputs: Array<Record<string, unknown>> = [];
    prepareStart = async (value) => {
      startInputs.push(value as Record<string, unknown>);
      return {
        requestId: (value as { requestId: string }).requestId,
        inputManifest: {
          workspaceDefinitionRevision: 'workspace-rev-1',
          repositories: [{ repositoryId: 'repo-a', commit: 'commit-a' }],
          bootstrapDigest: 'bootstrap-a',
        },
        sealedInputs: 'start-sealed',
      };
    };
    const hostedInput = {
      workspaceId: 'workspace-a',
      target: 'mezair-hosted-cloud' as const,
      sourceThreadId: 'thread-a',
      provider: 'codex' as const,
      model: 'gpt-test',
      permissionMode: 'on-request' as const,
      prompt: 'First turn',
      requestId: 'hosted-idle-request',
    };
    submit = async (params) => ({
      id: (params as { requestId: string }).requestId.includes('remote-chat-start:')
        ? 'run-job-1'
        : 'prep-job-1',
    });
    rpcHandler = async (operation, params) => {
      if (operation !== 'job.get') return {};
      const jobId = (params as { jobId: string }).jobId;
      return jobId === 'prep-job-1'
        ? { job: { id: jobId, requestId: 'prepare', state: 'completed' }, attempts: [] }
        : {
            job: { id: jobId, requestId: 'start', state: 'completed' },
            attempts: [{ id: 'attempt-1', state: 'completed', sealedResult: 'ciphertext' }],
          };
    };
    const created = await createRemoteChat(hostedInput);
    hostedEnvironments = [
      {
        environmentId: created.environmentId!,
        provider: 'mezair-managed',
        handle: { cloudAgentRoute: 'codex-account' },
        state: 'enrolled',
        enrollmentId: 'enr-hosted',
      },
    ];
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-hosted',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
          issuedBySelf: true,
          environmentId: hostedEnvironments[0]?.environmentId,
        },
      ],
    });
    await remoteChatTick();
    await remoteChatTick();
    await remoteChatTick();
    expect(startInputs[0]?.['prompt']).toContain('Earlier request');
    expect(startInputs[0]?.['prompt']).toContain('Earlier answer');
    await remoteChatTick();
    expect(getRemoteChat(created.id)?.state).toBe('completed');
    return created;
  }

  it('lets the active drain cancel a deferred hosted replay exactly once', async () => {
    const chat = await completedHostedChat();
    submit = async () => {
      throw new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 });
    };
    await sendRemoteChat({ sessionId: chat.id, requestId: 'deferred', prompt: 'Next turn' });
    const count = calls.length;
    const held = Promise.withResolvers<{ id: string }>();
    submit = async () => held.promise;
    rpcHandler = () => ({ job: { id: 'acknowledged', state: 'cancelled' } });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(count + 1);
    const stopped = cancelRemoteChat(chat.id);
    const onStop = calls.length;
    held.resolve({ id: 'acknowledged' });
    await stopped;
    await vi.advanceTimersByTimeAsync(0);
    expect(onStop).toBe(count + 1);
    expect(calls[count]).toEqual(calls[count - 1]);
    expect(rpcCalls.filter((c) => c.operation === 'job.cancel')).toHaveLength(1);
    expect(getRemoteChat(chat.id)?.state).toBe('cancelled');
  });

  it('rechecks a hosted submission delay after a concurrent environment lookup', async () => {
    const chat = await completedHostedChat();
    const create = Promise.withResolvers<{ id: string }>();
    const sent = Promise.withResolvers<void>();
    const lookup = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    submit = async () => {
      sent.resolve();
      return create.promise;
    };
    const followup = sendRemoteChat({
      sessionId: chat.id,
      requestId: 'held-follow-up',
      prompt: 'Next turn',
    });
    await sent.promise;
    const count = calls.length;
    configureRemoteChatContext(() => ({
      ...context,
      listHostedEnvironments: async () => {
        lookup.resolve();
        await release.promise;
        return { environments: hostedEnvironments as never };
      },
    }));
    const refreshing = remoteChatTick();
    await lookup.promise;
    create.reject(
      new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 }),
    );
    await followup;
    submit = async () => ({ id: 'follow-up-job' });
    release.resolve();
    await refreshing;
    expect(calls).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(calls).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(count + 1);
    expect(calls[count]).toEqual(calls[count - 1]);
    expect(getRemoteChat(chat.id)?.jobId).toBe('follow-up-job');
  });

  it('suspends after a completed turn and automatically resumes the same environment for a follow-up', async () => {
    const created = await completedHostedChat();
    expect(hostedEnvironments[0]?.state).toBe('enrolled');
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(hostedEnvironments[0]?.state).toBe('enrolled');
    remoteChatOnHostConnectivityChanged();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(getRemoteChat(created.id)?.state).toBe('paused');
    expect(hostedEnvironments[0]?.state).toBe('suspended');

    const resumed = await sendRemoteChat({
      sessionId: created.id,
      requestId: 'follow-up-1',
      prompt: 'Next turn',
    });
    expect(resumed.state).toBe('provisioning');
    expect(hostedEnvironments[0]?.state).toBe('provisioning');
    hostedEnvironments[0]!.state = 'enrolled';
    hostedEnvironments[0]!.enrollmentId = 'enr-hosted-next';
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-hosted',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
          issuedBySelf: true,
          environmentId: hostedEnvironments[0]?.environmentId,
        },
        {
          enrollmentId: 'enr-hosted-next',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
          issuedBySelf: true,
          environmentId: hostedEnvironments[0]?.environmentId,
        },
      ],
    });
    await remoteChatTick();
    expect(getRemoteChat(created.id)).toMatchObject({
      state: 'starting',
      targetEnrollmentId: 'enr-hosted-next',
      environmentId: created.environmentId,
    });
  });

  it('suspends failed hosted turns and resumes a fresh provider session with conversation context when no handle exists', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    db.prepare(
      `INSERT INTO chat_messages (id, thread_id, kind, role, content, timestamp) VALUES ('old-user-failed', 'thread-a', 'user', 'user', 'Prior local context', datetime('now', '-2 minutes'))`,
    ).run();
    const startInputs: Array<Record<string, unknown>> = [];
    prepareStart = async (value) => {
      startInputs.push(value as Record<string, unknown>);
      return {
        requestId: (value as { requestId: string }).requestId,
        inputManifest: {
          workspaceDefinitionRevision: 'workspace-rev-1',
          repositories: [{ repositoryId: 'repo-a', commit: 'commit-a' }],
          bootstrapDigest: 'bootstrap-a',
        },
        sealedInputs: 'start-sealed',
      };
    };
    submit = async (params) => ({
      id: (params as { requestId: string }).requestId.includes('remote-chat-start:')
        ? 'run-job-failed'
        : 'prep-job-failed',
    });
    rpcHandler = async (operation, params) => {
      if (operation !== 'job.get') return {};
      const jobId = (params as { jobId: string }).jobId;
      return jobId === 'prep-job-failed'
        ? { job: { id: jobId, requestId: 'prepare', state: 'completed' }, attempts: [] }
        : {
            job: { id: jobId, requestId: 'start', state: 'failed', stateReason: 'test failure' },
            attempts: [],
          };
    };
    const created = await createRemoteChat({
      workspaceId: 'workspace-a',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
      provider: 'codex',
      model: 'gpt-test',
      permissionMode: 'on-request',
      prompt: 'First hosted prompt',
      requestId: 'hosted-failed-idle',
    });
    hostedEnvironments = [
      {
        environmentId: created.environmentId!,
        provider: 'mezair-managed',
        handle: { cloudAgentRoute: 'codex-account' },
        state: 'enrolled',
        enrollmentId: 'enr-hosted',
      },
    ];
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-hosted',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
          issuedBySelf: true,
          environmentId: hostedEnvironments[0]?.environmentId,
        },
      ],
    });
    await remoteChatTick();
    await remoteChatTick();
    await remoteChatTick();
    await remoteChatTick();
    expect(getRemoteChat(created.id)?.state).toBe('failed');
    const row = db.prepare('SELECT record_json FROM remote_chats WHERE id = ?').get(created.id) as {
      record_json: string;
    };
    const record = JSON.parse(row.record_json) as Record<string, unknown>;
    record['hostedIdleSince'] = new Date(Date.now() - 6 * 60 * 1000).toISOString();
    db.prepare('UPDATE remote_chats SET record_json = ? WHERE id = ?').run(
      JSON.stringify(record),
      created.id,
    );
    await remoteChatTick();
    expect(getRemoteChat(created.id)?.state).toBe('paused');
    expect(hostedEnvironments[0]?.state).toBe('suspended');

    await sendRemoteChat({
      sessionId: created.id,
      requestId: 'fresh-session-followup',
      prompt: 'Try again',
    });
    expect(hostedEnvironments[0]?.state).toBe('provisioning');
    hostedEnvironments[0]!.state = 'enrolled';
    hostedEnvironments[0]!.enrollmentId = 'enr-hosted-fresh';
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-hosted-fresh',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
          issuedBySelf: true,
          environmentId: hostedEnvironments[0]?.environmentId,
        },
      ],
    });
    await remoteChatTick();
    expect(startInputs.at(-1)).toMatchObject({
      targetEnrollmentId: 'enr-hosted-fresh',
      prompt: expect.stringContaining('Prior local context'),
    });
    expect(startInputs.at(-1)).not.toHaveProperty('resumeThreadId');
  });

  it('checkpoints immediately when cancelled during hosted sign-in', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    const created = await createRemoteChat({
      workspaceId: 'workspace-a',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
      provider: 'codex',
      model: 'gpt-test',
      permissionMode: 'on-request',
      prompt: 'Cancel this hosted chat',
      requestId: 'hosted-cancelled-idle',
    });
    hostedEnvironments = [
      {
        environmentId: created.environmentId!,
        provider: 'mezair-managed',
        handle: { cloudAgentRoute: 'codex-account' },
        state: 'enrolled',
        enrollmentId: 'enr-hosted',
      },
    ];
    expect((await cancelRemoteChat(created.id)).state).toBe('cancelled');
    await remoteChatTick();
    expect(getRemoteChat(created.id)?.state).toBe('paused');
    expect(hostedEnvironments[0]?.state).toBe('suspended');
  });

  it('retries a failed first workspace preparation after immediate suspension', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    let prepareAttempts = 0;
    prepare = async (value) => {
      prepareAttempts += 1;
      return {
        requestId: (value as { requestId: string }).requestId,
        inputManifest: {
          workspaceDefinitionRevision: 'workspace-rev-1',
          repositories: [{ repositoryId: 'repo-a', commit: 'commit-a' }],
          bootstrapDigest: 'bootstrap-a',
        },
        sealedInputs: 'sealed',
      };
    };
    const startInputs: Array<Record<string, unknown>> = [];
    prepareStart = async (value) => {
      startInputs.push(value as Record<string, unknown>);
      return {
        requestId: (value as { requestId: string }).requestId,
        inputManifest: {},
        sealedInputs: 'start-sealed',
      };
    };
    let prepareSubmissions = 0;
    submit = async (params) => {
      const requestId = (params as { requestId: string }).requestId;
      if (requestId.includes('remote-chat-start:')) return { id: 'retry-start-job' };
      prepareSubmissions += 1;
      return { id: prepareSubmissions === 1 ? 'failed-prepare-job' : 'retry-prepare-job' };
    };
    rpcHandler = async (operation, params) => {
      if (operation !== 'job.get') return {};
      const jobId = (params as { jobId: string }).jobId;
      return jobId === 'failed-prepare-job'
        ? { job: { id: jobId, requestId: 'prepare', state: 'failed' }, attempts: [] }
        : { job: { id: jobId, requestId: 'prepare-retry', state: 'completed' }, attempts: [] };
    };
    const created = await createRemoteChat({
      workspaceId: 'workspace-a',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
      provider: 'codex',
      model: 'gpt-test',
      permissionMode: 'on-request',
      prompt: 'Initial prompt before preparation failed',
      requestId: 'hosted-preparation-retry',
    });
    hostedEnvironments = [
      {
        environmentId: created.environmentId!,
        provider: 'mezair-managed',
        handle: { cloudAgentRoute: 'codex-account' },
        state: 'enrolled',
        enrollmentId: 'enr-hosted',
      },
    ];
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-hosted',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
          issuedBySelf: true,
          environmentId: hostedEnvironments[0]?.environmentId,
        },
      ],
    });
    await remoteChatTick();
    await remoteChatTick();
    await remoteChatTick();
    expect(getRemoteChat(created.id)?.state).toBe('failed');
    await remoteChatTick();
    expect(getRemoteChat(created.id)?.state).toBe('paused');

    await sendRemoteChat({
      sessionId: created.id,
      requestId: 'retry-after-preparation-failure',
      prompt: 'Retry after bootstrap',
    });
    hostedEnvironments[0]!.state = 'enrolled';
    hostedEnvironments[0]!.enrollmentId = 'enr-hosted-fresh';
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-hosted-fresh',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
          issuedBySelf: true,
          environmentId: hostedEnvironments[0]?.environmentId,
        },
      ],
    });
    await remoteChatTick();
    await remoteChatTick();
    await remoteChatTick();
    expect(prepareAttempts).toBe(2);
    expect(startInputs.at(-1)).toMatchObject({
      targetEnrollmentId: 'enr-hosted-fresh',
      prompt: expect.stringContaining('Initial prompt before preparation failed'),
      manifestPin: {
        repositories: [{ repositoryId: 'repo-a', commit: 'commit-a' }],
      },
    });
    expect(startInputs.at(-1)).not.toHaveProperty('resumeThreadId');
  });

  it('reconciles a hosted turn completed while the desktop was offline and its worker was suspended', async () => {
    db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, created_at, updated_at) VALUES ('workspace-a', 'A', datetime('now'), datetime('now'))`,
    ).run();
    db.prepare(
      `INSERT OR IGNORE INTO chat_threads (id, workspace_id, persona_id, title) VALUES ('thread-a', 'workspace-a', 'codex', 'Thread A')`,
    ).run();
    const created = await createRemoteChat({
      workspaceId: 'workspace-a',
      target: 'mezair-hosted-cloud',
      sourceThreadId: 'thread-a',
      provider: 'codex',
      model: 'gpt-test',
      permissionMode: 'on-request',
      prompt: 'Finish while desktop is offline',
      requestId: 'hosted-offline-completion',
    });
    const record = db
      .prepare('SELECT record_json FROM remote_chats WHERE id = ?')
      .get(created.id) as { record_json: string };
    const stored = JSON.parse(record.record_json) as Record<string, unknown> & {
      turns: Array<Record<string, unknown>>;
    };
    stored.targetEnrollmentId = 'enr-hosted-old';
    stored.state = 'running';
    stored.activeTurnId = stored.turns[0]?.['id'];
    stored.jobId = 'completed-offline-job';
    stored.turns[0]!.jobId = 'completed-offline-job';
    stored.turns[0]!.requestJson = JSON.stringify({
      requestId: 'remote-chat-start:offline',
      inputManifest: {
        workspaceDefinitionRevision: 'workspace-rev-1',
        repositories: [{ repositoryId: 'repo-a', commit: 'commit-a' }],
        bootstrapDigest: 'bootstrap-a',
      },
      sealedInputs: 'sealed',
    });
    db.prepare('UPDATE remote_chats SET record_json = ?, state = ? WHERE id = ?').run(
      JSON.stringify(stored),
      'running',
      created.id,
    );
    hostedEnvironments = [
      {
        environmentId: created.environmentId!,
        provider: 'mezair-managed',
        handle: { cloudAgentRoute: 'codex-account' },
        state: 'suspended',
      },
    ];
    rpcHandler = async (operation, params) => {
      if (operation !== 'job.get') return {};
      return {
        job: {
          id: (params as { jobId: string }).jobId,
          requestId: 'remote-chat-start:offline',
          state: 'completed',
        },
        attempts: [{ id: 'attempt-offline', state: 'completed', sealedResult: 'ciphertext' }],
      };
    };
    openedTaskResult = {
      assistantOutput: 'Completed while the desktop was closed.',
      resumeHandle: 'provider-thread-offline',
    };

    await remoteChatTick();
    expect(getRemoteChat(created.id)).toMatchObject({
      state: 'paused',
      turns: [{ state: 'completed', response: 'Completed while the desktop was closed.' }],
    });
  });

  it('blocks the device shortcut to a managed worker before reading a reusable login', async () => {
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-target',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'mezair-managed',
        },
      ],
    });
    await expect(
      createRemoteChat({ ...input, provider: 'codex', credentialChoice: 'codex-host-auth' }),
    ).rejects.toThrow(/verified customer/);
    expect(calls).toEqual([]);
  });
  it('blocks a retired cloud launch before creating jobs', async () => {
    resolveDevice = () => ({
      devices: [{ enrollmentId: 'enr-target', revoked: false, enrollmentClass: 'ephemeral' }],
    });
    await expect(createRemoteChat({ ...input, provider: 'devin' })).rejects.toThrow(/retired/);
    expect(calls).toEqual([]);
  });
  it.each(['cursor', 'openai', 'azure', 'llmgateway'] as const)(
    'uses configured cloud credentials for %s',
    async (provider) => {
      resolveDevice = () => ({
        devices: [
          {
            enrollmentId: 'enr-target',
            revoked: false,
            enrollmentClass: 'ephemeral',
            provider: 'cloudflare-sandbox',
          },
        ],
      });
      const chat = await createRemoteChat({ ...input, provider });
      expect(chat.credentialChoice).toBe('cloud-provider');
    },
  );

  it('rejects disabled cloud providers before preparing any jobs', async () => {
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-target',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'cloudflare-sandbox',
        },
      ],
    });
    cloudProviderEnabled = false;
    await expect(createRemoteChat(input)).rejects.toThrow(/Enable this provider/);
    expect(calls).toEqual([]);
  });

  it('rejects missing configured cloud credentials before preparing any jobs', async () => {
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-target',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'cloudflare-sandbox',
        },
      ],
    });
    credentialAvailabilityError = new Error('Connect Cursor in Cloud agent settings.');
    await expect(createRemoteChat(input)).rejects.toThrow(/Connect Cursor/);
    expect(calls).toEqual([]);
  });
  it('defaults cloud Codex chats to device sign-in and seals a stable auth session identity', async () => {
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-target',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'cloudflare-sandbox',
        },
      ],
    });
    const prepareChat = vi.fn(prepare);
    prepare = prepareChat;
    const startInputs: Array<Record<string, unknown>> = [];
    prepareStart = async (value) => {
      startInputs.push(value as Record<string, unknown>);
      return {
        requestId: (value as { requestId: string }).requestId,
        inputManifest: {
          workspaceDefinitionRevision: 'prepared-revision',
          repositories: [],
          bootstrapDigest: 'none',
        },
        sealedInputs: 'start-sealed',
      };
    };
    rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
    const chat = await createRemoteChat({ ...input, provider: 'codex' });
    expect(chat.target).toBe('device');
    expect(chat.credentialChoice).toBe('codex-account');
    const identity = { authMode: 'codex-account', authSessionId: chat.id, checkoutId: chat.id };
    expect(prepareChat.mock.calls[0]?.[0]).toMatchObject(identity);
    await remoteChatTick();
    expect(startInputs[0]).toMatchObject(identity);
    expect(JSON.stringify(calls)).not.toContain('access_token');
    vi.mocked(verifyCustomerWorker).mockResolvedValueOnce(false);
    await expect(
      sendRemoteChat({ sessionId: chat.id, requestId: 'revoked-follow-up', prompt: 'Continue' }),
    ).rejects.toThrow(/no longer authorized/);
    expect(startInputs).toHaveLength(1);
  });

  it('rejects unavailable launch-host auth before creating a cloud job', async () => {
    resolveDevice = () => ({
      devices: [
        {
          enrollmentId: 'enr-target',
          revoked: false,
          enrollmentClass: 'ephemeral',
          provider: 'cloudflare-sandbox',
        },
      ],
    });
    credentialAvailabilityError = new Error('Host Codex auth is unavailable');
    await expect(
      createRemoteChat({ ...input, provider: 'codex', credentialChoice: 'codex-host-auth' }),
    ).rejects.toThrow('Host Codex auth is unavailable');
    expect(calls).toEqual([]);
    expect(listRemoteChats()).toEqual([]);
  });

  it('deduplicates creation and rejects request-id reuse with different parameters', async () => {
    const first = await createRemoteChat(input);
    const duplicate = await createRemoteChat(input);
    expect(duplicate.id).toBe(first.id);
    expect(listRemoteChats('workspace-a')).toHaveLength(1);
    await expect(createRemoteChat({ ...input, prompt: 'Different prompt' })).rejects.toThrow(
      /reused/,
    );
  });

  it('persists and replays the exact sealed preparation request after a lost response', async () => {
    let attempt = 0;
    submit = async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('connection dropped after submit');
      return { id: 'prep-job-1' };
    };
    const created = await createRemoteChat(input);
    const durable = getRemoteChat(created.id)!;
    expect(durable.prepareJobId).toBeUndefined();
    const storedBefore = db
      .prepare('SELECT record_json FROM remote_chats WHERE id = ?')
      .get(created.id) as { record_json: string };
    const exactBefore = JSON.parse(storedBefore.record_json).prepareRequestJson;
    await import('../remote-chat.service').then(({ remoteChatTick }) => remoteChatTick());
    const storedAfter = db
      .prepare('SELECT record_json FROM remote_chats WHERE id = ?')
      .get(created.id) as { record_json: string };
    expect(JSON.parse(storedAfter.record_json).prepareJobId).toBe('prep-job-1');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
    expect(JSON.stringify(calls[0])).toBe(exactBefore);
  });

  it.each(['fresh', 'late', 'lost-read', 'reconnecting'])(
    'recovers an interrupted start automatically when unlock races a healthy host refresh (%s)',
    async (timing) => {
      vi.useFakeTimers();
      const chat = await createRemoteChat(input);
      const gate = Promise.withResolvers<void>();
      const sent = Promise.withResolvers<void>();
      let connected = true;
      const host = () => ({ ...context, hasHealthyHostPush: () => connected });
      configureRemoteChatContext(host);
      rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
      submit = async () => {
        sent.resolve();
        await gate.promise;
        throw new BackendRpcError({ code: 'unavailable', retryable: true });
      };
      remoteChatOnReady();
      await sent.promise;
      configureRemoteChatContext(() => null);
      remoteChatOnGone();
      if (timing !== 'fresh') await vi.advanceTimersByTimeAsync(65_000);
      configureRemoteChatContext(host);
      remoteChatOnReady();
      gate.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(2);
      const jobId = 'same-start-job';
      submit = async () => {
        remoteChatOnHostEvent({
          enrollmentId: input.targetEnrollmentId,
          eventKind: 'attempt.reported',
          jobId,
        });
        if (timing === 'reconnecting') connected = false;
        return { id: jobId };
      };
      let lost = timing === 'lost-read';
      rpcHandler = () => {
        if (lost) {
          lost = false;
          throw new Error('confirmation unavailable');
        }
        return chatJob(input.targetEnrollmentId, jobId, 'completed');
      };
      const beforeRetry = Date.now();
      await vi.advanceTimersToNextTimerAsync();
      expect(Date.now() - beforeRetry).toBeGreaterThanOrEqual(25_000);
      expect(Date.now() - beforeRetry).toBeLessThanOrEqual(35_000);
      expect(calls).toHaveLength(3);
      expect(calls[2]).toEqual(calls[1]);
      if (timing === 'reconnecting') {
        connected = true;
        remoteChatOnHostConnectivityChanged();
        await vi.advanceTimersByTimeAsync(35_000);
      }
      if (timing === 'lost-read') {
        expect(getRemoteChat(chat.id)?.error).toBe('confirmation unavailable');
        await vi.advanceTimersToNextTimerAsync();
      }
      expect(getRemoteChat(chat.id)).toMatchObject({
        jobId,
        state: 'completed',
        turns: [{ response: 'The answer.' }],
      });
      expect(getRemoteChat(chat.id)?.error).toBeUndefined();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls).toHaveLength(3);
      const readIds = rpcCalls
        .filter((call) => call.operation === 'job.get')
        .map((call) => (call.params as { jobId: string }).jobId);
      expect(readIds).toEqual(
        timing === 'lost-read' ? ['prep-job-1', jobId, jobId] : ['prep-job-1', jobId],
      );
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('catches up a late preparation and its start without rereading unrelated live chats', async () => {
    vi.useFakeTimers();
    submit = async () => {
      throw new Error('lost preparation reply');
    };
    const chat = await createRemoteChat(input);
    const [unrelated] = runningChats(1);
    await vi.advanceTimersByTimeAsync(65_000);
    const reads: string[] = [];
    configureRemoteChatContext(() => ({
      ...context,
      hasHealthyHostPush: () => true,
      readHostJob: async (target, jobId) => {
        reads.push(jobId);
        return chatJob(target, jobId, jobId === unrelated ? 'running' : 'completed');
      },
    }));
    submit = async () => {
      const jobId = calls.length === 2 ? 'prep-job-1' : 'late-start';
      remoteChatOnHostEvent({
        eventKind: 'attempt.reported',
        enrollmentId: input.targetEnrollmentId,
        jobId,
      });
      return { id: jobId };
    };
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getRemoteChat(chat.id)).toMatchObject({ jobId: 'late-start', state: 'completed' });
    expect(calls).toHaveLength(3);
    expect(calls[1]).toEqual(calls[0]);
    expect(reads).toEqual([unrelated, 'prep-job-1', 'late-start']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([59_900, 65_000])(
    'backs off only the missed job and wakes it on a report (age %i)',
    async (age) => {
      vi.useFakeTimers();
      const chat = await createRemoteChat(input);
      const [other] = runningChats(1);
      await vi.advanceTimersByTimeAsync(age);
      const jobId = 'late-start';
      const reads: string[] = [];
      let available = false;
      configureRemoteChatContext(() => ({
        ...context,
        hasHealthyHostPush: () => true,
        readHostJob: async (target, id) => {
          reads.push(id);
          if (id === jobId && !available) throw new Error('temporary disconnect');
          return chatJob(target, id, id === other ? 'running' : 'completed');
        },
      }));
      const report = {
        enrollmentId: input.targetEnrollmentId,
        eventKind: 'attempt.reported',
        jobId,
      };
      submit = async () => {
        remoteChatOnHostEvent(report);
        return { id: jobId };
      };
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      expect(getRemoteChat(chat.id)?.error).toBe('temporary disconnect');
      expect(reads.filter((id) => id === other)).toHaveLength(1);
      reads.length = 0;
      for (let attempt = 0; attempt < 8; attempt++) {
        const before = Date.now();
        await vi.advanceTimersByTimeAsync(1_000);
        remoteChatOnHostConnectivityChanged();
        await vi.advanceTimersToNextTimerAsync();
        expect(reads.splice(0)).toEqual([jobId]);
        expect(Date.now() - before).toBeGreaterThanOrEqual(
          Math.min(25_000 * 2 ** attempt, 900_000),
        );
        expect(Date.now() - before).toBeLessThanOrEqual(Math.min(35_000 * 2 ** attempt, 900_000));
      }
      available = true;
      remoteChatOnHostEvent(report);
      await vi.advanceTimersByTimeAsync(0);
      expect(getRemoteChat(chat.id)?.state).toBe('completed');
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(reads).toEqual([jobId]);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['same drain', 'later report', 'stale preparation report'])(
    'keeps the first confirmation when another read crosses 60 seconds (%s)',
    async (otherRead) => {
      vi.useFakeTimers();
      const [other] = runningChats(1);
      await vi.advanceTimersByTimeAsync(1);
      const chat = await createRemoteChat(input);
      const jobId = 'just-before-cutoff';
      const reads: string[] = [];
      const held = Promise.withResolvers<void>();
      let slow = otherRead !== 'later report';
      configureRemoteChatContext(() => ({
        ...context,
        hasHealthyHostPush: () => true,
        readHostJob: async (target, id) => {
          reads.push(id);
          if (otherRead === 'stale preparation report' && id === 'prep-job-1') {
            remoteChatOnHostEvent({
              eventKind: 'attempt.reported',
              enrollmentId: input.targetEnrollmentId,
              jobId: id,
            });
          }
          if (id === other && slow) await held.promise;
          return chatJob(target, id, id === other ? 'running' : 'completed');
        },
      }));
      submit = async () => {
        remoteChatOnHostEvent({
          eventKind: 'attempt.reported',
          enrollmentId: input.targetEnrollmentId,
          jobId,
        });
        return { id: jobId };
      };
      await vi.advanceTimersByTimeAsync(56_900);
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(2600);
      expect(getRemoteChat(chat.id)?.jobId).toBe(jobId);
      if (otherRead === 'later report') {
        slow = true;
        remoteChatOnHostEvent({
          eventKind: 'attempt.reported',
          enrollmentId: input.targetEnrollmentId,
          jobId: other,
        });
        await vi.advanceTimersByTimeAsync(0);
      }
      await vi.advanceTimersByTimeAsync(600);
      held.resolve();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(getRemoteChat(chat.id)?.state).toBe('completed');
      expect(reads.filter((id) => id === jobId)).toHaveLength(1);
      expect(reads.filter((id) => id === 'prep-job-1')).toHaveLength(1);
      expect(reads.filter((id) => id === other)).toHaveLength(otherRead === 'later report' ? 2 : 1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['rotation', 'new enrollment', 'disconnected'])(
    'rechecks the credential before account fallback after a direct miss during %s',
    async (mode) => {
      const [jobId] = runningChats(1);
      const used: string[] = [];
      rpcHandler = (_operation, _params, token) => {
        used.push(token);
        return chatJob(input.targetEnrollmentId, jobId!, 'completed');
      };
      configureRemoteChatContext(() => ({
        ...context,
        readHostJob: async () => {
          if (mode === 'disconnected') remoteChatOnGone();
          configureRemoteChatContext(() => ({
            ...context,
            accessToken: 'replacement',
            enrollmentId: mode === 'new enrollment' ? 'another-device' : context.enrollmentId,
          }));
          return null;
        },
      }));
      await remoteChatTick();
      expect(used).toEqual(mode === 'rotation' ? ['replacement'] : []);
      if (mode === 'rotation') expect(listRemoteChats()[0]?.state).toBe('completed');
    },
  );

  it.each(['report', 'direct miss', 'retry', 'full'])(
    'recovers buffered reports if a second rotation interrupts the %s read',
    async (source) => {
      vi.useFakeTimers();
      const jobs = runningChats(3);
      let visible = true;
      let finishing = false;
      let failures = source === 'retry' ? 2 : 0;
      const gate = Promise.withResolvers<void>();
      const reads: string[] = [];
      configureRemoteChatContext(() =>
        visible
          ? {
              ...context,
              hasHealthyHostPush: () => true,
              readHostJob: async (target, id) => {
                if (finishing) {
                  if (failures > 0) {
                    failures -= 1;
                    throw new BackendRpcError({
                      code: 'unavailable',
                      retryable: true,
                      retryAfterMs: 120_000,
                    });
                  }
                  reads.push(id);
                  if (reads.length === 1) {
                    await gate.promise;
                    if (source === 'direct miss') return null;
                  }
                }
                return chatJob(target, id, finishing ? 'completed' : 'running');
              },
            }
          : null,
      );
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      visible = false;
      finishing = true;
      if (source === 'full') remoteChatOnHostEvent();
      else
        for (const jobId of jobs.slice(0, 2))
          remoteChatOnHostEvent({
            eventKind: 'attempt.reported',
            enrollmentId: input.targetEnrollmentId,
            jobId,
          });
      visible = true;
      remoteChatOnCredentialReady();
      if (source === 'retry') {
        await vi.advanceTimersByTimeAsync(119_999);
        expect(reads).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
      } else await vi.advanceTimersByTimeAsync(0);
      expect(reads).toHaveLength(1);
      visible = false;
      gate.resolve();
      await vi.advanceTimersByTimeAsync(1);
      expect(rpcCalls).toEqual([]);
      visible = true;
      remoteChatOnCredentialReady();
      await vi.advanceTimersByTimeAsync(1);
      if (source !== 'full') expect(reads).not.toContain(jobs[2]);
      expect(listRemoteChats().filter((chat) => chat.state === 'completed')).toHaveLength(
        source === 'full' ? 3 : 2,
      );
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['visible', 'interrupted', 'expired'])(
    'uses a completion at the server deadline ahead of local backoff (%s)',
    async (mode) => {
      vi.useFakeTimers();
      const [sibling, delayed] = runningChats(2);
      const reads: string[] = [];
      let visible = true;
      let active = false;
      let interrupt = mode !== 'visible';
      // The live report gets one read at the service deadline. Refuse that
      // retry too so a second report can interrupt genuine local backoff.
      let refusals = 2;
      configureRemoteChatContext(() =>
        visible
          ? {
              ...context,
              hasHealthyHostPush: () => true,
              readHostJob: async (target, id) => {
                if (!active) return chatJob(target, id, 'running');
                reads.push(id);
                if (id === delayed && refusals-- > 0) {
                  throw new BackendRpcError({
                    code: 'unavailable',
                    retryable: true,
                    retryAfterMs: 5_000,
                  });
                }
                if (id === sibling && interrupt) {
                  interrupt = false;
                  visible = false;
                }
                return chatJob(target, id, 'completed');
              },
            }
          : null,
      );
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      const report = (jobId: string) =>
        remoteChatOnHostEvent({
          eventKind: 'attempt.reported',
          enrollmentId: input.targetEnrollmentId,
          jobId,
        });
      active = true;
      report(delayed!);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(mode === 'expired' ? 6_000 : 3_000);
      expect(reads).toEqual([delayed, delayed]);
      if (mode !== 'visible') {
        // The other read is first in the same batch and loses its credential.
        db.prepare(
          "UPDATE remote_chats SET updated_at='2090-01-01' WHERE handoff_id='handoff-0'",
        ).run();
        report(sibling!);
      }
      report(delayed!);
      await vi.advanceTimersByTimeAsync(0);
      if (mode !== 'visible') {
        expect(visible).toBe(false);
        visible = true;
        remoteChatOnCredentialReady();
      }
      if (mode !== 'expired') {
        await vi.advanceTimersByTimeAsync(1_999);
        expect(reads.filter((id) => id === delayed)).toHaveLength(2);
      }
      await vi.advanceTimersByTimeAsync(1);
      expect(reads.filter((id) => id === delayed)).toHaveLength(3);
      expect(listRemoteChats().find((chat) => chat.jobId === delayed)?.state).toBe('completed');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('uses the job acknowledged while the full batch was busy to enforce Retry-After', async () => {
    vi.useFakeTimers();
    const [first, second] = runningChats(2);
    const { id } = listRemoteChats().find((chat) => chat.jobId === second)!;
    const saved = (
      db.prepare('SELECT record_json FROM remote_chats WHERE id=?').get(id) as {
        record_json: string;
      }
    ).record_json;
    // This sealed start has no ID when the full batch is captured.
    db.prepare(
      `UPDATE remote_chats SET record_json=json_remove(record_json,'$.turns[0].jobId','$.jobId'),
      updated_at='2000-01-01' WHERE id=?`,
    ).run(id);
    const sibling = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<JobGetResult>();
    const seen: string[] = [];
    configureRemoteChatContext(() => ({
      ...context,
      hasHealthyHostPush: () => true,
      readHostJob: async (target, jobId) => {
        seen.push(jobId);
        if (jobId === first) await sibling.promise;
        else if (seen.length === 2) return reading.promise;
        return chatJob(target, jobId, jobId === first ? 'running' : 'completed');
      },
    }));
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([first]);
    db.prepare('UPDATE remote_chats SET record_json=? WHERE id=?').run(saved, id);
    sibling.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([first, second]);
    rpcHandler = () => ({ job: { id: second, state: 'completed' } });
    await cancelRemoteChat(id);
    reading.reject(
      new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 }),
    );
    await vi.advanceTimersByTimeAsync(119_999);
    expect(seen).toEqual([first, second]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual([first, second, second]);
    expect(getRemoteChat(id)?.state).toBe('completed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [1_000, 2_000, false],
    [1_000, 2_000, true],
    [2_000, 2_000, false],
    [5_000, 5_000, false],
    [5_000, 2_000, false],
    [120_000, 2_000, false],
  ] as const)(
    'keeps a hidden result deadline of %i ms with Stop at %i ms (wake late %s)',
    async (delay, stopDelay, late) => {
      vi.useFakeTimers();
      const [jobId] = runningChats(1);
      const held = Promise.withResolvers<JobGetResult>();
      let visible = true;
      let reads = 0;
      configureRemoteChatContext(() =>
        visible
          ? {
              ...context,
              hasHealthyHostPush: () => true,
              readHostJob: async (target, id) => {
                reads += 1;
                if (reads === 2) return held.promise;
                return chatJob(target, id, reads === 1 ? 'running' : 'completed');
              },
            }
          : null,
      );
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      const chat = listRemoteChats()[0]!;
      const report = {
        eventKind: 'attempt.reported',
        enrollmentId: input.targetEnrollmentId,
        jobId,
      };
      remoteChatOnHostEvent(report);
      await vi.advanceTimersByTimeAsync(0);
      rpcHandler = () => {
        throw new BackendRpcError({
          code: 'unavailable',
          retryable: true,
          retryAfterMs: stopDelay,
        });
      };
      await cancelRemoteChat(chat.id);
      visible = false;
      held.reject(
        new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: delay }),
      );
      await vi.advanceTimersByTimeAsync(late ? stopDelay + 1_000 : 0);
      visible = true;
      rpcHandler = () => {
        throw new BackendRpcError({ code: 'forbidden', retryable: false });
      };
      remoteChatOnCredentialReady();
      if (delay === 5_000 && stopDelay < delay) remoteChatOnHostEvent(report);
      if (!late) await vi.advanceTimersByTimeAsync(Math.min(stopDelay, delay) - 1);
      expect(reads).toBe(2);
      expect(rpcCalls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(rpcCalls.map((r) => r.operation)).toEqual(
        delay < stopDelay ? ['job.cancel'] : ['job.cancel', 'job.cancel'],
      );
      if (delay === 120_000) remoteChatOnHostEvent(report);
      if (delay > stopDelay) {
        await vi.advanceTimersByTimeAsync(delay - stopDelay - 1);
        expect(reads).toBe(2);
      }
      await vi.advanceTimersByTimeAsync(1);
      expect(reads).toBe(3);
      expect(getRemoteChat(chat.id)?.state).toBe('completed');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([true, false])(
    'keeps the result read on reconnect when overdue Stop fails (retryable %s)',
    async (retryable) => {
      vi.useFakeTimers();
      runningChats(1);
      let reads = 0;
      configureRemoteChatContext(() => ({
        ...context,
        hasHealthyHostPush: () => true,
        readHostJob: async (target, id) => {
          reads++;
          return chatJob(target, id, 'completed');
        },
      }));
      const chat = listRemoteChats()[0]!;
      rpcHandler = () => {
        if (rpcCalls.length === 1) throw new Error('no reply');
        throw new BackendRpcError(
          retryable
            ? { code: 'unavailable', retryable, retryAfterMs: 120_000 }
            : { code: 'forbidden', retryable },
        );
      };
      await cancelRemoteChat(chat.id);
      remoteChatOnGone();
      await vi.advanceTimersByTimeAsync(3_000);
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(1);
      expect(rpcCalls.map((r) => r.operation)).toEqual(['job.cancel', 'job.cancel']);
      expect(reads).toBe(1);
      expect(getRemoteChat(chat.id)?.state).toBe('completed');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['busy drain', 'hidden bearer'])(
    'keeps one fast report retry when Stop is already due after a %s',
    async (mode) => {
      vi.useFakeTimers();
      const [sibling, jobId] = runningChats(2);
      const held = Promise.withResolvers<void>();
      let visible = true;
      let ready = false;
      let reads = 0;
      let otherReads = 0;
      configureRemoteChatContext(() =>
        visible
          ? {
              ...context,
              hasHealthyHostPush: () => true,
              readHostJob: async (target, id) => {
                if (!ready) return chatJob(target, id, 'running');
                if (id === sibling) {
                  otherReads++;
                  await held.promise;
                  return chatJob(target, id, 'completed');
                }
                reads++;
                if (reads <= 2)
                  throw new BackendRpcError({
                    code: 'unavailable',
                    retryable: true,
                    retryAfterMs: 1_000,
                  });
                return chatJob(target, id, 'completed');
              },
            }
          : null,
      );
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      ready = true;
      const chat = listRemoteChats().find((c) => c.jobId === jobId)!;
      const report = (id: string) =>
        remoteChatOnHostEvent({
          eventKind: 'attempt.reported',
          enrollmentId: input.targetEnrollmentId,
          jobId: id,
        });
      rpcHandler = () => {
        if (rpcCalls.length === 1) throw new Error('Stop lost');
        throw new BackendRpcError({ code: 'forbidden', retryable: false });
      };
      await cancelRemoteChat(chat.id);
      if (mode === 'busy drain') {
        report(sibling!);
        await vi.advanceTimersByTimeAsync(0);
      } else visible = false;
      report(jobId!);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(reads).toBe(0);
      if (mode === 'busy drain') held.resolve();
      else {
        visible = true;
        remoteChatOnCredentialReady();
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(rpcCalls.map((r) => r.operation)).toEqual(['job.cancel', 'job.cancel']);
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(999);
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(reads).toBe(2);
      await vi.advanceTimersByTimeAsync(49_999);
      expect(reads).toBe(2);
      await vi.advanceTimersByTimeAsync(20_001);
      expect(reads).toBe(3);
      expect(getRemoteChat(chat.id)?.state).toBe('completed');
      expect(otherReads).toBe(mode === 'busy drain' ? 1 : 0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('backs off after the first report retry at the service deadline', async () => {
    vi.useFakeTimers();
    const [jobId] = runningChats(1);
    let reads = 0;
    configureRemoteChatContext(() => ({
      ...context,
      hasHealthyHostPush: () => true,
      readHostJob: async (target, id) => {
        reads++;
        if (reads === 2 || reads === 3)
          throw new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 1_000 });
        return chatJob(target, id, reads === 1 ? 'running' : 'completed');
      },
    }));
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(0);
    remoteChatOnHostEvent({
      eventKind: 'attempt.reported',
      enrollmentId: input.targetEnrollmentId,
      jobId,
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(reads).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toBe(3);
    await vi.advanceTimersByTimeAsync(49_999);
    expect(reads).toBe(3);
    await vi.advanceTimersByTimeAsync(20_001);
    expect(reads).toBe(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, 5_000])(
    'uses a completion report while Stop backs off and the read waits %i ms',
    async (delay) => {
      vi.useFakeTimers();
      const [jobId] = runningChats(1);
      let reads = 0;
      configureRemoteChatContext(() => ({
        ...context,
        hasHealthyHostPush: () => true,
        readHostJob: async (target, id) => {
          reads++;
          if (delay && reads === 2)
            throw new BackendRpcError({
              code: 'unavailable',
              retryable: true,
              retryAfterMs: delay,
            });
          return chatJob(target, id, reads === 1 ? 'running' : 'completed');
        },
      }));
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      const chat = listRemoteChats()[0]!;
      rpcHandler = () => {
        throw new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 });
      };
      await cancelRemoteChat(chat.id);
      const report = {
        eventKind: 'attempt.reported',
        enrollmentId: input.targetEnrollmentId,
        jobId,
      };
      remoteChatOnHostEvent(report);
      await vi.advanceTimersByTimeAsync(0);
      if (delay) {
        remoteChatOnHostEvent(report);
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(reads).toBe(2);
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(getRemoteChat(chat.id)?.state).toBe('completed');
      expect(reads).toBe(delay ? 3 : 2);
      expect(rpcCalls.map((r) => r.operation)).toEqual(['job.cancel']);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('keeps Stop manual after a definitive refusal before the automatic limit', async () => {
    vi.useFakeTimers();
    runningChats(1);
    configureRemoteChatContext(() => ({
      ...context,
      hasHealthyHostPush: () => true,
      readHostJob: async (target, id) => chatJob(target, id, 'running'),
    }));
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(0);
    const chat = listRemoteChats()[0]!;
    rpcHandler = () => {
      if (rpcCalls.length === 2) throw new BackendRpcError({ code: 'forbidden', retryable: false });
      throw new Error('no reply');
    };
    await cancelRemoteChat(chat.id);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(rpcCalls).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
    await cancelRemoteChat(chat.id);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(rpcCalls).toHaveLength(3);
    expect(getRemoteChat(chat.id)?.error).toMatch(/confirm.*Stop/i);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('skips terminal history when rotation interrupts a full refresh', async () => {
    vi.useFakeTimers();
    const [one, two] = runningChats(67);
    db.prepare(
      `UPDATE remote_chats SET state='completed',
      record_json=json_set(record_json,'$.state','completed'),updated_at='2000-01-01'
      WHERE handoff_id NOT IN ('handoff-0','handoff-1')`,
    ).run();
    let visible = true;
    const reads: string[] = [];
    configureRemoteChatContext(() =>
      visible
        ? {
            ...context,
            hasHealthyHostPush: () => true,
            readHostJob: async (target, id) => {
              reads.push(id);
              if (reads.length === 2) visible = false;
              return chatJob(target, id, reads.length === 1 ? 'running' : 'completed');
            },
          }
        : null,
    );
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.slice().sort()).toEqual([one, two].sort());
    visible = true;
    remoteChatOnCredentialReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.slice(2)).toEqual([reads[1]]);
    expect(listRemoteChats().filter((chat) => chat.state === 'completed')).toHaveLength(66);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['late Stop', 'hidden bearer', 'late Stop during rotation'])(
    'respects the read deadline across %s, a queued report and a full refresh',
    async (mode) => {
      vi.useFakeTimers();
      const [jobId] = runningChats(1);
      const held = Promise.withResolvers<JobGetResult>();
      const stopped = Promise.withResolvers<unknown>();
      let reads = 0;
      let visible = true;
      configureRemoteChatContext(() =>
        visible
          ? {
              ...context,
              hasHealthyHostPush: () => true,
              readHostJob: async (target, id) => {
                reads += 1;
                if (reads === 2) return held.promise;
                return chatJob(target, id, reads === 1 ? 'running' : 'completed');
              },
            }
          : null,
      );
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      rpcHandler = () => stopped.promise;
      const chat = listRemoteChats()[0]!;
      const stopping = mode === 'hidden bearer' ? undefined : cancelRemoteChat(chat.id);
      const report = {
        eventKind: 'attempt.reported',
        enrollmentId: input.targetEnrollmentId,
        jobId,
      };
      remoteChatOnHostEvent(report);
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(2);
      visible = mode === 'late Stop';
      stopped.resolve({ job: { id: jobId, state: 'completed' } });
      await stopping;
      held.reject(
        new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 }),
      );
      await vi.advanceTimersByTimeAsync(0);
      visible = true;
      remoteChatOnCredentialReady();
      await vi.advanceTimersByTimeAsync(1);
      expect(reads).toBe(2);
      remoteChatOnHostEvent(report);
      await remoteChatTick();
      await vi.advanceTimersByTimeAsync(119_998);
      expect(reads).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(reads).toBe(3);
      expect(getRemoteChat(chat.id)?.state).toBe('completed');
      expect(rpcCalls.map((r) => r.operation)).toEqual(stopping ? ['job.cancel'] : []);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('catches a missed completion behind a delayed chat without rereading healthy peers', async () => {
    vi.useFakeTimers();
    const [jobId, other] = runningChats(2);
    const reads: string[] = [];
    let visible = true;
    let finished = false;
    configureRemoteChatContext(() =>
      visible
        ? {
            ...context,
            hasHealthyHostPush: () => true,
            readHostJob: async (target, id) => {
              reads.push(id);
              return chatJob(target, id, finished && id === jobId ? 'completed' : 'running');
            },
          }
        : null,
    );
    submit = async () => {
      throw new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 });
    };
    await createRemoteChat(input);
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.splice(0).sort()).toEqual([jobId, other].sort());
    visible = false;
    finished = true;
    await remoteChatTick();
    const report = { eventKind: 'attempt.reported', enrollmentId: input.targetEnrollmentId, jobId };
    remoteChatOnHostEvent(report);
    remoteChatOnHostEvent(report);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads).toEqual([]);
    visible = true;
    remoteChatOnCredentialReady();
    await vi.advanceTimersByTimeAsync(1);
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(118_998);
    expect(reads).toEqual([jobId]);
    expect(listRemoteChats().find((chat) => chat.jobId === jobId)?.state).toBe('completed');
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
  });

  it.each(['running', 'stopping'])(
    'retries a missed report for a %s job without waking its healthy sibling',
    async (mode) => {
      vi.useFakeTimers();
      const [jobId, other] = runningChats(2);
      const reads: string[] = [];
      let finished = false;
      let failOnce = false;
      configureRemoteChatContext(() => ({
        ...context,
        hasHealthyHostPush: () => true,
        readHostJob: async (target, id) => {
          reads.push(id);
          if (failOnce) {
            failOnce = false;
            throw new Error('read interrupted');
          }
          return chatJob(target, id, finished && id === jobId ? 'completed' : 'running');
        },
      }));
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads.splice(0).sort()).toEqual([jobId, other].sort());
      if (mode === 'stopping') {
        rpcHandler = () => ({ job: { id: jobId, state: 'cancel-requested' } });
        await cancelRemoteChat(listRemoteChats().find((chat) => chat.jobId === jobId)!.id);
      }
      finished = failOnce = true;
      remoteChatOnHostEvent({
        eventKind: 'attempt.reported',
        enrollmentId: input.targetEnrollmentId,
        jobId,
      });
      await vi.advanceTimersByTimeAsync(24_999);
      expect(reads).toEqual([jobId]);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(reads).toEqual([jobId, jobId]);
      expect(rpcCalls.map((r) => r.operation)).toEqual(mode === 'stopping' ? ['job.cancel'] : []);
      expect(listRemoteChats().find((chat) => chat.jobId === jobId)?.state).toBe('completed');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('respects a server delay while another chat uses its own fallback timer', async () => {
    vi.useFakeTimers();
    const [delayed, polling] = runningChats(2);
    const reads: string[] = [];
    let available = false;
    configureRemoteChatContext(() => ({
      ...context,
      hasHealthyHostPush: () => false,
      readHostJob: async (target, id) => {
        reads.push(id);
        if (id === delayed && !available)
          throw new BackendRpcError({
            code: 'unavailable',
            retryable: true,
            retryAfterMs: 120_000,
          });
        return chatJob(target, id, id === polling && !available ? 'running' : 'completed');
      },
    }));
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.splice(0).sort()).toEqual([delayed, polling].sort());
    available = true;
    await vi.advanceTimersByTimeAsync(119_999);
    expect(reads.splice(0)).toEqual([polling]);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toEqual([delayed]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['prepare', 'start', 'cancel prepare', 'cancel start'])(
    'honors a server delay before a saved %s gets a job id',
    async (stage) => {
      const preparing = stage.endsWith('prepare');
      const cancelling = stage.startsWith('cancel');
      vi.useFakeTimers();
      const blocked = async () => {
        throw new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 });
      };
      if (preparing) submit = blocked;
      const chat = await createRemoteChat(input);
      const seen = preparing ? 1 : 2;
      configureRemoteChatContext(() => ({ ...context, hasHealthyHostPush: () => true }));
      rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
      submit = blocked;
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(seen);
      submit = async () => ({ id: 'acknowledged' });
      rpcHandler = (op) =>
        op === 'job.cancel'
          ? { job: { id: 'acknowledged', state: 'cancelled' } }
          : chatJob(input.targetEnrollmentId, 'acknowledged', 'running');
      if (cancelling) expect((await cancelRemoteChat(chat.id)).state).toBe('cancel-requested');
      await vi.advanceTimersByTimeAsync(36_000);
      expect(calls).toHaveLength(seen);
      remoteChatOnGone();
      remoteChatOnReady();
      await remoteChatTick();
      remoteChatOnHostConnectivityChanged();
      await vi.advanceTimersByTimeAsync(83_999);
      expect(calls).toHaveLength(seen);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(seen + 1);
      expect(calls[seen]).toEqual(calls[seen - 1]);
      if (cancelling) {
        expect(getRemoteChat(chat.id)?.state).toBe('cancelled');
        expect(
          rpcCalls.filter((call) => call.operation === 'job.cancel').map((call) => call.params),
        ).toEqual([{ jobId: 'acknowledged' }]);
      } else if (!preparing) expect(getRemoteChat(chat.id)?.jobId).toBe('acknowledged');
      expect(rpcCalls.filter((call) => call.operation === 'job.get')).toHaveLength(
        cancelling ? seen - 1 : seen,
      );
    },
  );

  it.each(['scope', 'turn', 'sealed request', 'job id', 'ended'])(
    'ignores a late server delay after the saved %s changes',
    async (change) => {
      const chat = await createRemoteChat(input);
      const sent = Promise.withResolvers<void>();
      const held = Promise.withResolvers<{ id: string }>();
      rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
      submit = async () => {
        sent.resolve();
        return held.promise;
      };
      const tick = remoteChatTick();
      await sent.promise;
      configureRemoteChatContext(() => null);
      const read = db.prepare('SELECT record_json FROM remote_chats WHERE id = ?').pluck();
      const record = JSON.parse(read.get(chat.id) as string);
      if (change === 'scope') record.accountId = 'other';
      if (change === 'turn') record.activeTurnId = record.turns[0].id = 'next';
      if (change === 'sealed request')
        record.turns[0].requestJson = JSON.stringify({
          ...(calls[1] as object),
          sealedInputs: 'different',
        });
      if (change === 'job id') record.turns[0].jobId = 'acknowledged';
      if (change === 'ended') record.state = 'ended';
      const replaced = JSON.stringify(record);
      db.prepare('UPDATE remote_chats SET record_json = ?, account_id = ? WHERE id = ?').run(
        replaced,
        record.accountId,
        chat.id,
      );
      held.reject(
        new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 }),
      );
      await tick;
      expect(read.get(chat.id)).toBe(replaced);
      expect(calls).toHaveLength(2);
    },
  );

  it.each(['prepare', 'start'])(
    'retries only an interrupted Stop after a deferred %s',
    async (phase) => {
      vi.useFakeTimers();
      const block = async () => {
        throw new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 });
      };
      if (phase === 'prepare') submit = block;
      const chat = await createRemoteChat(input);
      configureRemoteChatContext(() => ({ ...context, hasHealthyHostPush: () => true }));
      rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
      submit = block;
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      const count = calls.length;
      await cancelRemoteChat(chat.id);
      submit = async () => ({ id: 'acknowledged' });
      let attempts = 0;
      rpcHandler = (op) => {
        if (op !== 'job.cancel')
          return { job: { id: 'acknowledged', state: 'running' }, attempts: [] };
        attempts += 1;
        if (attempts === 1) return block();
        return { job: { id: 'acknowledged', state: 'cancelled' } };
      };
      await vi.advanceTimersByTimeAsync(120_000);
      expect(attempts).toBe(1);
      expect(getRemoteChat(chat.id)?.state).toBe('cancel-requested');
      remoteChatOnGone();
      remoteChatOnReady();
      await remoteChatTick();
      await vi.advanceTimersByTimeAsync(119_999);
      expect(attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toBe(2);
      expect(calls).toHaveLength(count + 1);
      expect(getRemoteChat(chat.id)?.state).toBe('cancelled');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['confirmed', 'delayed'])(
    'keeps a %s Stop when a stale running snapshot arrives last',
    async (mode) => {
      vi.useFakeTimers();
      const [jobId] = runningChats(1);
      const reading = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let block = false;
      let visible = true;
      configureRemoteChatContext(() =>
        visible
          ? {
              ...context,
              hasHealthyHostPush: () => true,
              readHostJob: async (target, id) => {
                if (block) {
                  reading.resolve();
                  await release.promise;
                }
                return chatJob(target, id, 'running');
              },
            }
          : null,
      );
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      const chat = listRemoteChats()[0]!;
      block = true;
      const stale = remoteChatTick();
      await reading.promise;
      const ack = Promise.withResolvers<unknown>();
      rpcHandler = () => ack.promise;
      const stopping = cancelRemoteChat(chat.id);
      visible = false;
      if (mode === 'confirmed') ack.resolve({ job: { id: jobId, state: 'cancelled' } });
      else
        ack.reject(
          new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 }),
        );
      await stopping;
      visible = true;
      remoteChatOnCredentialReady();
      release.resolve();
      await stale;
      await vi.advanceTimersByTimeAsync(119_999);
      expect(rpcCalls).toHaveLength(1);
      if (mode === 'delayed') {
        rpcHandler = () => ({ job: { id: jobId, state: 'cancelled' } });
        await vi.advanceTimersByTimeAsync(1);
        expect(rpcCalls).toHaveLength(2);
      }
      expect(rpcCalls.every((r) => r.operation === 'job.cancel')).toBe(true);
      expect(getRemoteChat(chat.id)).toMatchObject({
        state: 'cancelled',
        turns: [{ state: 'cancelled' }],
      });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('reads an already completed job once after Stop and recovers a missed result without resending Stop', async () => {
    vi.useFakeTimers();
    const [jobId] = runningChats(1);
    let reads = 0;
    configureRemoteChatContext(() => ({
      ...context,
      hasHealthyHostPush: () => true,
      readHostJob: async (target, id) => {
        reads += 1;
        if (reads === 2) throw new Error('lost result');
        return chatJob(target, id, reads === 1 ? 'running' : 'completed');
      },
    }));
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(0);
    const chat = listRemoteChats()[0]!;
    rpcHandler = () => ({ job: { id: jobId, state: 'completed' } });
    await cancelRemoteChat(chat.id);
    await vi.advanceTimersByTimeAsync(24_999);
    expect(reads).toBe(2);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(reads).toBe(3);
    expect(rpcCalls.map((r) => r.operation)).toEqual(['job.cancel']);
    expect(getRemoteChat(chat.id)?.state).toBe('completed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('joins concurrent Stop clicks for the same job while waiting for the service', async () => {
    const [jobId] = runningChats(1);
    const chat = listRemoteChats()[0]!;
    const held = Promise.withResolvers<unknown>();
    rpcHandler = () => held.promise;
    const first = cancelRemoteChat(chat.id);
    const second = cancelRemoteChat(chat.id);
    held.resolve({ job: { id: jobId, state: 'cancelled' } });
    expect((await Promise.all([first, second])).map((c) => c.state)).toEqual([
      'cancelled',
      'cancelled',
    ]);
    expect(rpcCalls).toEqual([{ operation: 'job.cancel', params: { jobId } }]);
  });

  it('bounds automatic Stop attempts and respects the final service deadline on manual retry', async () => {
    vi.useFakeTimers();
    const [jobId] = runningChats(1);
    configureRemoteChatContext(() => ({
      ...context,
      hasHealthyHostPush: () => true,
      readHostJob: async (target, id) => chatJob(target, id, 'running'),
    }));
    remoteChatOnReady();
    await vi.advanceTimersByTimeAsync(0);
    const chat = listRemoteChats()[0]!;
    rpcHandler = () => {
      throw new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 });
    };
    await cancelRemoteChat(chat.id);
    await vi.advanceTimersByTimeAsync(3 * 120_000);
    expect(rpcCalls).toHaveLength(4);
    expect(getRemoteChat(chat.id)?.error).toMatch(/confirm.*Stop/i);
    await vi.advanceTimersByTimeAsync(119_999);
    await cancelRemoteChat(chat.id);
    expect(rpcCalls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(3_600_000);
    await remoteChatTick();
    expect(vi.getTimerCount()).toBe(0);
    expect(rpcCalls).toHaveLength(4);
    expect(getRemoteChat(chat.id)?.error).toMatch(/confirm.*Stop/i);
    // A definitive refusal followed by a transient failure must not reset the budget.
    const transient = rpcHandler;
    rpcHandler = () => {
      throw new BackendRpcError({ code: 'forbidden', retryable: false });
    };
    await expect(cancelRemoteChat(chat.id)).rejects.toMatchObject({ retryable: false });
    rpcHandler = transient;
    await cancelRemoteChat(chat.id);
    await vi.advanceTimersByTimeAsync(119_999);
    await cancelRemoteChat(chat.id);
    expect(rpcCalls).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(rpcCalls).toHaveLength(6);
    expect(getRemoteChat(chat.id)?.error).toMatch(/confirm.*Stop/i);
    rpcHandler = () => ({ job: { id: jobId, state: 'cancelled' } });
    expect((await cancelRemoteChat(chat.id)).state).toBe('cancelled');
    expect(rpcCalls).toEqual(Array(7).fill({ operation: 'job.cancel', params: { jobId } }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['first', 'retry', 'teardown'])(
    'recovers a successful Stop acknowledgement across rotation on %s',
    async (mode) => {
      vi.useFakeTimers();
      runningChats(1);
      const ready = {
        ...context,
        hasHealthyHostPush: () => true,
        readHostJob: async (target: string, id: string) => chatJob(target, id, 'running'),
      };
      configureRemoteChatContext(() => ready);
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      const chat = listRemoteChats()[0]!;
      const held = Promise.withResolvers<unknown>();
      let attempts = 0;
      rpcHandler = () => {
        attempts += 1;
        if (mode === 'retry' && attempts === 1) throw new Error('reply lost');
        return held.promise;
      };
      const stopping = cancelRemoteChat(chat.id);
      if (mode === 'retry') await vi.advanceTimersByTimeAsync(2_000);
      if (mode === 'teardown') remoteChatOnGone();
      configureRemoteChatContext(() => null);
      held.resolve({ job: { id: chat.jobId, state: 'cancelled' } });
      await stopping;
      await vi.advanceTimersByTimeAsync(0);
      configureRemoteChatContext(() => ready);
      remoteChatOnCredentialReady();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(attempts).toBe(mode === 'retry' ? 2 : 1);
      expect(getRemoteChat(chat.id)?.state).toBe(
        mode === 'teardown' ? 'cancel-requested' : 'cancelled',
      );
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['denied', 'success', 'new delay', 'teardown'])(
    'bounds a lost Stop reply across rotation and a %s on retry',
    async (mode) => {
      vi.useFakeTimers();
      const [jobId] = runningChats(1);
      const ready = {
        ...context,
        hasHealthyHostPush: () => true,
        readHostJob: async (target: string, id: string) => chatJob(target, id, 'running'),
      };
      configureRemoteChatContext(() => ready);
      remoteChatOnReady();
      await vi.advanceTimersByTimeAsync(0);
      const chat = listRemoteChats()[0]!;
      let attempts = 0;
      rpcHandler = (op) => {
        expect(op).toBe('job.cancel');
        attempts += 1;
        if (attempts === 1) {
          configureRemoteChatContext(() => null);
          throw new Error('response lost');
        }
        if (attempts === 2 && mode === 'denied')
          throw new BackendRpcError({ code: 'forbidden', retryable: false });
        if (attempts === 2 && mode === 'new delay')
          throw new BackendRpcError({
            code: 'unavailable',
            retryable: true,
            retryAfterMs: 120_000,
          });
        return { job: { id: jobId, state: 'cancelled' } };
      };
      await cancelRemoteChat(chat.id);
      if (mode === 'teardown') remoteChatOnGone();
      configureRemoteChatContext(() => ready);
      remoteChatOnCredentialReady();
      await vi.advanceTimersByTimeAsync(1_999);
      expect(attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toBe(mode === 'teardown' ? 1 : 2);
      await vi.advanceTimersByTimeAsync(119_999);
      expect(attempts).toBe(mode === 'teardown' ? 1 : 2);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toBe(mode === 'teardown' ? 1 : mode === 'new delay' ? 3 : 2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('shows Stop during a pending submission before a server delay crosses rotation', async () => {
    vi.useFakeTimers();
    const chat = await createRemoteChat(input);
    const sent = Promise.withResolvers<void>();
    const held = Promise.withResolvers<{ id: string }>();
    rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
    submit = async () => {
      sent.resolve();
      return held.promise;
    };
    const tick = remoteChatTick();
    await sent.promise;
    const stop = cancelRemoteChat(chat.id);
    const beforeRotation = getRemoteChat(chat.id)?.state;
    const count = calls.length;
    configureRemoteChatContext(() => null);
    held.reject(
      new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 }),
    );
    await Promise.all([tick, stop]);
    configureRemoteChatContext(() => ({ ...context, accessToken: 'replacement' }));
    submit = async () => ({ id: 'acknowledged' });
    rpcHandler = () => ({ job: { id: 'acknowledged', state: 'cancelled' } });
    remoteChatOnReady();
    await remoteChatTick();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(calls).toHaveLength(count);
    expect(beforeRotation).toBe('cancel-requested');
    expect(getRemoteChat(chat.id)?.state).toBe('cancel-requested');
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(count + 1);
    expect(calls[count]).toEqual(calls[count - 1]);
    expect(rpcCalls.filter((call) => call.operation === 'job.cancel')).toHaveLength(1);
    expect(getRemoteChat(chat.id)?.state).toBe('cancelled');
  });

  it('keeps the server delay when a create reply arrives without a bearer', async () => {
    vi.useFakeTimers();
    const chat = await createRemoteChat(input);
    const sent = Promise.withResolvers<void>();
    const held = Promise.withResolvers<{ id: string }>();
    rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
    submit = async () => {
      sent.resolve();
      return held.promise;
    };
    const tick = remoteChatTick();
    await sent.promise;
    configureRemoteChatContext(() => null);
    held.reject(
      new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 120_000 }),
    );
    await tick;
    expect(getRemoteChat(chat.id)).toBeNull();
    configureRemoteChatContext(() => ({ ...context, accessToken: 'replacement' }));
    submit = async () => ({ id: 'acknowledged' });
    rpcHandler = () => chatJob(input.targetEnrollmentId, 'acknowledged', 'running');
    remoteChatOnReady();
    await remoteChatTick();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(3);
    expect(calls[2]).toEqual(calls[1]);
    expect(getRemoteChat(chat.id)?.jobId).toBe('acknowledged');
  });

  it('replays the saved start after a vault lock interrupts job confirmation', async () => {
    const chat = await createRemoteChat(input);
    rpcHandler = () => ({ job: { id: 'prep-job-1', state: 'completed' }, attempts: [] });
    submit = async () => {
      configureRemoteChatContext(() => null);
      throw new BackendRpcError({ code: 'unavailable', retryable: true });
    };
    await remoteChatTick();
    const stored = db.prepare('SELECT record_json FROM remote_chats WHERE id = ?').get(chat.id) as {
      record_json: string;
    };
    const pending = JSON.parse(stored.record_json).turns[0];
    expect(pending.jobId).toBeUndefined();
    expect(pending.requestJson).toBe(JSON.stringify(calls[1]));
    await remoteChatTick();
    configureRemoteChatContext(() => ({ ...context, scope: { ...scope, accountId: 'account-b' } }));
    await remoteChatTick();
    expect(calls).toHaveLength(2);
    configureRemoteChatContext(() => context);
    submit = async () => ({ id: 'same-start-job' });
    await remoteChatTick();
    expect(calls).toHaveLength(3);
    expect(JSON.stringify(calls[2])).toBe(pending.requestJson);
    expect(getRemoteChat(chat.id)).toMatchObject({
      state: 'starting',
      jobId: 'same-start-job',
      turns: [{ jobId: 'same-start-job' }],
    });
  });

  it('hides records after the active sync account changes', async () => {
    const created = await createRemoteChat(input);
    configureRemoteChatContext(() => ({ ...context, scope: { ...scope, accountId: 'account-b' } }));
    expect(getRemoteChat(created.id)).toBeNull();
    expect(listRemoteChats()).toEqual([]);
    await expect(cancelRemoteChat(created.id)).rejects.toThrow(/not found/);
  });

  it('rejects pending destinations before preparing a remote job', async () => {
    targetTrustState = 'pending';
    await expect(createRemoteChat(input)).rejects.toThrow(/trusted destination/);
    expect(calls).toEqual([]);
    expect(listRemoteChats()).toEqual([]);
  });

  it('honors cancellation while workspace preparation is being sealed', async () => {
    let finish!: (params: unknown) => void;
    prepare = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const creating = createRemoteChat(input);
    await vi.waitFor(() => expect(db.prepare('SELECT id FROM remote_chats').get()).toBeTruthy());
    const id = (db.prepare('SELECT id FROM remote_chats').get() as { id: string }).id;
    expect((await cancelRemoteChat(id)).state).toBe('cancelled');
    finish({ requestId: 'prep-request', inputManifest: {}, sealedInputs: 'sealed' });
    expect((await creating).state).toBe('cancelled');
    expect(calls).toEqual([]);
  });

  it('waits for preparation, returns the encrypted result, and resumes the same target with pinned repos', async () => {
    const startInputs: Record<string, unknown>[] = [];
    prepareStart = async (value) => {
      startInputs.push(value as Record<string, unknown>);
      return {
        requestId: (value as { requestId: string }).requestId,
        inputManifest: {
          workspaceDefinitionRevision: 'prepared-revision',
          repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
          bootstrapDigest: 'prepared-bootstrap',
        },
        sealedInputs: 'start-sealed',
      };
    };
    let preparationState = 'running';
    let startSubmissions = 0;
    rpcHandler = (operation, rawParams) => {
      if (operation !== 'job.get') return {};
      const jobId = (rawParams as { jobId: string }).jobId;
      if (jobId === 'prep-job-1')
        return { job: { id: jobId, requestId: 'prep', state: preparationState }, attempts: [] };
      if (jobId === 'run-job-1') {
        return {
          job: { id: jobId, requestId: 'run-request', state: 'completed' },
          attempts: [{ id: 'attempt-1', state: 'completed', sealedResult: 'ciphertext' }],
        };
      }
      return { job: { id: jobId, requestId: 'follow', state: 'running' }, attempts: [] };
    };
    submit = async (rawParams) => {
      const requestId = (rawParams as { requestId: string }).requestId;
      if (requestId.includes('remote-chat-start:')) {
        startSubmissions += 1;
        return { id: 'run-job-1' };
      }
      return { id: 'prep-job-1' };
    };

    const created = await createRemoteChat({ ...input, reasoningEffort: 'high' });
    await remoteChatTick();
    expect(getRemoteChat(created.id)?.state).toBe('preparing');
    expect(startSubmissions).toBe(0);

    preparationState = 'completed';
    await remoteChatTick();
    expect(startSubmissions).toBe(1);
    expect(startInputs[0]).toMatchObject({
      reasoningEffort: 'high',
      manifestPin: {
        workspaceDefinitionRevision: 'prepared-revision',
        repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
        bootstrapDigest: 'prepared-bootstrap',
      },
    });
    await remoteChatTick();
    const completed = getRemoteChat(created.id)!;
    expect(completed.state).toBe('completed');
    expect(completed.turns[0]).toMatchObject({ response: 'The answer.' });
    expect(completed.turns[0]).not.toHaveProperty('resumeHandle');

    await expect(
      sendRemoteChat({
        sessionId: created.id,
        requestId: 'unsupported-read-only',
        prompt: 'Continue',
        permissionMode: 'read-only',
      }),
    ).rejects.toThrow(/read-only/);
    expect(getRemoteChat(created.id)?.turns).toHaveLength(1);
    const followupInput: Record<string, unknown>[] = [];
    prepareStart = async (value) => {
      followupInput.push(value as Record<string, unknown>);
      return {
        requestId: (value as { requestId: string }).requestId,
        inputManifest: (value as { manifestPin: unknown }).manifestPin,
        sealedInputs: 'followup-sealed',
      };
    };
    const followed = await import('../remote-chat.service').then(({ sendRemoteChat }) =>
      sendRemoteChat({
        sessionId: created.id,
        requestId: 'follow-request',
        prompt: 'Continue',
        permissionMode: 'workspace-auto',
        reasoningEffort: 'ultra',
      }),
    );
    expect(followed.state).toBe('starting');
    expect(followupInput[0]).toMatchObject({
      targetEnrollmentId: 'enr-target',
      permissionMode: 'workspace-auto',
      reasoningEffort: 'ultra',
      resumeThreadId: 'provider-thread-1',
      manifestPin: {
        repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
      },
    });
  });

  it('keeps a stop pending during job polling and reconciles a late completion before allowing follow-up', async () => {
    let jobState = 'running';
    let releaseJobGet!: (value: unknown) => void;
    let deferNextGet = true;
    rpcHandler = async (operation, rawParams) => {
      if (operation === 'job.cancel')
        return { job: { id: 'run-job-1', state: 'cancel-requested' } };
      if (operation !== 'job.get') return {};
      const jobId = (rawParams as { jobId: string }).jobId;
      if (jobId === 'prep-job-1')
        return { job: { id: jobId, requestId: 'prep', state: 'completed' }, attempts: [] };
      if (deferNextGet) {
        deferNextGet = false;
        return await new Promise((resolve) => {
          releaseJobGet = resolve;
        });
      }
      return {
        job: { id: jobId, requestId: 'run-request', state: jobState },
        attempts:
          jobState === 'completed'
            ? [{ id: 'attempt-1', state: 'completed', sealedResult: 'ciphertext' }]
            : [],
      };
    };
    submit = async (rawParams) => {
      const requestId = (rawParams as { requestId: string }).requestId;
      return { id: requestId.includes('remote-chat-start:') ? 'run-job-1' : 'prep-job-1' };
    };
    const created = await createRemoteChat(input);
    await remoteChatTick();

    const polling = remoteChatTick();
    await vi.waitFor(() => expect(releaseJobGet).toBeTypeOf('function'));
    expect((await cancelRemoteChat(created.id)).state).toBe('cancel-requested');
    releaseJobGet({
      job: { id: 'run-job-1', requestId: 'run-request', state: 'running' },
      attempts: [],
    });
    await polling;
    expect(getRemoteChat(created.id)?.state).toBe('cancel-requested');

    jobState = 'completed';
    await remoteChatTick();
    expect(getRemoteChat(created.id)).toMatchObject({
      state: 'completed',
      turns: [{ response: 'The answer.' }],
    });

    prepareStart = async (value) => ({
      requestId: (value as { requestId: string }).requestId,
      inputManifest: {
        workspaceDefinitionRevision: 'workspace-rev-1',
        repositories: [{ repositoryId: 'repo-a', commit: 'commit-a' }],
        bootstrapDigest: 'bootstrap-a',
      },
      sealedInputs: 'followup-sealed',
    });
    const { sendRemoteChat } = await import('../remote-chat.service');
    const next = await sendRemoteChat({
      sessionId: created.id,
      requestId: 'after-stop',
      prompt: 'Continue',
    });
    expect(next.state).toBe('starting');
  });

  it.each(['unknown-outcome', 'completed'])(
    'prevents a checkpoint retry for an unreadable %s activation',
    async (state) => {
      const chat = adoptHandoffRemoteChat({
        handoffId: 'unknown-activation',
        sourceSessionId: 'session-a',
        workspaceId: 'workspace-a',
        targetEnrollmentId: 'enr-target',
        provider: 'codex',
        model: 'gpt-5',
        permissionMode: 'on-request',
        prepareJobId: 'prepare-job',
        activationJobId: 'activation-job',
        activationRequestJson: JSON.stringify({ requestId: 'handoff-start:unknown-activation' }),
        credentialChoice: 'codex-account',
      });
      rpcHandler = () => ({ job: { id: 'activation-job', state }, attempts: [] });
      await remoteChatTick();
      const row = db.prepare('SELECT record_json FROM remote_chats WHERE id=?').get(chat.id) as {
        record_json: string;
      };
      expect(JSON.parse(row.record_json).turns[0].unknownOutcome).toBe(true);
      await expect(
        sendRemoteChat({ sessionId: chat.id, requestId: 'unsafe-retry', prompt: 'Retry' }),
      ).rejects.toThrow(/remote workspace/i);
      // Earlier cards contain the original warning but no structured marker.
      const saved = JSON.parse(row.record_json);
      delete saved.turns[0].unknownOutcome;
      db.prepare('UPDATE remote_chats SET record_json=? WHERE id=?').run(
        JSON.stringify(saved),
        chat.id,
      );
      await expect(
        sendRemoteChat({ sessionId: chat.id, requestId: 'unsafe-legacy-retry', prompt: 'Retry' }),
      ).rejects.toThrow(/remote workspace/i);
    },
  );

  it('retries a failed handoff as a fresh provider turn pinned to the destination checkpoint', async () => {
    const activationRequest = {
      requestId: 'handoff-start:handoff-a',
      kind: 'start-session',
      inputManifest: {
        workspaceDefinitionRevision: 'prepared-revision',
        repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
        bootstrapDigest: 'prepared-bootstrap',
        inputs: { handoffId: 'handoff-a' },
      },
    } as never;
    const adopted = adoptHandoffRemoteChat({
      handoffId: 'handoff-a',
      sourceSessionId: 'source-session-a',
      workspaceId: 'workspace-a',
      targetEnrollmentId: 'enr-target',
      provider: 'codex',
      model: 'gpt-5',
      permissionMode: 'on-request',
      prepareJobId: 'prepare-job-a',
      activationJobId: 'activation-job-a',
      activationRequestJson: JSON.stringify(activationRequest),
      credentialChoice: 'codex-account',
    });
    const row = db.prepare('SELECT record_json FROM remote_chats WHERE id = ?').get(adopted.id) as {
      record_json: string;
    };
    const failed = JSON.parse(row.record_json) as Record<string, unknown> & {
      turns: Array<Record<string, unknown>>;
    };
    failed.state = 'failed';
    failed.error = 'provider launch failed';
    failed.turns[0]!.state = 'failed';
    failed.turns[0]!.error = 'provider launch failed';
    db.prepare('UPDATE remote_chats SET state = ?, record_json = ? WHERE id = ?').run(
      'failed',
      JSON.stringify(failed),
      adopted.id,
    );

    let retryInput: Record<string, unknown> | undefined;
    prepareStart = async (value) => {
      retryInput = value as Record<string, unknown>;
      return {
        requestId: (value as { requestId: string }).requestId,
        inputManifest: {
          workspaceDefinitionRevision: 'prepared-revision',
          repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
          bootstrapDigest: 'prepared-bootstrap',
        },
        sealedInputs: 'retry-sealed',
      };
    };
    const retryChanged = vi.fn();
    configureRemoteChatContext(() => ({ ...context, onHandoffRetryChanged: retryChanged }));
    const submitRetry = vi.fn(async () => ({ id: 'retry-activation-job' }));
    submit = submitRetry;

    const retried = await import('../remote-chat.service').then(({ sendRemoteChat }) =>
      sendRemoteChat({
        sessionId: adopted.id,
        requestId: 'handoff-retry-1',
        prompt: 'Start a fresh provider turn from the transferred checkpoint.',
      }),
    );
    expect(retried.state).toBe('starting');
    expect(retried.turns).toHaveLength(2);
    expect(retryInput).toMatchObject({
      handoffId: 'handoff-a',
      targetEnrollmentId: 'enr-target',
      manifestPin: {
        repositories: [{ repositoryId: 'prepared-repo', commit: 'prepared-target-commit' }],
      },
    });
    expect(retryInput).not.toHaveProperty('resumeThreadId');
    expect(retried.turns[1]?.prompt).toContain('fresh provider turn');
    expect(retryChanged).toHaveBeenCalledOnce();
    expect(submitRetry).toHaveBeenCalledOnce();
    const retryRow = db
      .prepare('SELECT record_json FROM remote_chats WHERE id = ?')
      .get(adopted.id) as { record_json: string };
    const turns = JSON.parse(retryRow.record_json).turns;
    expect(turns[1].retryOfActivationJobId).toBe(turns[0].jobId);
    expect(turns[1].jobId).toBe('retry-activation-job');
  });

  it('replays a cancelled follow-up request after restart instead of cancelling old preparation', async () => {
    let runState = 'completed';
    rpcHandler = (operation, rawParams) => {
      if (operation === 'job.cancel') {
        const jobId = (rawParams as { jobId: string }).jobId;
        return { job: { id: jobId, state: 'cancel-requested' } };
      }
      if (operation !== 'job.get') return {};
      const jobId = (rawParams as { jobId: string }).jobId;
      if (jobId === 'prep-job-1')
        return { job: { id: jobId, requestId: 'prep', state: 'completed' }, attempts: [] };
      return {
        job: { id: jobId, requestId: 'run-request', state: runState },
        attempts:
          runState === 'completed'
            ? [{ id: 'attempt-1', state: 'completed', sealedResult: 'ciphertext' }]
            : [],
      };
    };
    submit = async (rawParams) => {
      const requestId = (rawParams as { requestId: string }).requestId;
      return { id: requestId.includes('remote-chat-start:') ? 'run-job-1' : 'prep-job-1' };
    };
    const created = await createRemoteChat(input);
    await remoteChatTick();
    await remoteChatTick();

    const pendingSubmissions: Array<(value: { id: string }) => void> = [];
    const followupRequests: unknown[] = [];
    submit = async (params) => {
      followupRequests.push(params);
      return await new Promise((resolve) => pendingSubmissions.push(resolve));
    };
    const { sendRemoteChat } = await import('../remote-chat.service');
    const sending = sendRemoteChat({
      sessionId: created.id,
      requestId: 'follow-request-pending',
      prompt: 'Continue with the next turn',
    });
    await vi.waitFor(() => expect(pendingSubmissions).toHaveLength(1));
    const durableBeforeCancel = db
      .prepare('SELECT record_json FROM remote_chats WHERE id = ?')
      .get(created.id) as { record_json: string };
    const sealedFollowupRequest = JSON.parse(durableBeforeCancel.record_json).turns.at(
      -1,
    ).requestJson;

    const cancelling = cancelRemoteChat(created.id);
    await vi.waitFor(() => expect(pendingSubmissions).toHaveLength(2));
    expect(JSON.stringify(followupRequests[0])).toBe(sealedFollowupRequest);
    expect(followupRequests[1]).toEqual(followupRequests[0]);

    resetRemoteChatForTests();
    configureRemoteChatContext(() => context);
    submit = async () => ({ id: 'followup-job-1' });
    runState = 'running';
    await remoteChatTick();
    expect(getRemoteChat(created.id)).toMatchObject({
      state: 'cancel-requested',
      jobId: 'followup-job-1',
    });
    expect(rpcCalls.filter((call) => call.operation === 'job.cancel')).toEqual([
      expect.objectContaining({ params: { jobId: 'followup-job-1' } }),
    ]);

    pendingSubmissions.forEach((resolve) => resolve({ id: 'followup-job-1' }));
    await Promise.all([sending, cancelling]);
    expect(getRemoteChat(created.id)?.state).toBe('cancel-requested');
  });
});

function runningChats(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const jobId = randomUUID();
    adoptHandoffRemoteChat({
      ...input,
      handoffId: 'handoff-' + index,
      sourceSessionId: 'source-' + index,
      prepareJobId: 'prepare-' + index,
      activationJobId: jobId,
      activationRequestJson: JSON.stringify({ requestId: jobId }),
    });
    return jobId;
  });
}

function chatJob(
  enrollmentId: string,
  jobId: string,
  state: 'running' | 'completed',
): JobGetResult {
  const sealed = { enc: 'aes-256-gcm' as const, nonce: 'A'.repeat(16), ct: 'A'.repeat(2048) };
  return {
    job: {
      id: jobId,
      requestId: jobId,
      kind: 'start-session',
      state,
      payloadHash: 'a'.repeat(64),
      sourceEnrollmentId: context.enrollmentId,
      targetEnrollmentId: enrollmentId,
      requestedTarget: { kind: 'device', enrollmentId },
      retryPolicy: 'never',
      placementExplanation: null,
      queueDeadline: new Date().toISOString(),
      sealedInputs: sealed,
      keyDelivery: 'delivered',
      inputManifest: {
        provider: input.provider,
        model: input.model,
        repositories: [],
        configVersions: {},
        workspaceDefinitionRevision: 'rev',
        bootstrapDigest: 'digest',
        inputs: { workspaceId: input.workspaceId },
      },
    },
    attempts: [
      {
        id: 'attempt-' + jobId,
        jobId,
        state,
        workerIncarnation: 'worker',
        fence: 1,
        leaseExpiresAt: new Date().toISOString(),
        ...(state === 'completed' ? { sealedResult: sealed } : {}),
      },
    ],
  };
}

// Count encrypted WebSocket message bodies in both directions on an established session.
async function measureCompletionTraffic(fullScan: boolean) {
  const sessionId = randomUUID();
  const epoch = randomUUID();
  let bytes = 0;
  let reads = 0;
  let clientSequence = 10;
  let serverSequence = 10;
  function frame(
    direction: 'client-to-host' | 'host-to-client',
    payload: object,
    requestId?: string,
  ) {
    const sequence = direction === 'client-to-host' ? clientSequence++ : serverSequence++;
    const envelope = sealMeshMachineFrame({
      key: Buffer.alloc(32),
      sessionId,
      epoch,
      machineId: 'machine',
      endpointGeneration: 'generation',
      direction,
      sequence,
      requestId,
      payload,
    });
    bytes += Buffer.byteLength(
      JSON.stringify({ type: 'data', sessionId, requestId, sequence, envelope }),
    );
  }
  const ids = runningChats(5);
  const finished = new Set<string>();
  configureRemoteChatContext(() => ({
    ...context,
    hasHealthyHostPush: () => true,
    readHostJob: async (enrollmentId, jobId) => {
      const requestId = randomUUID();
      reads++;
      frame(
        'client-to-host',
        { kind: 'request', requestId, operation: 'read.job', payload: { jobId } },
        requestId,
      );
      const state = finished.has(jobId) ? 'completed' : 'running';
      const result = chatJob(enrollmentId, jobId, state);
      frame('host-to-client', { kind: 'response', requestId, result }, requestId);
      return result;
    },
  }));
  remoteChatOnReady();
  await remoteChatTick();
  bytes = reads = 0;
  for (const jobId of ids) {
    finished.add(jobId);
    const cursor = { epoch, sequence: finished.size };
    const event = {
      kind: 'event',
      ...cursor,
      workspaceId: input.workspaceId,
      jobId,
      eventKind: 'attempt.reported',
      payload: { attemptId: 'attempt-' + jobId, jobId, outcome: 'completed', status: 'completed' },
    };
    frame('host-to-client', event);
    const requestId = randomUUID();
    frame('client-to-host', { kind: 'ack', requestId, cursor }, requestId);
    frame(
      'host-to-client',
      { kind: 'response', requestId, result: { acknowledged: cursor } },
      requestId,
    );
    const report = { ...event, enrollmentId: input.targetEnrollmentId };
    remoteChatOnHostEvent(fullScan ? undefined : report);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  expect(listRemoteChats().map((chat) => chat.state)).toEqual(ids.map(() => 'completed'));
  remoteChatOnGone();
  db.exec('DELETE FROM remote_chats');
  return { bytes, reads };
}

it('halves encrypted completion traffic for five staggered Mesh turns', async () => {
  const baseline = await measureCompletionTraffic(true);
  const targeted = await measureCompletionTraffic(false);
  console.info('Mesh completion traffic', { baseline, targeted });
  expect(baseline.reads).toBe(15);
  expect(targeted.reads).toBe(5);
  expect(targeted.bytes).toBeLessThanOrEqual(baseline.bytes / 2);
});

it('queues reports during a slow read and keeps resnapshot and idle behavior', async () => {
  vi.useFakeTimers();
  const [first, second] = runningChats(2);
  const reads: string[] = [];
  let slow: Promise<void> | undefined;
  const started = Promise.withResolvers<void>();
  configureRemoteChatContext(() => ({
    ...context,
    hasHealthyHostPush: () => true,
    readHostJob: async (_, jobId) => {
      reads.push(jobId);
      if (slow) {
        started.resolve();
        await slow;
      }
      return chatJob(input.targetEnrollmentId, jobId, 'running');
    },
  }));
  remoteChatOnReady();
  await remoteChatTick();
  reads.length = 0;
  const report = { enrollmentId: input.targetEnrollmentId, eventKind: 'attempt.reported' };
  remoteChatOnHostEvent({ ...report, jobId: first, enrollmentId: 'other-host' });
  remoteChatOnHostEvent({ ...report, jobId: first, eventKind: 'activity' });
  remoteChatOnHostEvent({ ...report, jobId: 'unrelated' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reads).toEqual([]);

  const gate = Promise.withResolvers<void>();
  slow = gate.promise;
  remoteChatOnHostEvent({ ...report, jobId: first });
  await started.promise;
  remoteChatOnHostEvent({ ...report, jobId: second });
  remoteChatOnHostEvent({ ...report, jobId: second });
  gate.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(reads).toEqual([first, second]);

  reads.length = 0;
  remoteChatOnHostEvent();
  await vi.advanceTimersByTimeAsync(0);
  expect(reads.sort()).toEqual([first, second].sort());
});
