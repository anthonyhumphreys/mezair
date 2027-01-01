import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema';
import { adoptHandoffRemoteChat, remoteChatTick } from '../remote-chat.service.js';
import * as providerBoot from '../provider-boot.js';
import { DEFAULT_ORCHESTRATION } from '../../../shared/workflow-orchestration';
import type { WorkflowNode } from '../../../shared/types';
import { SPIKE_DATASET_EPOCH, type SyncFairUseStatus } from '../../../shared/sync-runtime';
import {
  SYNC_ENTITY_SETTINGS,
  SYNC_ENTITY_WORKFLOW_TEMPLATE,
  SYNC_ENTITY_WORKSPACE_DEFINITION,
  SYNC_SETTINGS_ENTITY_ID,
  type SyncScope,
} from '../../../shared/sync-mesh';
import type { SyncBackendDescriptor } from '../../../shared/sync-backend';
import {
  CRYPTO_ENTITY_DEVICE_IDENTITY,
  CRYPTO_ENTITY_KEYRING_WRAP,
} from '../../../../cloud/contract/sealed';

let db = new Database(':memory:');
db.exec(SCHEMA_SQL);

vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('../persona.service.js', () => ({
  getPersonaById: (id: string) => (id === 'coder' ? { id } : null),
  buildSystemPrompt: () => '',
}));
const { openExternalCalls, secretStorageEnvironment } = vi.hoisted(() => ({
  openExternalCalls: [] as string[],
  secretStorageEnvironment: { dataDir: '/tmp' },
}));
vi.mock('electron', () => ({
  app: { getPath: () => secretStorageEnvironment.dataDir, getVersion: () => 'test' },
  shell: {
    openExternal: async (url: string) => {
      openExternalCalls.push(url);
    },
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf-8'),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString('utf-8');
      return text.slice('enc:'.length);
    },
  },
}));

import {
  bindLocalEntities,
  companionAdvertisementScopeKey,
  meshDiscoveryScopeKey,
  publishCompanionAdvertisement,
  deviceVerificationCode,
  enableSync,
  enrollWithEnrollmentCode,
  enrollEphemeralEnvironment,
  exportSyncDiagnostics,
  approveDeviceTrust,
  activeSyncScope,
  getDeviceSecurityStatus,
  getRuntimeStatus,
  initSyncRuntime,
  issueEnrollmentCode,
  onAppFocus,
  onSessionExpiryChanged,
  onSystemResume,
  onBackendDisconnected,
  openHostedAccountPage,
  resolveHostedAccountUrl,
  previewAdoption,
  prepareMeshRequest,
  resumeSyncAfterCredentialStorageReady,
  refreshHostedEntitlement,
  refreshDeviceIdentitiesForOneShot,
  resetSyncRuntimeForTests,
  cancelSyncSignIn,
  requestSync,
  resetEncryptedSyncAccount,
  setupDeviceRecovery,
  replaceDeviceRecovery,
  setMeshWorkerOptIn,
  setSyncRuntimeRpcForTests,
  signInWithWorkOSDevice,
  signInWithBrowser,
  signOutSync,
  stopSyncRuntimeForOneShot,
  spikeEnroll,
  listDevices,
  meshDeviceRoster,
  listMeshHandoffs,
  listMeshJobs,
  onMeshViewsChanged,
  onMeshCredentialStorageChanged,
  observeAttemptActivity,
  getMeshJobDetail,
  getSessionMeshState,
  listCloudEnvironments,
  resumeCloudEnvironment,
} from '../sync-runtime.service';
import { MeshHostRuntimePool } from '../mesh-host-runtime.service';
import { SyncAuthService } from '../sync-auth.service';
import { stopManagedEndpointForHost } from '../mesh-managed-connector.service';
import {
  configureSecretVault,
  lockSecretVault,
  resetSecretStorageForTests,
  selectSecretStorageProvider,
  unlockSecretVault,
} from '../auth.service';
import {
  deriveSas,
  currentAccountKey,
  currentRecoveryId,
  deviceTrustState,
  ensureDeviceIdentity,
  hasAccountKey,
  installAccountKey,
  provisionAccountKey,
  setDeviceTrust,
} from '../sync-keyring.service';
import {
  clearSyncEntitlement,
  getSyncEntitlement,
  getBinding,
  listOutboxRows,
  updateSyncState,
  upsertBinding,
  upsertEnrollment,
  upsertSyncEntitlement,
} from '../sync-persistence.service';
import {
  activateBackend,
  disconnectBackend,
  pinBackend,
  resolveBackendIdentityReview,
} from '../sync-backend.service';
import { resetSyncEngineForTests } from '../sync-engine.service';
import type { BackendWebSocketLike } from '../sync-backend-client.service';
import { saveWorkflowTemplate } from '../workflow.service';
import { createWorkspace } from '../workspace.service';
import { DESCRIPTOR_VERSION, PROTOCOL } from '../../../../cloud/contract/version';
import { WORKOS_DEVICE_AUTHORIZATION_URL } from '../workos-device-auth.service';
import { encodePairingPayload } from '../../../../cloud/contract/sealed';

const SCOPE: SyncScope = {
  backendId: 'backend-1',
  accountId: 'account-1',
  datasetEpoch: SPIKE_DATASET_EPOCH,
};
const OTHER_SCOPE: SyncScope = {
  backendId: 'backend-1',
  accountId: 'account-2',
  datasetEpoch: SPIKE_DATASET_EPOCH,
};
const ET = SYNC_ENTITY_WORKFLOW_TEMPLATE;

function descriptorFixture(
  deploymentId = 'backend-1',
  issuer = 'https://idp.example.test',
): SyncBackendDescriptor {
  return {
    descriptorVersion: DESCRIPTOR_VERSION,
    deploymentId,
    displayName: 'Test backend',
    protocols: [PROTOCOL],
    apiPath: 'v1',
    socketPath: 'v1/connect',
    authModes: ['enrollment-code'],
    auth: { issuer, publicClientId: 'mezair-desktop', scopes: ['openid'] },
    limits: { entityBytes: 65536, pageBytes: 262144, batchChanges: 50, liveFrameBytes: 16384 },
  };
}

function pinTestBackend(baseUrl = 'https://backend.example.test/') {
  return pinBackend({ baseUrl, descriptor: descriptorFixture() });
}

function node(id: string): WorkflowNode {
  return {
    id,
    name: id,
    prompt: `Run ${id}`,
    personaId: 'coder',
    model: 'gpt-5.6-terra',
    reasoningEffort: 'medium',
    executionStrategy: 'adaptive',
    position: { x: 0, y: 0 },
  };
}

beforeEach(() => {
  resetSyncRuntimeForTests();
  resetSyncEngineForTests();
  db.exec(
    `DELETE FROM sync_outbox; DELETE FROM sync_bindings; DELETE FROM sync_conflicts;
     DELETE FROM sync_state; DELETE FROM device_enrollments; DELETE FROM workflow_templates;
     DELETE FROM sync_scan_runs; DELETE FROM sync_scan_staging; DELETE FROM sync_installation;
     DELETE FROM workspace_repos; DELETE FROM workspace_repo_definitions;
     DELETE FROM workspace_preferences; DELETE FROM workspaces; DELETE FROM editable_agents;
     DELETE FROM repos;
     DELETE FROM sync_backends; DELETE FROM sync_entitlement;
     DELETE FROM sync_keyring; DELETE FROM sync_device_keys; DELETE FROM sync_pairing;
     DELETE FROM sync_keyring_deliveries; DELETE FROM sync_recovery_secrets;
     DELETE FROM remote_chats;
     DELETE FROM sync_device_trust; DELETE FROM mesh_handoff_journal; DELETE FROM mesh_session_ownership;
     DELETE FROM sync_key_bootstrap_eligibility; DELETE FROM sync_keyring_rotations;
     DELETE FROM sync_revocation_rotations; DELETE FROM sync_keyring_pending_wraps;`,
  );
  openExternalCalls.length = 0;
});

afterEach(() => {
  resetSyncRuntimeForTests();
});

describe('bindLocalEntities', () => {
  it('queues a create for each unbound local template', () => {
    upsertEnrollment({
      displayName: 'Test device',
      id: 'enrollment-1',
      installationId: 'installation-1',
      scope: SCOPE,
      state: 'active',
    });
    saveWorkflowTemplate({
      name: 'Ship it',
      description: '',
      orchestration: { ...DEFAULT_ORCHESTRATION },
      nodes: [node('step-1')],
      edges: [],
    });
    // The settings singleton adopts alongside the workflow template.
    expect(previewAdoption()).toHaveLength(2);
    expect(bindLocalEntities(SCOPE)).toBe(2);
    expect(bindLocalEntities(SCOPE)).toBe(0);
    const rows = listOutboxRows(SCOPE);
    expect(rows).toHaveLength(2);
    const workflowRow = rows.find((row) => row.entityType === ET);
    expect(workflowRow?.operation).toBe('create');
    expect(workflowRow?.baseRevision).toBeNull();
    const settingsRow = rows.find((row) => row.entityType === SYNC_ENTITY_SETTINGS);
    expect(settingsRow?.entityId).toBe(SYNC_SETTINGS_ENTITY_ID);
    expect(settingsRow?.operation).toBe('create');
  });

  it('never adopts a template already bound to another account scope', () => {
    upsertEnrollment({
      displayName: 'Test device',
      id: 'enrollment-1',
      installationId: 'installation-1',
      scope: SCOPE,
      state: 'active',
    });
    const saved = saveWorkflowTemplate({
      name: 'A-owned',
      description: '',
      orchestration: { ...DEFAULT_ORCHESTRATION },
      nodes: [node('step-1')],
      edges: [],
    });
    upsertBinding(OTHER_SCOPE, ET, saved.id);

    // The entity is associated with account-2's scope: adoption into
    // account-1's scope must not silently re-home it. The settings singleton
    // still adopts — it is a separate entity.
    expect(bindLocalEntities(SCOPE)).toBe(1);
    const rows = listOutboxRows(SCOPE);
    expect(rows).toHaveLength(1);
    expect(rows[0].entityType).toBe(SYNC_ENTITY_SETTINGS);
    expect(getBinding(OTHER_SCOPE, ET, saved.id)).not.toBeNull();
    expect(getBinding(SCOPE, ET, saved.id)).toBeNull();
  });

  it('adopts only workspaces explicitly selected for Sync', () => {
    upsertEnrollment({
      displayName: 'Test device',
      id: 'enrollment-1',
      installationId: 'installation-1',
      scope: SCOPE,
      state: 'active',
    });
    const local = createWorkspace({ name: 'Local workspace' });
    const selected = createWorkspace({ name: 'Selected workspace', syncSelected: true });

    expect(
      previewAdoption()
        .filter((item) => item.entityType === SYNC_ENTITY_WORKSPACE_DEFINITION)
        .map((item) => item.entityId),
    ).toEqual([selected.id]);
    expect(bindLocalEntities(SCOPE)).toBe(2); // settings and selected workspace
    expect(getBinding(SCOPE, SYNC_ENTITY_WORKSPACE_DEFINITION, selected.id)).not.toBeNull();
    expect(getBinding(SCOPE, SYNC_ENTITY_WORKSPACE_DEFINITION, local.id)).toBeNull();
    expect(
      listOutboxRows(SCOPE).some(
        (row) => row.entityType === SYNC_ENTITY_WORKSPACE_DEFINITION && row.entityId === local.id,
      ),
    ).toBe(false);
  });
});

describe('spikeEnroll', () => {
  it('writes a public snapshot without the spike token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { devSpikeEnabled: true });
    pinTestBackend();
    const snapshot = spikeEnroll({ accountId: 'account-1' });
    expect(snapshot.state).toBe('signed-in');
    expect(snapshot.accountId).toBe('account-1');
    expect(snapshot.enrollmentId).toBeTruthy();
    expect(JSON.stringify(snapshot)).not.toContain('spike:');
  });

  it('refuses enrollment before a backend is pinned', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { devSpikeEnabled: true });
    expect(() => spikeEnroll({ accountId: 'account-1' })).toThrow(/Pin a backend/);
  });

  it('fails closed when the dev spike fixture is not enabled', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir);
    pinTestBackend();
    expect(() => spikeEnroll({ accountId: 'account-1' })).toThrow(/development builds/);
  });
});

describe('deviceVerificationCode', () => {
  async function enrollTestDevice(activate = true): Promise<string> {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({
      baseUrl: 'https://backend.example.test/',
      descriptor: oidcDescriptorFixture(),
    });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    const snapshot = await enrollWithEnrollmentCode(minted.code);
    if (activate) enableSync();
    return snapshot.enrollmentId!;
  }

  it('derives the same 9-digit code both devices compute', async () => {
    const enrollmentId = await enrollTestDevice();
    const peer = ensureDeviceIdentity(SCOPE, 'enr-peer');

    const { code } = deviceVerificationCode('enr-peer');
    expect(code).toMatch(/^\d{9}$/);
    const own = ensureDeviceIdentity(SCOPE, enrollmentId);
    expect(code).toBe(deriveSas('account-1', own.pub, peer.pub));
  });

  it('compares device identities while the signed-in backend is still paused', async () => {
    const id = await enrollTestDevice(false);
    const peer = ensureDeviceIdentity(SCOPE, 'enr-peer');
    expect(deviceVerificationCode('enr-peer').code).toBe(
      deriveSas(SCOPE.accountId, ensureDeviceIdentity(SCOPE, id).pub, peer.pub),
    );
    expect(activeSyncScope()).toBeNull();
  });

  it('throws when the peer identity has not been seen yet', async () => {
    await enrollTestDevice();
    expect(() => deviceVerificationCode('enr-unseen')).toThrow(/not seen yet/);
  });
});

describe('device security runtime integration', () => {
  async function enrollEstablishedDevice(
    options: {
      createSocket?: ReturnType<typeof fakeSocketFactory>['createSocket'];
      autoTrustPolicy?: 'auto-trust-authenticated' | 'require-approval';
      presence?: Record<string, unknown>;
      meshRead?: MeshRead;
      remoteSync?: boolean;
      refreshReply?: Promise<void>;
      replayReply?: Promise<void>;
    } = {},
  ) {
    const backend = fakeBackend({
      remoteSync: options.remoteSync,
      refreshReply: options.refreshReply,
      replayReply: options.replayReply,
      autoTrustPolicy: options.autoTrustPolicy,
      presence: options.presence,
      meshRead: options.meshRead,
    });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn, createSocket: options.createSocket });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    const snapshot = await enrollWithEnrollmentCode(minted.code);
    updateSyncState(SCOPE, { lastPullAt: new Date().toISOString() });
    enableSync();
    await requestSync();
    return { backend, enrollmentId: snapshot.enrollmentId! };
  }

  it('uses one live roster per code-enrolled sync without attempting provider identity binding', async () => {
    const { backend, enrollmentId } = await enrollEstablishedDevice();
    const bindings = () =>
      backend.calls.filter(
        (call) =>
          call.operation === 'security.identityChallenge' ||
          call.operation === 'security.bindIdentity',
      );
    expect(bindings()).toHaveLength(0);
    backend.calls.length = 0;
    await requestSync();
    await requestSync();
    expect(bindings()).toHaveLength(0);
    expect(backend.identityBindings.has(enrollmentId)).toBe(false);
    expect(backend.calls.filter((call) => call.operation === 'device.list')).toHaveLength(2);
    expect(backend.calls.filter((call) => call.operation === 'security.get')).toHaveLength(2);
    expect(getRuntimeStatus().lastError).toBeNull();
    expect(hasAccountKey(SCOPE)).toBe(true);
  });

  it('still tries binding on an older roster that omits the proof method', async () => {
    const { backend, enrollmentId } = await enrollEstablishedDevice();
    const session = backend.sessions.get(enrollmentId)!;
    delete session.proofMethod;
    backend.calls.length = 0;
    await requestSync();
    expect(
      backend.calls.filter((call) => call.operation === 'security.identityChallenge'),
    ).toHaveLength(1);
    expect(backend.identityBindings.has(enrollmentId)).toBe(true);
    expect(getRuntimeStatus().lastError).toBeNull();
  });

  it('provisions the first account key without requiring recovery setup', async () => {
    const { enrollmentId } = await enrollEstablishedDevice();

    expect(hasAccountKey(SCOPE)).toBe(true);
    const status = await getDeviceSecurityStatus();
    expect(status.policy).toBe('require-approval');
    expect(status.configured).toBe(false);
    expect(status.hasAccountKey).toBe(true);
    expect(status.hasRecoverySecret).toBe(false);
    expect(deviceTrustStateForTest(enrollmentId)).toBe('trusted');
    const devices = await listDevices();
    expect(devices.devices.find((device) => device.self)?.trustState).toBe('trusted');
  });

  it('joins worker state by enrollment and treats older rosters as unknown, never as job permission', async () => {
    const presence: Record<string, unknown> = { devices: [] };
    const { backend } = await enrollEstablishedDevice({ presence });
    const enrollmentId = 'enr-laptop';
    backend.sessions.set(enrollmentId, {
      accountId: SCOPE.accountId,
      enrollmentId,
      refreshToken: 'test-refresh',
      accessToken: 'test-access',
      generation: 1,
      accessExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const peer = async (include = true) =>
      (await listDevices(include)).devices.find((d) => d.enrollmentId === enrollmentId);
    expect((await peer())?.worker).toBeUndefined();
    presence.workers = [];
    expect((await peer())?.worker).toEqual({ state: 'disabled' });
    presence.workers = [
      { enrollmentId, state: 'ready', os: 'darwin', capabilities: ['workflow-node'] },
    ];
    expect((await peer())?.worker).toEqual({
      state: 'ready',
      os: 'darwin',
      capabilities: ['workflow-node'],
    });
    expect((await peer())?.trustState).not.toBe('trusted');
    expect((await peer(false))?.worker).toBeUndefined();
  });

  it('uses the refreshed credential at the existing reconnect deadline without an extra dial', async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      const factory = fakeSocketFactory();
      const { backend, enrollmentId } = await enrollEstablishedDevice({
        createSocket: factory.createSocket,
      });
      const first = factory.sockets.at(-1)!;
      first.emit('message', JSON.stringify({ type: 'hello', version: 1, id: 'h', enrollmentId }));
      await vi.advanceTimersByTimeAsync(14 * 60_000 - 100);
      const connections = factory.sockets.length;
      const oldToken = backend.sessions.get(enrollmentId)!.accessToken;
      first.emit('close', 1006, 'lost');
      await vi.advanceTimersByTimeAsync(499);
      const newToken = backend.sessions.get(enrollmentId)!.accessToken;
      expect(newToken).not.toBe(oldToken);
      expect(factory.sockets).toHaveLength(connections);
      await vi.advanceTimersByTimeAsync(1);
      expect(factory.sockets).toHaveLength(connections + 1);
      expect(Object.values(factory.connections.at(-1)!.headers)).toContain('Bearer ' + newToken);
      factory.sockets.at(-1)!.emit('close', 1006, 'lost');
      await vi.advanceTimersByTimeAsync(999);
      expect(factory.sockets).toHaveLength(connections + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(factory.sockets).toHaveLength(connections + 2);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([
    'wake',
    're-enable before retry',
    're-enable during retry',
    'disconnect during retry',
    'wake with peer demand',
    'paused wake',
    'roster during retry',
    'roster during wait',
    'storage during wait',
    'wake and focus',
    'entitlement read',
    'same expiry',
  ])('waits for an early rotation replay before using the bearer (%s)', async (event) => {
    vi.useFakeTimers();
    const reply = Promise.withResolvers<void>();
    const replay = Promise.withResolvers<void>();
    const start = vi.spyOn(MeshHostRuntimePool.prototype, 'start');
    const changed = vi.spyOn(MeshHostRuntimePool.prototype, 'networkChanged');
    let release: (() => void) | undefined;
    try {
      const factory = fakeSocketFactory();
      const { backend, enrollmentId } = await enrollEstablishedDevice({
        createSocket: factory.createSocket,
        refreshReply: reply.promise,
        replayReply: replay.promise,
      });
      const connections = factory.sockets.length;
      const oldToken = backend.sessions.get(enrollmentId)!.accessToken;
      const refreshes = () => backend.calls.filter((call) => call.path === '/v1/session/refresh');
      const reconnect = () => {
        disconnectBackend();
        onBackendDisconnected();
        pinBackend({
          baseUrl: 'https://backend.example.test/',
          descriptor: oidcDescriptorFixture(),
        });
        enableSync();
      };
      const pool = start.mock.contexts.at(-1) as MeshHostRuntimePool;
      if (event === 'wake with peer demand') release = pool.retain('peer');
      if (event !== 'same expiry') await vi.advanceTimersByTimeAsync(100);
      if (event === 'paused wake') vi.setSystemTime(Date.now() + 31_000);
      backend.expireAccessTokens();
      const failed = expect(requestSync()).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(1);
      expect(refreshes()).toHaveLength(1);
      const newToken = backend.sessions.get(enrollmentId)!.accessToken;
      expect(newToken).not.toBe(oldToken);
      reply.reject(new Error('reply dropped after early rotation'));
      await failed;
      const baseline = backend.calls.length;
      await vi.advanceTimersByTimeAsync(1_500);
      if (event === 're-enable before retry') reconnect();
      if (event === 'roster during wait')
        await expect(prepareMeshRequest()).rejects.toThrow('reconnecting');
      if (event === 'storage during wait') await resumeSyncAfterCredentialStorageReady();
      await vi.advanceTimersByTimeAsync(3_499);
      expect(refreshes()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(refreshes()).toHaveLength(2);
      if (event === 're-enable during retry' || event === 'roster during retry') reconnect();
      if (event === 'paused wake') {
        disconnectBackend();
        onBackendDisconnected();
      }
      if (event === 'wake with peer demand') {
        getRuntimeStatus();
        expect(pool.hasActiveDemand()).toBe(true);
        await pool.refresh();
      }
      changed.mockClear();
      const roster =
        event === 'roster during retry' || event === 'disconnect during retry'
          ? listDevices(true).then(
              () => 'ready',
              (error: Error) => error.message,
            )
          : null;
      onSystemResume();
      onSystemResume();
      if (event === 'wake and focus') onAppFocus();
      if (event === 'entitlement read') void refreshHostedEntitlement();
      await vi.advanceTimersByTimeAsync(501);
      expect(
        backend.calls.slice(baseline).filter((call) => call.authorization === 'Bearer ' + oldToken),
      ).toEqual([]);
      expect(factory.sockets).toHaveLength(connections);
      if (event === 'disconnect during retry') {
        disconnectBackend();
        onBackendDisconnected();
      }
      replay.resolve();
      await vi.advanceTimersByTimeAsync(550);
      if (event === 'disconnect during retry') expect(await roster).toMatch(/session changed/);
      else if (roster) expect(await roster).toBe('ready');
      expect(refreshes()).toHaveLength(2);
      const after = backend.calls.slice(baseline);
      expect(after.some((call) => call.authorization === 'Bearer ' + oldToken)).toBe(false);
      if (event === 'paused wake') {
        expect(factory.sockets).toHaveLength(connections);
        expect(
          after.some(
            (call) =>
              call.operation === 'device.list' && call.authorization === 'Bearer ' + newToken,
          ),
        ).toBe(true);
        return;
      }
      if (event === 'storage during wait') {
        expect(changed).toHaveBeenCalledTimes(1);
        expect(after.filter((call) => call.path === '/v1/mesh/hosts')).toHaveLength(1);
      }
      if (event === 'entitlement read')
        expect(
          after.filter(
            (call) =>
              call.operation === 'session.describe' && call.authorization === 'Bearer ' + newToken,
          ),
        ).toHaveLength(1);
      if (event === 'wake with peer demand')
        expect(
          after.filter(
            (call) => call.path === '/v1/mesh/hosts' && call.authorization === 'Bearer ' + newToken,
          ),
        ).toHaveLength(1);
      if (event === 'disconnect during retry') {
        expect(factory.sockets).toHaveLength(connections);
        expect(
          backend.calls.slice(baseline).filter((call) => call.operation === 'device.list'),
        ).toHaveLength(0);
        return;
      }
      expect(factory.sockets).toHaveLength(connections + 1);
      expect(Object.values(factory.connections.at(-1)!.headers)).toContain('Bearer ' + newToken);
      expect(
        backend.calls
          .slice(baseline)
          .some(
            (call) =>
              call.operation === 'device.list' && call.authorization === 'Bearer ' + newToken,
          ),
      ).toBe(true);
    } finally {
      reply.resolve();
      replay.resolve();
      release?.();
      changed.mockRestore();
      start.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(['settings', 'onboarding', 'disconnect', 'roster view', 'disconnect view'])(
    'checks the current bearer between a held roster and its follow-up reads (%s)',
    async (mode) => {
      vi.useFakeTimers();
      const rotation = Promise.withResolvers<void>();
      const roster = Promise.withResolvers<void>();
      let hold = false;
      try {
        const { backend, enrollmentId } = await enrollEstablishedDevice({
          createSocket: fakeSocketFactory().createSocket,
          refreshReply: rotation.promise,
          presence: { workers: [] },
          meshRead: (operation, _params, self) => {
            if (!hold || operation !== 'device.list') return undefined;
            hold = false;
            return roster.promise.then(() => ({
              devices: [
                { self: true, enrollmentId: self, proofMethod: 'enrollment-code' },
                { self: false, enrollmentId: 'other-device' },
              ],
            }));
          },
        });
        const oldToken = backend.sessions.get(enrollmentId)!.accessToken;
        await vi.advanceTimersByTimeAsync(14 * 60_000 - 50);
        backend.calls.length = 0;
        hold = true;
        if (mode === 'onboarding') {
          disconnectBackend();
          onBackendDisconnected();
          onSystemResume();
        }
        const view = mode.endsWith('view');
        const read =
          mode === 'onboarding'
            ? null
            : (view ? meshDeviceRoster(true) : listDevices(true)).then(
                () => 'ok',
                (error: Error) => error.message,
              );
        await vi.advanceTimersByTimeAsync(5);
        expect(hold).toBe(false);
        await vi.advanceTimersByTimeAsync(50);
        const newToken = backend.sessions.get(enrollmentId)!.accessToken;
        expect(newToken).not.toBe(oldToken);
        backend.calls.length = 0;
        roster.resolve();
        await vi.advanceTimersByTimeAsync(10);
        expect(
          backend.calls.filter((call) => call.authorization === 'Bearer ' + oldToken),
        ).toHaveLength(0);
        if (mode.startsWith('disconnect')) {
          disconnectBackend();
          onBackendDisconnected();
        }
        rotation.resolve();
        await vi.advanceTimersByTimeAsync(5);
        const followups = backend.calls.filter(
          (call) => call.operation === 'security.get' || call.operation === 'device.presence',
        );
        if (mode.startsWith('disconnect')) {
          expect(await read).toMatch(/session changed/);
          expect(followups).toHaveLength(0);
          return;
        }
        // Settings requested security concurrently with the held roster.
        if (!view) expect(followups.some((call) => call.operation === 'security.get')).toBe(true);
        expect(followups.every((call) => call.authorization === 'Bearer ' + newToken)).toBe(true);
        if (mode === 'settings' || view) {
          expect(await read).toBe('ok');
          expect(followups.filter((call) => call.operation === 'device.presence')).toHaveLength(1);
        } else {
          expect(backend.calls.some((call) => call.operation === 'sync.pull')).toBe(true);
          expect(getRuntimeStatus().syncEnabled).toBe(false);
        }
      } finally {
        roster.resolve();
        rotation.resolve();
        vi.useRealTimers();
      }
    },
  );

  it.each(['hello', 'no hello', 'near expiry', 'disconnected', 'paused', 'wake only'])(
    'shares one catch-up between storage unlock, a queued wake and the socket (%s)',
    async (mode) => {
      vi.useFakeTimers();
      const refresh = vi.spyOn(SyncAuthService.prototype, 'refreshSession');
      const start = vi.spyOn(MeshHostRuntimePool.prototype, 'start');
      const network = vi.spyOn(MeshHostRuntimePool.prototype, 'networkChanged');
      const reply = Promise.withResolvers<void>();
      let release: (() => void) | undefined;
      try {
        const factory = fakeSocketFactory();
        const { backend, enrollmentId } = await enrollEstablishedDevice({
          createSocket: factory.createSocket,
          refreshReply: reply.promise,
        });
        const pool = start.mock.contexts.at(-1) as MeshHostRuntimePool;
        release = pool.retain('retained-peer');
        const nearExpiry = mode === 'near expiry' || mode === 'wake only';
        if (!nearExpiry)
          refresh.mockRejectedValueOnce(
            new Error('Saved sync credentials are locked or unavailable'),
          );
        await vi.advanceTimersByTimeAsync(14 * 60_000 - 50);
        if (nearExpiry) vi.setSystemTime(Date.now() + 51);
        else {
          await vi.advanceTimersByTimeAsync(55);
          expect(getRuntimeStatus().lastError).toContain('locked');
          onSystemResume();
        }
        backend.calls.length = 0;
        network.mockClear();
        const unlocking =
          mode === 'wake only'
            ? vi.advanceTimersByTimeAsync(55)
            : resumeSyncAfterCredentialStorageReady();
        if (mode === 'wake only') await unlocking;
        else await vi.advanceTimersByTimeAsync(1);
        if (nearExpiry) onSystemResume();
        reply.resolve();
        await unlocking;
        await vi.advanceTimersByTimeAsync(1);
        if (mode === 'hello') onSystemResume(); // The OS can wake us again during the handshake.
        if (mode === 'paused') {
          disconnectBackend();
          onBackendDisconnected();
          backend.calls.length = 0;
        } else if (mode === 'disconnected') factory.sockets.at(-1)!.emit('close', 1006, 'lost');
        else if (mode !== 'no hello') {
          await vi.advanceTimersByTimeAsync(90);
          factory.sockets
            .at(-1)!
            .emit('message', JSON.stringify({ type: 'hello', version: 1, id: 'h', enrollmentId }));
        }
        await vi.advanceTimersByTimeAsync(550);
        const expected = mode === 'paused' ? 0 : 1;
        expect(backend.calls.filter((c) => c.path === '/v1/session/refresh')).toHaveLength(
          expected,
        );
        expect(backend.calls.filter((c) => c.operation === 'device.list')).toHaveLength(expected);
        expect(backend.calls.filter((c) => c.operation === 'security.get')).toHaveLength(expected);
        expect(backend.calls.filter((c) => c.path === '/v1/mesh/hosts')).toHaveLength(expected);
        if (mode !== 'paused') expect(network).toHaveBeenCalledTimes(1);
      } finally {
        release?.();
        reply.resolve();
        refresh.mockRestore();
        start.mockRestore();
        network.mockRestore();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    'wake first',
    'wake first with unlock',
    'wake first late hello unlock',
    'wake first late revision unlock',
    'wake first late gap unlock',
    'wake first late gap at 2100 unlock',
    'wake first late worker',
    'wake first late worker retry',
    'wake first late worker delayed',
    'wake first late worker delayed opt out',
    'wake first late worker claim',
    'wake first late worker claim delayed',
    'wake first late gap at 2100 repeat unlock',
    'wake first late sync unlock',
    'wake first late alert unlock',
    'wake first late failure unlock',
    'pending reconnect',
    'pending reconnect repeated wake',
    'pending reconnect interrupted cycle',
    'ready IPC',
    'ready without hello',
  ])('joins one replacement catch-up across the refresh boundary (%s)', async (event) => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.8);
    const start = vi.spyOn(MeshHostRuntimePool.prototype, 'start');
    const reply = Promise.withResolvers<void>();
    const factory = fakeSocketFactory();
    const errors: unknown[] = [];
    const pendingReconnect = event.startsWith('pending reconnect');
    const interrupted = event.endsWith('interrupted cycle');
    let interruptRoster = false;
    const accessToken = vi.spyOn(SyncAuthService.prototype, 'getAccessToken');
    const worker = event.includes('worker');
    const delayed = event.includes('delayed');
    const claim = event.includes('claim');
    const unavailable = () =>
      Response.json(
        { error: { code: 'unavailable', retryable: true } },
        {
          status: 503,
          headers: delayed ? { 'Retry-After': '60' } : {},
        },
      );
    let sweeps = 0;
    let failedAt = 0;
    let unsubscribe: (() => void) | undefined;
    let release: (() => void) | undefined;
    try {
      const { backend, enrollmentId } = await enrollEstablishedDevice({
        createSocket: factory.createSocket,
        refreshReply: reply.promise,
        meshRead: (op, params, self) => {
          if (op === 'worker.connect')
            return {
              workerIncarnation: 'steady',
              leaseExpiresAt: new Date(Date.now() + 90_000).toISOString(),
            };
          if (
            op === 'device.policy.publish' ||
            op.startsWith('worker.') ||
            op.startsWith('replica.')
          )
            return {};
          if (interruptRoster && op === 'device.list') {
            interruptRoster = false;
            // The bearer changed before the engine could push pending work.
            accessToken.mockReturnValue('retired-during-roster');
          }
          if (op === 'job.claim') {
            failedAt = performance.now();
            return unavailable();
          }
          if (op === 'job.list') {
            if (params.state === 'queued' && ++sweeps === 1) {
              if (claim) return { jobs: [{ id: 'queued', targetEnrollmentId: self }] };
              if (delayed) {
                failedAt = performance.now();
                return unavailable();
              }
              if (event.includes('retry')) throw new Error('lost queued jobs');
            }
            return { jobs: [] };
          }
          if (op === 'sync.snapshot.get' && event.includes('failure'))
            throw new Error('lost cursor response');
          if (op === 'sync.snapshot.get' && event === 'wake first late sync unlock')
            return {
              currentCursor: '1',
              datasetEpoch: SPIKE_DATASET_EPOCH,
              keyVersion: 0,
              recoveryFloor: 0,
              manifest: null,
              previousManifest: null,
            };
          return undefined;
        },
      });
      const hello = (revision = 1) =>
        factory.sockets.at(-1)!.emit(
          'message',
          JSON.stringify({
            type: 'hello',
            version: 1,
            id: 'h',
            enrollmentId,
            meshViews: { streamId: 'steady', revision },
          }),
        );
      hello();
      await vi.advanceTimersByTimeAsync(14 * 60_000 - 50);
      if (worker) {
        vi.stubGlobal('fetch', backend.fetchFn);
        await setMeshWorkerOptIn(true);
      }
      const pool = start.mock.contexts.at(-1) as MeshHostRuntimePool;
      release = pool.retain('active-peer');
      await vi.advanceTimersByTimeAsync(1);
      const dials = factory.sockets.length;
      backend.calls.length = 0;
      const ready = event.startsWith('ready') || event.endsWith('unlock');
      if (ready)
        unsubscribe = onMeshViewsChanged(({ areas, reset }) => {
          if (!reset && areas.includes('jobs'))
            void listMeshJobs().catch((error) => errors.push(error));
        });
      if (pendingReconnect) factory.sockets.at(-1)!.emit('close', 1006, 'lost');
      if (event.startsWith('wake first')) {
        // The OS clock advances in sleep before the scheduled rotation can run.
        vi.setSystemTime(Date.now() + 51);
        onSystemResume();
        await vi.advanceTimersByTimeAsync(1);
      } else {
        await vi.advanceTimersByTimeAsync(55);
        if (pendingReconnect) onSystemResume();
      }
      expect(backend.calls.filter((c) => c.path === '/v1/session/refresh')).toHaveLength(1);
      if (ready) {
        // In the same order as the credential-ready Settings IPC.
        onMeshCredentialStorageChanged();
        void resumeSyncAfterCredentialStorageReady();
      }
      await vi.advanceTimersByTimeAsync(1);
      interruptRoster = interrupted;
      reply.resolve();
      const late = event.includes('late');
      const gap = event.includes('gap');
      const changed = event.includes('revision');
      if (event.includes('repeat unlock')) {
        await vi.advanceTimersByTimeAsync(1_500);
        onMeshCredentialStorageChanged();
        await resumeSyncAfterCredentialStorageReady();
        await vi.advanceTimersByTimeAsync(600);
      } else {
        await vi.advanceTimersByTimeAsync(
          event.includes('2100') ? 2_100 : gap ? 3_000 : late ? 600 : 100,
        );
      }
      if (worker) expect(sweeps).toBe(1);
      if (gap) expect(backend.calls.filter((c) => c.operation === 'device.list')).toHaveLength(1);
      if (pendingReconnect) {
        expect(factory.sockets).toHaveLength(dials);
        await vi.advanceTimersByTimeAsync(450);
        if (event.includes('repeated')) onSystemResume();
        await vi.advanceTimersByTimeAsync(193);
        expect(factory.sockets).toHaveLength(dials);
        await vi.advanceTimersByTimeAsync(1);
        expect(factory.sockets).toHaveLength(dials + 1);
      }
      if (interrupted) {
        expect(interruptRoster).toBe(false);
        expect(backend.calls.filter((c) => c.operation === 'sync.pull')).toHaveLength(0);
        accessToken.mockRestore();
      }
      if (event !== 'ready without hello') hello(changed ? 2 : 1);
      if ((late && !changed && !gap) || (pendingReconnect && !interrupted))
        await vi.waitFor(() =>
          expect(backend.calls.filter((c) => c.operation === 'sync.snapshot.get')).toHaveLength(1),
        );
      if (event.includes('alert')) {
        await vi.advanceTimersByTimeAsync(10);
        factory.sockets.at(-1)!.emit(
          'message',
          JSON.stringify({
            type: 'sync.invalidate',
            id: 'update',
            version: 1,
            epoch: SPIKE_DATASET_EPOCH,
            watermark: 2,
          }),
        );
      }
      await vi.advanceTimersByTimeAsync(950);
      expect(errors).toEqual([]);
      expect(factory.sockets).toHaveLength(dials + 1);
      const passes =
        changed ||
        gap ||
        event.includes('sync') ||
        event.includes('alert') ||
        event.includes('failure')
          ? 2
          : 1;
      if (gap)
        expect(backend.calls.filter((c) => c.operation === 'sync.snapshot.get')).toHaveLength(0);
      if (worker) expect(sweeps).toBe(!delayed && (event.includes('retry') || claim) ? 2 : 1);
      expect(backend.calls.filter((c) => c.operation === 'job.list')).toHaveLength(
        ready ? (changed || gap ? 2 : 1) : sweeps,
      );
      if (interrupted) {
        expect(backend.calls.filter((c) => c.operation === 'sync.pull')).toHaveLength(1);
        expect(backend.calls.filter((c) => c.operation === 'sync.snapshot.get')).toHaveLength(0);
      }
      expect(backend.calls.filter((c) => c.operation === 'device.list')).toHaveLength(
        interrupted ? 2 : passes,
      );
      expect(backend.calls.filter((c) => c.operation === 'security.get')).toHaveLength(passes);
      expect(backend.calls.filter((c) => c.path === '/v1/mesh/hosts')).toHaveLength(
        changed || gap ? 2 : 1,
      );
      if (delayed) {
        expect(failedAt).toBeGreaterThan(0);
        if (event.includes('opt out')) await setMeshWorkerOptIn(false);
        await vi.advanceTimersByTimeAsync(failedAt + 60_000 - performance.now() - 1);
        expect(sweeps).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(sweeps).toBe(event.includes('opt out') ? 1 : 2);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(sweeps).toBe(event.includes('opt out') ? 1 : 2);
      }
      if (claim) expect(backend.calls.filter((c) => c.operation === 'job.claim')).toHaveLength(1);
    } finally {
      reply.resolve();
      unsubscribe?.();
      release?.();
      accessToken.mockRestore();
      if (worker) {
        await setMeshWorkerOptIn(false);
        vi.unstubAllGlobals();
      }
      random.mockRestore();
      start.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(['before', 'after', 'teardown'])(
    'restores a hosted retry on HTTP rotation %s the deadline without hello',
    async (order) => {
      vi.useFakeTimers();
      const reply = Promise.withResolvers<void>();
      const factory = fakeSocketFactory();
      const { backend } = await enrollEstablishedDevice({
        createSocket: factory.createSocket,
        refreshReply: reply.promise,
        meshRead: (op) => (op === 'environment.list' ? { environments: [] } : undefined),
      });
      await vi.advanceTimersByTimeAsync(100);
      backend.expireAccessTokens();
      const sync = requestSync().catch(() => undefined);
      await vi.advanceTimersByTimeAsync(1);
      expect(backend.calls.filter((c) => c.path === '/v1/session/refresh')).toHaveLength(1);
      const now = new Date().toISOString();
      const record = {
        id: 'chat',
        createRequestId: 'create',
        workspaceId: 'workspace',
        provider: 'codex',
        model: 'codex',
        permissionMode: 'on-request',
        backendId: SCOPE.backendId,
        accountId: SCOPE.accountId,
        scopeEpoch: SCOPE.datasetEpoch,
        target: 'mezair-hosted-cloud',
        targetEnrollmentId: 'worker',
        environmentId: 'environ',
        state: 'starting',
        activeTurnId: 'turn',
        createdAt: now,
        turns: [
          { id: 'turn', requestJson: JSON.stringify({ requestId: 'sealed' }), createdAt: now },
        ],
        submissionRetry: { turnId: 'turn', requestId: 'sealed', at: Date.now() + 120_000 },
      };
      db.prepare(
        `INSERT INTO remote_chats
        (id, create_request_id, backend_id, account_id, scope_epoch, workspace_id, target_enrollment_id,
         provider, model, permission_mode, state, record_json, created_at, updated_at)
        VALUES ('chat','create',?,?,?,'workspace','worker','codex','codex','on-request','starting',?,?,?)`,
      ).run(SCOPE.backendId, SCOPE.accountId, SCOPE.datasetEpoch, JSON.stringify(record), now, now);
      // The prior drain finished with no usable bearer and no peer connection.
      await remoteChatTick();
      const lookups = () => backend.calls.filter((c) => c.operation === 'environment.list');
      if (order === 'after') vi.setSystemTime(Date.now() + 120_500);
      if (order === 'teardown') onBackendDisconnected();
      expect(lookups()).toHaveLength(0);
      reply.resolve();
      await sync;
      if (order !== 'after') {
        await vi.advanceTimersByTimeAsync(119_999);
        expect(lookups()).toHaveLength(0);
      }
      await vi.advanceTimersByTimeAsync(1);
      expect(lookups()).toHaveLength(order === 'teardown' ? 0 : 1);
    },
  );

  it('restores expired chat demand on discovery before a pending reconnect without hello', async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.8);
    const start = vi.spyOn(MeshHostRuntimePool.prototype, 'start');
    const retain = vi.spyOn(MeshHostRuntimePool.prototype, 'retain');
    const reply = Promise.withResolvers<void>();
    const factory = fakeSocketFactory();
    try {
      const { backend } = await enrollEstablishedDevice({
        createSocket: factory.createSocket,
        refreshReply: reply.promise,
      });
      await vi.advanceTimersByTimeAsync(14 * 60_000 - 50);
      const pool = start.mock.contexts.at(-1) as MeshHostRuntimePool;
      adoptHandoffRemoteChat({
        workspaceId: 'workspace',
        targetEnrollmentId: 'active-peer',
        handoffId: 'move',
        sourceSessionId: 'source',
        provider: 'cursor',
        model: 'cursor-small',
        permissionMode: 'on-request',
        prepareJobId: 'prep',
        activationJobId: 'job',
        activationRequestJson: JSON.stringify({ requestId: 'activation' }),
      });
      expect(pool.hasActiveDemand()).toBe(true);
      await vi.advanceTimersByTimeAsync(55);
      vi.setSystemTime(Date.now() + 61_000);
      getRuntimeStatus();
      expect(pool.hasActiveDemand()).toBe(false);
      const dials = factory.sockets.length;
      factory.sockets.at(-1)!.emit('close', 1006, 'lost');
      backend.calls.length = 0;
      reply.resolve();
      await vi.advanceTimersByTimeAsync(401);
      expect(factory.sockets).toHaveLength(dials);
      expect(backend.calls.filter((c) => c.path === '/v1/mesh/hosts')).toHaveLength(1);
      expect(pool.hasActiveDemand()).toBe(true);
      expect(retain).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(400);
      expect(factory.sockets).toHaveLength(dials + 1);
      expect(pool.hasActiveDemand()).toBe(true);
      expect(retain).toHaveBeenCalledTimes(2);
    } finally {
      reply.resolve();
      start.mockRestore();
      retain.mockRestore();
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(['deadline', 'early resume', 'resume', 'lost reply', 'teardown'])(
    'reserves a single reconnect while a committed refresh reply is delayed (%s)',
    async (event) => {
      vi.useFakeTimers();
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const reply = Promise.withResolvers<void>();
      try {
        const factory = fakeSocketFactory();
        const { backend, enrollmentId } = await enrollEstablishedDevice({
          createSocket: factory.createSocket,
          refreshReply: reply.promise,
        });
        const first = factory.sockets.at(-1)!;
        first.emit('message', JSON.stringify({ type: 'hello', version: 1, id: 'h', enrollmentId }));
        await vi.advanceTimersByTimeAsync(14 * 60_000 - 100);
        const connections = factory.sockets.length;
        const oldToken = backend.sessions.get(enrollmentId)!.accessToken;
        first.emit('close', 1006, 'lost');
        await vi.advanceTimersByTimeAsync(200);
        if (event === 'early resume') onSystemResume();
        await vi.advanceTimersByTimeAsync(400);
        const newToken = backend.sessions.get(enrollmentId)!.accessToken;
        expect(newToken).not.toBe(oldToken);
        if (event === 'resume') onSystemResume();
        if (event === 'teardown') stopSyncRuntimeForOneShot();
        const beforeReply = factory.sockets.length;
        if (event === 'lost reply') {
          reply.reject(new Error('reply dropped after rotation'));
          await vi.advanceTimersByTimeAsync(1);
          onSystemResume();
          await vi.advanceTimersByTimeAsync(4_998);
          expect(factory.sockets).toHaveLength(connections);
          await vi.advanceTimersByTimeAsync(1);
          expect(backend.calls.filter((call) => call.path === '/v1/session/refresh')).toHaveLength(
            2,
          );
        } else {
          reply.resolve();
          await vi.advanceTimersByTimeAsync(2_000);
        }
        expect(beforeReply).toBe(connections);
        expect(factory.sockets).toHaveLength(event === 'teardown' ? connections : connections + 1);
        if (event !== 'teardown')
          expect(Object.values(factory.connections.at(-1)!.headers)).toContain(
            'Bearer ' + newToken,
          );
      } finally {
        reply.resolve();
        random.mockRestore();
        vi.useRealTimers();
      }
    },
  );

  it('clears old reconnect backoff when a stable connection rotates credentials', async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      const factory = fakeSocketFactory();
      await enrollEstablishedDevice({ createSocket: factory.createSocket });
      const hello = () =>
        factory.sockets.at(-1)!.emit(
          'message',
          JSON.stringify({
            type: 'hello',
            version: 1,
            id: 'h',
            enrollmentId: 'enr',
          }),
        );
      for (const delay of [500, 1000, 2000]) {
        hello();
        factory.sockets.at(-1)!.emit('close', 1006, 'lost');
        await vi.advanceTimersByTimeAsync(delay);
      }
      hello();
      const stable = factory.sockets.at(-1)!;
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      expect(stable.closedWith?.reason).toBe('credential rotation');
      const count = factory.sockets.length;
      factory.sockets.at(-1)!.emit('close', 1006, 'lost');
      await vi.advanceTimersByTimeAsync(500);
      expect(factory.sockets).toHaveLength(count + 1);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the additional live recovery check for a configured device', async () => {
    const { backend } = await enrollEstablishedDevice({ remoteSync: true });
    await setupDeviceRecovery('auto-trust-authenticated');
    backend.calls.length = 0;
    await requestSync();
    expect(backend.calls.filter((call) => call.operation === 'security.get')).toHaveLength(2);
    expect(backend.calls.some((call) => call.operation === 'security.updateRecovery')).toBe(false);
  });

  it('keeps presentation subscriptions quiet through healthy credential rotations', async () => {
    const factory = fakeSocketFactory();
    vi.useFakeTimers();
    const observed: string[] = [];
    const stop = onMeshViewsChanged((change) => observed.push(...change.areas));
    try {
      const { backend } = await enrollEstablishedDevice({
        remoteSync: true,
        createSocket: (...args) => {
          const socket = factory.createSocket(...args);
          setTimeout(
            () =>
              socket.emit(
                'message',
                JSON.stringify({
                  type: 'hello',
                  version: 1,
                  id: 'h',
                  enrollmentId: 'enr',
                  meshViews: { streamId: 'idle', revision: 7 },
                }),
              ),
            10,
          );
          return socket;
        },
      });
      await vi.advanceTimersByTimeAsync(500);
      observed.length = 0;
      backend.calls.length = 0;
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(backend.calls.filter((call) => call.path === '/v1/session/refresh')).toHaveLength(4);
      expect(backend.calls.filter((call) => call.path === '/v1/mesh/hosts')).toHaveLength(0);
      expect(backend.calls.filter((call) => call.operation === 'sync.pull')).toHaveLength(4);
      expect(backend.calls.filter((call) => call.operation === 'sync.push')).toHaveLength(0);
      expect(backend.calls.filter((call) => call.operation === 'device.list')).toHaveLength(4);
      expect(backend.calls.filter((call) => call.operation === 'security.get')).toHaveLength(4);
      expect(factory.sockets.length).toBe(5);
      expect(getRuntimeStatus().connectionState).toBe('live');
      expect(observed).toEqual([]);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it.each(['timer', 'ready'] as const)(
    'repairs a pre-scope handoff on %s after a verified reboot and wakes ownership views',
    async (pass) => {
      vi.useFakeTimers();
      const boot = vi
        .spyOn(providerBoot, 'providerBootId')
        .mockResolvedValue('1e17321a-40d5-4d05-aa22-d10d6f9aea3b');
      const factory = fakeSocketFactory();
      const observed: string[] = [];
      const stop = onMeshViewsChanged((change) => observed.push(...change.areas));
      let available = false;
      let reads = 0;
      try {
        const { backend, enrollmentId } = await enrollEstablishedDevice({
          createSocket: factory.createSocket,
          meshRead(operation, _, enrollment) {
            if (operation !== 'handoff.get') return;
            reads++;
            if (!available) throw new Error('offline');
            if (pass === 'timer')
              factory.sockets[0]!.emit(
                'message',
                JSON.stringify({
                  type: 'mesh.views-changed',
                  version: 1,
                  id: 'wake',
                  streamId: 'legacy',
                  revision: 2,
                  areas: ['handoffs'],
                }),
              );
            return {
              handoff: {
                id: 'legacy',
                sessionId: 'session',
                state: 'cancelled',
                cancelledFrom: 'source-quiescing',
                sourceEnrollmentId: enrollment,
                targetEnrollmentId: 'peer',
                sourceGeneration: 1,
                targetGeneration: null,
                checkpoint: null,
              },
            };
          },
        });
        vi.stubGlobal('fetch', backend.fetchFn);
        const beforeBoot = new Date().toISOString();
        db.prepare(
          `INSERT INTO mesh_session_ownership(session_id,generation,owner_enrollment_id,state,updated_at)
        VALUES ('session',1,?,'relinquished',?)`,
        ).run(enrollmentId, beforeBoot);
        db.prepare(
          `INSERT INTO mesh_handoff_journal(handoff_id,session_id,role,state,created_at,updated_at,source_stop_boot_id)
        VALUES ('legacy','session','source','source-quiescing',?,?,'58b4370d-fb7e-4395-aaed-b4ab9924b204')`,
        ).run(beforeBoot, beforeBoot);
        available = pass === 'ready';
        observed.length = 0;
        factory.sockets[0]!.emit(
          'message',
          JSON.stringify({
            type: 'hello',
            version: 1,
            id: 'h',
            enrollmentId,
            meshViews: { streamId: 'legacy', revision: 1 },
          }),
        );
        await vi.advanceTimersByTimeAsync(500);
        expect(reads).toBe(1);
        if (pass === 'timer') {
          available = true;
          observed.length = 0;
          await vi.advanceTimersByTimeAsync(36_000);
          expect(reads).toBe(2);
        }
        expect(db.prepare('SELECT state FROM mesh_session_ownership').get()).toEqual({
          state: 'owned',
        });
        expect(observed.filter((area) => area === 'handoffs')).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(100_000);
        expect(reads).toBe(pass === 'timer' ? 2 : 1);
      } finally {
        boot.mockRestore();
        stop();
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    },
  );

  it('backs off an unchanged activation and returns to a prompt check on a handoff hint', async () => {
    vi.useFakeTimers();
    const factory = fakeSocketFactory();
    try {
      const { backend } = await enrollEstablishedDevice({
        createSocket: (...args) => {
          const socket = factory.createSocket(...args);
          setTimeout(
            () =>
              socket.emit(
                'message',
                JSON.stringify({
                  type: 'hello',
                  version: 1,
                  id: 'h',
                  enrollmentId: 'enr',
                  meshViews: { streamId: 'idle', revision: 7 },
                }),
              ),
            10,
          );
          return socket;
        },
        meshRead(operation, _, enrollment) {
          if (operation === 'handoff.get')
            return {
              handoff: {
                id: 'stalled',
                sessionId: 'session',
                state: 'target-activating',
                sourceEnrollmentId: enrollment,
                targetEnrollmentId: 'peer',
                sourceGeneration: 1,
                targetGeneration: 2,
                checkpoint: null,
              },
            };
        },
      });
      vi.stubGlobal('fetch', backend.fetchFn);
      db.prepare(
        `INSERT INTO mesh_handoff_journal
        (handoff_id,session_id,role,state,created_at,updated_at,backend_id,account_id,scope_epoch)
        VALUES ('stalled','session','source','target-activating','','',?,?,?)`,
      ).run(SCOPE.backendId, SCOPE.accountId, SCOPE.datasetEpoch);
      await vi.advanceTimersByTimeAsync(1000);
      const calls = () => backend.calls.filter((call) => call.operation === 'handoff.get').length;
      expect(calls()).toBeGreaterThan(0);
      backend.calls.length = 0;
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(calls()).toBeGreaterThanOrEqual(7);
      expect(calls()).toBeLessThanOrEqual(9);
      const count = calls();
      const hint = (revision: number) =>
        factory.sockets.at(-1)!.emit(
          'message',
          JSON.stringify({
            type: 'mesh.views-changed',
            version: 1,
            id: 'wake',
            streamId: 'idle',
            revision,
            areas: ['handoffs'],
          }),
        );
      hint(8);
      await vi.advanceTimersByTimeAsync(20_000);
      hint(9);
      await vi.advanceTimersByTimeAsync(16_000);
      expect(calls()).toBe(count + 1);
      for (let revision = 10; revision < 16; revision++) {
        hint(revision);
        await vi.advanceTimersByTimeAsync(20_000);
      }
      expect(calls()).toBeGreaterThanOrEqual(count + 3);
      expect(calls()).toBeLessThanOrEqual(count + 5);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('shares display reads, including security, without caching an authorization decision', async () => {
    const { backend } = await enrollEstablishedDevice();
    backend.calls.length = 0;
    const [first, second, status] = await Promise.all([
      meshDeviceRoster(),
      meshDeviceRoster(),
      getDeviceSecurityStatus(),
    ]);
    expect(first).toEqual(second);
    expect(first.some((row) => row.self)).toBe(true);
    expect(status.accountId).toBe(SCOPE.accountId);
    await meshDeviceRoster();
    const counts = () =>
      backend.calls
        .map(({ operation }) => operation)
        .filter((op) => op === 'security.get' || op === 'device.list')
        .sort();
    expect(counts()).toEqual(['device.list', 'security.get']);
    await listDevices();
    await meshDeviceRoster(true);
    expect(counts()).toEqual([...Array(3).fill('device.list'), ...Array(3).fill('security.get')]);
    await signOutSync();
    await expect(meshDeviceRoster()).rejects.toThrow();
  });

  it.each([true, false])(
    'shares compact job detail and reuses the job with legacy approvals (combined=%s)',
    async (combined) => {
      const job = { id: 'job', requestId: 'request', state: 'awaiting-approval' };
      const approvals = [{ id: 'proof', state: 'pending' }];
      const { backend } = await enrollEstablishedDevice({
        meshRead(operation) {
          if (operation === 'job.list') return { jobs: [job] };
          if (operation === 'job.get')
            return { job, attempts: [], ...(combined ? { approvals } : {}) };
          if (operation === 'approval.get') return { approvals };
        },
      });
      backend.calls.length = 0;
      const [jobs, one, two] = await Promise.all([
        listMeshJobs(),
        getMeshJobDetail('job'),
        getMeshJobDetail('job'),
      ]);
      expect(jobs).toEqual([job]);
      expect(one).toEqual({ job, approvals, attempts: [] });
      expect(two).toEqual(one);
      expect(
        backend.calls
          .filter((call) => call.operation?.match(/^(job|approval)\./))
          .map(({ operation, params }) => [operation, params]),
      ).toEqual([
        ['job.list', { view: 'status', limit: 100 }],
        ['job.get', { jobId: 'job', view: 'status' }],
        ...(combined ? [] : [['approval.get', { jobId: 'job' }]]),
      ]);
    },
  );

  it.each([true, false])(
    'never sends out-of-scope ids, and bounds history by insertion cursor (batch=%s)',
    async (batch) => {
      const { backend } = await enrollEstablishedDevice({
        meshRead(operation, params, enrollment) {
          const row = (id: string) => ({
            id,
            sessionId: 'thread-' + id,
            state: 'completed',
            sourceEnrollmentId: enrollment,
            targetEnrollmentId: 'peer',
            sourceGeneration: 1,
            targetGeneration: 2,
          });
          if (operation === 'handoff.list' && batch)
            return {
              handoffs: (params.ids as string[]).map((id) => ({
                ...row(id),
                checkpointInfo: null,
              })),
            };
          if (operation === 'handoff.get')
            return {
              handoff: {
                ...row(String(params.handoffId)),
                checkpoint: { provider: 'codex', messages: ['do not export'] },
              },
            };
        },
      });
      const insert = db.prepare(`INSERT INTO mesh_handoff_journal
      (handoff_id, session_id, role, state, created_at, updated_at, backend_id, account_id, scope_epoch)
      VALUES (?, ?, 'source', 'completed', '', '', ?, ?, ?)`);
      const add = (id: string, scope = SCOPE) =>
        insert.run(id, 'thread-' + id, scope.backendId, scope.accountId, scope.datasetEpoch);
      for (let n = 0; n < 51; n++) add(String(n));
      add('foreign-backend', { ...SCOPE, backendId: 'other' });
      add('foreign-account', { ...SCOPE, accountId: 'other' });
      add('foreign-dataset', { ...SCOPE, datasetEpoch: 'other' });
      backend.calls.length = 0;
      expect((await getSessionMeshState('thread-foreign-backend')).handoff).toBeNull();
      const [page, secondWindow] = await Promise.all([listMeshHandoffs(), listMeshHandoffs()]);
      expect(page).toEqual(secondWindow);
      expect(page.handoffs).toHaveLength(50);
      expect(page.handoffs[0]?.id).toBe('50');
      expect(page.before).toBeDefined();
      expect(JSON.stringify(page)).not.toContain('do not export');
      expect(await listMeshHandoffs()).toEqual(page);
      add('new');
      const older = await listMeshHandoffs(page.before);
      expect(older.handoffs.map((row) => row.id)).toEqual(['0']);
      expect(older.before).toBeUndefined();
      const history = backend.calls.filter((call) => call.operation?.startsWith('handoff.'));
      expect(JSON.stringify(history.map((call) => call.params))).not.toContain('foreign');
      expect(history.filter((call) => call.operation === 'handoff.get')).toHaveLength(
        batch ? 0 : 51,
      );
      expect(history.filter((call) => call.operation === 'handoff.list')).toHaveLength(
        batch ? 2 : 1,
      );
      expect((await listMeshHandoffs(undefined, true)).handoffs[0]?.id).toBe('new');
    },
  );

  it('adopts pre-scope history only for the original enrollment, session and generation', async () => {
    const { backend, enrollmentId } = await enrollEstablishedDevice({
      meshRead(operation, params, enrollment) {
        if (operation === 'handoff.list')
          return {
            handoffs: (params.ids as string[]).map((id) => ({
              id,
              sessionId: id === 'moved' ? 'other' : id,
              state: 'completed',
              sourceEnrollmentId: id === 'other-device' ? 'other' : enrollment,
              targetEnrollmentId: 'peer',
              sourceGeneration: id === 'stale' ? 2 : 1,
              targetGeneration: 2,
              checkpointInfo: null,
            })),
          };
      },
    });
    for (const id of ['ok', 'stale', 'other-device', 'moved', 'foreign']) {
      db.prepare(`INSERT INTO mesh_session_ownership VALUES (?,1,?,'relinquished','')`).run(
        id,
        id === 'foreign' ? 'another' : enrollmentId,
      );
      db.prepare(
        `INSERT INTO mesh_handoff_journal
        (handoff_id,session_id,role,state,created_at,updated_at)
        VALUES (?,?,'source','completed','','')`,
      ).run(id, id);
    }
    backend.calls.length = 0;
    const [page, chip] = await Promise.all([listMeshHandoffs(), getSessionMeshState('ok')]);
    expect(page.handoffs.map((row) => row.id)).toEqual(['ok']);
    expect(chip.handoff).toMatchObject({ id: 'ok', targetEnrollmentId: 'peer' });
    expect((await getSessionMeshState('stale')).handoff).toBe('unavailable');
    expect(JSON.stringify(backend.calls.map((call) => call.params))).not.toContain('foreign');
    expect(
      db.prepare('SELECT handoff_id FROM mesh_handoff_journal WHERE account_id IS NOT NULL').all(),
    ).toEqual([{ handoff_id: 'ok' }]);
  });

  it('reuses terminal legacy rows while one handoff moves, with a fresh manual read', async () => {
    const { backend } = await enrollEstablishedDevice({
      meshRead(operation, params, enrollment) {
        if (operation !== 'handoff.get') return;
        return {
          handoff: {
            id: String(params.handoffId),
            sessionId: 'thread',
            state: params.handoffId === '0' ? 'source-quiescing' : 'completed',
            sourceEnrollmentId: enrollment,
            targetEnrollmentId: 'peer',
            sourceGeneration: 1,
            targetGeneration: null,
            checkpoint: null,
          },
        };
      },
    });
    const insert = db.prepare(`INSERT INTO mesh_handoff_journal
      (handoff_id,session_id,role,state,created_at,updated_at,backend_id,account_id,scope_epoch)
      VALUES (?, 'thread','source','requested','','',?,?,?)`);
    for (let i = 0; i < 50; i++)
      insert.run(String(i), SCOPE.backendId, SCOPE.accountId, SCOPE.datasetEpoch);
    const calls = () => backend.calls.filter((c) => c.operation === 'handoff.get').length;
    expect((await listMeshHandoffs()).handoffs).toHaveLength(50);
    expect(calls()).toBe(50);
    for (let i = 0; i < 4; i++) await listMeshHandoffs();
    expect(calls()).toBe(54);
    await listMeshHandoffs(undefined, true);
    expect(calls()).toBe(104);
    await listMeshHandoffs();
    expect(calls()).toBe(105);
  });

  it('keeps automatic account trust separate from local Sync keys and host requests', async () => {
    const { backend } = await enrollEstablishedDevice({
      autoTrustPolicy: 'auto-trust-authenticated',
    });
    const enrollmentId = 'enr-phone';
    backend.sessions.set(enrollmentId, {
      accountId: SCOPE.accountId,
      enrollmentId,
      refreshToken: 'phone-refresh',
      accessToken: 'phone-access',
      generation: 1,
      accessExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      proofMethod: 'workos-device',
    });
    const phone = async () =>
      (await listDevices()).devices.find((d) => d.enrollmentId === enrollmentId);
    expect((await phone())?.trustState).not.toBe('trusted');
    setDeviceTrust(SCOPE, enrollmentId, 'pending');
    expect(await phone()).toMatchObject({
      accountTrustState: 'trusted',
      accountTrustSource: 'automatic-auth',
      trustState: 'pending',
      hasSyncIdentity: false,
      hostAccess: null,
    });
    expect(await phone()).not.toHaveProperty('trustSource', 'automatic-auth');
    db.prepare(
      `INSERT INTO companion_enrollment_policies
      (enrollment_id, account_id, tier, first_seen_at, updated_at)
      VALUES (?, ?, 'pending', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    ).run(enrollmentId, SCOPE.accountId);
    expect(await phone()).toMatchObject({ hostAccess: 'pending', trustState: 'pending' });
    db.prepare(
      'UPDATE companion_enrollment_policies SET account_id = ? WHERE enrollment_id = ?',
    ).run(OTHER_SCOPE.accountId, enrollmentId);
    expect((await phone())?.hostAccess).toBeNull();
  });

  it('rejects manual approval for a mismatched SAS and for a revoked identity', async () => {
    const { backend } = await enrollEstablishedDevice();
    const peerEnrollmentId = 'enr-peer';
    backend.sessions.set(peerEnrollmentId, {
      accountId: 'account-1',
      enrollmentId: peerEnrollmentId,
      refreshToken: 'peer-refresh',
      accessToken: 'peer-access',
      generation: 1,
      accessExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    ensureDeviceIdentity(SCOPE, peerEnrollmentId);
    setDeviceTrust(SCOPE, peerEnrollmentId, 'pending');
    const expected = deviceVerificationCode(peerEnrollmentId).code;
    const wrong = expected === '000000000' ? '000000001' : '000000000';

    await expect(approveDeviceTrust(peerEnrollmentId, wrong)).rejects.toThrow(/does not match/);
    expect(deviceTrustStateForTest(peerEnrollmentId)).toBe('pending');
    setDeviceTrust(SCOPE, peerEnrollmentId, 'revoked');
    await expect(approveDeviceTrust(peerEnrollmentId, expected)).rejects.toThrow(/revoked/);
    expect(deviceTrustStateForTest(peerEnrollmentId)).toBe('revoked');
  });

  it('does not repeat approval when a fresh security row is already trusted', async () => {
    const backend = fakeBackend({ trustedEnrollmentIds: ['enr-peer'] });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    await enrollWithEnrollmentCode(minted.code);
    enableSync();
    await requestSync();

    backend.sessions.set('enr-peer', {
      accountId: 'account-1',
      enrollmentId: 'enr-peer',
      refreshToken: 'peer-refresh',
      accessToken: 'peer-access',
      generation: 1,
      accessExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    ensureDeviceIdentity(SCOPE, 'enr-peer');
    setDeviceTrust(SCOPE, 'enr-peer', 'pending');
    const changes: string[] = [];
    const stop = onMeshViewsChanged(({ areas }) => changes.push(...areas));
    try {
      await approveDeviceTrust('enr-peer', deviceVerificationCode('enr-peer').code);
      expect(changes).toContain('devices');
    } finally {
      stop();
    }

    expect(deviceTrustStateForTest('enr-peer')).toBe('trusted');
    expect(backend.calls.filter((call) => call.operation === 'security.approve')).toHaveLength(0);
  });

  it('resets only the captured encrypted account scope', async () => {
    await enrollEstablishedDevice();
    expect(hasAccountKey(SCOPE)).toBe(true);
    provisionAccountKey(OTHER_SCOPE);

    await resetEncryptedSyncAccount('RESET ENCRYPTED DATA');

    expect(hasAccountKey(SCOPE)).toBe(false);
    expect(hasAccountKey(OTHER_SCOPE)).toBe(true);
    expect(getRuntimeStatus().auth.state).toBe('signed-out');
    expect(getRuntimeStatus().datasetEpoch).toBeNull();
  });

  it('restores polling/live sync after a definitive reset rejection', async () => {
    const factory = fakeSocketFactory();
    // A rejected reset leaves the server/session intact, so the runtime may
    // safely resume the channel it fenced around the attempted mutation.
    const backend = fakeBackend({ denyReset: 'conflict' });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      fetchFn: backend.fetchFn,
      createSocket: factory.createSocket,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    await enrollWithEnrollmentCode(minted.code);
    enableSync();
    const before = factory.sockets.length;
    await expect(resetEncryptedSyncAccount('RESET ENCRYPTED DATA')).rejects.toMatchObject({
      code: 'conflict',
    });
    expect(factory.sockets.length).toBeGreaterThan(before);
    expect(getRuntimeStatus().auth.state).toBe('signed-in');
    expect(getRuntimeStatus().datasetEpoch).toBe(SCOPE.datasetEpoch);
  });
});

function deviceTrustStateForTest(enrollmentId: string): string | null {
  const row = db
    .prepare(
      `SELECT state FROM sync_device_trust
       WHERE backend_id = ? AND account_id = ? AND enrollment_id = ?`,
    )
    .get(SCOPE.backendId, SCOPE.accountId, enrollmentId) as { state: string } | undefined;
  return row?.state ?? null;
}

describe('sign-out fencing and session/backend binding', () => {
  it('stays signed-out for sync after signOutSync even with stale in-flight state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { devSpikeEnabled: true });
    pinTestBackend();
    spikeEnroll({ accountId: 'account-1' });
    const status = await signOutSync();
    expect(status.auth.state).toBe('signed-out');
    expect(status.syncEnabled).toBe(false);
  });

  it('reports identity review when the pinned backend endpoint changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { devSpikeEnabled: true });
    pinTestBackend('https://a.example.test/');
    spikeEnroll({ accountId: 'account-1' });
    // Re-pin the same deployment ID under a different URL: the deployment ID
    // alone does not prove the new endpoint shares authority.
    const updated = pinBackend({
      baseUrl: 'https://b.example.test/',
      descriptor: descriptorFixture(),
    });
    expect(updated.identityReviewRequired).toBe(true);
    expect(updated.state).toBe('paused');
    const status = getRuntimeStatus();
    expect(status.backendIdentityReviewRequired).toBe(true);
    expect(() => enableSync()).toThrow(/re-reviewed/);
  });
});

/**
 * In-process backend implementing the contract auth routes. The runtime's
 * real `postAuthRoute`/`rpc` transport exercises it through injected fetch.
 */
function newPublicIdentity(): string {
  const classical = generateKeyPairSync('x25519').publicKey.export({ format: 'der', type: 'spki' });
  return Buffer.concat([
    classical.subarray(-32),
    xwing.keygen().publicKey,
    ml_dsa65.keygen().publicKey,
  ]).toString('base64');
}

interface FakeSession {
  accountId: string;
  enrollmentId: string;
  refreshToken: string;
  accessToken: string;
  generation: number;
  accessExpiresAt: string;
  proofMethod?: 'oidc-pkce' | 'workos-device' | 'enrollment-code';
  enrollmentClass?: 'device' | 'ephemeral';
  enrollmentExpiresAt?: string;
}

type MeshRead = (operation: string, params: Record<string, unknown>, enrollment: string) => unknown;

function fakeBackend(
  options: {
    meshRead?: MeshRead;
    presence?: Record<string, unknown>;
    accessTtlMs?: number;
    refreshReply?: Promise<void>;
    replayReply?: Promise<void>;
    /** When set, `session.describe` reports this hosted entitlement (BILL-05). */
    entitlement?: Record<string, unknown> | (() => Record<string, unknown> | undefined);
    fairUse?: SyncFairUseStatus;
    /** When set, `sync.push` is refused 403 with this `details.reason`. */
    denyPush?: string;
    /** When set, encrypted-account reset is rejected definitively. */
    denyReset?: string;
    /** Security rows that another device has already trusted. */
    trustedEnrollmentIds?: string[];
    /** Explicit account opt-in for provider-authenticated device trust. */
    autoTrustPolicy?: 'auto-trust-authenticated' | 'require-approval';
    /** WorkOS device code accepted by the fake backend enrollment exchange. */
    workosDeviceCode?: string;
    /** Overrides the account's first durable enrollment for bootstrap tests. */
    bootstrapEnrollmentId?: string;
    /** Simulate an authoritative remote revoke. */
    revokedEnrollmentIds?: string[];
    /** Existing authenticated enrollment which has not been approved yet. */
    pendingEnrollmentIds?: string[];
    /** Back a focused two-profile sync test with a shared in-memory journal. */
    remoteSync?: boolean;
  } = {},
) {
  const accessTtlMs = options.accessTtlMs ?? 15 * 60 * 1000;
  const codes = new Map<string, string>();
  const sessions = new Map<string, FakeSession>();
  const refreshIndex = new Map<string, string>();
  const lostReplies = new Map<string, Response>();
  const accessIndex = new Map<string, string>();
  const identityBindings = new Map<string, string>();
  const identityBoundTimes = new Map<string, string>();
  const bootstrapByAccount = new Map<string, string>();
  let retentionFloor = 0;
  const remoteChanges: Array<{ accountId: string; change: Record<string, unknown> }> = [];
  const remoteEntityRevisions = new Map<string, number>();
  let activeTrustPolicy = options.autoTrustPolicy ?? 'require-approval';
  let remoteSequence = 0;
  const identityChallenges = new Map<
    string,
    { enrollmentId: string; accountId: string; identityPub: string; expiresAt: string }
  >();
  const calls: {
    path: string;
    operation: string | null;
    authorization: string | null;
    params: unknown;
  }[] = [];
  let recoveryEnvelope: Record<string, unknown> | null = null;
  const trustInfo = (
    candidate: FakeSession,
  ): { trustState: 'pending' | 'trusted' | 'revoked'; trustSource: string } => {
    if ((options.revokedEnrollmentIds ?? []).includes(candidate.enrollmentId)) {
      return { trustState: 'revoked', trustSource: 'unknown' };
    }
    const bootstrapEnrollmentId =
      options.bootstrapEnrollmentId ?? bootstrapByAccount.get(candidate.accountId);
    if (candidate.enrollmentId === bootstrapEnrollmentId) {
      return { trustState: 'trusted', trustSource: 'first-device' };
    }
    if ((options.trustedEnrollmentIds ?? []).includes(candidate.enrollmentId)) {
      return { trustState: 'trusted', trustSource: 'manual-approval' };
    }
    if ((options.pendingEnrollmentIds ?? []).includes(candidate.enrollmentId)) {
      return { trustState: 'pending', trustSource: 'unknown' };
    }
    if (
      activeTrustPolicy === 'auto-trust-authenticated' &&
      candidate.enrollmentClass !== 'ephemeral' &&
      candidate.enrollmentExpiresAt === undefined &&
      (candidate.proofMethod === 'oidc-pkce' || candidate.proofMethod === 'workos-device')
    ) {
      return { trustState: 'trusted', trustSource: 'automatic-auth' };
    }
    return { trustState: 'pending', trustSource: 'unknown' };
  };

  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url).pathname;
    const headers = new Headers(init?.headers);
    const authorization = headers.get('Authorization');
    const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>;
    calls.push({
      path,
      operation: (body['operation'] as string) ?? null,
      authorization,
      params: path === '/v1/enroll' ? { displayName: body['displayName'] } : body['params'],
    });
    const err = (code: string, status = 401) =>
      Response.json({ error: { code, retryable: false } }, { status });

    if (path === '/v1/enrollment-codes') {
      const token = authorization?.replace(/^Bearer /, '') ?? '';
      const session = sessions.get(accessIndex.get(token) ?? '');
      const isAdmin = token === 'admin-token';
      if (session === undefined && !isAdmin) {
        return err('unauthenticated');
      }
      const accountId = isAdmin ? (body['accountId'] as string) : session?.accountId;
      if (accountId === undefined) {
        return err('unauthenticated');
      }
      const codeBody = crypto.randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase();
      const code = `mezair-ec-${codeBody.slice(0, 5)}-${codeBody.slice(5, 10)}-${codeBody.slice(10, 15)}-${codeBody.slice(15)}`;
      codes.set(code, accountId);
      return Response.json({
        code,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        accountId,
      });
    }

    if (path === '/v1/enroll') {
      const proof = body['proof'] as Record<string, unknown>;
      if (proof?.['method'] === 'enrollment-code') {
        const accountId = codes.get(proof['code'] as string);
        if (accountId === undefined) {
          return err('enrollment-code-used');
        }
        codes.delete(proof['code'] as string);
        const session: FakeSession = {
          accountId,
          enrollmentId: `enr-${crypto.randomUUID()}`,
          refreshToken: `rt-${crypto.randomUUID()}`,
          accessToken: `at-${crypto.randomUUID()}`,
          generation: 1,
          accessExpiresAt: new Date(Date.now() + accessTtlMs).toISOString(),
          proofMethod: 'enrollment-code',
          enrollmentClass: 'device',
        };
        sessions.set(session.enrollmentId, session);
        if (!bootstrapByAccount.has(accountId))
          bootstrapByAccount.set(accountId, session.enrollmentId);
        refreshIndex.set(session.refreshToken, session.enrollmentId);
        accessIndex.set(session.accessToken, session.enrollmentId);
        return Response.json({
          accessToken: session.accessToken,
          accessExpiresAt: session.accessExpiresAt,
          refreshToken: session.refreshToken,
          credentialGeneration: session.generation,
          enrollmentId: session.enrollmentId,
          accountId: session.accountId,
          datasetEpoch: SPIKE_DATASET_EPOCH,
        } satisfies Record<string, unknown>);
      }
      if (proof?.['method'] === 'oidc-pkce') {
        if (typeof proof['authorizationCode'] !== 'string' || proof['authorizationCode'] === '') {
          return err('invalid-proof');
        }
        const session: FakeSession = {
          accountId: 'oidc-account-1',
          enrollmentId: `enr-${crypto.randomUUID()}`,
          refreshToken: `rt-${crypto.randomUUID()}`,
          accessToken: `at-${crypto.randomUUID()}`,
          generation: 1,
          accessExpiresAt: new Date(Date.now() + accessTtlMs).toISOString(),
          proofMethod: 'oidc-pkce',
          enrollmentClass: 'device',
        };
        sessions.set(session.enrollmentId, session);
        if (!bootstrapByAccount.has(session.accountId)) {
          bootstrapByAccount.set(session.accountId, session.enrollmentId);
        }
        refreshIndex.set(session.refreshToken, session.enrollmentId);
        accessIndex.set(session.accessToken, session.enrollmentId);
        return Response.json({
          accessToken: session.accessToken,
          accessExpiresAt: session.accessExpiresAt,
          refreshToken: session.refreshToken,
          credentialGeneration: session.generation,
          enrollmentId: session.enrollmentId,
          accountId: session.accountId,
          datasetEpoch: SPIKE_DATASET_EPOCH,
        } satisfies Record<string, unknown>);
      }
      if (proof?.['method'] === 'workos-device') {
        if (
          proof['deviceCode'] !== (options.workosDeviceCode ?? 'workos-device-code') ||
          proof['issuer'] !== 'https://api.workos.com/user_management'
        ) {
          return err('device-authorization-pending', 202);
        }
        const session: FakeSession = {
          accountId: 'workos-account-1',
          enrollmentId: `enr-${crypto.randomUUID()}`,
          refreshToken: `rt-${crypto.randomUUID()}`,
          accessToken: `at-${crypto.randomUUID()}`,
          generation: 1,
          accessExpiresAt: new Date(Date.now() + accessTtlMs).toISOString(),
          proofMethod: 'workos-device',
          enrollmentClass: 'device',
        };
        sessions.set(session.enrollmentId, session);
        if (!bootstrapByAccount.has(session.accountId)) {
          bootstrapByAccount.set(session.accountId, session.enrollmentId);
        }
        refreshIndex.set(session.refreshToken, session.enrollmentId);
        accessIndex.set(session.accessToken, session.enrollmentId);
        return Response.json({
          accessToken: session.accessToken,
          accessExpiresAt: session.accessExpiresAt,
          refreshToken: session.refreshToken,
          credentialGeneration: session.generation,
          enrollmentId: session.enrollmentId,
          accountId: session.accountId,
          datasetEpoch: SPIKE_DATASET_EPOCH,
        } satisfies Record<string, unknown>);
      }
      return err('invalid-proof');
    }

    if (path === '/v1/session/refresh') {
      const enrollmentId = body['enrollmentId'] as string;
      const presented = body['refreshToken'] as string;
      const replay = lostReplies.get(presented);
      if (replay) {
        if (options.replayReply) await options.replayReply;
        return replay;
      }
      const session = sessions.get(enrollmentId);
      if (session === undefined || refreshIndex.get(presented) !== enrollmentId) {
        return err('invalid-proof');
      }
      refreshIndex.delete(session.refreshToken);
      accessIndex.delete(session.accessToken);
      session.refreshToken = `rt-${crypto.randomUUID()}`;
      session.accessToken = `at-${crypto.randomUUID()}`;
      session.generation += 1;
      // An initially expired session should rotate to a usable access token.
      session.accessExpiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
      refreshIndex.set(session.refreshToken, enrollmentId);
      accessIndex.set(session.accessToken, enrollmentId);
      const reply = Response.json({
        accessToken: session.accessToken,
        accessExpiresAt: session.accessExpiresAt,
        refreshToken: session.refreshToken,
        credentialGeneration: session.generation,
        enrollmentId: session.enrollmentId,
        accountId: session.accountId,
        datasetEpoch: SPIKE_DATASET_EPOCH,
      } satisfies Record<string, unknown>);
      if (options.refreshReply) {
        try {
          await options.refreshReply;
        } catch (error) {
          lostReplies.set(presented, reply);
          throw error;
        }
      }
      return reply;
    }

    if (path === '/v1/session/revoke') {
      const session = sessions.get(body['enrollmentId'] as string);
      if (session !== undefined) {
        sessions.delete(session.enrollmentId);
        refreshIndex.delete(session.refreshToken);
        accessIndex.delete(session.accessToken);
      }
      return Response.json({ revoked: true });
    }

    if (path === '/v1/rpc') {
      const token = authorization?.replace(/^Bearer /, '') ?? '';
      const session = sessions.get(accessIndex.get(token) ?? '');
      if (session === undefined) {
        return err('unauthenticated');
      }
      const operation = body['operation'] as string;
      const requestId = body['requestId'] as string;
      const display = options.meshRead?.(
        operation,
        body['params'] as Record<string, unknown>,
        session.enrollmentId,
      );
      if (display instanceof Response) return display;
      if (display !== undefined)
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: await display,
        });
      if (operation === 'session.describe') {
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: {
            accountId: session.accountId,
            enrollmentId: session.enrollmentId,
            datasetEpoch: SPIKE_DATASET_EPOCH,
            credentialGeneration: session.generation,
            accessExpiresAt: session.accessExpiresAt,
            accountStats: {
              historyBytes: 4096,
              historyQuotaBytes: 67108864,
              retentionFloor: 7,
              ...(options.fairUse === undefined ? {} : { fairUse: options.fairUse }),
              counters: { push_total: 3, pull_total: 5 },
            },
            // Self-host shape: the field is simply absent.
            ...(() => {
              const entitlement =
                typeof options.entitlement === 'function'
                  ? options.entitlement()
                  : options.entitlement;
              return entitlement === undefined ? {} : { entitlement };
            })(),
          },
        });
      }
      if (operation === 'device.presence' && options.presence) {
        expect(body['params']).toEqual({ workersOnly: true });
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: options.presence,
        });
      }
      if (operation === 'device.list') {
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: {
            devices: [...sessions.values()]
              .filter((candidate) => candidate.accountId === session.accountId)
              .map((candidate) => {
                const trust = trustInfo(candidate);
                return {
                  enrollmentId: candidate.enrollmentId,
                  installationId: `installation-${candidate.enrollmentId}`,
                  credentialGeneration: candidate.generation,
                  revoked: trust.trustState === 'revoked',
                  createdAt: new Date().toISOString(),
                  self: candidate.enrollmentId === session.enrollmentId,
                  trustState: trust.trustState,
                  trustSource: trust.trustSource,
                  proofMethod: candidate.proofMethod,
                  enrollmentClass: candidate.enrollmentClass ?? 'device',
                  ...(candidate.enrollmentExpiresAt === undefined
                    ? {}
                    : { enrollmentExpiresAt: candidate.enrollmentExpiresAt }),
                  ...(identityBindings.has(candidate.enrollmentId)
                    ? {
                        identityPub: identityBindings.get(candidate.enrollmentId),
                        identityBoundAt: identityBoundTimes.get(candidate.enrollmentId),
                      }
                    : { identityPub: null, identityBoundAt: null }),
                };
              }),
          },
        });
      }
      if (operation === 'security.identityChallenge') {
        const params = body['params'] as { identityPub?: unknown } | undefined;
        const identityPub = params?.identityPub;
        if (typeof identityPub !== 'string') {
          return Response.json(
            { requestId, error: { code: 'bad-request', retryable: false } },
            { status: 400 },
          );
        }
        const challengeId = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 60_000).toISOString();
        const server = generateKeyPairSync('x25519');
        const serverPublicKey = server.publicKey
          .export({ format: 'der', type: 'spki' })
          .subarray(-32)
          .toString('base64url');
        const challenge = randomBytes(32).toString('base64url');
        identityChallenges.set(challengeId, {
          enrollmentId: session.enrollmentId,
          accountId: session.accountId,
          identityPub,
          expiresAt,
        });
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: {
            challengeId,
            challenge,
            accountId: session.accountId,
            enrollmentId: session.enrollmentId,
            identityPub,
            serverPublicKey,
            expiresAt,
          },
        });
      }
      if (operation === 'security.bindIdentity') {
        const params = body['params'] as
          | {
              challengeId?: unknown;
              identityPub?: unknown;
              proof?: unknown;
            }
          | undefined;
        const challengeId = params?.challengeId;
        const identityPub = params?.identityPub;
        const challenge =
          typeof challengeId === 'string' ? identityChallenges.get(challengeId) : undefined;
        if (
          challenge === undefined ||
          challenge.accountId !== session.accountId ||
          challenge.enrollmentId !== session.enrollmentId ||
          challenge.identityPub !== identityPub ||
          Date.parse(challenge.expiresAt) <= Date.now() ||
          typeof params?.proof !== 'string' ||
          !/^[A-Za-z0-9_-]{4455}$/.test(params.proof)
        ) {
          return Response.json(
            { requestId, error: { code: 'conflict', retryable: false } },
            { status: 409 },
          );
        }
        identityChallenges.delete(challengeId as string);
        identityBindings.set(session.enrollmentId, challenge.identityPub);
        identityBoundTimes.set(session.enrollmentId, new Date().toISOString());
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: {
            accountId: session.accountId,
            enrollmentId: session.enrollmentId,
            identityPub: challenge.identityPub,
            identityBoundAt: identityBoundTimes.get(session.enrollmentId),
          },
        });
      }
      if (operation === 'security.get') {
        const trustPolicy = activeTrustPolicy;
        const bootstrapEnrollmentId =
          options.bootstrapEnrollmentId ?? bootstrapByAccount.get(session.accountId);
        const currentTrust = trustInfo(session);
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: {
            accountId: session.accountId,
            policy: trustPolicy,
            newDeviceTrustPolicy: trustPolicy,
            revision: 1,
            configured: recoveryEnvelope !== null,
            recovery:
              recoveryEnvelope === null
                ? null
                : {
                    envelope: recoveryEnvelope,
                    verifierPublicKey: recoveryEnvelope['publicKey'],
                    revision: 1,
                    recoveryId: recoveryEnvelope['recoveryId'],
                  },
            trustState: currentTrust.trustState,
            trustSource: currentTrust.trustSource,
            canConfigure:
              recoveryEnvelope === null && bootstrapEnrollmentId === session.enrollmentId,
            bootstrapEnrollmentId,
            requiresRecovery: false,
            recentEvents: [],
            enrollments: [...sessions.values()]
              .filter((candidate) => candidate.accountId === session.accountId)
              .map((candidate) => {
                const identityPub = identityBindings.get(candidate.enrollmentId);
                const trust = trustInfo(candidate);
                return {
                  enrollmentId: candidate.enrollmentId,
                  trustState: trust.trustState,
                  trustSource: trust.trustSource,
                  proofMethod: candidate.proofMethod,
                  enrollmentClass: candidate.enrollmentClass ?? 'device',
                  ...(candidate.enrollmentExpiresAt === undefined
                    ? {}
                    : { enrollmentExpiresAt: candidate.enrollmentExpiresAt }),
                  ...(identityPub === undefined
                    ? {}
                    : {
                        identityPub,
                        identityBoundAt: identityBoundTimes.get(candidate.enrollmentId) ?? null,
                      }),
                };
              }),
          },
        });
      }
      if (operation === 'security.challenge' && recoveryEnvelope) {
        const params = body['params'] as Record<string, unknown>;
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: {
            ...params,
            challengeId: 'sch_update_recovery',
            challenge: 'challenge-value',
            accountId: session.accountId,
            enrollmentId: session.enrollmentId,
            accountRevision: 1,
            recoveryRevision: 1,
            recoveryId: recoveryEnvelope['recoveryId'],
          },
        });
      }
      if (operation === 'security.configure' || operation === 'security.updateRecovery') {
        const params = body['params'] as {
          policy?: unknown;
          recovery?: { envelope?: unknown };
        };
        if (params.policy === 'auto-trust-authenticated' || params.policy === 'require-approval') {
          activeTrustPolicy = params.policy;
        }
        const envelope = params.recovery?.envelope;
        if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope)) {
          return Response.json(
            { requestId, error: { code: 'bad-request', retryable: false } },
            { status: 400 },
          );
        }
        recoveryEnvelope = envelope as Record<string, unknown>;
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: {
            accountId: session.accountId,
            policy: params.policy,
            revision: 1,
            configured: true,
            recovery: {
              envelope: recoveryEnvelope,
              verifierPublicKey: recoveryEnvelope['publicKey'],
              revision: 1,
              recoveryId: recoveryEnvelope['recoveryId'],
            },
          },
        });
      }
      if (operation === 'security.approve') {
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: {
            accountId: session.accountId,
            policy: 'require-approval',
            revision: 1,
            configured: false,
            trustState: 'trusted',
            trustSource: 'manual-approval',
            canConfigure: true,
            requiresRecovery: false,
            recentEvents: [],
          },
        });
      }
      if (operation === 'security.reset') {
        if (options.denyReset !== undefined) {
          return Response.json(
            { requestId, error: { code: options.denyReset, retryable: false } },
            { status: 409 },
          );
        }
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: { reset: true, accountId: session.accountId },
        });
      }
      if (retentionFloor > 0) {
        const epoch = SPIKE_DATASET_EPOCH;
        const scanId = 'compacted';
        const cursor = String(remoteSequence);
        const after = Number((body['params'] as { cursor?: string })?.cursor ?? 0);
        if (operation === 'sync.pull' && after < retentionFloor)
          return Response.json(
            { requestId, error: { code: 'reset-required', retryable: false } },
            { status: 409 },
          );
        if (operation === 'sync.scan.begin')
          return Response.json({
            requestId,
            result: { epoch, scanId, watermarkStart: remoteSequence, resumeCursor: cursor },
          });
        if (operation === 'sync.scan.page')
          return Response.json({
            requestId,
            result: {
              entities: remoteChanges
                .filter((row) => row.accountId === session.accountId)
                .map((row) => row.change),
              done: true,
              nextCursor: null,
            },
          });
        if (operation === 'sync.scan.finish')
          return Response.json({
            requestId,
            result: {
              epoch,
              scanId,
              watermarkEnd: remoteSequence,
              nextCursor: cursor,
              complete: true,
            },
          });
      }
      if (operation === 'sync.pull') {
        if (options.remoteSync === true) {
          const params = body['params'] as { cursor?: unknown };
          const cursor =
            typeof params?.cursor === 'string' && /^\d+$/.test(params.cursor)
              ? Number(params.cursor)
              : 0;
          const changes = remoteChanges
            .filter(
              (entry) =>
                entry.accountId === session.accountId &&
                typeof entry.change['sequence'] === 'number' &&
                entry.change['sequence'] > cursor,
            )
            .map((entry) => entry.change);
          const nextCursor =
            changes.length === 0 ? String(cursor) : String(changes[changes.length - 1]['sequence']);
          return Response.json({
            requestId,
            serverTime: new Date().toISOString(),
            result: { changes, nextCursor, hasMore: false, recoveryFloor: 0 },
          });
        }
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: { changes: [], nextCursor: '0', hasMore: false, recoveryFloor: 0 },
        });
      }
      if (operation === 'sync.snapshot.get') {
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: {
            manifest: null,
            previousManifest: null,
            datasetEpoch: SPIKE_DATASET_EPOCH,
            keyVersion: 0,
            currentCursor: '0',
            recoveryFloor: 0,
          },
        });
      }
      if (operation === 'sync.push') {
        if (options.denyPush !== undefined) {
          return Response.json(
            {
              requestId,
              error: {
                code: 'forbidden',
                retryable: false,
                details: { reason: options.denyPush },
              },
            },
            { status: 403 },
          );
        }
        if (options.remoteSync === true) {
          const params = body['params'] as { changes?: unknown };
          const pushed = Array.isArray(params?.changes) ? params.changes : [];
          const results: Array<{ changeId: string; revision: number; status: string }> = [];
          for (const item of pushed) {
            if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
            const change = item as Record<string, unknown>;
            if (
              typeof change['changeId'] !== 'string' ||
              typeof change['entityType'] !== 'string' ||
              typeof change['entityId'] !== 'string' ||
              typeof change['operation'] !== 'string' ||
              typeof change['schemaVersion'] !== 'number'
            ) {
              continue;
            }
            const entityKey = `${session.accountId}\u0000${change['entityType']}\u0000${change['entityId']}`;
            const revision = (remoteEntityRevisions.get(entityKey) ?? 0) + 1;
            remoteEntityRevisions.set(entityKey, revision);
            const remoteChange: Record<string, unknown> = {
              entityType: change['entityType'],
              entityId: change['entityId'],
              operation: change['operation'],
              revision,
              schemaVersion: change['schemaVersion'],
              sequence: ++remoteSequence,
              ...(change['operation'] === 'delete' ? {} : { payload: change['payload'] }),
            };
            remoteChanges.push({ accountId: session.accountId, change: remoteChange });
            results.push({ changeId: change['changeId'], revision, status: 'accepted' });
          }
          return Response.json({
            requestId,
            serverTime: new Date().toISOString(),
            result: { results },
          });
        }
        return Response.json({
          requestId,
          serverTime: new Date().toISOString(),
          result: { results: [] },
        });
      }
      return Response.json(
        { requestId, error: { code: 'unsupported-operation', retryable: false } },
        { status: 400 },
      );
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const seedRemoteIdentity = (candidate: FakeSession, identityPub: string): void => {
    sessions.set(candidate.enrollmentId, candidate);
    identityBindings.set(candidate.enrollmentId, identityPub);
    const identityBoundAt = new Date().toISOString();
    identityBoundTimes.set(candidate.enrollmentId, identityBoundAt);
    remoteChanges.push({
      accountId: candidate.accountId,
      change: {
        entityType: CRYPTO_ENTITY_DEVICE_IDENTITY,
        entityId: candidate.enrollmentId,
        operation: 'create',
        revision: 1,
        schemaVersion: 1,
        sequence: ++remoteSequence,
        payload: { v: 2, enrollmentId: candidate.enrollmentId, pub: identityPub },
      },
    });
  };

  return {
    fetchFn,
    codes,
    sessions,
    identityBindings,
    identityBoundTimes,
    remoteChanges,
    calls,
    seedRemoteIdentity,
    expireAccessTokens: () => accessIndex.clear(),
    compact: () => {
      retentionFloor = remoteSequence;
    },
    setTrustPolicy: (policy: 'auto-trust-authenticated' | 'require-approval') => {
      activeTrustPolicy = policy;
    },
  };
}

function oidcDescriptorFixture(deploymentId = 'backend-1'): SyncBackendDescriptor {
  const descriptor = descriptorFixture(deploymentId);
  return { ...descriptor, authModes: ['enrollment-code', 'oidc-pkce'] };
}

function workosDescriptorFixture(): SyncBackendDescriptor {
  const descriptor = descriptorFixture();
  return {
    ...descriptor,
    authModes: ['workos-device'],
    auth: {
      issuer: 'https://api.workos.com/user_management',
      publicClientId: 'client_test',
      scopes: ['openid'],
    },
  };
}

const WORKOS_BROWSER_SIGN_IN_URL = 'https://authkit.example/device?user_code=RRGQ-BJVS';

function workosFetch(backend: ReturnType<typeof fakeBackend>): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === WORKOS_DEVICE_AUTHORIZATION_URL) {
      return Response.json({
        device_code: 'private-device-code',
        user_code: 'RRGQ-BJVS',
        verification_uri: 'https://authkit.example/device',
        verification_uri_complete: WORKOS_BROWSER_SIGN_IN_URL,
        expires_in: 300,
        interval: 1,
      });
    }
    return backend.fetchFn(input, init);
  };
}

async function enrollTestSession(
  dir: string,
  backend: ReturnType<typeof fakeBackend>,
  descriptor = oidcDescriptorFixture(),
): Promise<void> {
  initSyncRuntime(dir, { fetchFn: backend.fetchFn });
  pinBackend({ baseUrl: 'https://backend.example.test/', descriptor });
  const minted = (await (
    await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
      body: JSON.stringify({ accountId: 'account-1' }),
    })
  ).json()) as { code: string };
  await enrollWithEnrollmentCode(minted.code);
}

describe('session backend isolation', () => {
  it('pauses a saved legacy protocol before startup consumers run and preserves the session', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    try {
      await enrollTestSession(dir, backend);
      resetSyncRuntimeForTests();
      activateBackend('backend-1');
      const legacy = { ...descriptorFixture(), protocols: ['mezair-backend/1'] };
      db.prepare('UPDATE sync_backends SET pinned_descriptor_json = ?').run(
        JSON.stringify(legacy),
      );
      const sessionPath = join(dir, 'sync-mesh-session.json');
      const savedSession = readFileSync(sessionPath, 'utf-8');
      backend.calls.length = 0;

      expect(() => initSyncRuntime(dir, { fetchFn: backend.fetchFn })).not.toThrow();
      expect(getRuntimeStatus()).toMatchObject({
        auth: { state: 'signed-in', accountId: 'account-1' },
        syncEnabled: false,
        lastError: expect.stringMatching(/incompatible.*protocols must include mezair-backend\/2.*reconnect/),
      });
      expect(activeSyncScope()).toBeNull();
      expect(db.prepare('SELECT state FROM sync_backends').get()).toEqual({ state: 'paused' });
      expect(() => activateBackend('backend-1')).toThrow(/protocols must include/);
      expect(readFileSync(sessionPath, 'utf-8')).toBe(savedSession);
      expect(backend.calls).toEqual([]);

      // Fresh discovery repairs metadata without resetting the account.
      pinTestBackend();
      expect(() => activateBackend('backend-1')).not.toThrow();
      expect(readFileSync(sessionPath, 'utf-8')).toBe(savedSession);
    } finally {
      resetSyncRuntimeForTests();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps an unbound legacy session local and never sends its credentials to the selected backend', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    await enrollTestSession(dir, backend);

    const sessionPath = join(dir, 'sync-mesh-session.json');
    const persisted = JSON.parse(readFileSync(sessionPath, 'utf-8')) as {
      backendId: string | null;
      accessExpiresAt: string;
    };
    // Legacy session files predate backend association. Make it near-expiry so
    // requestSync would exercise refresh if the runtime treated it as usable.
    persisted.backendId = null;
    persisted.accessExpiresAt = new Date(Date.now() + 30_000).toISOString();
    writeFileSync(sessionPath, JSON.stringify(persisted), 'utf-8');

    resetSyncRuntimeForTests();
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    activateBackend('backend-1');
    backend.calls.length = 0;

    expect(getRuntimeStatus().auth).toMatchObject({ state: 'signed-in', accountId: 'account-1' });
    expect(activeSyncScope()).toBeNull();
    expect(() => enableSync()).toThrow(/not bound to this backend/);
    await refreshHostedEntitlement();
    await requestSync();
    const diagnostics = await exportSyncDiagnostics();
    expect(diagnostics.remote).toBeNull();
    await signOutSync();

    expect(backend.calls).toEqual([]);
  });

  it('blocks account operations when the saved session belongs to a different backend', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    await enrollTestSession(dir, backend);
    activateBackend('backend-1');
    pinBackend({
      baseUrl: 'https://other-backend.example.test/',
      descriptor: oidcDescriptorFixture('backend-2'),
    });
    activateBackend('backend-2');
    backend.calls.length = 0;

    expect(getRuntimeStatus().auth.state).toBe('signed-in');
    expect(activeSyncScope()).toBeNull();
    expect(() => enableSync()).toThrow(/different backend/);
    await expect(listCloudEnvironments()).rejects.toThrow(/different backend/);
    await refreshHostedEntitlement();
    expect((await exportSyncDiagnostics()).remote).toBeNull();

    expect(backend.calls).toEqual([]);
  });
});

describe('credential storage becoming ready', () => {
  it('shares a silent refresh between device discovery and a remote prompt after sleep', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'mesh-wake-'));
    try {
      await enrollTestSession(dir, backend);
      const before = getRuntimeStatus().auth;
      resetSyncRuntimeForTests();
      const file = join(dir, 'sync-mesh-session.json');
      const stored = JSON.parse(readFileSync(file, 'utf8'));
      stored.accessExpiresAt = new Date(Date.now() - 1_000).toISOString();
      writeFileSync(file, JSON.stringify(stored));
      initSyncRuntime(dir, { fetchFn: backend.fetchFn, oneShot: true });
      backend.calls.length = 0;
      await Promise.all([listDevices(), prepareMeshRequest()]);
      expect(backend.calls.filter((call) => call.path === '/v1/session/refresh')).toHaveLength(1);
      expect(backend.calls[0]?.path).toBe('/v1/session/refresh');
      expect(getRuntimeStatus().auth.enrollmentId).toBe(before.enrollmentId);
      expect(getRuntimeStatus().sessionExpired).toBe(false);
    } finally {
      resetSyncRuntimeForTests();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects user enrollment-code redemption before backend transport when the vault is locked', async () => {
    const previousStorageDir = secretStorageEnvironment.dataDir;
    const storageDir = mkdtempSync(join(tmpdir(), 'sync-runtime-vault-'));
    secretStorageEnvironment.dataDir = storageDir;
    resetSecretStorageForTests();

    try {
      await configureSecretVault({ mode: 'passphrase', passphrase: 'test vault passphrase' });
      selectSecretStorageProvider('vault');
      lockSecretVault();

      const backend = fakeBackend();
      initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), {
        fetchFn: backend.fetchFn,
      });
      pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: descriptorFixture() });

      await expect(enrollWithEnrollmentCode('one-time-code')).rejects.toThrow(
        'Unlock your encrypted credential vault before signing in.',
      );
      expect(backend.calls).toEqual([]);
      expect(getRuntimeStatus().auth.state).toBe('signed-out');
    } finally {
      resetSyncRuntimeForTests();
      resetSecretStorageForTests();
      secretStorageEnvironment.dataDir = previousStorageDir;
      rmSync(storageDir, { recursive: true, force: true });
    }
  });

  it.each([true, false])(
    'refreshes a saved session on vault unlock without re-enrolling or changing its account key (active: %s)',
    checkVaultResume,
  );

  it('still recognises vault-protected Sync keys after switching the default back to the OS keychain', async () => {
    await checkVaultResume(true, true);
  });

  async function checkVaultResume(active: boolean, switchBack = false) {
    const previousStorageDir = secretStorageEnvironment.dataDir;
    const storageDir = mkdtempSync(join(tmpdir(), 'sync-runtime-vault-'));
    const runtimeDir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    secretStorageEnvironment.dataDir = storageDir;
    resetSecretStorageForTests();

    try {
      const passphrase = 'test vault passphrase';
      await configureSecretVault({ mode: 'passphrase', passphrase });
      selectSecretStorageProvider('vault');

      const backend = fakeBackend({ accessTtlMs: 0 });
      const sockets = fakeSocketFactory();
      initSyncRuntime(runtimeDir, {
        fetchFn: backend.fetchFn,
        createSocket: sockets.createSocket,
      });
      const pinned = pinBackend({
        baseUrl: 'https://backend.example.test/',
        descriptor: descriptorFixture(),
      });
      const minted = (await (
        await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
          body: JSON.stringify({ accountId: 'account-1' }),
        })
      ).json()) as { code: string };
      const enrolled = await enrollWithEnrollmentCode(minted.code);

      // Model a previously established account key from another device.
      // Startup recovery must reuse this material after the session unlocks.
      resetSyncRuntimeForTests();
      const originalAccountKey = randomBytes(32);
      installAccountKey(SCOPE, 1, originalAccountKey, 'wrap');
      const savedAccountKey = currentAccountKey(SCOPE);
      if (active) activateBackend(pinned.id);
      const enrollmentCount = backend.calls.filter((call) => call.path === '/v1/enroll').length;
      const serverSession = backend.sessions.get(enrolled.enrollmentId!)!;
      const generationBeforeUnlock = serverSession.generation;

      if (switchBack) selectSecretStorageProvider('keychain');
      lockSecretVault();
      initSyncRuntime(runtimeDir, {
        fetchFn: backend.fetchFn,
        createSocket: sockets.createSocket,
      });
      expect(getRuntimeStatus().auth).toMatchObject({
        state: 'signed-in',
        accountId: enrolled.accountId,
        enrollmentId: enrolled.enrollmentId,
      });
      expect(sockets.connections).toHaveLength(0);

      expect(getRuntimeStatus().credentialIssue).toBe('locked');
      await expect(prepareMeshRequest()).rejects.toThrow('Unlock the device vault');
      expect(getRuntimeStatus().sessionExpired).toBe(false);
      await unlockSecretVault(passphrase);
      const beforeResume = backend.calls.length;
      await resumeSyncAfterCredentialStorageReady();
      expect(getRuntimeStatus().credentialIssue).toBeUndefined();
      await expect(prepareMeshRequest()).resolves.toBeUndefined();

      expect(getRuntimeStatus().auth).toMatchObject({
        state: 'signed-in',
        accountId: enrolled.accountId,
        enrollmentId: enrolled.enrollmentId,
      });
      expect(backend.calls.filter((call) => call.path === '/v1/enroll')).toHaveLength(
        enrollmentCount,
      );
      expect(serverSession.generation).toBeGreaterThan(generationBeforeUnlock);
      if (active) {
        expect(sockets.connections.length).toBeGreaterThan(0);
      } else {
        const calls = backend.calls.slice(beforeResume);
        expect(calls[0]?.path).toBe('/v1/session/refresh');
        expect(calls.some((call) => call.operation === 'sync.pull')).toBe(true);
        expect(getRuntimeStatus().syncEnabled).toBe(false);
        expect(sockets.connections).toHaveLength(0);
      }
      expect(currentAccountKey(SCOPE)).toEqual(savedAccountKey);
      expect(hasAccountKey(SCOPE)).toBe(true);
      if (switchBack) {
        // Refresh wrote the tokens to the current provider. Existing keys
        // are still in the vault and must keep the unlock route visible.
        expect(lockSecretVault().state).toBe('ready');
        expect(getRuntimeStatus().credentialIssue).toBe('locked');
        await expect(prepareMeshRequest()).rejects.toThrow('Unlock the device vault');
        await unlockSecretVault(passphrase);
        await resumeSyncAfterCredentialStorageReady();
        expect(getRuntimeStatus().credentialIssue).toBeUndefined();
        expect(currentAccountKey(SCOPE)).toEqual(savedAccountKey);
      }
    } finally {
      resetSyncRuntimeForTests();
      resetSecretStorageForTests();
      secretStorageEnvironment.dataDir = previousStorageDir;
      rmSync(storageDir, { recursive: true, force: true });
    }
  }
});

describe('real auth transport (contract routes over injected fetch)', () => {
  it.each(['ephemeral', 'device', undefined] as const)(
    'installs an internal bootstrap session only when the server returns ephemeral class (%s)',
    async (enrollmentClass) => {
      const backend = fakeBackend();
      const minted = (await (
        await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
          body: JSON.stringify({ accountId: 'account-1' }),
        })
      ).json()) as { code: string };
      const fetchFn: typeof fetch = async (input, init) => {
        const response = await backend.fetchFn(input, init);
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (new URL(url).pathname !== '/v1/enroll' || !response.ok) return response;
        return Response.json({
          ...((await response.json()) as Record<string, unknown>),
          enrollmentClass,
        });
      };
      initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), { fetchFn });
      pinBackend({
        baseUrl: 'https://backend.example.test/',
        descriptor: workosDescriptorFixture(),
        connectionMode: 'hosted',
      });
      if (enrollmentClass === 'ephemeral') {
        await expect(enrollEphemeralEnvironment(minted.code)).resolves.toMatchObject({
          state: 'signed-in',
        });
      } else {
        await expect(enrollEphemeralEnvironment(minted.code)).rejects.toThrow(
          'did not enroll a temporary environment',
        );
        expect(getRuntimeStatus().auth.state).toBe('signed-out');
      }
      expect(hasAccountKey(SCOPE)).toBe(false);
      expect(getRuntimeStatus().syncEnabled).toBe(false);
    },
  );

  it('rejects rich pairing payloads on the internal environment entry point', async () => {
    const backend = fakeBackend();
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: workosDescriptorFixture() });
    await expect(enrollEphemeralEnvironment('mezair-pair-invalid')).rejects.toThrow(
      'plain, class-bound',
    );
    expect(backend.calls).toHaveLength(0);
  });

  it('rejects temporary sessions on the ordinary user-device code path before installing credentials', async () => {
    const backend = fakeBackend();
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    const fetchFn: typeof fetch = async (input, init) => {
      const response = await backend.fetchFn(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url).pathname !== '/v1/enroll' || !response.ok) return response;
      return Response.json({
        ...((await response.json()) as Record<string, unknown>),
        enrollmentClass: 'ephemeral',
      });
    };
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), { fetchFn });
    pinTestBackend();
    await expect(enrollWithEnrollmentCode(minted.code)).rejects.toThrow(
      'cannot connect a user device',
    );
    expect(getRuntimeStatus().auth.state).toBe('signed-out');
    expect(hasAccountKey(SCOPE)).toBe(false);
    expect(backend.calls.some((call) => call.operation?.startsWith('security.'))).toBe(false);
  });

  it.each(['hosted', 'workos'] as const)(
    'rejects human codes before transport on a %s service',
    async (kind) => {
      const backend = fakeBackend();
      initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), { fetchFn: backend.fetchFn });
      pinBackend({
        baseUrl: 'https://backend.example.test/',
        descriptor:
          kind === 'workos'
            ? { ...workosDescriptorFixture(), authModes: ['workos-device', 'enrollment-code'] }
            : descriptorFixture(),
        connectionMode: kind === 'hosted' ? 'hosted' : 'compatible',
      });

      await expect(enrollWithEnrollmentCode('unused-code')).rejects.toThrow('Sign in with WorkOS');
      await expect(issueEnrollmentCode()).rejects.toThrow('Sign in with WorkOS');
      expect(backend.calls).toHaveLength(0);
      expect(getRuntimeStatus().auth.state).not.toBe('signed-in');
    },
  );

  it('preserves authenticated ephemeral bootstrap without advertising human codes', async () => {
    const backend = fakeBackend({ workosDeviceCode: 'private-device-code' });
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), {
      fetchFn: workosFetch(backend),
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: workosDescriptorFixture() });
    await signInWithWorkOSDevice({ startRuntime: false, timeoutMs: 10_000 });

    await expect(issueEnrollmentCode()).rejects.toThrow('Sign in with WorkOS');
    const result = await issueEnrollmentCode({
      enrollmentClass: 'ephemeral',
      environmentId: 'env-test',
      provider: 'test-provider',
      sessionTtlSeconds: 600,
    });
    expect(result.accountId).toBe('workos-account-1');
    expect(result.pairingPayload).toBeNull();
    expect(backend.calls.filter((call) => call.path === '/v1/enrollment-codes')).toHaveLength(1);
  });

  it('saves explicit daemon worker consent while paused without taking a lease or opening a socket', async () => {
    const backend = fakeBackend({ workosDeviceCode: 'private-device-code' });
    const factory = fakeSocketFactory();
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), {
      oneShot: true,
      fetchFn: workosFetch(backend),
      createSocket: factory.createSocket,
    });
    await expect(setMeshWorkerOptIn(true)).rejects.toThrow('Enable sync');
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: workosDescriptorFixture() });
    await signInWithWorkOSDevice({ startRuntime: false, timeoutMs: 10_000 });
    expect(getRuntimeStatus().meshWorker.enabled).toBe(false);
    await expect(setMeshWorkerOptIn(true)).resolves.toMatchObject({
      enabled: true,
      connected: false,
    });
    expect(getRuntimeStatus().syncEnabled).toBe(false);
    expect(enableSync().syncEnabled).toBe(true);
    expect(backend.calls.some((call) => call.operation === 'worker.connect')).toBe(false);
    expect(factory.sockets).toHaveLength(0);
  });

  it('runs one-shot WorkOS bootstrap without starting runtime timers or sockets', async () => {
    const backend = fakeBackend({ workosDeviceCode: 'private-device-code' });
    const factory = fakeSocketFactory();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    const fetchFn: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === WORKOS_DEVICE_AUTHORIZATION_URL) {
        return Response.json({
          device_code: 'private-device-code',
          user_code: 'RRGQ-BJVS',
          verification_uri: 'https://authkit.example/device',
          expires_in: 300,
          interval: 1,
        });
      }
      return backend.fetchFn(input, init);
    };
    initSyncRuntime(dir, { fetchFn, createSocket: factory.createSocket });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: workosDescriptorFixture() });
    const selectedWorkspace = createWorkspace({ name: 'Selected workspace', syncSelected: true });
    const pausedWorkspace = createWorkspace({ name: 'Local workspace' });
    const otherAccountTemplate = saveWorkflowTemplate({
      name: 'Other account template',
      description: '',
      orchestration: { ...DEFAULT_ORCHESTRATION },
      nodes: [node('step-1')],
      edges: [],
    });
    upsertBinding(OTHER_SCOPE, ET, otherAccountTemplate.id);
    let challenge: { userCode: string; verificationUri: string } | null = null;

    const snapshot = await signInWithWorkOSDevice({
      startRuntime: false,
      timeoutMs: 10_000,
      onChallenge: (next) => {
        challenge = next;
      },
    });

    expect(snapshot.state).toBe('signed-in');
    expect(challenge).toMatchObject({
      userCode: 'RRGQ-BJVS',
      verificationUri: 'https://authkit.example/device',
    });
    expect(getRuntimeStatus().syncEnabled).toBe(false);
    expect(activeSyncScope()).toBeNull();
    expect(factory.sockets).toHaveLength(0);
    expect(backend.calls.some((call) => call.operation === 'sync.pull')).toBe(true);
    expect(backend.calls.some((call) => call.operation === 'sync.scan.begin')).toBe(false);
    const identityOnlyChanges = backend.calls
      .filter((call) => call.operation === 'sync.push')
      .flatMap((call) => {
        const params = call.params as { changes?: Array<{ entityType: string }> } | undefined;
        return params?.changes ?? [];
      });
    expect(identityOnlyChanges).toHaveLength(1);
    expect(identityOnlyChanges[0].entityType).toBe(CRYPTO_ENTITY_DEVICE_IDENTITY);
    expect(
      previewAdoption()
        .filter((item) => item.entityType === SYNC_ENTITY_WORKSPACE_DEFINITION)
        .map((item) => item.entityId),
    ).toEqual([selectedWorkspace.id]);
    expect(previewAdoption().some((item) => item.entityId === otherAccountTemplate.id)).toBe(false);
    expect(previewAdoption().some((item) => item.entityId === pausedWorkspace.id)).toBe(false);

    const security = await getDeviceSecurityStatus();
    expect(security.canConfigure).toBe(true);
    const recovery = await setupDeviceRecovery('auto-trust-authenticated');
    expect(recovery.recoveryCode).toMatch(/-/);
    expect((await getDeviceSecurityStatus()).configured).toBe(true);
    expect(getRuntimeStatus().syncEnabled).toBe(false);
    expect(JSON.stringify(challenge)).not.toContain('private-device-code');
    expect(enableSync().syncEnabled).toBe(true);
  });

  it.each([false, true])(
    'delivers an account key to a paused profile without uploading app data (compacted: %s)',
    checkPausedDelivery,
  );

  async function checkPausedDelivery(compacted: boolean) {
    const backend = fakeBackend({
      remoteSync: true,
      workosDeviceCode: 'private-device-code',
      pendingEnrollmentIds: ['enr-existing-pending'],
      revokedEnrollmentIds: ['enr-revoked'],
    });
    const sourceDb = db;
    const recipientDb = new Database(':memory:');
    recipientDb.exec(SCHEMA_SQL);
    const sourceDir = mkdtempSync(join(tmpdir(), 'sync-runtime-source-'));
    const recipientDir = mkdtempSync(join(tmpdir(), 'sync-runtime-recipient-'));
    const fetchFn = workosFetch(backend);
    const candidate = (
      enrollmentId: string,
      enrollmentClass: 'device' | 'ephemeral' = 'device',
      enrollmentExpiresAt?: string,
    ): FakeSession => ({
      accountId: 'workos-account-1',
      enrollmentId,
      refreshToken: `refresh-${enrollmentId}`,
      accessToken: `access-${enrollmentId}`,
      generation: 1,
      accessExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      proofMethod: 'workos-device',
      enrollmentClass,
      ...(enrollmentExpiresAt === undefined ? {} : { enrollmentExpiresAt }),
    });
    const recipientWorkflow = {
      name: 'Recipient local-only workflow',
      description: '',
      orchestration: { ...DEFAULT_ORCHESTRATION },
      nodes: [node('recipient-step')],
      edges: [],
    };

    try {
      initSyncRuntime(sourceDir, { fetchFn });
      pinBackend({
        baseUrl: 'https://backend.example.test/',
        descriptor: workosDescriptorFixture(),
      });
      const source = await signInWithWorkOSDevice({ startRuntime: false, timeoutMs: 10_000 });
      expect(source.state).toBe('signed-in');
      const sourceEnrollmentId = source.enrollmentId!;
      const sourceScope: SyncScope = {
        backendId: 'backend-1',
        accountId: 'workos-account-1',
        datasetEpoch: SPIKE_DATASET_EPOCH,
      };
      await setupDeviceRecovery('auto-trust-authenticated');
      const sourceTemplate = saveWorkflowTemplate({
        name: 'Source private workflow',
        description: '',
        orchestration: { ...DEFAULT_ORCHESTRATION },
        nodes: [node('source-step')],
        edges: [],
      });

      backend.seedRemoteIdentity(candidate('enr-existing-pending'), newPublicIdentity());
      backend.seedRemoteIdentity(
        candidate('enr-ephemeral', 'ephemeral', new Date(Date.now() + 60_000).toISOString()),
        newPublicIdentity(),
      );
      backend.seedRemoteIdentity(candidate('enr-revoked'), newPublicIdentity());
      enableSync();
      await requestSync();
      expect(
        backend.remoteChanges.some(
          (entry) => entry.change['entityType'] === SYNC_ENTITY_WORKFLOW_TEMPLATE,
        ),
      ).toBe(true);

      resetSyncRuntimeForTests();
      resetSyncEngineForTests();
      db = recipientDb;
      initSyncRuntime(recipientDir, { fetchFn });
      pinBackend({
        baseUrl: 'https://backend.example.test/',
        descriptor: workosDescriptorFixture(),
      });
      if (compacted) backend.compact();
      const recipientTemplate = saveWorkflowTemplate(recipientWorkflow);
      const recipient = await signInWithWorkOSDevice({ startRuntime: false, timeoutMs: 10_000 });
      const recipientEnrollmentId = recipient.enrollmentId!;
      const recipientScope: SyncScope = { ...sourceScope };
      expect(getRuntimeStatus().syncEnabled).toBe(false);
      expect(hasAccountKey(recipientScope)).toBe(false);
      const sourceDevice = (await listDevices()).devices.find(
        (device) => device.enrollmentId === sourceEnrollmentId,
      );
      expect(sourceDevice).toMatchObject({
        hasSyncIdentity: true,
        trustState: 'trusted',
        hostAccess: undefined,
      });
      expect(activeSyncScope()).toBeNull();

      const recipientSession = backend.sessions.get(recipientEnrollmentId)!;
      const recipientPushes = backend.calls.filter(
        (call) =>
          call.operation === 'sync.push' &&
          call.authorization === `Bearer ${recipientSession.accessToken}`,
      );
      const recipientChanges = recipientPushes.flatMap((call) => {
        const params = call.params as { changes?: Array<Record<string, unknown>> } | undefined;
        return params?.changes ?? [];
      });
      expect(recipientChanges).toHaveLength(1);
      expect(recipientChanges[0]).toMatchObject({
        entityType: CRYPTO_ENTITY_DEVICE_IDENTITY,
        entityId: recipientEnrollmentId,
      });
      expect(
        backend.remoteChanges.some(
          (entry) =>
            entry.change['entityType'] === SYNC_ENTITY_WORKFLOW_TEMPLATE &&
            entry.change['entityId'] === recipientTemplate.id,
        ),
      ).toBe(false);
      expect(getBinding(recipientScope, ET, recipientTemplate.id)).toBeNull();

      resetSyncRuntimeForTests();
      resetSyncEngineForTests();
      db = sourceDb;
      initSyncRuntime(sourceDir, { fetchFn });
      await requestSync();
      await vi.waitFor(() => {
        expect(
          backend.remoteChanges.some(
            (entry) =>
              entry.change['entityType'] === CRYPTO_ENTITY_KEYRING_WRAP &&
              entry.change['entityId'] === recipientEnrollmentId &&
              (entry.change['payload'] as Record<string, unknown> | undefined)?.[
                'senderEnrollmentId'
              ] === sourceEnrollmentId,
          ),
        ).toBe(true);
      });
      expect(deviceTrustState(sourceScope, recipientEnrollmentId)).toBe('trusted');
      expect(deviceTrustState(sourceScope, 'enr-existing-pending')).toBe('pending');
      expect(deviceTrustState(sourceScope, 'enr-ephemeral')).toBe('pending');
      expect(deviceTrustState(sourceScope, 'enr-revoked')).toBe('revoked');
      expect(
        backend.remoteChanges.some(
          (entry) =>
            entry.change['entityType'] === CRYPTO_ENTITY_KEYRING_WRAP &&
            ['enr-existing-pending', 'enr-ephemeral', 'enr-revoked'].includes(
              entry.change['entityId'] as string,
            ),
        ),
      ).toBe(false);

      const challengeCount = backend.calls.filter(
        (call) => call.operation === 'security.identityChallenge',
      ).length;
      resetSyncRuntimeForTests();
      resetSyncEngineForTests();
      db = recipientDb;
      initSyncRuntime(recipientDir, { fetchFn });
      const realNow = Date.now;
      const offsetClock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 31_000);
      try {
        onSystemResume();
        await vi.waitFor(() => expect(hasAccountKey(recipientScope)).toBe(true), {
          timeout: 5_000,
        });
      } finally {
        offsetClock.mockRestore();
      }
      if (compacted) {
        expect(backend.calls.some((call) => call.operation === 'sync.scan.finish')).toBe(true);
        expect(getBinding(recipientScope, ET, sourceTemplate.id)).toBeNull();
        expect(db.prepare('SELECT reset_required FROM sync_state').get()).toEqual({
          reset_required: 1,
        });
      }
      expect(getRuntimeStatus().syncEnabled).toBe(false);
      expect(
        backend.calls.filter((call) => call.operation === 'security.identityChallenge'),
      ).toHaveLength(challengeCount);
      expect(
        backend.calls
          .filter((call) => call.operation === 'sync.push')
          .flatMap((call) => {
            const params = call.params as { changes?: Array<Record<string, unknown>> } | undefined;
            return params?.changes ?? [];
          })
          .filter((change) => change['entityId'] === recipientTemplate.id),
      ).toHaveLength(0);
    } finally {
      resetSyncRuntimeForTests();
      resetSyncEngineForTests();
      db = sourceDb;
      recipientDb.close();
    }
  }

  it('waits for live provider trust before binding and rechecks after the device is approved', async () => {
    const trustedEnrollmentIds: string[] = [];
    const backend = fakeBackend({
      remoteSync: true,
      bootstrapEnrollmentId: 'existing-device',
      trustedEnrollmentIds,
      workosDeviceCode: 'private-device-code',
    });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-trust-'));
    initSyncRuntime(dir, { fetchFn: workosFetch(backend) });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: workosDescriptorFixture() });
    const { enrollmentId } = await signInWithWorkOSDevice({
      startRuntime: false,
      timeoutMs: 10_000,
    });
    const challenges = () =>
      backend.calls.filter((c) => c.operation === 'security.identityChallenge');
    expect(backend.calls.some((c) => c.operation === 'device.list')).toBe(true);
    expect(challenges()).toHaveLength(0);
    expect(backend.identityBindings.has(enrollmentId!)).toBe(false);
    enableSync();
    await requestSync();
    expect(challenges()).toHaveLength(0);
    trustedEnrollmentIds.push(enrollmentId!);
    await requestSync();
    expect(challenges()).toHaveLength(1);
    expect(backend.identityBindings.has(enrollmentId!)).toBe(true);
    await requestSync();
    expect(challenges()).toHaveLength(1);
  });

  it('keeps provider-authenticated peers pending when account policy requires approval', async () => {
    const backend = fakeBackend({
      remoteSync: true,
      workosDeviceCode: 'private-device-code',
      trustedEnrollmentIds: ['enr-manually-trusted-peer'],
    });
    const fetchFn = workosFetch(backend);
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-opt-out-'));
    const peer = {
      accountId: 'workos-account-1',
      enrollmentId: 'enr-manually-trusted-peer',
      refreshToken: 'peer-refresh',
      accessToken: 'peer-access',
      generation: 1,
      accessExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      proofMethod: 'workos-device' as const,
      enrollmentClass: 'device' as const,
    };
    backend.seedRemoteIdentity(peer, newPublicIdentity());
    initSyncRuntime(dir, { fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: workosDescriptorFixture() });
    await signInWithWorkOSDevice({ startRuntime: false, timeoutMs: 10_000 });

    expect(
      deviceTrustState({ ...SCOPE, accountId: 'workos-account-1' }, 'enr-manually-trusted-peer'),
    ).toBe('pending');
    expect(
      backend.remoteChanges.some(
        (entry) =>
          entry.change['entityType'] === CRYPTO_ENTITY_KEYRING_WRAP &&
          entry.change['entityId'] === 'enr-manually-trusted-peer',
      ),
    ).toBe(false);
    expect(getRuntimeStatus().syncEnabled).toBe(false);
  });

  it('registers a replacement enrollment before resuming pending changes', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    activateBackend('backend-1');
    upsertEnrollment({
      id: 'old-enrollment',
      scope: SCOPE,
      installationId: 'installation-1',
      displayName: 'Old device session',
      state: 'active',
    });
    saveWorkflowTemplate({
      name: 'Pending template',
      description: '',
      orchestration: { ...DEFAULT_ORCHESTRATION },
      nodes: [node('step-1')],
      edges: [],
    });
    bindLocalEntities(SCOPE);

    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    const snapshot = await enrollWithEnrollmentCode(minted.code);

    expect(snapshot.enrollmentId).not.toBe('old-enrollment');
    expect(
      db.prepare('SELECT state FROM device_enrollments WHERE id = ?').get(snapshot.enrollmentId),
    ).toEqual({ state: 'active' });
    await expect(requestSync()).resolves.toBeUndefined();
    expect(getRuntimeStatus().lastError).toBeNull();
  });

  it('redeems an enrollment code through POST /v1/enroll', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const { fetchFn } = backend;
    // Mint a code through the admin path of the same fake.
    const minted = (await (
      await fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };

    const snapshot = await enrollWithEnrollmentCode(minted.code);
    expect(snapshot.state).toBe('signed-in');
    expect(snapshot.accountId).toBe('account-1');
    expect(backend.calls.map((c) => c.path)).toContain('/v1/enroll');
  });

  it('refreshes a near-expiry session before a sync cycle', async () => {
    // Access tokens die immediately, so requestSync must rotate first.
    const backend = fakeBackend({ accessTtlMs: 0 });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    const snapshot = await enrollWithEnrollmentCode(minted.code);
    const enrollmentId = snapshot.enrollmentId;
    expect(enrollmentId).toBeTruthy();

    enableSync();
    await requestSync();
    const session = [...backend.sessions.values()].find((s) => s.enrollmentId === enrollmentId);
    expect(session?.generation).toBeGreaterThan(1);
    expect(backend.calls.filter((c) => c.path === '/v1/session/refresh').length).toBeGreaterThan(0);
  });

  it('retries a lost rotation reply within replay grace after repeated service delays', async () => {
    const backend = fakeBackend({ accessTtlMs: 0 });
    const fetchFn = backend.fetchFn;
    const times: number[] = [];
    let rotated: Response | undefined;
    backend.fetchFn = async (input, init) => {
      if (!String(input).endsWith('/session/refresh')) return fetchFn(input, init);
      times.push(Date.now());
      if (times.length <= 3)
        return Response.json(
          { error: { code: 'unavailable', retryable: true } },
          { status: 503, headers: { 'Retry-After': '60' } },
        );
      if (rotated && Date.now() - times[3] < 30_000) return rotated;
      rotated = await fetchFn(input, init);
      if (times.length === 4) throw new Error('rotation committed but response lost');
      return rotated;
    };
    await enrollTestSession(mkdtempSync(join(tmpdir(), 'sync-runtime-')), backend);
    const enrollmentId = getRuntimeStatus().auth.enrollmentId;
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      enableSync();
      await requestSync();
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      expect(times.map((t) => t - times[0])).toEqual([0, 60_000, 120_000, 180_000]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(times).toHaveLength(5);
      expect(getRuntimeStatus().sessionExpired).toBe(false);
      expect(getRuntimeStatus().auth.enrollmentId).toBe(enrollmentId);
      expect(Date.parse(getRuntimeStatus().auth.expiresAt!)).toBeGreaterThan(Date.now());
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(['waiting', 're-enabled', 'storage ready'])(
    'keeps the refresh deadline under an explicit service delay (%s)',
    async (event) => {
      const backend = fakeBackend({ accessTtlMs: 0 });
      const fetchFn = backend.fetchFn;
      let attempts = 0;
      backend.fetchFn = async (input, init) => {
        if (String(input).endsWith('/session/refresh') && ++attempts === 1) {
          return Response.json(
            { error: { code: 'unavailable', retryable: true } },
            {
              status: 503,
              headers: { 'Retry-After': '900' },
            },
          );
        }
        return fetchFn(input, init);
      };
      await enrollTestSession(mkdtempSync(join(tmpdir(), 'sync-runtime-')), backend);
      const enrollmentId = getRuntimeStatus().auth.enrollmentId;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        backend.calls.length = 0;
        enableSync();
        await requestSync();
        expect(attempts).toBe(1);
        await vi.advanceTimersByTimeAsync(60_000);
        if (event === 're-enabled') {
          disconnectBackend();
          onBackendDisconnected();
          enableSync();
          onSystemResume();
        }
        if (event === 'storage ready') await resumeSyncAfterCredentialStorageReady();
        await vi.advanceTimersByTimeAsync(839_999);
        await Promise.all([requestSync(), requestSync()]);
        await expect(prepareMeshRequest()).rejects.toThrow('reconnecting');
        expect(attempts).toBe(1);
        expect(backend.calls).toHaveLength(0);
        expect(getRuntimeStatus().sessionExpired).toBe(false);
        await vi.advanceTimersByTimeAsync(5_001);
        expect(attempts).toBe(2);
        expect(backend.calls[0]?.path).toBe('/v1/session/refresh');
        expect(getRuntimeStatus().auth.enrollmentId).toBe(enrollmentId);
        expect(getRuntimeStatus().sessionExpired).toBe(false);
        expect(Date.parse(getRuntimeStatus().auth.expiresAt!)).toBeGreaterThan(Date.now());
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('retries a lost refresh response silently without sending the expired token', async () => {
    const backend = fakeBackend({ accessTtlMs: 0 });
    const fetchFn = backend.fetchFn;
    let attempts = 0;
    backend.fetchFn = async (input, init) => {
      if (String(input).endsWith('/session/refresh') && ++attempts === 1) {
        throw new Error('offline');
      }
      return fetchFn(input, init);
    };
    await enrollTestSession(mkdtempSync(join(tmpdir(), 'sync-runtime-')), backend);
    const enrollmentId = getRuntimeStatus().auth.enrollmentId;
    expect(enrollmentId).toBeTruthy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      backend.calls.length = 0;
      enableSync();
      await requestSync();
      await Promise.all([requestSync(), requestSync()]);
      expect(attempts).toBe(1);
      expect(backend.calls).toHaveLength(0);
      expect(getRuntimeStatus().sessionExpired).toBe(false);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(attempts).toBe(2);
      expect(backend.calls[0]?.path).toBe('/v1/session/refresh');
      expect(getRuntimeStatus().auth.enrollmentId).toBe(enrollmentId);
      expect(getRuntimeStatus().sessionExpired).toBe(false);
      expect(Date.parse(getRuntimeStatus().auth.expiresAt!)).toBeGreaterThan(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });

  it('issues a pairing code against the signed-in account', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    await enrollWithEnrollmentCode(minted.code);

    const issued = await issueEnrollmentCode();
    expect(issued.accountId).toBe('account-1');
    expect(
      backend.calls.some(
        (call) =>
          call.path === '/v1/enrollment-codes' &&
          call.authorization?.startsWith('Bearer at-') === true,
      ),
    ).toBe(true);
  });

  it('persists an E2E pairing secret while the backend is paused', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    const pairing = encodePairingPayload({
      enrollmentCode: minted.code,
      pairingNonce: 'b'.repeat(16),
      pairingSecret: 'a'.repeat(64),
    });
    expect(pairing).not.toBeNull();

    await enrollWithEnrollmentCode(pairing!);
    // Enrollment is intentionally still paused, but the reviewed session
    // scope is sufficient to wrap the one-time secret locally. This keeps a
    // restart between enrollment and the Sync opt-in from losing the key.
    expect(
      db.prepare("SELECT role FROM sync_pairing WHERE nonce = 'bbbbbbbbbbbbbbbb'").get(),
    ).toEqual({ role: 'redeemer' });

    // Recreate the runtime from the same persisted session. No plaintext
    // pairing secret is needed after the first call above.
    resetSyncRuntimeForTests();
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    expect(
      db.prepare("SELECT role FROM sync_pairing WHERE nonce = 'bbbbbbbbbbbbbbbb'").get(),
    ).toEqual({ role: 'redeemer' });

    enableSync();
    expect(
      db.prepare("SELECT role FROM sync_pairing WHERE nonce = 'bbbbbbbbbbbbbbbb'").get(),
    ).toEqual({ role: 'redeemer' });
  });

  it('opens the WorkOS verification link and enrolls without a loopback callback', async () => {
    const backend = fakeBackend({ workosDeviceCode: 'private-device-code' });
    const openExternal = vi.fn(async () => undefined);
    const listenLoopback = vi.fn(async () => {
      throw new Error('WorkOS sign-in attempted to bind a loopback listener');
    });
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), {
      fetchFn: workosFetch(backend),
      openExternal,
      listenLoopback,
    });
    pinBackend({
      baseUrl: 'https://backend.example.test/',
      descriptor: { ...workosDescriptorFixture(), authModes: ['oidc-pkce', 'workos-device'] },
    });

    await expect(signInWithBrowser('Studio Mac')).resolves.toMatchObject({
      state: 'signed-in',
      accountId: 'workos-account-1',
    });
    expect(backend.calls.find((call) => call.path === '/v1/enroll')?.params).toEqual({
      displayName: 'Studio Mac',
    });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(WORKOS_BROWSER_SIGN_IN_URL);
    expect(listenLoopback).not.toHaveBeenCalled();
    expect(getRuntimeStatus().syncEnabled).toBe(false);
  });

  it('silently rotates a rejected access token even before its advertised expiry', async () => {
    const backend = fakeBackend();
    await enrollTestSession(mkdtempSync(join(tmpdir(), 'sync-runtime-')), backend);
    const enrollmentId = getRuntimeStatus().auth.enrollmentId!;
    backend.expireAccessTokens();
    enableSync();
    await vi.waitFor(() => expect(backend.sessions.get(enrollmentId)?.generation).toBe(2));
    await expect(listDevices()).resolves.toBeDefined();
    expect(getRuntimeStatus()).toMatchObject({ sessionExpired: false, syncEnabled: true });
    backend.expireAccessTokens();
    await expect(requestSync()).rejects.toThrow();
    expect(backend.calls.filter((call) => call.path === '/v1/session/refresh')).toHaveLength(1);
  });

  it('resumes the same active account after WorkOS reauthentication without losing local work', async () => {
    const backend = fakeBackend({ workosDeviceCode: 'private-device-code' });
    const openExternal = vi.fn(async (): Promise<void> => undefined);
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), {
      fetchFn: workosFetch(backend),
      openExternal,
      createSocket: fakeSocketFactory().createSocket,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: workosDescriptorFixture() });
    const first = await signInWithBrowser();
    const changed = vi.fn();
    const stopViews = onMeshViewsChanged(changed);
    backend.sessions.delete(first.enrollmentId!);
    enableSync();
    const scope = activeSyncScope()!;
    const queued = listOutboxRows(scope);
    expect(queued.length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(getRuntimeStatus().sessionExpired).toBe(true));
    stopViews();
    // An unknown enrollment on a legacy backend may have been revoked.
    // Keep the queue, but do not preserve an unverified recovery code.
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ reset: true }));
    expect(changed).not.toHaveBeenCalledWith(expect.objectContaining({ sessionExpired: true }));
    expect(listOutboxRows(scope)).toEqual(queued);
    expect(openExternal).toHaveBeenCalledTimes(1);
    const recovered = await signInWithBrowser();
    expect(recovered.accountId).toBe(first.accountId);
    expect(recovered.enrollmentId).not.toBe(first.enrollmentId);
    expect(activeSyncScope()).toEqual(scope);
    expect(getRuntimeStatus()).toMatchObject({ sessionExpired: false, syncEnabled: true });
    await expect(listDevices()).resolves.toBeDefined();
  });

  it('can cancel WorkOS browser sign-in and retry without writing the cancelled session', async () => {
    const backend = fakeBackend({ workosDeviceCode: 'private-device-code' });
    const openExternal = vi.fn(async (): Promise<void> => undefined);
    openExternal.mockImplementationOnce(async () => cancelSyncSignIn());
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), {
      fetchFn: workosFetch(backend),
      openExternal,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: workosDescriptorFixture() });

    await expect(signInWithBrowser()).rejects.toThrow('Sign-in cancelled.');
    expect(getRuntimeStatus().auth.state).toBe('signed-out');
    expect(backend.calls.some((call) => call.path === '/v1/enroll')).toBe(false);
    await expect(signInWithBrowser()).resolves.toMatchObject({ state: 'signed-in' });
  });

  it('discards a WorkOS enrollment that returns after re-reviewing a different backend endpoint', async () => {
    const backend = fakeBackend({ workosDeviceCode: 'private-device-code' });
    const fetchWorkOS = workosFetch(backend);
    const enrollStarted = Promise.withResolvers<void>();
    const finishEnroll = Promise.withResolvers<void>();
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), {
      fetchFn: async (input, init) => {
        const response = await fetchWorkOS(input, init);
        if (new URL(String(input)).pathname === '/v1/enroll') {
          enrollStarted.resolve();
          await finishEnroll.promise;
        }
        return response;
      },
    });
    const descriptor = workosDescriptorFixture();
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor });
    const signing = signInWithBrowser();
    await enrollStarted.promise;
    const moved = pinBackend({ baseUrl: 'https://moved.example.test/', descriptor });
    expect(moved.identityReviewRequired).toBe(true);
    resolveBackendIdentityReview(moved.id);
    finishEnroll.resolve();

    await expect(signing).rejects.toThrow('Sign-in cancelled.');
    expect(getRuntimeStatus().auth.state).toBe('signed-out');
  });

  it('completes browser OIDC sign-in through the loopback callback', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    let capturedUrl = '';
    const callback: { deliver?: (cb: { state: string; authorizationCode: string }) => void } = {};
    initSyncRuntime(dir, {
      fetchFn: backend.fetchFn,
      openExternal: async (url) => {
        capturedUrl = url;
      },
      listenLoopback: async () => ({
        redirectUri: 'http://127.0.0.1:54321/callback',
        waitForCallback: () =>
          new Promise((resolve) => {
            callback.deliver = resolve;
          }),
        close: () => undefined,
      }),
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });

    const signing = signInWithBrowser();
    await vi.waitFor(() => {
      expect(capturedUrl).toContain('/authorize?');
      expect(callback.deliver).toBeTruthy();
    });
    const state = new URL(capturedUrl).searchParams.get('state') ?? '';
    callback.deliver?.({ state, authorizationCode: 'oidc-code-1' });
    const snapshot = await signing;
    expect(snapshot.state).toBe('signed-in');
    expect(snapshot.accountId).toBe('oidc-account-1');
    const enroll = backend.calls.find((c) => c.path === '/v1/enroll');
    expect(enroll).toBeTruthy();
  });

  it('fences a cancelled late enroll without initializing crypto or cancelling a retry', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    const callbackDeliveries: Array<
      (callback: { state: string; authorizationCode: string }) => void
    > = [];
    let releaseFirstEnroll: ((response: Response) => void) | undefined;
    let firstEnrollRequest: { input: RequestInfo | URL; init?: RequestInit } | undefined;
    let notifyFirstEnrollStarted: (() => void) | undefined;
    const firstEnrollStarted = new Promise<void>((resolve) => {
      notifyFirstEnrollStarted = resolve;
    });
    const fetchFn: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = JSON.parse((init?.body as string) ?? '{}') as {
        proof?: { method?: string; authorizationCode?: string };
      };
      if (
        new URL(url).pathname === '/v1/enroll' &&
        body.proof?.method === 'oidc-pkce' &&
        body.proof.authorizationCode === 'first-code'
      ) {
        firstEnrollRequest = { input, init };
        notifyFirstEnrollStarted?.();
        return new Promise<Response>((resolve) => {
          releaseFirstEnroll = resolve;
        });
      }
      return backend.fetchFn(input, init);
    };

    initSyncRuntime(dir, {
      fetchFn,
      openExternal: async (url) => {
        openExternalCalls.push(url);
      },
      listenLoopback: async () => ({
        redirectUri: 'http://127.0.0.1:54321/callback',
        waitForCallback: () =>
          new Promise((resolve) => {
            callbackDeliveries.push(resolve);
          }),
        close: () => undefined,
      }),
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });

    const firstSignIn = signInWithBrowser();
    await vi.waitFor(() => expect(callbackDeliveries).toHaveLength(1));
    const firstState = new URL(openExternalCalls[0]!).searchParams.get('state') ?? '';
    callbackDeliveries[0]!({ state: firstState, authorizationCode: 'first-code' });
    await firstEnrollStarted;

    cancelSyncSignIn();
    const retrySignIn = signInWithBrowser();
    await vi.waitFor(() => expect(callbackDeliveries).toHaveLength(2));

    const lateResponse = await backend.fetchFn(firstEnrollRequest!.input, firstEnrollRequest!.init);
    releaseFirstEnroll?.(lateResponse);
    await expect(firstSignIn).rejects.toThrow('Sign-in cancelled.');
    expect(getRuntimeStatus().auth.state).toBe('enrolling');
    expect(
      hasAccountKey({
        backendId: 'backend-1',
        accountId: 'oidc-account-1',
        datasetEpoch: SPIKE_DATASET_EPOCH,
      }),
    ).toBe(false);

    const retryState = new URL(openExternalCalls[1]!).searchParams.get('state') ?? '';
    callbackDeliveries[1]!({ state: retryState, authorizationCode: 'second-code' });
    await expect(retrySignIn).resolves.toMatchObject({ state: 'signed-in' });
    expect(backend.calls.filter((call) => call.path === '/v1/enroll')).toHaveLength(2);
    expect(getRuntimeStatus().auth.state).toBe('signed-in');
  });

  it('revokes remotely on sign-out and never sends tokens to another backend', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    await enrollWithEnrollmentCode(minted.code);
    const status = await signOutSync();
    expect(status.auth.state).toBe('signed-out');
    expect(backend.calls.some((c) => c.path === '/v1/session/revoke')).toBe(true);
  });

  it('fences a checkpointed handoff while sign-out is waiting for revocation', async () => {
    vi.useFakeTimers();
    const reading = Promise.withResolvers<void>();
    const deliver = Promise.withResolvers<void>();
    const revoke = Promise.withResolvers<void>();
    const backend = fakeBackend({
      meshRead(operation, _, enrollment) {
        if (operation === 'handoff.get')
          return {
            handoff: {
              id: 'move',
              sessionId: 'session',
              sourceEnrollmentId: enrollment,
              sourceGeneration: 1,
              targetEnrollmentId: 'peer',
              targetGeneration: null,
              state: 'source-relinquished-and-checkpointed',
            },
          };
      },
    });
    const transport = backend.fetchFn;
    backend.fetchFn = async (input, init) => {
      if (String(input).endsWith('/v1/session/revoke')) await revoke.promise;
      const response = await transport(input, init);
      if (JSON.parse(String(init?.body ?? '{}')).operation === 'handoff.get') {
        reading.resolve();
        await deliver.promise;
      }
      return response;
    };
    try {
      vi.stubGlobal('fetch', backend.fetchFn);
      await enrollTestSession(mkdtempSync(join(tmpdir(), 'sync-runtime-')), backend);
      const enrollment = getRuntimeStatus().auth.enrollmentId!;
      db.prepare(
        `INSERT INTO mesh_session_ownership (session_id,generation,owner_enrollment_id,state,updated_at)
        VALUES ('session',1,?,'relinquished','')`,
      ).run(enrollment);
      db.prepare(
        `INSERT INTO mesh_handoff_journal
        (handoff_id,session_id,role,state,created_at,updated_at,backend_id,account_id,scope_epoch,
        source_checkpoint_json,preparation_request_json,preparation_job_id,activation_request_json,
        activation_workspace_id,activation_target_enrollment_id,activation_provider,activation_model,
        activation_permission_mode,activation_auth_mode)
        VALUES ('move','session','source','source-quiescing','','',?,?,?,?,'{}','prep','{}',
        'workspace','peer','codex','model','on-request','target-local')`,
      ).run(
        SCOPE.backendId,
        SCOPE.accountId,
        SCOPE.datasetEpoch,
        JSON.stringify({ sessionId: 'session', sourceGeneration: 1 }),
      );
      enableSync();
      await reading.promise;
      const pending = signOutSync();
      expect(getRuntimeStatus().auth.state).toBe('signed-in');
      deliver.resolve();
      await vi.advanceTimersByTimeAsync(90_000);
      expect(
        backend.calls
          .filter((call) => call.operation?.startsWith('handoff.'))
          .map((call) => call.operation),
      ).toEqual(['handoff.get']);
      expect(db.prepare('SELECT state FROM mesh_handoff_journal').get()).toEqual({
        state: 'source-quiescing',
      });
      revoke.resolve();
      await pending;
    } finally {
      deliver.resolve();
      revoke.resolve();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('fences outbound Mesh and advertisements before a pending sign-out revocation completes', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    let releaseRevoke: (() => void) | undefined;
    const revokePending = new Promise<void>((resolve) => {
      releaseRevoke = resolve;
    });
    const fetchFn: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url).pathname === '/v1/session/revoke') await revokePending;
      return backend.fetchFn(input, init);
    };
    const pools: MeshHostRuntimePool[] = [];
    const originalStart = MeshHostRuntimePool.prototype.start;
    const capturePool = vi
      .spyOn(MeshHostRuntimePool.prototype, 'start')
      .mockImplementation(function (this: MeshHostRuntimePool) {
        pools.push(this);
        originalStart.call(this);
      });
    try {
      initSyncRuntime(dir, { fetchFn });
      pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
      const minted = (await (
        await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
          body: JSON.stringify({ accountId: 'account-1' }),
        })
      ).json()) as { code: string };
      await enrollWithEnrollmentCode(minted.code);
      enableSync();
      await requestSync();
      const activePool = pools.at(-1);
      expect(activePool).toBeDefined();
      const scope = companionAdvertisementScopeKey();
      expect(meshDiscoveryScopeKey()).not.toBeNull();
      expect(scope).not.toBeNull();
      const pending = signOutSync();
      expect(getRuntimeStatus().auth.state).toBe('signed-in');
      expect(companionAdvertisementScopeKey()).toBeNull();
      expect(meshDiscoveryScopeKey()).toBeNull();
      const before = backend.calls.length;
      await expect(
        publishCompanionAdvertisement({ endpoints: [], capabilities: [] }, scope!),
      ).rejects.toThrow('scope changed');
      await expect(
        publishCompanionAdvertisement({ endpoints: [], capabilities: [] }),
      ).rejects.toThrow('scope changed');
      await expect(activePool!.request('peer', 'read.snapshot', {})).resolves.toBeNull();
      const release = activePool!.retain('peer');
      await activePool!.refresh();
      release();
      expect(
        backend.calls
          .slice(before)
          .some(
            (call) => call.path.startsWith('/v1/mesh/') || call.operation === 'device.advertise',
          ),
      ).toBe(false);
      releaseRevoke?.();
      await pending;
    } finally {
      releaseRevoke?.();
      capturePool.mockRestore();
    }
  });

  it.each([
    'create',
    'replace',
    'wrong-envelope',
    'sign-out',
    'identity-review',
    'storage-reset',
    'revoked',
    'legacy-denial',
  ] as const)(
    'finishes only an acknowledged recovery code on same-session expiry (%s)',
    async (mode) => {
      const backend = fakeBackend();
      const transport = backend.fetchFn;
      const committed = Promise.withResolvers<void>();
      const deliver = Promise.withResolvers<void>();
      const replacing = mode === 'replace' || mode === 'revoked';
      const operation = replacing ? 'security.updateRecovery' : 'security.configure';
      let acceptedId = '';
      backend.fetchFn = async (input, init) => {
        if (String(input).endsWith('/session/refresh') && acceptedId && mode !== 'legacy-denial') {
          const reason = mode === 'revoked' ? 'enrollment-revoked' : 'session-expired';
          return Response.json(
            { error: { code: 'invalid-proof', retryable: false, details: { reason } } },
            { status: 401 },
          );
        }
        const response = await transport(input, init);
        const body = JSON.parse(String(init?.body ?? '{}')) as { operation?: string };
        if (body.operation !== operation) return response;
        const receipt = (await response.json()) as {
          result: { recovery: { envelope: { recoveryId: string; ct: string } } };
        };
        acceptedId = receipt.result.recovery.envelope.recoveryId;
        committed.resolve();
        await deliver.promise;
        if (mode === 'wrong-envelope') receipt.result.recovery.envelope.ct = 'different';
        return Response.json(receipt);
      };
      try {
        await enrollTestSession(mkdtempSync(join(tmpdir(), 'sync-runtime-')), backend);
        enableSync();
        await requestSync();
        if (replacing) await setupDeviceRecovery('auto-trust-authenticated');
        const before = currentRecoveryId(SCOPE);
        const reply = replacing
          ? replaceDeviceRecovery()
          : setupDeviceRecovery('auto-trust-authenticated');
        await Promise.race([committed.promise, reply]);
        expect(acceptedId).toBeTruthy();
        expect(currentRecoveryId(SCOPE)).toBe(before);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 16 * 60_000);
        backend.sessions.clear();
        await expect(requestSync()).rejects.toThrow();
        expect(getRuntimeStatus().sessionExpired).toBe(true);
        if (mode === 'sign-out') await signOutSync();
        if (mode === 'storage-reset') onMeshCredentialStorageChanged();
        if (mode === 'identity-review')
          pinBackend({
            baseUrl: 'https://changed.example.test/',
            descriptor: oidcDescriptorFixture(),
          });
        deliver.resolve();
        if (mode === 'create' || mode === 'replace') {
          const result = await reply;
          expect(result.recoveryCode.length).toBeGreaterThan(0);
          expect(currentRecoveryId(SCOPE)).toBe(acceptedId);
        } else {
          await expect(reply).rejects.toThrow();
          expect(currentRecoveryId(SCOPE)).toBe(before);
        }
        expect(backend.calls.filter((call) => call.operation === operation)).toHaveLength(1);
      } finally {
        deliver.resolve();
        vi.useRealTimers();
      }
    },
  );

  it('flags sessionExpired when the backend rejects the refresh credential', async () => {
    // accessTtlMs 0 → the first requestSync must refresh before cycling.
    const backend = fakeBackend({ accessTtlMs: 0 });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    const snapshot = await enrollWithEnrollmentCode(minted.code);
    enableSync();
    // Another device revoked this session server-side.
    backend.sessions.delete(snapshot.enrollmentId ?? '');
    const changes = vi.fn();
    const unsubscribe = onSessionExpiryChanged(changes);
    try {
      expect(getRuntimeStatus().sessionExpired).toBe(false);
      await expect(requestSync()).rejects.toThrow();
      expect(getRuntimeStatus()).toMatchObject({ sessionExpired: true, syncEnabled: false });
      expect(changes.mock.calls).toEqual([[true]]);
      const count = backend.calls.length;
      onSystemResume();
      onAppFocus();
      await expect(requestSync()).rejects.toThrow('sign in again');
      await expect(listDevices()).rejects.toThrow();
      expect(backend.calls).toHaveLength(count);
      expect(activeSyncScope()?.accountId).toBe('account-1');
      await signOutSync();
      expect(changes.mock.calls).toEqual([[true], [false]]);
    } finally {
      unsubscribe();
    }
  });

  it('exports a redacted diagnostics bundle with local rollups and remote stats', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    await enrollWithEnrollmentCode(minted.code);
    const template = saveWorkflowTemplate({
      name: 'Diagnostic flow',
      nodes: [node('a')],
      edges: [],
    });
    bindLocalEntities(SCOPE);
    // Enrollment publishes its immutable device identity before app entities.
    expect(listOutboxRows(SCOPE).length).toBe(3);

    const bundle = await exportSyncDiagnostics();
    expect(bundle.protocol).toBe(PROTOCOL);
    expect(bundle.schemaVersion).toBeGreaterThan(0);
    expect(bundle.installationId).toBeTruthy();
    const scopeDiag = bundle.scopes.find(
      (s) => s.backendId === SCOPE.backendId && s.accountId === SCOPE.accountId,
    );
    expect(scopeDiag?.outboxByState['pending']).toBe(2);
    expect(scopeDiag?.bindingsByEntityType[ET]).toBe(1);
    expect(scopeDiag?.bindingsByEntityType[SYNC_ENTITY_SETTINGS]).toBe(1);
    expect(scopeDiag?.openConflicts).toBe(0);
    expect(bundle.remote?.historyBytes).toBe(4096);
    expect(bundle.remote?.counters['pull_total']).toBe(5);

    // Redaction: no tokens, codes, payloads, or template content anywhere.
    const raw = JSON.stringify(bundle);
    expect(raw).not.toContain('at-');
    expect(raw).not.toContain('rt-');
    expect(raw).not.toContain(minted.code);
    expect(raw).not.toContain('Diagnostic flow');
    expect(raw).not.toContain(template.id);
  });
});

/** Minimal ws-shaped fake capturing listeners so tests can emit frames. */
class FakeSocket implements BackendWebSocketLike {
  readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  closedWith: { code?: number; reason?: string } | null = null;
  sent: string[] = [];

  on(event: string, listener: (...args: unknown[]) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.emit('close', code ?? 1000, reason ?? '');
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(...args);
    }
  }
}

function fakeSocketFactory() {
  const sockets: FakeSocket[] = [];
  const connections: { url: string; headers: Record<string, string> }[] = [];
  return {
    sockets,
    connections,
    createSocket: (
      url: string,
      _protocols: string[],
      options: { headers: Record<string, string> },
    ) => {
      const socket = new FakeSocket();
      sockets.push(socket);
      connections.push({ url, headers: options.headers });
      return socket;
    },
  };
}

/** Per-operation canned answers so a real cycle can run push/scan/pull. */
function cannedSyncRpc(onCall: () => void) {
  return (async (_conn: unknown, operation: string) => {
    onCall();
    const result =
      operation === 'sync.push'
        ? { results: [] }
        : operation === 'sync.pull'
          ? { changes: [], nextCursor: '0', hasMore: false, recoveryFloor: 0 }
          : operation === 'sync.snapshot.get'
            ? {
                manifest: null,
                previousManifest: null,
                datasetEpoch: SPIKE_DATASET_EPOCH,
                keyVersion: 0,
                currentCursor: '0',
                recoveryFloor: 0,
              }
            : operation === 'sync.scan.begin'
              ? {
                  scanId: 'scan-1',
                  watermarkStart: 0,
                  resumeCursor: '0',
                  epoch: SPIKE_DATASET_EPOCH,
                }
              : operation === 'sync.scan.page'
                ? { entities: [], nextCursor: null, done: true }
                : operation === 'sync.scan.finish'
                  ? {
                      scanId: 'scan-1',
                      complete: true,
                      watermarkEnd: 0,
                      nextCursor: '0',
                      epoch: SPIKE_DATASET_EPOCH,
                    }
                  : {};
    return { result, serverTime: new Date().toISOString() };
  }) as never;
}

/** Control-plane answers for live-channel tests; sync operations use the RPC seam above. */
const liveControlFetch = (async (
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (new URL(url).pathname !== '/v1/rpc') return new Response('not found', { status: 404 });
  const body = JSON.parse((init?.body as string) ?? '{}') as {
    operation?: string;
    requestId?: string;
  };
  const result =
    body.operation === 'device.list'
      ? { devices: [] }
      : body.operation === 'security.get'
        ? {
            accountId: 'account-1',
            policy: 'require-approval',
            revision: 1,
            configured: false,
            recovery: null,
            trustState: 'trusted',
            trustSource: 'first-device',
            canConfigure: true,
            bootstrapEnrollmentId: 'spike-enrollment',
            requiresRecovery: false,
            recentEvents: [],
          }
        : {};
  return Response.json({
    requestId: body.requestId ?? 'test-request',
    serverTime: new Date().toISOString(),
    result,
  });
}) as typeof fetch;

describe('live channel', () => {
  beforeEach(() => {
    // Fire-and-forget cycles kicked by enableSync must not hit real DNS.
    setSyncRuntimeRpcForTests(cannedSyncRpc(() => undefined));
  });
  afterEach(() => {
    setSyncRuntimeRpcForTests(undefined);
  });

  it('resumes visible reads after enable even when the live socket never opens', () => {
    const factory = fakeSocketFactory();
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), {
      devSpikeEnabled: true,
      createSocket: factory.createSocket,
      fetchFn: liveControlFetch,
    });
    pinTestBackend();
    spikeEnroll({ accountId: 'account-1' });
    const changes: string[] = [];
    const stop = onMeshViewsChanged((change) =>
      changes.push(...(change.reset ? ['reset'] : change.areas)),
    );
    try {
      enableSync();
      expect(changes[0]).toBe('reset');
      expect(changes.slice(1)).toEqual(expect.arrayContaining(['devices', 'jobs', 'handoffs']));
      expect(getRuntimeStatus().connectionState).toBe('connecting');
    } finally {
      stop();
    }
  });

  it('opens the socket with the session bearer and flips to live on hello', async () => {
    const factory = fakeSocketFactory();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      devSpikeEnabled: true,
      createSocket: factory.createSocket,
      fetchFn: liveControlFetch,
    });
    pinTestBackend();
    spikeEnroll({ accountId: 'account-1' });
    enableSync();

    expect(factory.sockets).toHaveLength(1);
    expect(factory.connections[0]?.url).toContain('/v1/connect');
    expect(factory.connections[0]?.headers.Authorization).toMatch(/^Bearer /);
    expect(getRuntimeStatus().connectionState).toBe('connecting');

    factory.sockets[0]?.emit(
      'message',
      JSON.stringify({ type: 'hello', version: 1, id: 'h1', enrollmentId: 'e' }),
    );
    expect(getRuntimeStatus().connectionState).toBe('live');
  });

  it('drives sync on invalidation and reserves host discovery for route and availability hints', async () => {
    const factory = fakeSocketFactory();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      devSpikeEnabled: true,
      createSocket: factory.createSocket,
      fetchFn: liveControlFetch,
    });
    pinTestBackend();
    spikeEnroll({ accountId: 'account-1' });
    let calls = 0;
    setSyncRuntimeRpcForTests(cannedSyncRpc(() => (calls += 1)));
    enableSync();
    await vi.waitFor(() => {
      expect(getRuntimeStatus().lastError).toBeNull();
      expect(calls).toBeGreaterThan(0);
    });
    const before = calls;
    const refresh = vi.spyOn(MeshHostRuntimePool.prototype, 'refresh');
    try {
      const emit = (frame: Record<string, unknown>) =>
        factory.sockets[0]?.emit('message', JSON.stringify({ version: 1, ...frame }));
      emit({ type: 'sync.invalidate', id: 'i1' });
      await vi.waitFor(() => expect(calls).toBeGreaterThan(before));
      emit({ type: 'job.available', id: 'j1', jobId: 'job1' });
      expect(refresh).not.toHaveBeenCalled();
      emit({ type: 'machine.routes-changed', id: 'm1', enrollmentId: 'peer' });
      expect(refresh).toHaveBeenCalledTimes(1);
      emit({ type: 'worker.available', id: 'w1', enrollmentId: 'peer', incarnation: 'worker1' });
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      refresh.mockRestore();
    }
  });

  it('keeps a rejected observation from redialing Sync and replaying every other chat', async () => {
    vi.useFakeTimers();
    const factory = fakeSocketFactory();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    vi.stubGlobal('fetch', liveControlFetch);
    try {
      initSyncRuntime(dir, {
        devSpikeEnabled: true,
        createSocket: factory.createSocket,
        fetchFn: liveControlFetch,
      });
      pinTestBackend();
      spikeEnroll({ accountId: 'account-1' });
      enableSync();
      const socket = factory.sockets[0]!;
      const emit = (frame: Record<string, unknown>) =>
        socket.emit('message', JSON.stringify({ version: 1, ...frame }));
      emit({ type: 'hello', id: 'hello', enrollmentId: 'e' });
      const offMissing = observeAttemptActivity('missing-attempt', () => undefined);
      const activity = vi.fn();
      const offActive = observeAttemptActivity('active-attempt', activity);
      const sent = () => socket.sent.map((s) => JSON.parse(s));
      const rejected = sent().find((f) => f.type === 'subscribe');
      expect(rejected).toBeDefined();
      emit({
        type: 'error',
        id: rejected.id,
        code: 'not-found',
        message: 'scope',
        retryable: false,
      });
      expect(socket.closedWith).toBeNull();
      expect(getRuntimeStatus().connectionState).toBe('live');
      emit({
        type: 'activity',
        id: 'output',
        attemptId: 'active-attempt',
        generation: 1,
        streamId: 'stdout',
        sequence: 1,
        payload: { kind: 'stdout', text: 'live', byteLength: 4, truncated: false },
      });
      expect(activity).toHaveBeenCalledWith(expect.objectContaining({ text: 'live' }));
      await vi.advanceTimersByTimeAsync(61_000);
      expect(factory.sockets).toHaveLength(1);
      expect(
        sent()
          .filter((f) => f.type === 'subscribe')
          .map((f) => f.scope),
      ).toEqual(['missing-attempt', 'active-attempt', 'active-attempt']);
      offActive();
      offMissing();
      // Connection-wide failures still close the socket.
      emit({
        type: 'error',
        id: 'session',
        code: 'unauthenticated',
        message: 'expired',
        retryable: false,
      });
      expect(socket.closedWith?.code).toBe(1008);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('backs off repeated hello and close cycles, then recovers quickly after a stable socket', async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      const factory = fakeSocketFactory();
      const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
      initSyncRuntime(dir, {
        devSpikeEnabled: true,
        createSocket: factory.createSocket,
        fetchFn: liveControlFetch,
      });
      pinTestBackend();
      spikeEnroll({ accountId: 'account-1' });
      enableSync();
      const hello = () =>
        factory.sockets
          .at(-1)!
          .emit(
            'message',
            JSON.stringify({ type: 'hello', version: 1, id: 'h', enrollmentId: 'e' }),
          );
      for (const delay of [500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000]) {
        const before = factory.sockets.length;
        hello();
        factory.sockets.at(-1)!.emit('close', 1006, 'lost');
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(factory.sockets).toHaveLength(before);
        await vi.advanceTimersByTimeAsync(1);
        expect(factory.sockets).toHaveLength(before + 1);
      }
      hello();
      await vi.advanceTimersByTimeAsync(30_000);
      const before = factory.sockets.length;
      factory.sockets.at(-1)!.emit('close', 1006, 'lost');
      await vi.advanceTimersByTimeAsync(500);
      expect(factory.sockets).toHaveLength(before + 1);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('reconnects with jittered backoff after the socket closes', async () => {
    vi.useFakeTimers();
    try {
      const factory = fakeSocketFactory();
      const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
      initSyncRuntime(dir, {
        devSpikeEnabled: true,
        createSocket: factory.createSocket,
        fetchFn: liveControlFetch,
      });
      pinTestBackend();
      spikeEnroll({ accountId: 'account-1' });
      enableSync();
      expect(factory.sockets).toHaveLength(1);

      factory.sockets[0]?.emit('close', 1006, 'lost');
      expect(getRuntimeStatus().connectionState).toBe('offline');
      await vi.advanceTimersByTimeAsync(35_000);
      expect(factory.sockets.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tears the channel down on sign-out and does not reconnect', async () => {
    vi.useFakeTimers();
    try {
      const factory = fakeSocketFactory();
      const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
      initSyncRuntime(dir, {
        devSpikeEnabled: true,
        createSocket: factory.createSocket,
        fetchFn: liveControlFetch,
      });
      pinTestBackend();
      spikeEnroll({ accountId: 'account-1' });
      enableSync();
      expect(factory.sockets).toHaveLength(1);
      await signOutSync();
      expect(factory.sockets[0]?.closedWith).not.toBeNull();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(factory.sockets).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps broker authorization until the daemon releases its endpoint on shutdown', async () => {
    const fetchFn = vi.fn(liveControlFetch);
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-')), {
      devSpikeEnabled: true,
      createSocket: fakeSocketFactory().createSocket,
      fetchFn,
    });
    pinTestBackend();
    spikeEnroll({ accountId: 'account-1' });
    enableSync();
    stopSyncRuntimeForOneShot();
    await stopManagedEndpointForHost({ machineId: 'host-a', endpointGeneration: 'generation' });
    expect(fetchFn).toHaveBeenCalledWith(
      'https://backend.example.test/v1/mesh/hosts/host-a/endpoint',
      expect.objectContaining({
        body: JSON.stringify({ action: 'release', endpointGeneration: 'generation' }),
      }),
    );
  });

  it('runs a bounded one-shot identity refresh and leaves the session for run', async () => {
    const factory = fakeSocketFactory();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      devSpikeEnabled: true,
      createSocket: factory.createSocket,
      fetchFn: liveControlFetch,
    });
    pinTestBackend();
    spikeEnroll({ accountId: 'account-1' });
    enableSync();

    await refreshDeviceIdentitiesForOneShot();

    expect(getRuntimeStatus().auth.state).toBe('signed-in');
    expect(getRuntimeStatus().syncEnabled).toBe(true);
    expect(factory.sockets[0]?.closedWith).not.toBeNull();
    stopSyncRuntimeForOneShot();
  });
});

describe('hosted entitlement (BILL-05)', () => {
  it('rejects a direct Mezair Cloud Agent resume while the flag is off', async () => {
    const previous = process.env['MEZAIR_CLOUD_AGENTS_ENABLED'];
    delete process.env['MEZAIR_CLOUD_AGENTS_ENABLED'];
    try {
      await expect(resumeCloudEnvironment('existing-environment')).rejects.toThrow(
        'Mezair Cloud Agents are unavailable',
      );
    } finally {
      if (previous === undefined) delete process.env['MEZAIR_CLOUD_AGENTS_ENABLED'];
      else process.env['MEZAIR_CLOUD_AGENTS_ENABLED'] = previous;
    }
  });

  const RESTRICTED_ENTITLEMENT = {
    state: 'restricted',
    source: 'none',
    planKey: null,
    fundedBy: 'none',
    organizationId: null,
    capabilities: { syncWrite: false, meshSubmit: false },
    limits: { devices: 5, artifactBytes: 0, historyBytes: 0 },
    previewEndsAt: '2026-11-01T00:00:00Z',
    accessUntil: null,
    graceUntil: null,
    checkedAt: '2026-09-11T10:00:00Z',
    revision: 7,
    reason: 'account-deleted',
  };
  const PREVIEW_ENTITLEMENT = {
    state: 'preview',
    source: 'preview',
    planKey: 'hosted-preview',
    fundedBy: 'preview',
    organizationId: null,
    capabilities: { syncWrite: true, meshSubmit: true },
    limits: { devices: 5, artifactBytes: 1048576, historyBytes: 67108864 },
    previewEndsAt: '2026-11-01T00:00:00Z',
    accessUntil: '2026-11-01T00:00:00Z',
    graceUntil: null,
    checkedAt: '2026-09-11T10:00:00Z',
    revision: 2,
    reason: 'preview',
  };

  async function enrollOn(backend: ReturnType<typeof fakeBackend>) {
    const minted = (await (
      await backend.fetchFn('https://backend.example.test/v1/enrollment-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-token' },
        body: JSON.stringify({ accountId: 'account-1' }),
      })
    ).json()) as { code: string };
    const snapshot = await enrollWithEnrollmentCode(minted.code);
    // These scenarios model an established device: provisioned keys require a
    // completed pull, which a fresh enrollment has not done yet.
    updateSyncState(SCOPE, { lastPullAt: new Date().toISOString() });
    return snapshot;
  }

  function rpcOps(backend: ReturnType<typeof fakeBackend>): string[] {
    return backend.calls.map((c) => c.operation).filter((op): op is string => op !== null);
  }

  it('persists the session.describe entitlement and exposes it on runtime status', async () => {
    const backend = fakeBackend({ entitlement: PREVIEW_ENTITLEMENT });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      fetchFn: backend.fetchFn,
      createSocket: fakeSocketFactory().createSocket,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    await enrollOn(backend);
    enableSync(); // hosted rides status only for the active scope

    const hosted = await refreshHostedEntitlement();
    expect(hosted?.state).toBe('preview');
    expect(hosted?.restricted).toBe(false);
    expect(hosted?.planKey).toBe('hosted-preview');
    expect(hosted?.fundedBy).toBe('preview');
    expect(hosted?.deviceLimit).toBe(5);
    expect(hosted?.previewEndsAt).toBe('2026-11-01T00:00:00Z');
    expect(getRuntimeStatus().hosted).toEqual(hosted);
    const row = getSyncEntitlement('backend-1', 'account-1');
    expect(row?.revision).toBe(2);
    expect(row?.reason).toBe('preview');
  });

  it('accepts the free entitlement without a plan, funding source or expiry', async () => {
    const backend = fakeBackend({
      entitlement: {
        ...PREVIEW_ENTITLEMENT,
        state: 'active',
        source: 'none',
        planKey: null,
        fundedBy: 'none',
        accessUntil: null,
        reason: 'free',
      },
    });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      fetchFn: backend.fetchFn,
      createSocket: fakeSocketFactory().createSocket,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    await enrollOn(backend);
    enableSync();
    const hosted = await refreshHostedEntitlement();
    expect(hosted).toMatchObject({
      state: 'active',
      source: 'none',
      planKey: null,
      fundedBy: 'none',
      accessUntil: null,
      reason: 'free',
      restricted: false,
    });
  });

  it('shows the account-specific fair-use notice with its effective date in hosted status', async () => {
    const fairUseNotice: SyncFairUseStatus = {
      status: 'notice',
      usage: { historyBytes: 4096, artifactBytes: 1024 },
      notice: {
        code: 'storage-usage',
        message: 'Please reduce retained storage before the stated date.',
        noticeAt: '2026-09-11T10:00:00.000Z',
        restrictAt: '2026-09-18T10:00:00.000Z',
        emergency: false,
      },
    };
    const options: {
      entitlement?: Record<string, unknown>;
      fairUse?: SyncFairUseStatus;
    } = { entitlement: PREVIEW_ENTITLEMENT, fairUse: fairUseNotice };
    const backend = fakeBackend(options);
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      fetchFn: backend.fetchFn,
      createSocket: fakeSocketFactory().createSocket,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    await enrollOn(backend);
    enableSync();

    const hosted = await refreshHostedEntitlement();
    expect(hosted?.fairUse).toEqual(fairUseNotice);
    expect(getRuntimeStatus().hosted?.fairUse).toEqual(fairUseNotice);

    options.fairUse = {
      status: 'restricted',
      usage: fairUseNotice.usage,
      notice: fairUseNotice.notice,
    };
    const restricted = await refreshHostedEntitlement();
    expect(restricted?.fairUse?.status).toBe('restricted');
    expect(restricted?.fairUse?.notice?.restrictAt).toBe(fairUseNotice.notice?.restrictAt);
  });

  it('does not surface a failed request from a stale sync cycle in the next runtime', async () => {
    const backend = fakeBackend();
    let resolveDeviceListStarted!: () => void;
    const deviceListStarted = new Promise<void>((resolve) => {
      resolveDeviceListStarted = resolve;
    });
    let rejectDeviceList!: (reason: Error) => void;
    let shouldHoldDeviceList = false;
    let heldDeviceList = false;
    const fetchFn: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = JSON.parse((init?.body as string) ?? '{}') as { operation?: string };
      if (
        new URL(url).pathname === '/v1/rpc' &&
        body.operation === 'device.list' &&
        shouldHoldDeviceList &&
        !heldDeviceList
      ) {
        heldDeviceList = true;
        return new Promise<Response>((_resolve, reject) => {
          rejectDeviceList = reject;
          resolveDeviceListStarted();
        });
      }
      return backend.fetchFn(input, init);
    };
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      fetchFn,
      createSocket: fakeSocketFactory().createSocket,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    await enrollOn(backend);

    // enableSync starts a background cycle; hold its first account RPC while the
    // runtime is reset, then make the old request fail.
    shouldHoldDeviceList = true;
    enableSync();
    await deviceListStarted;
    resetSyncRuntimeForTests();
    initSyncRuntime(mkdtempSync(join(tmpdir(), 'sync-runtime-next-')), {
      fetchFn: fakeBackend().fetchFn,
    });
    rejectDeviceList(new Error('stale device roster failed'));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(getRuntimeStatus().lastError).toBeNull();
  });

  it('clears a stale hosted row when session.describe omits entitlement (self-host)', async () => {
    const backend = fakeBackend();
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, { fetchFn: backend.fetchFn });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    await enrollOn(backend);

    upsertSyncEntitlement({
      backendId: 'backend-1',
      accountId: 'account-1',
      state: 'restricted',
      source: 'none',
      planKey: null,
      fundedBy: 'none',
      organizationId: null,
      deviceLimit: 5,
      previewEndsAt: null,
      accessUntil: null,
      graceUntil: null,
      checkedAt: '2026-09-11T10:00:00Z',
      revision: 7,
      reason: 'account-paused',
      restricted: true,
    });
    const hosted = await refreshHostedEntitlement();
    expect(hosted).toBeNull();
    expect(getSyncEntitlement('backend-1', 'account-1')).toBeNull();
    expect(getRuntimeStatus().hosted).toBeNull();
  });

  it('an account lifecycle restriction pauses writes while pulls keep running', async () => {
    const backend = fakeBackend({ entitlement: RESTRICTED_ENTITLEMENT });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      fetchFn: backend.fetchFn,
      createSocket: fakeSocketFactory().createSocket,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    await enrollOn(backend);
    enableSync();
    await refreshHostedEntitlement(); // deterministic restricted row

    backend.calls.length = 0;
    await requestSync();
    const ops = rpcOps(backend);
    expect(ops).not.toContain('sync.push');
    expect(ops).not.toContain('sync.scan.begin');
    expect(ops).toContain('sync.pull');
    expect(getRuntimeStatus().lastError).toBeNull();
    // Outbox rows stay queued — nothing was dispatched or dropped.
    expect(listOutboxRows(SCOPE).length).toBeGreaterThan(0);
  });

  it('un-gates the next cycle once session.describe reports access restored', async () => {
    const options: { entitlement?: Record<string, unknown> } = {
      entitlement: RESTRICTED_ENTITLEMENT,
    };
    const backend = fakeBackend(options);
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      fetchFn: backend.fetchFn,
      createSocket: fakeSocketFactory().createSocket,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    await enrollOn(backend);
    enableSync();
    await refreshHostedEntitlement();

    options.entitlement = PREVIEW_ENTITLEMENT;
    const hosted = await refreshHostedEntitlement();
    expect(hosted?.restricted).toBe(false);

    backend.calls.length = 0;
    await requestSync();
    expect(rpcOps(backend)).toContain('sync.push');
  });

  it('onAppFocus re-reads hosted access once the throttle window passes', async () => {
    const backend = fakeBackend({ entitlement: PREVIEW_ENTITLEMENT });
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {
      fetchFn: backend.fetchFn,
      createSocket: fakeSocketFactory().createSocket,
    });
    pinBackend({ baseUrl: 'https://backend.example.test/', descriptor: oidcDescriptorFixture() });
    await enrollOn(backend);
    enableSync();

    let describes = 0;
    vi.useFakeTimers();
    try {
      await vi.advanceTimersByTimeAsync(61_000);
      describes = backend.calls.filter((c) => c.operation === 'session.describe').length;
      clearSyncEntitlement('backend-1', 'account-1');
      onAppFocus();
      await Promise.all([refreshHostedEntitlement(true), refreshHostedEntitlement(true)]);
      await vi.advanceTimersByTimeAsync(0);
      await refreshHostedEntitlement(true);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => {
      expect(backend.calls.filter((c) => c.operation === 'session.describe').length).toBe(
        describes + 1,
      );
    });
    await vi.waitFor(() => {
      expect(getSyncEntitlement('backend-1', 'account-1')?.state).toBe('preview');
    });
  });

  it('opens only the fixed hosted account URL in the system browser', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-runtime-'));
    initSyncRuntime(dir, {});
    await openHostedAccountPage();
    expect(openExternalCalls).toEqual(['https://mezair.dev/account']);
  });

  it('accepts an HTTPS hosted account override in packaged and development builds', () => {
    expect(resolveHostedAccountUrl('https://localhost:3000/account', true)).toBe(
      'https://localhost:3000/account',
    );
    expect(resolveHostedAccountUrl('https://account.example.test/settings', false)).toBe(
      'https://account.example.test/settings',
    );
  });

  it('accepts loopback HTTP only for unpackaged development', () => {
    expect(resolveHostedAccountUrl('http://localhost:3000/account', false)).toBe(
      'http://localhost:3000/account',
    );
    expect(resolveHostedAccountUrl('http://127.0.0.1:3000/account', true)).toBe(
      'https://mezair.dev/account',
    );
  });

  it('falls back for unsafe hosted account overrides', () => {
    for (const value of [
      'http://evil.example/account',
      'javascript:alert(1)',
      'data:text/html,hello',
      'file:///etc/passwd',
      'ftp://localhost/account',
      'https://user:password@mezair.dev/account',
    ]) {
      expect(resolveHostedAccountUrl(value, false)).toBe('https://mezair.dev/account');
    }
  });
});
