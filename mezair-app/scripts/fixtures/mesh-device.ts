// One actual Desktop service stack per child, with the daemon Electron shim.
// The parent supplies only disposable data and a loopback Worker.
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { updateSyncState } from '../../src/main/services/sync-persistence.service';
import { SyncEngineError } from '../../src/main/services/sync-engine.service';
import { join } from 'node:path';
import { getDb, initDatabase } from '../../src/main/db/database';
import { configureSecretVault } from '../../src/main/services/auth.service';
import {
  type BackendWebSocketLike,
  type WebSocketFactory,
  discover,
} from '../../src/main/services/sync-backend-client.service';
import { pinBackend } from '../../src/main/services/sync-backend.service';
import {
  activeSyncScope,
  approveDeviceTrust,
  deviceVerificationCode,
  enableSync,
  enrollWithEnrollmentCode,
  listCloudEnvironments,
  getManagedEnvironmentLimits,
  getDeviceSecurityStatus,
  getMeshJob,
  getRuntimeStatus,
  initSyncRuntime,
  requestSync,
  onWorkspaceSyncSelectionChanged,
  revokeDevice,
  setMeshWorkerOptIn,
  setupDeviceRecovery,
  stopSyncRuntimeForOneShot,
} from '../../src/main/services/sync-runtime.service';
import { updateSettings } from '../../src/main/services/settings.service';
import {
  createRemoteChat,
  endRemoteChat,
  getRemoteChat,
  sendRemoteChat,
  remoteChatTick,
} from '../../src/main/services/remote-chat.service';
import {
  createWorkspace,
  listWorkspaces,
  listWorkspaceRepoDefinitions,
  mapWorkspaceRepoToCheckout,
} from '../../src/main/services/workspace.service';
import { getMeshWorkerStatus, submitSealedJob } from '../../src/main/services/mesh-worker.service';

const data = process.env.MEZAIR_DATA_DIR!;
const origin = process.env.MEZAIR_FIXTURE_ORIGIN!;
if (!data || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  throw new Error('Missing test environment');
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (new URL(input instanceof Request ? input.url : input).origin !== origin) {
    throw new Error('Unexpected external request');
  }
  return nativeFetch(input, { ...init, redirect: 'error' });
};

const frames: string[] = [];
const createSocket: WebSocketFactory = (url, protocols, options) => {
  if (new URL(url).origin !== origin.replace('http:', 'ws:')) throw new Error('Unexpected socket');
  const { WebSocket } = createRequire(import.meta.url)('ws') as {
    WebSocket: new (...args: Parameters<WebSocketFactory>) => BackendWebSocketLike;
  };
  const socket = new WebSocket(url, protocols, options);
  return {
    on: (event, listen) => socket.on(event, listen),
    close: (code, reason) => socket.close(code, reason),
    send: (raw) => {
      frames.push(raw);
      socket.send(raw);
    },
  };
};

function addCheckout(): string {
  const id = randomUUID();
  getDb()
    .prepare(
      "INSERT INTO repos (id, name, path, remote_url) VALUES (?, 'fixture', ?, 'ssh://fixture.invalid/fixture.git')",
    )
    .run(id, join(data, 'checkout'));
  return id;
}

// Startup also kicks a sync cycle. Respect a concurrent cycle's bounded
// retry window without repeating any enrollment, approval or submission.
async function synchronize(): Promise<void> {
  for (let retry = 0; ; retry++) {
    try {
      return await requestSync();
    } catch (error) {
      if (!(error instanceof SyncEngineError) || error.code !== 'backoff' || retry >= 2)
        throw error;
      await wait(Math.min(2500, error.retryAfterMs ?? 1000) + 10);
    }
  }
}

async function run(command: string, args: Record<string, string>) {
  switch (command) {
    case 'enroll': {
      initDatabase();
      await configureSecretVault({
        mode: 'passphrase',
        passphrase: randomBytes(32).toString('hex'),
      });
      initSyncRuntime(data, { createSocket });
      const { baseUrl, descriptor } = await discover(origin, { allowLoopbackHttp: true });
      pinBackend({ baseUrl, descriptor });
      const session = await enrollWithEnrollmentCode(args.code);
      return session.enrollmentId;
    }
    case 'setup':
      return (await setupDeviceRecovery('require-approval')).recoveryCode;
    case 'enable':
      enableSync();
      return synchronize();
    case 'rescan':
      updateSyncState(activeSyncScope()!, { resetRequired: true });
      return synchronize();
    case 'sync':
      await synchronize();
      return getRuntimeStatus().lastError;
    case 'frames':
      return frames;
    case 'security': {
      const { trustState, hasAccountKey, configured } = await getDeviceSecurityStatus();
      return { trustState, hasAccountKey, configured };
    }
    case 'verify':
      return deviceVerificationCode(args.peer).code;
    case 'approve':
      return approveDeviceTrust(args.peer, args.code);
    case 'create': {
      const workspace = createWorkspace({
        name: args.shared,
        syncSelected: true,
        repoIds: [addCheckout()],
      });
      onWorkspaceSyncSelectionChanged(workspace.id, true);
      createWorkspace({ name: args.local, syncSelected: false });
      return synchronize();
    }
    case 'map': {
      const workspace = listWorkspaces().find((entry) => entry.name === args.shared)!;
      const [definition] = listWorkspaceRepoDefinitions(workspace.id);
      if (!definition || definition.mappedRepoId) throw new Error('Expected a portable repository');
      const repoId = addCheckout();
      mapWorkspaceRepoToCheckout(workspace.id, definition.portableId, repoId, 'mesh-worker');
      if (getDb().prepare('SELECT 1 FROM repo_index_jobs WHERE repo_id = ?').get(repoId))
        throw new Error('The worker scheduled unrelated background indexing');
      return;
    }
    case 'chat': {
      const workspace = listWorkspaces().find((entry) => entry.name === args.shared)!;
      updateSettings({ openaiApiKey: args.key });
      const chat = await createRemoteChat({
        workspaceId: workspace.id,
        target: 'device',
        targetEnrollmentId: args.peer,
        permissionMode: 'read-only',
        provider: 'codex',
        model: 'local-fixture',
        credentialChoice: 'openai-api-key',
        prompt: args.prompt,
        requestId: randomUUID(),
      });
      return chat.id;
    }
    case 'followUp': {
      const chat = await sendRemoteChat({
        sessionId: args.id,
        requestId: randomUUID(),
        prompt: args.prompt,
      });
      return chat.id;
    }
    case 'pollChat': {
      await remoteChatTick();
      const chat = getRemoteChat(args.id)!;
      return {
        state: chat.state,
        error: chat.error,
        target: chat.targetEnrollmentId,
        answers: chat.turns.map((turn) => turn.response),
      };
    }
    case 'hosted': {
      const workspace = listWorkspaces().find((entry) => entry.name === args.shared)!;
      const sourceThreadId = randomUUID();
      getDb()
        .prepare(
          `INSERT INTO chat_threads (id,workspace_id,persona_id,title) VALUES (?,?,'codex','Disposable thread')`,
        )
        .run(sourceThreadId, workspace.id);
      updateSettings({ openaiApiKey: args.key });
      const chat = await createRemoteChat({
        workspaceId: workspace.id,
        sourceThreadId,
        target: 'mezair-hosted-cloud',
        permissionMode: 'read-only',
        provider: 'codex',
        model: 'local-fixture',
        credentialChoice: 'openai-api-key',
        prompt: args.prompt,
        requestId: randomUUID(),
      });
      return { id: chat.id, environmentId: chat.environmentId };
    }
    case 'idle':
      // Advance only the disposable chat's idle timestamp. The suspension
      // request, capacity accounting and worker checkpoint follow normal code.
      getDb()
        .prepare(
          `UPDATE remote_chats SET record_json=json_set(record_json,'$.hostedIdleSince',?) WHERE id=?`,
        )
        .run(new Date(Date.now() - 301000).toISOString(), args.id);
      await remoteChatTick();
      return getRemoteChat(args.id)?.state;
    case 'end':
      return (await endRemoteChat(args.id)).state;
    case 'environments':
      return (await listCloudEnvironments(true)).environments.map(
        ({ environmentId, state, enrollmentId }) => ({ environmentId, state, enrollmentId }),
      );
    case 'slots':
      return (await getManagedEnvironmentLimits()).availableSlots;
    case 'workspaces':
      return listWorkspaces().map((entry) => entry.name);
    case 'worker':
      return getMeshWorkerStatus();
    case 'optIn':
    case 'optOut':
      return setMeshWorkerOptIn(command === 'optIn');
    case 'submit':
      return (
        await submitSealedJob({
          requestId: randomUUID(),
          kind: 'diagnostic',
          requestedTarget: { kind: 'device', enrollmentId: args.peer },
          manifest: {
            workspaceDefinitionRevision: 'diagnostic',
            repositories: [],
            bootstrapDigest: 'diagnostic',
            provider: 'local',
            model: 'none',
            configVersions: {},
            inputs: {},
          },
          privateInputs: { message: args.canary },
          retryPolicy: 'never',
        })
      ).id;
    case 'job': {
      const { job, attempts } = await getMeshJob(args.id);
      return {
        state: job.state,
        reason: job.stateReason,
        target: job.targetEnrollmentId,
        sealed: Boolean(job.sealedInputs || job.sealedInputsArchived),
        attempts: attempts.length,
      };
    }
    case 'revoke':
      await revokeDevice(args.peer);
      return;
    case 'stop':
      stopSyncRuntimeForOneShot();
      return;
    default:
      throw new Error('Unknown fixture command');
  }
}

process.on(
  'message',
  async ({ command, args }: { command: string; args: Record<string, string> }) => {
    try {
      const value = await run(command, args);
      process.send!({ value });
    } catch (error) {
      process.send!({ error: error instanceof Error ? error.message : 'Fixture command failed' });
    }
  },
);
process.on('disconnect', () => process.exit(0));
