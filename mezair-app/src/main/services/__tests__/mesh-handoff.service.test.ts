vi.mock('../cloud-worker-access.service.js', () => ({
  verifyCustomerWorker: vi.fn(async () => true),
}));
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, uptime } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema';
import type { HandoffRecord } from '../../../../cloud/contract/handoff';

const db = new Database(':memory:');
db.exec(SCHEMA_SQL);

vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => 'test' },
}));

interface RpcCall {
  token: string;
  operation: string;
  params: unknown;
}
const rpcCalls: RpcCall[] = [];
let rpcHandler: (operation: string, params: unknown) => unknown = () => ({});
let handoffRecordsForTests = new Map<string, HandoffRecord>();

vi.mock('../sync-backend-client.service.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../sync-backend-client.service.js')>();
  return {
    ...original,
    rpc: async (
      _connection: unknown,
      operation: string,
      params: unknown,
      token: string,
    ): Promise<{ result: unknown; serverTime: string }> => {
      rpcCalls.push({ operation, params, token });
      return { result: rpcHandler(operation, params), serverTime: '' };
    },
  };
});

let cloudProviderEnabled = true;
let sessionMode = 'workspace-auto';
vi.mock('../cloud-agent-settings.service.js', () => ({
  isCloudAgentProviderEnabled: () => cloudProviderEnabled,
}));
let credentialAvailabilityError: Error | null = null;
const interruptTurnMock = vi.fn();
vi.mock('../remote-credentials.service.js', () => ({
  validateRemoteCredentialAvailability: (choice: string) => {
    if (choice === 'codex-host-auth' && credentialAvailabilityError)
      throw credentialAvailabilityError;
  },
  validateRemoteCredentialChoice: vi.fn(),
  ensureRemoteCredentialGrant: vi.fn(async () => ({ delivered: false })),
}));
const stopSessionMock = vi.fn();
const stopTargetMock = vi.fn<() => number | null>(() => null);
const firstBoot = 'ed1d2e83-cee6-4f62-ad05-43b0179466b1';
const nextBoot = 'a471fec7-373c-4953-bae5-f927c369caa1';
const bootMock = vi.fn<() => Promise<string | null>>();
vi.mock('../provider-boot.js', async (original) => ({
  ...(await original<typeof import('../provider-boot.js')>()),
  providerBootId: () => bootMock(),
}));
const activationInputs: Array<Record<string, unknown>> = [];
let loseActivationResponse = false;
let targetTrustState: 'trusted' | 'pending' | 'revoked' | null = 'trusted';
const submitPreparedJobMock = vi.fn(async (params: { kind: string; requestId: string }) => {
  if (params.kind === 'start-session' && loseActivationResponse) {
    loseActivationResponse = false;
    throw new Error('activation response lost after ownership transfer');
  }
  return {
    id: `${params.kind}-job`,
    requestId: params.requestId,
    state: 'completed',
  };
});
vi.mock('../codex-session.service.js', () => ({
  getCodexSession: () => ({ mode: sessionMode }),
  getCodexSessionModel: () => 'model-test',
  interruptTurn: (...args: unknown[]) => interruptTurnMock(...args),
  sessionStopTarget: () => stopTargetMock(),
  stopSessionAndWait: (...args: unknown[]) => stopSessionMock(...args),
}));

vi.mock('../mesh-worker.service.js', () => ({
  preparePrepareWorkspaceJob: vi.fn(async (input: { requestId: string; workspaceId: string }) => {
    const definitions = db
      .prepare(
        `SELECT d.portable_id AS repositoryId, r.path FROM workspace_repo_definitions d
           JOIN repos r ON r.id = d.mapped_repo_id WHERE d.workspace_id = ?`,
      )
      .all(input.workspaceId) as Array<{ repositoryId: string; path: string }>;
    return {
      requestId: input.requestId,
      kind: 'prepare-workspace',
      inputManifest: {
        workspaceDefinitionRevision: 'workspace-rev',
        repositories: definitions.map((repo) => ({
          repositoryId: repo.repositoryId,
          commit: git(repo.path, 'rev-parse', 'HEAD'),
        })),
        bootstrapDigest: 'none',
      },
    };
  }),
  prepareStartSessionJob: vi.fn(
    async (input: {
      requestId: string;
      handoffCheckpoint?: Record<string, unknown>;
      manifestPin?: {
        workspaceDefinitionRevision: string;
        repositories: Array<{ repositoryId: string; commit: string }>;
        bootstrapDigest: string;
      };
    }) => {
      activationInputs.push(input);
      return {
        requestId: input.requestId,
        kind: 'start-session',
        inputManifest: input.manifestPin,
      };
    },
  ),
  submitPreparedJob: (params: { kind: string; requestId: string }) => submitPreparedJobMock(params),
}));
vi.mock('../sync-keyring.service.js', () => ({
  deviceTrustState: () => targetTrustState,
  sealScopedJson: vi.fn(),
}));

import {
  captureSessionCheckpoint,
  configureMeshHandoffContext,
  evaluateHandoffReadiness,
  initiateHandoff,
  hasAutomaticHandoffRecovery,
  handoffSignInAttempt,
  handoffActivationOutcome,
  reconcileHandoffsOnBoot,
  resetMeshHandoffForTests,
} from '../mesh-handoff.service';
import { verifyCustomerWorker } from '../cloud-worker-access.service';
import { BackendRpcError } from '../sync-backend-client.service';
import { assertSessionTurnAllowed, writeSessionOwnership } from '../mesh-ownership.service';
import {
  configureRemoteChatContext,
  listRemoteChats,
  resetRemoteChatForTests,
} from '../remote-chat.service';

const CTX = { apiUrl: 'https://backend.test/v1', accessToken: 'tok', enrollmentId: 'enr-1' };

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir }).toString().trim();
}

/** A real repo pushed to a local bare remote so `tracking`/`ahead` resolve. */
function makeRepoWithRemote(suffix: string): { repoDir: string; head: string } {
  const base = mkdtempSync(join(tmpdir(), `mezair-handoff-${suffix}-`));
  const repoDir = join(base, 'repo');
  const remoteDir = join(base, 'remote.git');
  // Pin the initial branch to 'main' — ambient init.defaultBranch differs
  // between dev machines and CI, and push.default=simple refuses to push a
  // branch whose upstream name doesn't match.
  execFileSync('git', ['init', '--bare', '--initial-branch=main', remoteDir]);
  execFileSync('git', ['init', '--initial-branch=main', repoDir]);
  git(
    repoDir,
    '-c',
    'user.email=t@t',
    '-c',
    'user.name=t',
    'commit',
    '--allow-empty',
    '-m',
    'init',
  );
  git(repoDir, 'remote', 'add', 'origin', remoteDir);
  git(repoDir, 'push', '-u', 'origin', 'HEAD:main');
  const head = git(repoDir, 'rev-parse', 'HEAD');
  return { repoDir, head };
}

function seedSession(suffix: string, repoDir: string): { sessionId: string; repoId: string } {
  const sessionId = `sess-${suffix}`;
  const repoId = `repo-${suffix}`;
  const threadId = `thr-${suffix}`;
  const workspaceId = `w-${suffix}`;
  db.prepare(
    `INSERT INTO repos (id, name, path, status, created_at, updated_at)
     VALUES (?, 'repo', ?, 'connected', datetime('now'), datetime('now'))`,
  ).run(repoId, repoDir);
  db.prepare(
    `INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, 'W', datetime('now'), datetime('now'))`,
  ).run(workspaceId);
  db.prepare(
    `INSERT INTO chat_threads (id, workspace_id, persona_id, title, repo_ids_json, created_at, updated_at)
     VALUES (?, ?, 'persona', 'T', ?, datetime('now'), datetime('now'))`,
  ).run(threadId, workspaceId, JSON.stringify([repoId]));
  db.prepare(
    `INSERT INTO workspace_repo_definitions
     (workspace_id, portable_id, name, mapped_repo_id, created_at, updated_at)
     VALUES (?, ?, 'repo', ?, datetime('now'), datetime('now'))`,
  ).run(workspaceId, repoId, repoId);
  db.prepare(
    `INSERT INTO chat_sessions (id, thread_id, repo_id, provider, started_at)
     VALUES (?, ?, ?, 'codex', datetime('now'))`,
  ).run(sessionId, threadId, repoId);
  return { sessionId, repoId };
}

/**
 * Backend-shaped fake: handoff rows advance through the real transition
 * table; failures can be injected by throwing from `advance`.
 */
function installHandoffFake(
  options: {
    failAdvanceTo?: string;
    afterPreparation?: () => void;
  } = {},
): void {
  let afterPreparation = options.afterPreparation;
  const states = new Map<string, string>();
  const records = new Map<string, HandoffRecord>();
  handoffRecordsForTests = records;
  rpcHandler = (op, rawParams) => {
    const params = rawParams as Record<string, unknown>;
    if (op === 'device.list')
      return { devices: [{ enrollmentId: 'enr-2', revoked: false, enrollmentClass: 'device' }] };
    if (op === 'job.get') {
      if (afterPreparation !== undefined) {
        const callback = afterPreparation;
        afterPreparation = undefined;
        callback();
      }
      return { job: { state: 'completed' }, attempts: [] };
    }
    if (op === 'handoff.create') {
      const id = params['handoffId'] as string;
      const existing = records.get(id);
      if (existing !== undefined) return { handoff: existing };
      const handoff: HandoffRecord = {
        id,
        sessionId: params['sessionId'] as string,
        state: 'requested',
        sourceEnrollmentId: params['sourceEnrollmentId'] as string,
        targetEnrollmentId: params['targetEnrollmentId'] as string,
        sourceGeneration: params['sourceGeneration'] as number,
        targetGeneration: null,
        checkpoint: null,
        cancelledFrom: null,
        cancelReason: null,
        createdAt: '',
        updatedAt: '',
      };
      records.set(id, handoff);
      states.set(id, 'requested');
      return { handoff };
    }
    if (op === 'handoff.advance') {
      const id = params['handoffId'] as string;
      const to = params['to'] as string;
      const record = records.get(id);
      if (record === undefined) throw new Error('not-found');
      if (params['from'] !== record.state) throw new Error('state mismatch');
      if (options.failAdvanceTo === to) throw new Error('injected-advance-failure');
      states.set(id, to);
      record.state = to as HandoffRecord['state'];
      if (to === 'source-relinquished-and-checkpointed') {
        record.checkpoint = params['checkpoint'] as HandoffRecord['checkpoint'];
      }
      if (to === 'ownership-transferred') {
        record.targetGeneration = record.sourceGeneration + 1;
      }
      return { handoff: record };
    }
    if (op === 'handoff.cancel') {
      const id = params['handoffId'] as string;
      const record = records.get(id);
      if (record === undefined) throw new Error('not-found');
      record.state = 'cancelled';
      record.cancelledFrom = states.get(id) as HandoffRecord['cancelledFrom'];
      return { handoff: record };
    }
    if (op === 'handoff.get') {
      const record = records.get(params['handoffId'] as string);
      if (record === undefined) throw new Error('not-found');
      return { handoff: record };
    }
    return {};
  };
}

beforeEach(() => {
  db.exec(
    `DELETE FROM mesh_session_ownership; DELETE FROM mesh_handoff_journal; DELETE FROM remote_chats;
     DELETE FROM chat_messages; DELETE FROM chat_sessions; DELETE FROM chat_threads;
     DELETE FROM workspace_repo_definitions;
     DELETE FROM repos; DELETE FROM workspaces;`,
  );
  rpcCalls.length = 0;
  activationInputs.length = 0;
  handoffRecordsForTests = new Map();
  rpcHandler = () => ({});
  interruptTurnMock.mockReset();
  stopSessionMock.mockReset();
  stopTargetMock.mockReset();
  bootMock.mockReset().mockResolvedValue(firstBoot);
  submitPreparedJobMock.mockClear();
  loseActivationResponse = false;
  targetTrustState = 'trusted';
  credentialAvailabilityError = null;
  cloudProviderEnabled = true;
  sessionMode = 'workspace-auto';
  resetMeshHandoffForTests();
  configureMeshHandoffContext(() => CTX);
  resetRemoteChatForTests();
  configureRemoteChatContext(() => ({
    ...CTX,
    scope: { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' },
  }));
});

describe('session ownership gate', () => {
  it('opens for sessions with no row or owned state, fails closed when relinquished', () => {
    expect(() => assertSessionTurnAllowed('sess-none')).not.toThrow();
    writeSessionOwnership('sess-a', 1, 'enr-1', 'owned');
    expect(() => assertSessionTurnAllowed('sess-a')).not.toThrow();
    writeSessionOwnership('sess-b', 1, 'enr-1', 'relinquished');
    expect(() => assertSessionTurnAllowed('sess-b')).toThrow('session-relinquished');
  });
});

describe('evaluateHandoffReadiness', () => {
  it('passes a clean checkout whose commits are pushed', async () => {
    const { repoDir } = makeRepoWithRemote('clean');
    const { sessionId } = seedSession('clean', repoDir);
    const result = await evaluateHandoffReadiness(sessionId);
    expect(result.ok).toBe(true);
    expect(result.blockers).toEqual([]);
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });

  it('blocks dirty tracked state, untracked inputs, and unpushed commits with remediation', async () => {
    const { repoDir } = makeRepoWithRemote('dirty');
    const { sessionId } = seedSession('dirty', repoDir);
    writeFileSync(join(repoDir, 'untracked.txt'), 'scratch');
    git(
      repoDir,
      '-c',
      'user.email=t@t',
      '-c',
      'user.name=t',
      'commit',
      '--allow-empty',
      '-m',
      'unpushed',
    );
    const result = await evaluateHandoffReadiness(sessionId);
    expect(result.ok).toBe(false);
    const codes = result.blockers.map((b) => b.code);
    expect(codes).toContain('untracked-inputs');
    expect(codes).toContain('unpushed-commits');
    for (const blocker of result.blockers) {
      expect(blocker.remediation.length).toBeGreaterThan(0);
    }
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });

  it('blocks a dirty tree separately from untracked inputs', async () => {
    const { repoDir } = makeRepoWithRemote('tracked');
    const { sessionId } = seedSession('tracked', repoDir);
    writeFileSync(join(repoDir, 'file.txt'), 'v1');
    git(repoDir, 'add', 'file.txt');
    git(repoDir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'add file');
    // Explicit refspec: a bare `git push` depends on push.default matching the
    // configured upstream, which varies with ambient git config on CI.
    git(repoDir, 'push', 'origin', 'HEAD');
    writeFileSync(join(repoDir, 'file.txt'), 'modified');
    const result = await evaluateHandoffReadiness(sessionId);
    expect(result.blockers.map((b) => b.code)).toEqual(['dirty-tree']);
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });
});

describe('initiateHandoff', () => {
  function useCloudHandoffScope(onPreparationChanged?: () => void, token = () => CTX.accessToken) {
    sessionMode = 'on-request';
    configureMeshHandoffContext(() => ({
      ...CTX,
      accessToken: token(),
      onPreparationChanged,
      scope: { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' },
    }));
  }

  it('requires an interactive permission mode before any cloud handoff', async () => {
    const { repoDir } = makeRepoWithRemote('unattended');
    try {
      const { sessionId } = seedSession('unattended', repoDir);
      installHandoffFake();
      useCloudHandoffScope();
      sessionMode = 'workspace-auto';
      const handler = rpcHandler;
      rpcHandler = (op, params) =>
        op === 'device.list'
          ? {
              devices: [
                {
                  enrollmentId: 'enr-2',
                  revoked: false,
                  enrollmentClass: 'ephemeral',
                  provider: 'cloudflare-sandbox',
                },
              ],
            }
          : handler(op, params);
      await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow(
        /approval on request/,
      );
      expect(stopSessionMock).not.toHaveBeenCalled();
      expect(activationInputs).toEqual([]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('keeps the source session running when the worker owner changes while preparing', async () => {
    const { repoDir } = makeRepoWithRemote('changed-owner');
    try {
      const { sessionId } = seedSession('changed-owner', repoDir);
      useCloudHandoffScope();
      installHandoffFake();
      const handler = rpcHandler;
      let calls = 0;
      rpcHandler = (op, params) =>
        op === 'device.list'
          ? {
              devices: [
                {
                  enrollmentId: 'enr-2',
                  revoked: false,
                  enrollmentClass: 'ephemeral',
                  provider: ++calls === 1 ? 'cloudflare-sandbox' : 'mezair-managed',
                },
              ],
            }
          : handler(op, params);
      await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow(
        /authorization changed/,
      );
      expect(stopSessionMock).not.toHaveBeenCalled();
      expect(activationInputs).toEqual([]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('allows explicit cloud device-code login when the host cache is unavailable', async () => {
    const { repoDir } = makeRepoWithRemote('cloud-auth-fallback');
    try {
      const { sessionId } = seedSession('cloud-auth-fallback', repoDir);
      installHandoffFake();
      useCloudHandoffScope();
      const handler = rpcHandler;
      rpcHandler = (operation, params) =>
        operation === 'device.list'
          ? {
              devices: [
                {
                  enrollmentId: 'enr-2',
                  revoked: false,
                  enrollmentClass: 'ephemeral',
                  provider: 'cloudflare-sandbox',
                },
              ],
            }
          : handler(operation, params);
      credentialAvailabilityError = new Error('Host Codex auth is unavailable');
      const result = await initiateHandoff({
        sessionId,
        targetEnrollmentId: 'enr-2',
        cloudAuthChoice: 'codex-account',
      });
      expect(result.ok).toBe(true);
      expect(activationInputs[0]).toMatchObject({ authMode: 'codex-account' });
      expect(stopSessionMock).toHaveBeenCalledWith(sessionId);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('uses the configured provider connection for a non-Codex cloud handoff', async () => {
    const { repoDir } = makeRepoWithRemote('cloud-cursor');
    try {
      const { sessionId } = seedSession('cloud-cursor', repoDir);
      db.prepare("UPDATE chat_sessions SET provider='cursor' WHERE id=?").run(sessionId);
      installHandoffFake();
      useCloudHandoffScope();
      const handler = rpcHandler;
      rpcHandler = (operation, params) =>
        operation === 'device.list'
          ? {
              devices: [
                {
                  enrollmentId: 'enr-2',
                  revoked: false,
                  enrollmentClass: 'ephemeral',
                  provider: 'cloudflare-sandbox',
                },
              ],
            }
          : handler(operation, params);
      await initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2', grantApproved: true });
      expect(activationInputs[0]).toMatchObject({
        provider: 'cursor',
        authMode: 'cloud-provider',
        authSessionId: sessionId,
      });
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('refuses a disabled cloud provider before stopping or transferring the source', async () => {
    const { repoDir } = makeRepoWithRemote('cloud-disabled');
    try {
      const { sessionId } = seedSession('cloud-disabled', repoDir);
      installHandoffFake();
      useCloudHandoffScope();
      const handler = rpcHandler;
      rpcHandler = (operation, params) =>
        operation === 'device.list'
          ? {
              devices: [
                {
                  enrollmentId: 'enr-2',
                  revoked: false,
                  enrollmentClass: 'ephemeral',
                  provider: 'cloudflare-sandbox',
                },
              ],
            }
          : handler(operation, params);
      cloudProviderEnabled = false;
      await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow(
        /Enable this provider/,
      );
      expect(stopSessionMock).not.toHaveBeenCalled();
      expect(rpcCalls.some((call) => call.operation === 'handoff.create')).toBe(false);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('defaults cloud handoffs to sign-in on the target worker', async () => {
    const { repoDir } = makeRepoWithRemote('cloud-auth');
    try {
      const { sessionId } = seedSession('cloud-auth', repoDir);
      installHandoffFake();
      const updates: Array<string | undefined> = [];
      let token = CTX.accessToken;
      useCloudHandoffScope(
        () => {
          expect(stopSessionMock).not.toHaveBeenCalled();
          updates.push(handoffSignInAttempt(sessionId));
        },
        () => token,
      );
      const handler = rpcHandler;
      let pending = true;
      rpcHandler = (operation, params) => {
        if (operation === 'job.get' && pending) {
          pending = false;
          return {
            job: { state: 'running', targetEnrollmentId: 'enr-2', sourceEnrollmentId: 'enr-1' },
            attempts: [{ id: 'sign-in', state: 'running', jobId: 'prepare-workspace-job' }],
          };
        }
        return operation === 'device.list'
          ? {
              devices: [
                {
                  enrollmentId: 'enr-2',
                  revoked: false,
                  enrollmentClass: 'ephemeral',
                  provider: 'cloudflare-sandbox',
                },
              ],
            }
          : handler(operation, params);
      };
      // No socket or previous handoff. The sign-in prompt must appear while preparation waits.
      const moving = initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' });
      await vi.waitFor(() => expect(handoffSignInAttempt(sessionId)).toBe('sign-in'), {
        timeout: 1500,
      });
      const preparing = [...updates];
      const beforeRotation = rpcCalls.length;
      token = 'rotated';
      await moving;
      const afterRotation = rpcCalls.slice(beforeRotation);
      expect(afterRotation[0]).toMatchObject({ operation: 'job.get', token });
      expect(afterRotation.every((call) => call.token === token)).toBe(true);
      expect(verifyCustomerWorker).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ accessToken: token }),
      );
      expect(preparing).toEqual([undefined, 'sign-in']);
      expect(updates).toEqual([undefined, 'sign-in', undefined]);
      expect(activationInputs[0]).toMatchObject({
        authMode: 'codex-account',
        authSessionId: sessionId,
      });
      expect(listRemoteChats('w-cloud-auth')[0]?.credentialChoice).toBe('codex-account');
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('fails cloud handoff before stopping the source when host auth is unavailable', async () => {
    const { repoDir } = makeRepoWithRemote('cloud-auth-missing');
    try {
      const { sessionId } = seedSession('cloud-auth-missing', repoDir);
      installHandoffFake();
      useCloudHandoffScope();
      const handler = rpcHandler;
      rpcHandler = (operation, params) =>
        operation === 'device.list'
          ? {
              devices: [
                {
                  enrollmentId: 'enr-2',
                  revoked: false,
                  enrollmentClass: 'ephemeral',
                  provider: 'cloudflare-sandbox',
                },
              ],
            }
          : handler(operation, params);
      credentialAvailabilityError = new Error('Host Codex auth is unavailable');
      await expect(
        initiateHandoff({
          sessionId,
          targetEnrollmentId: 'enr-2',
          cloudAuthChoice: 'codex-host-auth',
          grantApproved: true,
        }),
      ).rejects.toThrow('Host Codex auth is unavailable');
      expect(stopSessionMock).not.toHaveBeenCalled();
      expect(rpcCalls.some((call) => call.operation === 'handoff.create')).toBe(false);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it.each(['source-quiescing', 'source-relinquished-and-checkpointed', 'vault-lock'] as const)(
    'recovers a durably stopped source from its scoped private checkpoint at %s',
    async (initialState) => {
      installHandoffFake();
      const scoped = {
        ...CTX,
        scope: { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' },
      };
      configureMeshHandoffContext(() => scoped);
      const checkpoint = {
        sessionId: 'session-recovery',
        schemaVersion: 1,
        sourceGeneration: 3,
        repositories: [{ repositoryId: 'local-repo', commit: 'commit-a' }],
        provider: 'codex',
        model: 'gpt-test',
        artifactRefs: [],
        unresolvedApprovals: [],
      };
      handoffRecordsForTests.set('handoff-recovery', {
        id: 'handoff-recovery',
        sessionId: checkpoint.sessionId,
        state: initialState === 'vault-lock' ? 'source-quiescing' : initialState,
        sourceEnrollmentId: 'enr-1',
        targetEnrollmentId: 'enr-2',
        sourceGeneration: 3,
        targetGeneration: null,
        checkpoint: null,
        cancelledFrom: null,
        cancelReason: null,
        createdAt: '',
        updatedAt: '',
      });
      db.prepare(
        `INSERT INTO mesh_handoff_journal
       (handoff_id, session_id, role, state, created_at, updated_at, backend_id, account_id, scope_epoch,
        source_checkpoint_json, preparation_request_json, preparation_job_id,
        activation_workspace_id, activation_target_enrollment_id, activation_provider,
        activation_model, activation_permission_mode, activation_auth_mode)
       VALUES (?, ?, 'source', 'source-quiescing', '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'handoff-recovery',
        checkpoint.sessionId,
        scoped.scope.backendId,
        scoped.scope.accountId,
        scoped.scope.datasetEpoch,
        JSON.stringify(checkpoint),
        JSON.stringify({
          requestId: 'prepare-recovery',
          inputManifest: {
            workspaceDefinitionRevision: 'workspace-rev',
            repositories: [{ repositoryId: 'repo-portable', commit: 'commit-a' }],
            bootstrapDigest: 'none',
          },
        }),
        'prepare-job-recovery',
        'workspace-recovery',
        'enr-2',
        'codex',
        'gpt-test',
        'on-request',
        'codex-account',
      );
      writeSessionOwnership(checkpoint.sessionId, 3, 'enr-1', 'relinquished');

      configureMeshHandoffContext(() => ({
        ...scoped,
        scope: { ...scoped.scope, accountId: 'account-other' },
      }));
      await reconcileHandoffsOnBoot();
      expect(rpcCalls.some((call) => call.operation === 'handoff.get')).toBe(false);

      configureMeshHandoffContext(() => scoped);
      if (initialState === 'vault-lock') {
        const handler = rpcHandler;
        rpcHandler = (operation, params) => {
          const result = handler(operation, params);
          if (
            operation === 'handoff.advance' &&
            (params as { to: string }).to === 'source-relinquished-and-checkpointed'
          )
            configureMeshHandoffContext(() => null);
          return result;
        };
        await reconcileHandoffsOnBoot();
        expect(() => assertSessionTurnAllowed(checkpoint.sessionId)).toThrow(
          'session-relinquished',
        );
        rpcHandler = handler;
        configureMeshHandoffContext(() => ({ ...scoped, storageGeneration: 1 }));
        await reconcileHandoffsOnBoot('timer');
        expect(rpcCalls.at(-1)?.params).toMatchObject({
          from: 'source-relinquished-and-checkpointed',
          to: 'failed',
        });
        expect(submitPreparedJobMock).not.toHaveBeenCalled();
        expect(() => assertSessionTurnAllowed(checkpoint.sessionId)).not.toThrow();
        return;
      }
      await reconcileHandoffsOnBoot();

      expect(handoffRecordsForTests.get('handoff-recovery')?.state).toBe('ownership-transferred');
      expect(activationInputs[0]?.handoffCheckpoint).toMatchObject({
        sessionId: checkpoint.sessionId,
        sourceGeneration: 3,
        repositories: [{ repositoryId: 'repo-portable', commit: 'commit-a' }],
      });
      expect(listRemoteChats('workspace-recovery')).toEqual([
        expect.objectContaining({ handoffId: 'handoff-recovery', state: 'starting' }),
      ]);
    },
  );

  it('drives create→prepare→quiesce→relinquish→transfer with durable local markers', async () => {
    const { repoDir, head } = makeRepoWithRemote('flow');
    const { sessionId } = seedSession('flow', repoDir);
    installHandoffFake();

    const result = await initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.handoff.state).toBe('ownership-transferred');

    // Durable markers: source is relinquished; journal shows the final state.
    const ownership = db
      .prepare('SELECT state, generation FROM mesh_session_ownership WHERE session_id = ?')
      .get(sessionId) as { state: string; generation: number };
    expect(ownership.state).toBe('relinquished');
    const journal = db.prepare('SELECT role, state FROM mesh_handoff_journal').get() as {
      role: string;
      state: string;
    };
    expect(journal).toEqual({ role: 'source', state: 'ownership-transferred' });

    // Quiescence happened between durable reject and checkpoint advance.
    expect(interruptTurnMock).toHaveBeenCalledWith(sessionId);
    expect(stopSessionMock).toHaveBeenCalledWith(sessionId);
    expect(
      rpcCalls.find(
        (c) =>
          c.operation === 'handoff.advance' &&
          (c.params as { to: string }).to === 'target-prepared-without-execution',
      ),
    ).toBeDefined();
    expect(
      db.prepare('SELECT preparation_job_id, activation_job_id FROM mesh_handoff_journal').get(),
    ).toEqual({
      preparation_job_id: 'prepare-workspace-job',
      activation_job_id: 'start-session-job',
    });
    expect(submitPreparedJobMock.mock.calls.at(-1)?.[0]).toMatchObject({
      kind: 'start-session',
      inputManifest: {
        repositories: [{ repositoryId: 'repo-flow', commit: head }],
      },
    });
    expect(activationInputs[0]?.handoffCheckpoint).toMatchObject({
      sessionId,
      sourceGeneration: 1,
      repositories: [{ repositoryId: 'repo-flow', commit: head }],
    });
    expect(listRemoteChats('w-flow')).toEqual([
      expect.objectContaining({
        sourceSessionId: sessionId,
        targetEnrollmentId: 'enr-2',
        handoffId: expect.any(String),
        state: 'starting',
        prepareJobId: 'prepare-workspace-job',
        jobId: 'start-session-job',
      }),
    ]);

    // The checkpoint advance carried the exact-commit manifest.
    const relinquish = rpcCalls.find(
      (c) =>
        c.operation === 'handoff.advance' &&
        (c.params as { to: string }).to === 'source-relinquished-and-checkpointed',
    );
    const checkpoint = (
      relinquish!.params as { checkpoint: { repositories: Array<{ commit: string }> } }
    ).checkpoint;
    expect(checkpoint.repositories[0]?.commit).toBe(head);
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });

  it('does not let periodic reconciliation race an active source handoff', async () => {
    const { repoDir } = makeRepoWithRemote('active-reconcile');
    const { sessionId } = seedSession('active-reconcile', repoDir);
    installHandoffFake();
    const stopStarted = Promise.withResolvers<void>();
    let finishStop!: () => void;
    stopSessionMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve;
          stopStarted.resolve();
        }),
    );

    const initiating = initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' });
    expect(() => initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).toThrow(
      'handoff already active',
    );
    await Promise.race([stopStarted.promise, initiating]);
    expect(stopSessionMock).toHaveBeenCalledTimes(1);
    const getsBefore = rpcCalls.filter((call) => call.operation === 'handoff.get').length;
    await reconcileHandoffsOnBoot();
    expect(rpcCalls.filter((call) => call.operation === 'handoff.get')).toHaveLength(getsBefore);
    finishStop();
    await initiating;
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });

  it('cancels before stopping the source when its HEAD changes during target preparation', async () => {
    const { repoDir, head } = makeRepoWithRemote('changed-during-prep');
    const { sessionId } = seedSession('changed-during-prep', repoDir);
    installHandoffFake({
      afterPreparation: () => {
        writeFileSync(join(repoDir, 'late-edit.txt'), 'changed while target prepared');
        git(repoDir, 'add', 'late-edit.txt');
        git(
          repoDir,
          '-c',
          'user.email=t@t',
          '-c',
          'user.name=t',
          'commit',
          '-m',
          'late source edit',
        );
      },
    });

    await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow(
      /source checkout changed|source HEAD changed/,
    );
    expect(interruptTurnMock).not.toHaveBeenCalled();
    expect(stopSessionMock).not.toHaveBeenCalled();
    expect(git(repoDir, 'rev-parse', 'HEAD')).not.toBe(head);
    expect(
      db.prepare('SELECT state FROM mesh_session_ownership WHERE session_id = ?').get(sessionId),
    ).toEqual({ state: 'owned' });
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });

  it('replays the sealed activation request after transfer and adopts it after restart', async () => {
    const { repoDir } = makeRepoWithRemote('activation-replay');
    const { sessionId } = seedSession('activation-replay', repoDir);
    installHandoffFake();
    const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
    configureMeshHandoffContext(() => ({ ...CTX, scope }));
    loseActivationResponse = true;

    const result = await initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' });
    expect(result.ok).toBe(true);
    expect(listRemoteChats('w-activation-replay')).toEqual([]);
    const pending = db
      .prepare('SELECT activation_request_json, activation_job_id FROM mesh_handoff_journal')
      .get() as { activation_request_json: string | null; activation_job_id: string | null };
    expect(pending.activation_request_json).toBeTruthy();
    expect(pending.activation_job_id).toBeNull();
    const handoffId = (
      db.prepare('SELECT handoff_id FROM mesh_handoff_journal').get() as { handoff_id: string }
    ).handoff_id;
    const backendHandoff = handoffRecordsForTests.get(handoffId)!;
    backendHandoff.state = 'completed';
    backendHandoff.targetGeneration = 2;

    loseActivationResponse = true;
    await reconcileHandoffsOnBoot();
    expect(listRemoteChats('w-activation-replay')).toEqual([]);
    expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(true);
    await reconcileHandoffsOnBoot('timer');
    expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(false);
    expect(listRemoteChats('w-activation-replay')).toEqual([
      expect.objectContaining({
        sourceSessionId: sessionId,
        handoffId: expect.any(String),
        state: 'starting',
        jobId: 'start-session-job',
      }),
    ]);
    await reconcileHandoffsOnBoot();
    expect(listRemoteChats('w-activation-replay')).toHaveLength(1);
    // Neither an unrelated chat nor a match from another dataset can hide
    // the lost acknowledgement for this enrollment.
    db.prepare('UPDATE remote_chats SET handoff_id = NULL').run();
    expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(true);
    db.prepare("UPDATE remote_chats SET handoff_id = ?, scope_epoch = '2'").run(handoffId);
    expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(true);
    db.prepare("UPDATE remote_chats SET scope_epoch = '1'").run();
    expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(false);
    expect(db.prepare('SELECT activation_job_id FROM mesh_handoff_journal').get()).toEqual({
      activation_job_id: 'start-session-job',
    });
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });

  it('stops reading a completed activation superseded by a later source generation', async () => {
    const { repoDir } = makeRepoWithRemote('activation-superseded');
    try {
      const { sessionId } = seedSession('activation-superseded', repoDir);
      installHandoffFake();
      const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
      configureMeshHandoffContext(() => ({ ...CTX, scope }));
      loseActivationResponse = true;
      await initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' });
      db.prepare("UPDATE mesh_handoff_journal SET state = 'completed'").run();
      expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(true);
      writeSessionOwnership(sessionId, 3, CTX.enrollmentId, 'relinquished');
      const count = rpcCalls.length;
      await reconcileHandoffsOnBoot();
      await reconcileHandoffsOnBoot('timer');
      expect(rpcCalls).toHaveLength(count);
      expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(false);
    } finally {
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    }
  });

  it('skips malformed completed source checkpoints before scheduling or reading a handoff', async () => {
    const { repoDir } = makeRepoWithRemote('activation-malformed');
    try {
      const { sessionId } = seedSession('activation-malformed', repoDir);
      installHandoffFake();
      const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
      configureMeshHandoffContext(() => ({ ...CTX, scope }));
      loseActivationResponse = true;
      await initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' });
      const row = db.prepare('SELECT source_checkpoint_json FROM mesh_handoff_journal').get() as {
        source_checkpoint_json: string;
      };
      const checkpoint = JSON.parse(row.source_checkpoint_json) as Record<string, unknown>;
      const replace = db.prepare(
        "UPDATE mesh_handoff_journal SET state = 'completed', source_checkpoint_json = ?",
      );
      const count = rpcCalls.length;
      for (const invalid of [
        '{',
        JSON.stringify({ sessionId, sourceGeneration: true }),
        JSON.stringify({ sessionId, sourceGeneration: 1 }),
        ...[
          { sourceGeneration: true },
          { sourceGeneration: '1' },
          { schemaVersion: false },
          { enc: 'aes-256-gcm' },
          { messages: {} },
          { summary: true },
          { planGoalState: null },
          { permissionMode: 'unsupported-mode' },
          { repositories: ['invalid'] },
          { repositories: [{ repositoryId: 'repo', commit: true }] },
          { provider: null },
          { model: '' },
          { artifactRefs: {} },
          { unresolvedApprovals: [1] },
        ].map((change) => JSON.stringify({ ...checkpoint, ...change })),
      ]) {
        replace.run(invalid);
        expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(false);
        await reconcileHandoffsOnBoot();
        await reconcileHandoffsOnBoot('timer');
        expect(rpcCalls).toHaveLength(count);
      }
      replace.run(row.source_checkpoint_json);
      expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(true);
    } finally {
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    }
  });

  it('parks a definitively refused completed activation without losing replay evidence', async () => {
    const { repoDir } = makeRepoWithRemote('activation-refused');
    try {
      const { sessionId } = seedSession('activation-refused', repoDir);
      const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
      configureMeshHandoffContext(() => ({ ...CTX, scope }));
      installHandoffFake();
      loseActivationResponse = true;
      expect((await initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).ok).toBe(true);
      const handoff = [...handoffRecordsForTests.values()][0]!;
      handoff.state = 'completed';
      handoff.targetGeneration = 2;
      submitPreparedJobMock.mockRejectedValueOnce(
        new BackendRpcError({
          code: 'conflict',
          retryable: false,
          details: { reason: 'request-id-hash-mismatch' },
        }),
      );
      await reconcileHandoffsOnBoot('timer');
      expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(false);
      const count = rpcCalls.length;
      await reconcileHandoffsOnBoot('timer');
      await reconcileHandoffsOnBoot();
      expect(rpcCalls).toHaveLength(count);
      expect(
        db.prepare('SELECT state,activation_request_json FROM mesh_handoff_journal').get(),
      ).toEqual({ state: 'completed', activation_request_json: expect.any(String) });
      expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
    } finally {
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    }
  });

  it('blocks before any backend call when readiness fails', async () => {
    const { repoDir } = makeRepoWithRemote('gate');
    const { sessionId } = seedSession('gate', repoDir);
    writeFileSync(join(repoDir, 'scratch.txt'), 'uncommitted');
    const result = await initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.blockers.length).toBeGreaterThan(0);
    expect(rpcCalls.filter((c) => c.operation.startsWith('handoff.'))).toEqual([]);
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });

  it('rejects an enrolled but pending target before creating a handoff checkpoint', async () => {
    const { repoDir } = makeRepoWithRemote('pending-target');
    const { sessionId } = seedSession('pending-target', repoDir);
    targetTrustState = 'pending';
    installHandoffFake();
    configureMeshHandoffContext(() => ({
      ...CTX,
      scope: { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' },
    }));
    await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow(
      /must be trusted/,
    );
    expect(rpcCalls.map((call) => call.operation)).toEqual(['device.list']);
    expect(stopSessionMock).not.toHaveBeenCalled();
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });

  it.each(['online', 'offline', 'cancelled'] as const)(
    'does not revive the source after losing a committed transfer reply (%s)',
    async (mode) => {
      const { repoDir } = makeRepoWithRemote('lost-reply');
      try {
        const { sessionId } = seedSession('lost-reply', repoDir);
        installHandoffFake();
        const handler = rpcHandler;
        rpcHandler = (operation, params) => {
          const result = handler(operation, params);
          if (
            operation === 'handoff.advance' &&
            (params as { to: string }).to === 'ownership-transferred'
          ) {
            if (mode === 'cancelled') handler('handoff.cancel', params);
            throw new Error('lost transfer reply');
          }
          if (operation === 'handoff.get' && mode === 'offline') throw new Error('offline');
          return result;
        };
        const move = initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' });
        if (mode === 'online')
          await expect(move).resolves.toMatchObject({
            ok: true,
            handoff: { state: 'ownership-transferred' },
          });
        else await expect(move).rejects.toThrow();
        expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
        expect(
          rpcCalls.some(
            (call) =>
              call.operation === 'handoff.cancel' ||
              (call.operation === 'handoff.advance' &&
                (call.params as { to: string }).to === 'failed'),
          ),
        ).toBe(false);
        const starts = () =>
          submitPreparedJobMock.mock.calls.filter(([job]) => job.kind === 'start-session');
        expect(starts()).toHaveLength(mode === 'online' ? 1 : 0);
        rpcHandler = handler;
        await reconcileHandoffsOnBoot('timer');
        await reconcileHandoffsOnBoot('timer');
        expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
        expect(starts()).toHaveLength(mode === 'cancelled' ? 0 : 1);
      } finally {
        rmSync(join(repoDir, '..'), { recursive: true, force: true });
      }
    },
  );

  it('rolls back immediately with the refreshed credential when preparation fails', async () => {
    const { repoDir } = makeRepoWithRemote('rotation-rollback');
    try {
      const { sessionId } = seedSession('rotation-rollback', repoDir);
      let token = CTX.accessToken;
      configureMeshHandoffContext(() => ({ ...CTX, accessToken: token }));
      installHandoffFake({
        afterPreparation: () => {
          token = 'rotated';
          throw new Error('preparation failed');
        },
      });
      await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow(
        'preparation failed',
      );
      expect(rpcCalls.at(-1)).toMatchObject({
        token: 'rotated',
        operation: 'handoff.advance',
        params: { from: 'requested', to: 'failed' },
      });
      expect(rpcCalls.filter((call) => call.operation === 'handoff.advance')).toHaveLength(1);
    } finally {
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    }
  });

  it('aborts an unacknowledged checkpoint across a vault lock without transferring on unlock', async () => {
    const { repoDir } = makeRepoWithRemote('vault-checkpoint');
    try {
      const { sessionId } = seedSession('vault-checkpoint', repoDir);
      let locked = false;
      let storageGeneration = 0;
      configureMeshHandoffContext(() => (locked ? null : { ...CTX, storageGeneration }));
      installHandoffFake();
      const handler = rpcHandler;
      rpcHandler = (operation, params) => {
        const reply = handler(operation, params);
        if (
          operation === 'handoff.advance' &&
          (params as { to: string }).to === 'source-relinquished-and-checkpointed'
        ) {
          locked = true;
          storageGeneration++;
        }
        return reply;
      };
      await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow();
      expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
      expect(rpcCalls.at(-1)?.params).toMatchObject({ to: 'source-relinquished-and-checkpointed' });
      locked = false;
      rpcHandler = handler;
      await reconcileHandoffsOnBoot();
      expect(rpcCalls.at(-1)?.params).toMatchObject({
        from: 'source-relinquished-and-checkpointed',
        to: 'failed',
      });
      expect(() => assertSessionTurnAllowed(sessionId)).not.toThrow();
      expect(submitPreparedJobMock.mock.calls.some(([job]) => job.kind === 'start-session')).toBe(
        false,
      );
    } finally {
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    }
  });

  it('saves the source group before sending the quiesce request, even across a restart', async () => {
    const { repoDir } = makeRepoWithRemote('before-stop');
    const target = process.platform === 'win32' ? 42372 : -42372;
    const originalKill = process.kill;
    let alive = true;
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid !== target) return originalKill(pid, signal);
      if (!alive) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
      return true;
    });
    try {
      const { sessionId } = seedSession('before-stop', repoDir);
      installHandoffFake();
      const handler = rpcHandler;
      stopTargetMock.mockReturnValueOnce(target);
      let saved: unknown;
      rpcHandler = (op, params) => {
        const result = handler(op, params);
        if (op === 'handoff.advance' && (params as { to: string }).to === 'source-quiescing') {
          saved = db
            .prepare(
              `SELECT o.state, j.source_stop_target, j.source_stop_boot_id FROM mesh_handoff_journal j
            JOIN mesh_session_ownership o ON j.session_id = o.session_id`,
            )
            .get();
          resetMeshHandoffForTests();
        }
        return result;
      };
      await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow();
      expect(saved).toEqual({
        state: 'relinquished',
        source_stop_target: target,
        source_stop_boot_id: firstBoot,
      });
      expect(stopSessionMock).not.toHaveBeenCalled();
      rpcHandler = handler;
      configureMeshHandoffContext(() => CTX);
      const count = rpcCalls.length;
      await reconcileHandoffsOnBoot();
      expect(rpcCalls).toHaveLength(count);
      expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
      alive = false;
      await reconcileHandoffsOnBoot('timer');
      expect(() => assertSessionTurnAllowed(sessionId)).not.toThrow();
      expect(kill.mock.calls.filter(([pid]) => pid === target)).toEqual([
        [target, 0],
        [target, 0],
      ]);
    } finally {
      kill.mockRestore();
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    }
  });

  it.each(['active', 'cancelled'] as const)(
    'keeps ownership closed until the stopped process group actually exits (%s)',
    async (state) => {
      const { repoDir } = makeRepoWithRemote('stop-proof');
      const target = process.platform === 'win32' ? 42732 : -42732;
      const originalKill = process.kill;
      let alive = true;
      const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (pid !== target) return originalKill(pid, signal);
        if (!alive) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
        return true;
      });
      try {
        const { sessionId } = seedSession('stop-proof', repoDir);
        installHandoffFake();
        stopTargetMock.mockReturnValueOnce(target);
        let savedAtInterrupt: unknown;
        if (state === 'cancelled') {
          interruptTurnMock.mockImplementationOnce(() => {
            savedAtInterrupt = db
              .prepare('SELECT source_stop_target FROM mesh_handoff_journal')
              .get();
            throw new Error('provider input pipe closed');
          });
        }
        stopSessionMock.mockRejectedValueOnce(new Error('provider-process-group-did-not-stop'));
        await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow(
          'provider-process-group-did-not-stop',
        );
        expect(stopSessionMock).toHaveBeenCalledTimes(1);
        const record = [...handoffRecordsForTests.values()][0]!;
        if (state === 'cancelled') {
          expect(savedAtInterrupt).toEqual({ source_stop_target: target });
          rpcHandler('handoff.cancel', { handoffId: record.id });
        }
        // The session registry no longer knows the process. Only the journal survives.
        resetMeshHandoffForTests();
        configureMeshHandoffContext(() => CTX);
        const count = rpcCalls.length;
        await reconcileHandoffsOnBoot();
        await reconcileHandoffsOnBoot('timer');
        expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
        expect(rpcCalls).toHaveLength(count);
        alive = false;
        await reconcileHandoffsOnBoot('timer');
        expect(() => assertSessionTurnAllowed(sessionId)).not.toThrow();
        expect(kill.mock.calls.filter(([pid]) => pid === target)).toEqual([
          [target, 0],
          [target, 0],
          [target, 0],
        ]);
        expect(db.prepare('SELECT source_stop_target FROM mesh_handoff_journal').get()).toEqual({
          source_stop_target: null,
        });
      } finally {
        kill.mockRestore();
        rmSync(join(repoDir, '..'), { recursive: true, force: true });
      }
    },
  );

  it.each(['prepare', 'quiesce', 'stop', 'checkpoint'] as const)(
    'recovers an undelivered rollback before transfer (%s)',
    async (stage) => {
      const { repoDir } = makeRepoWithRemote('missed-rollback');
      try {
        const { sessionId } = seedSession('missed-rollback', repoDir);
        installHandoffFake({ failAdvanceTo: stage === 'quiesce' ? 'source-quiescing' : undefined });
        const handler = rpcHandler;
        if (stage === 'stop')
          stopSessionMock.mockRejectedValueOnce(new Error('could not prove stop'));
        rpcHandler = (operation, params) => {
          if (
            operation === 'handoff.cancel' ||
            (operation === 'handoff.advance' && (params as { to: string }).to === 'failed')
          )
            throw new Error('rollback never reached server');
          if (stage === 'prepare' && operation === 'job.get')
            throw new Error('offline during preparation');
          const result = handler(operation, params);
          if (
            stage === 'checkpoint' &&
            operation === 'handoff.advance' &&
            (params as { to: string }).to === 'source-relinquished-and-checkpointed'
          )
            throw new Error('checkpoint reply lost');
          return result;
        };
        await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow();
        expect(db.prepare('SELECT state FROM mesh_handoff_journal').get()).toEqual({
          state: 'cancel-pending',
        });
        if (stage !== 'prepare')
          expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
        rpcHandler = handler;
        const previous = [...handoffRecordsForTests.values()][0]!.state;
        expect(await reconcileHandoffsOnBoot('timer')).toBe(true);
        expect(rpcCalls.at(-1)).toMatchObject({
          operation: 'handoff.advance',
          params: { from: previous, to: 'failed' },
        });
        expect(() => assertSessionTurnAllowed(sessionId)).not.toThrow();
        expect(db.prepare('SELECT state FROM mesh_handoff_journal').get()).toEqual({
          state: 'failed',
        });
        if (stage === 'stop') expect(stopSessionMock).toHaveBeenCalledTimes(2);
        expect(submitPreparedJobMock.mock.calls.some(([job]) => job.kind === 'start-session')).toBe(
          false,
        );
        const count = rpcCalls.length;
        await reconcileHandoffsOnBoot('timer');
        expect(rpcCalls).toHaveLength(count);
      } finally {
        rmSync(join(repoDir, '..'), { recursive: true, force: true });
      }
    },
  );

  it('waits for live cancellation evidence after a lost pre-transfer cancel reply', async () => {
    const { repoDir } = makeRepoWithRemote('lost-cancel');
    try {
      const { sessionId } = seedSession('lost-cancel', repoDir);
      installHandoffFake({ failAdvanceTo: 'source-quiescing' });
      const handler = rpcHandler;
      rpcHandler = (operation, params) => {
        const result = handler(operation, params);
        if (operation === 'handoff.advance' && (params as { to: string }).to === 'failed')
          throw new Error('lost cancel reply');
        return result;
      };
      await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow();
      expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
      expect(await reconcileHandoffsOnBoot('timer')).toBe(true);
      expect(() => assertSessionTurnAllowed(sessionId)).not.toThrow();
    } finally {
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    }
  });

  it('restores local ownership and cancels when a pre-transfer step fails', async () => {
    const { repoDir } = makeRepoWithRemote('prefail');
    const { sessionId } = seedSession('prefail', repoDir);
    installHandoffFake({ failAdvanceTo: 'source-quiescing' });

    await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow(
      'injected-advance-failure',
    );

    // Local mirror restored — the source may resume under still-valid ownership.
    const ownership = db
      .prepare('SELECT state FROM mesh_session_ownership WHERE session_id = ?')
      .get(sessionId) as { state: string };
    expect(ownership.state).toBe('owned');
    expect(rpcCalls.at(-1)).toMatchObject({
      operation: 'handoff.advance',
      params: { from: 'target-prepared-without-execution', to: 'failed' },
    });
    expect(db.prepare('SELECT state FROM mesh_handoff_journal').get()).toEqual({ state: 'failed' });
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });
});

describe('reconcileHandoffsOnBoot', () => {
  it.each([
    'same',
    'other-session',
    'other-enrollment',
    'unknown-id',
    'already-preparing',
  ] as const)(
    'only repairs our retired empty reservation when a delayed create blocks a later move (%s)',
    async (mode) => {
      const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
      configureMeshHandoffContext(() => ({ ...CTX, scope }));
      const { repoDir } = makeRepoWithRemote('late-create');
      try {
        const { sessionId } = seedSession('late-create', repoDir);
        installHandoffFake();
        const handler = rpcHandler;
        const old = 'delayed';
        let delayed: unknown;
        rpcHandler = (op, params) => {
          if (op === 'handoff.create') {
            delayed = params;
            throw new Error('timeout');
          }
          if (op === 'handoff.get')
            throw new BackendRpcError({
              code: 'not-found',
              retryable: false,
              details: { reason: 'handoff' },
            });
          return handler(op, params);
        };
        await expect(
          initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2', handoffId: old }),
        ).rejects.toThrow('timeout');
        await reconcileHandoffsOnBoot('timer');
        expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(false);
        handler('handoff.create', delayed);
        const record = handoffRecordsForTests.get(old)!;
        if (mode === 'other-session') record.sessionId = 'other';
        if (mode === 'other-enrollment') record.sourceEnrollmentId = 'another';
        if (mode === 'already-preparing') record.state = 'target-prepared-without-execution';
        let attempts = 0;
        rpcCalls.length = 0;
        rpcHandler = (op, params) => {
          if (op === 'handoff.create' && ++attempts === 1)
            throw new BackendRpcError({
              code: 'conflict',
              retryable: false,
              details: {
                reason: 'handoff-in-flight',
                handoffId: mode === 'unknown-id' ? 'unknown' : old,
              },
            });
          return handler(op, params);
        };
        const move = initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' });
        if (mode === 'same') {
          await expect(move).resolves.toMatchObject({ ok: true });
          expect(record.state).toBe('failed');
          expect(attempts).toBe(2);
          expect(rpcCalls.filter((c) => c.operation === 'handoff.get')).toHaveLength(1);
        } else {
          await expect(move).rejects.toThrow('conflict');
          expect(attempts).toBe(1);
          expect(
            rpcCalls.some((c) => ['handoff.advance', 'handoff.cancel'].includes(c.operation)),
          ).toBe(false);
        }
      } finally {
        rmSync(join(repoDir, '..'), { recursive: true, force: true });
      }
    },
  );

  it('releases an unstarted move when its create committed but the reply was lost', async () => {
    const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
    configureMeshHandoffContext(() => ({ ...CTX, scope }));
    const { repoDir } = makeRepoWithRemote('lost-create');
    try {
      const { sessionId } = seedSession('lost-create', repoDir);
      installHandoffFake();
      const handler = rpcHandler;
      rpcHandler = (operation, params) => {
        const result = handler(operation, params);
        if (operation === 'handoff.create') throw new Error('create reply lost');
        return result;
      };
      await expect(initiateHandoff({ sessionId, targetEnrollmentId: 'enr-2' })).rejects.toThrow(
        'create reply lost',
      );
      expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(true);
      expect(await reconcileHandoffsOnBoot('timer')).toBe(true);
      expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(false);
      expect(rpcCalls.map((call) => call.operation).slice(-3)).toEqual([
        'handoff.create',
        'handoff.get',
        'handoff.advance',
      ]);
      expect(rpcCalls.at(-1)?.params).toMatchObject({ from: 'requested', to: 'failed' });
      expect(db.prepare('SELECT state FROM mesh_handoff_journal').get()).toEqual({
        state: 'failed',
      });
      expect(db.prepare('SELECT * FROM mesh_session_ownership').get()).toBeUndefined();
      expect(submitPreparedJobMock).not.toHaveBeenCalled();
    } finally {
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    }
  });

  it('retires only a scoped, empty source reservation after a definitive missing handoff', async () => {
    const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
    configureMeshHandoffContext(() => ({ ...CTX, scope }));
    db.prepare(
      `INSERT INTO mesh_handoff_journal
      (handoff_id,session_id,role,state,created_at,updated_at,backend_id,account_id,scope_epoch)
      VALUES ('not-created','session','source','requested','','',?,?,?)`,
    ).run(scope.backendId, scope.accountId, scope.datasetEpoch);
    for (const [retryable, reason] of [
      [true, 'handoff'],
      [false, 'other'],
      [false, 'handoff'],
    ] as const) {
      rpcHandler = () => {
        throw new BackendRpcError({ code: 'not-found', retryable, details: { reason } });
      };
      const definitive = !retryable && reason === 'handoff';
      expect(await reconcileHandoffsOnBoot('timer')).toBe(definitive);
      expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(!definitive);
    }
    expect(db.prepare('SELECT state FROM mesh_handoff_journal').get()).toEqual({
      state: 'cancelled',
    });
    expect(db.prepare('SELECT * FROM mesh_session_ownership').get()).toBeUndefined();
    await reconcileHandoffsOnBoot('timer');
    expect(rpcCalls).toHaveLength(3);
  });

  it('parks only the exact retryable activation, retaining reconnect and missing-card recovery', async () => {
    const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
    configureMeshHandoffContext(() => ({ ...CTX, scope }));
    writeSessionOwnership('retry', 3, 'enr-1', 'relinquished');
    db.prepare(
      `INSERT INTO mesh_handoff_journal
       (handoff_id,session_id,role,state,created_at,updated_at,backend_id,account_id,scope_epoch,
        activation_job_id,activation_target_enrollment_id)
       VALUES ('retry-id','retry','source','target-activating','','unchanged','backend-1','account-1','1','job','enr-2')`,
    ).run();
    const record = (jobId: string) =>
      JSON.stringify({
        jobId,
        activeTurnId: 'turn',
        turns: [{ id: 'turn', jobId }],
      });
    db.prepare(
      `INSERT INTO remote_chats
      (id,create_request_id,backend_id,account_id,scope_epoch,workspace_id,target_enrollment_id,provider,model,
       permission_mode,source_session_id,handoff_id,state,record_json,created_at,updated_at)
      VALUES ('chat','request','backend-1','account-1','1','ws','enr-2','codex','test','on-request',
              'retry','retry-id','failed',?,'','')`,
    ).run(record('job'));
    rpcHandler = () => ({
      handoff: {
        id: 'retry-id',
        sessionId: 'retry',
        state: 'target-activating',
        sourceGeneration: 3,
        targetGeneration: 4,
        sourceEnrollmentId: 'enr-1',
        targetEnrollmentId: 'enr-2',
      },
    });
    const checkpoint = db.prepare('UPDATE mesh_handoff_journal SET source_checkpoint_json = ?');
    for (const invalid of [
      null,
      '{',
      '{}',
      '{"sessionId":"retry","sourceGeneration":2}',
      '{"sessionId":"other","sourceGeneration":3}',
    ]) {
      checkpoint.run(invalid);
      expect(hasAutomaticHandoffRecovery(scope, 'enr-1')).toBe(true);
    }
    checkpoint.run(JSON.stringify({ sessionId: 'retry', sourceGeneration: 3 }));
    expect(hasAutomaticHandoffRecovery(scope, 'enr-1')).toBe(false);
    const outcome = () => handoffActivationOutcome(scope, 'enr-1', 'retry-id');
    expect(outcome()).toBe('retry');
    const update = db.prepare('UPDATE remote_chats SET state=?, record_json=?');
    for (const detail of [
      { unknownOutcome: true },
      {
        error:
          'The worker finished, but this device could not open the encrypted reply. Check Sync and the remote workspace before repeating the task.',
      },
      {
        error:
          'The worker stopped reporting. Check the remote workspace before repeating this task.',
      },
    ]) {
      update.run(
        'failed',
        JSON.stringify({
          jobId: 'job',
          activeTurnId: 'turn',
          turns: [{ id: 'turn', jobId: 'job', ...detail }],
        }),
      );
      expect(outcome()).toBe('uncertain');
      expect(hasAutomaticHandoffRecovery(scope, 'enr-1')).toBe(true);
    }
    for (const state of ['completed', 'cancelled']) {
      update.run(state, record('job'));
      expect(outcome()).toBe(state);
      expect(hasAutomaticHandoffRecovery(scope, 'enr-1')).toBe(true);
    }
    update.run('failed', record('job'));
    for (let tick = 0; tick < 12; tick++) await reconcileHandoffsOnBoot('timer');
    expect(rpcCalls).toHaveLength(0);
    await reconcileHandoffsOnBoot();
    expect(rpcCalls).toHaveLength(1);
    expect(db.prepare('SELECT updated_at FROM mesh_handoff_journal').get()).toEqual({
      updated_at: 'unchanged',
    });
    expect(db.prepare('SELECT state FROM mesh_session_ownership').get()).toEqual({
      state: 'relinquished',
    });
    db.prepare('UPDATE remote_chats SET record_json=?').run(
      JSON.stringify({
        jobId: 'next',
        activeTurnId: 'retry',
        turns: [
          { id: 'turn', jobId: 'job' },
          { id: 'retry', jobId: 'next', retryOfActivationJobId: 'job' },
        ],
      }),
    );
    await reconcileHandoffsOnBoot('timer');
    expect(rpcCalls).toHaveLength(1);
    // A refused checkpoint retry has no job ID on either the turn or the card.
    update.run(
      'failed',
      JSON.stringify({
        activeTurnId: 'retry',
        turns: [
          { id: 'turn', jobId: 'job' },
          { id: 'retry', retryOfActivationJobId: 'job' },
        ],
      }),
    );
    expect(outcome()).toBe('retry');
    expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(false);
    await reconcileHandoffsOnBoot('timer');
    expect(rpcCalls).toHaveLength(1);
    db.prepare('UPDATE remote_chats SET record_json=?').run(record('next'));
    await reconcileHandoffsOnBoot('timer');
    expect(rpcCalls).toHaveLength(2);
    db.prepare("UPDATE remote_chats SET scope_epoch='2', record_json=?").run(record('job'));
    await reconcileHandoffsOnBoot('timer');
    expect(rpcCalls).toHaveLength(3);
    db.prepare('DELETE FROM remote_chats').run();
    await reconcileHandoffsOnBoot('timer');
    expect(rpcCalls).toHaveLength(4);
  });
  it.each(['generation', 'participant', 'session', 'role', 'id', 'foreign', 'scoped'])(
    'ignores stale %s evidence before binding or restoring a legacy handoff',
    async (reason) => {
      const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
      configureMeshHandoffContext(() => ({ ...CTX, scope }));
      const enrollment = reason === 'foreign' ? 'previous-enrollment' : 'enr-1';
      writeSessionOwnership('later-session', 5, enrollment, 'relinquished');
      db.prepare(
        `INSERT INTO mesh_handoff_journal (handoff_id, session_id, role, state, created_at, updated_at, source_stop_target)
         VALUES ('earlier', 'later-session', ?, 'source-quiescing', '', '', 0)`,
      ).run(reason === 'role' ? 'target' : 'source');
      if (reason === 'scoped')
        db.prepare(`UPDATE mesh_handoff_journal SET backend_id=?,account_id=?,scope_epoch=?`).run(
          scope.backendId,
          scope.accountId,
          scope.datasetEpoch,
        );
      rpcHandler = () => ({
        handoff: {
          id: reason === 'id' ? 'other' : 'earlier',
          sessionId: reason === 'session' ? 'another' : 'later-session',
          state: 'cancelled',
          cancelledFrom: 'source-quiescing',
          targetGeneration: null,
          sourceGeneration: reason === 'generation' || reason === 'scoped' ? 4 : 5,
          sourceEnrollmentId: reason === 'participant' ? 'different' : 'enr-1',
          targetEnrollmentId: 'enr-2',
        },
      });
      expect(await reconcileHandoffsOnBoot()).toBe(false);
      expect(db.prepare('SELECT state, backend_id FROM mesh_handoff_journal').get()).toEqual({
        state: 'source-quiescing',
        backend_id: reason === 'scoped' ? scope.backendId : null,
      });
      expect(db.prepare('SELECT state,generation FROM mesh_session_ownership').get()).toEqual({
        state: 'relinquished',
        generation: 5,
      });
      expect(rpcCalls).toHaveLength(reason === 'foreign' ? 0 : 1);
    },
  );

  it('never restores an older move over a later transfer of the same generation', async () => {
    const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
    configureMeshHandoffContext(() => ({ ...CTX, scope }));
    writeSessionOwnership('session', 1, 'enr-1', 'relinquished');
    const insert = db.prepare(`INSERT INTO mesh_handoff_journal
      (handoff_id,session_id,role,state,created_at,updated_at,backend_id,account_id,scope_epoch,source_stop_target)
      VALUES (?,'session','source',?,'','',?,?,?,0)`);
    for (const [id, state] of [
      ['old', 'target-prepared-without-execution'],
      ['new', 'source-relinquished-and-checkpointed'],
    ])
      insert.run(id, state, scope.backendId, scope.accountId, scope.datasetEpoch);
    rpcHandler = (_, params) => {
      if ((params as { handoffId: string }).handoffId === 'new')
        throw new Error('transfer reply lost');
      return {
        handoff: {
          id: 'old',
          sessionId: 'session',
          state: 'cancelled',
          cancelledFrom: 'target-prepared-without-execution',
          sourceEnrollmentId: 'enr-1',
          targetEnrollmentId: 'enr-2',
          sourceGeneration: 1,
          targetGeneration: null,
        },
      };
    };
    await reconcileHandoffsOnBoot('timer');
    expect(() => assertSessionTurnAllowed('session')).toThrow('session-relinquished');
    expect(
      db.prepare("SELECT state FROM mesh_handoff_journal WHERE handoff_id = 'old'").get(),
    ).toEqual({ state: 'cancelled' });
  });

  it.each([null, process.pid])(
    'retries a pre-transfer cancellation after reboot even with a reused PID (%s)',
    async (savedTarget) => {
      const scope = { backendId: 'backend-1', accountId: 'account-1', datasetEpoch: '1' };
      configureMeshHandoffContext(() => ({ ...CTX, scope }));
      const { repoDir } = makeRepoWithRemote('reconcile');
      const { sessionId } = seedSession('reconcile', repoDir);
      writeSessionOwnership(sessionId, 1, 'enr-1', 'relinquished');
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO mesh_handoff_journal (handoff_id, session_id, role, state, created_at, updated_at)
       VALUES ('ho-1', ?, 'source', 'source-quiescing', ?, ?)`,
      ).run(sessionId, now, now);

      // An older NULL and a still-live PID both require evidence of exit.
      db.prepare('UPDATE mesh_handoff_journal SET source_stop_target = ?').run(savedTarget);
      rpcHandler = () => {
        throw new Error('must wait for process evidence');
      };
      await reconcileHandoffsOnBoot();
      expect(rpcCalls).toHaveLength(0);
      expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
      expect(db.prepare('SELECT source_stop_boot_id FROM mesh_handoff_journal').get()).toEqual({
        source_stop_boot_id: firstBoot,
      });
      // A legacy journal captures the first observed boot without reopening.
      const previousBoot = new Date(Date.now() - (uptime() + 5) * 1000).toISOString();
      db.prepare('UPDATE mesh_handoff_journal SET created_at = ?, updated_at = ?').run(
        previousBoot,
        previousBoot,
      );
      await reconcileHandoffsOnBoot();
      expect(rpcCalls).toHaveLength(0);
      db.prepare('UPDATE mesh_session_ownership SET updated_at = ?').run(previousBoot);
      // A clock step makes both writes look old without restarting the kernel.
      await reconcileHandoffsOnBoot('timer');
      expect(rpcCalls).toHaveLength(0);
      bootMock.mockResolvedValue(null);
      await reconcileHandoffsOnBoot();
      expect(rpcCalls).toHaveLength(0);

      // Even a proven reboot cannot dismiss a currently registered provider.
      bootMock.mockResolvedValue(nextBoot);
      stopTargetMock.mockReturnValue(process.pid + 1);
      await reconcileHandoffsOnBoot();
      expect(rpcCalls).toHaveLength(0);
      expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');
      stopTargetMock.mockReturnValue(null);
      // Exit proof is independent of old and even future timestamps.
      db.prepare('UPDATE mesh_session_ownership SET updated_at = ?').run(now);
      db.prepare('UPDATE mesh_handoff_journal SET updated_at = ?').run(now);
      rpcHandler = () => {
        throw new Error('unreachable');
      };
      await reconcileHandoffsOnBoot();
      await reconcileHandoffsOnBoot();
      expect(rpcCalls).toHaveLength(2);
      expect(hasAutomaticHandoffRecovery(scope, 'foreign')).toBe(false);
      expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(true);
      expect(() => assertSessionTurnAllowed(sessionId)).toThrow('session-relinquished');

      rpcHandler = (op) =>
        op === 'handoff.get'
          ? {
              handoff: {
                id: 'ho-1',
                sessionId,
                state: 'cancelled',
                cancelledFrom: 'source-quiescing',
                targetGeneration: null,
                sourceEnrollmentId: 'enr-1',
                targetEnrollmentId: 'enr-2',
                sourceGeneration: 1,
                checkpoint: null,
                cancelReason: null,
                createdAt: '',
                updatedAt: '',
              },
            }
          : {};
      expect(await reconcileHandoffsOnBoot('timer')).toBe(true);
      expect(hasAutomaticHandoffRecovery(scope, CTX.enrollmentId)).toBe(false);

      const ownership = db
        .prepare('SELECT state FROM mesh_session_ownership WHERE session_id = ?')
        .get(sessionId) as { state: string };
      expect(ownership.state).toBe('owned');
      expect(
        db.prepare('SELECT backend_id,account_id,scope_epoch FROM mesh_handoff_journal').get(),
      ).toEqual({ backend_id: 'backend-1', account_id: 'account-1', scope_epoch: '1' });
      rmSync(join(repoDir, '..'), { recursive: true, force: true });
    },
  );

  it('keeps the relinquish when ownership already transferred', async () => {
    const sessionId = 'sess-transferred';
    writeSessionOwnership(sessionId, 1, 'enr-1', 'relinquished');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO mesh_handoff_journal (handoff_id, session_id, role, state, created_at, updated_at)
       VALUES ('ho-2', ?, 'source', 'ownership-transferred', ?, ?)`,
    ).run(sessionId, now, now);
    rpcHandler = (op) =>
      op === 'handoff.get'
        ? {
            handoff: {
              id: 'ho-2',
              sessionId,
              state: 'target-activating',
              cancelledFrom: null,
              targetGeneration: 2,
              sourceEnrollmentId: 'enr-1',
              targetEnrollmentId: 'enr-2',
              sourceGeneration: 1,
              checkpoint: null,
              cancelReason: null,
              createdAt: '',
              updatedAt: '',
            },
          }
        : {};
    await reconcileHandoffsOnBoot();
    const ownership = db
      .prepare('SELECT state FROM mesh_session_ownership WHERE session_id = ?')
      .get(sessionId) as { state: string };
    expect(ownership.state).toBe('relinquished');
  });
});

describe('captureSessionCheckpoint', () => {
  it('pins exact commits and carries a bounded message tail', async () => {
    const { repoDir, head } = makeRepoWithRemote('capture');
    const { sessionId, repoId } = seedSession('capture', repoDir);
    const threadId = 'thr-capture';
    for (let i = 0; i < 30; i += 1) {
      db.prepare(
        `INSERT INTO chat_messages (id, thread_id, role, content, kind, timestamp)
         VALUES (?, ?, ?, ?, 'user', datetime('now', '+' || ? || ' seconds'))`,
      ).run(`m-${i}`, threadId, i % 2 === 0 ? 'user' : 'assistant', `message ${i}`, i);
    }
    const checkpoint = await captureSessionCheckpoint(sessionId, 1);
    expect(checkpoint.permissionMode).toBe('workspace-auto');
    expect(checkpoint.repositories).toEqual([{ repositoryId: repoId, commit: head }]);
    expect(checkpoint.messages?.length).toBeLessThanOrEqual(20);
    expect(checkpoint.summary).toContain('message 29');
    expect(checkpoint.model).toBe('model-test');
    expect(checkpoint.provider).toBe('codex');
    rmSync(join(repoDir, '..'), { recursive: true, force: true });
  });
});
