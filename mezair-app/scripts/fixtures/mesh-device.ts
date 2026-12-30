// One actual Desktop service stack per child, with the daemon Electron shim.
// The parent supplies only disposable data and a loopback Worker.
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { updateSyncState } from '../../src/main/services/sync-persistence.service';
import { SyncEngineError } from '../../src/main/services/sync-engine.service';
import { join } from 'node:path';
import { getDb, initDatabase } from '../../src/main/db/database';
import {
  configureSecretVault,
  lockSecretVault,
  unlockSecretVault,
} from '../../src/main/services/auth.service';
import {
  type BackendWebSocketLike,
  type WebSocketFactory,
  discover,
} from '../../src/main/services/sync-backend-client.service';
import { pinBackend } from '../../src/main/services/sync-backend.service';
import {
  activeSyncScope,
  addCloudProviderConnection,
  requestCloudEnvironment,
  reapCloudEnvironment,
  approveDeviceTrust,
  deviceVerificationCode,
  enableSync,
  enrollWithEnrollmentCode,
  listCloudEnvironments,
  listDevices,
  prepareMeshRequest,
  resumeSyncAfterCredentialStorageReady,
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
import { createChatThread } from '../../src/main/services/chat-persistence.service';
import { discoverDelegationCapabilities } from '../../src/main/services/delegation-capabilities.service';
import { resolveDelegationDestination } from '../../src/main/services/delegation-destination';
import { delegationScopeKey } from '../../src/main/services/mesh-dispatch.service';
import {
  assertChatDelegationSources,
  startChatWorkflowRun,
  getWorkflowRun,
} from '../../src/main/services/workflow.service';
import {
  createRemoteChat,
  attachCloudSession,
  endRemoteChat,
  getRemoteChat,
  readRemoteCloudPatch,
  reviewCloudLaunch,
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
const provisioner = 'https://provisioner.example.test';
const provisionerKey = 'mezair-vp1-' + 'a'.repeat(64);
const providerRef = 'mezair-' + 'b'.repeat(32);
let customerBootstrap: unknown;
let customerTerminated = false;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  // Only the provider deployment is simulated. Use the real desktop
  // connection, provision job, enrollment code, daemon and cleanup logic.
  if (url.origin === provisioner) {
    if (
      init?.redirect !== 'error' ||
      new Headers(init.headers).get('authorization') !== 'Bearer ' + provisionerKey
    )
      throw new Error('Unexpected sandbox request');
    if (init.method === 'POST' && url.pathname === '/v1/environments' && !customerBootstrap) {
      customerBootstrap = JSON.parse(String(init.body)).bootstrap;
      return Promise.resolve(Response.json({ providerRef }));
    }
    if (url.pathname === '/v1/environments/' + providerRef) {
      if (init.method === 'DELETE') customerTerminated = true;
      if (init.method === 'DELETE' || init.method === 'GET')
        return Promise.resolve(
          Response.json({ status: customerTerminated ? 'terminated' : 'running' }),
        );
    }
    throw new Error('Unexpected sandbox operation');
  }
  if (url.origin !== origin) {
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

let live: Awaited<ReturnType<typeof attachCloudSession>> = null;
let watchingAttempt: string | undefined;
let confirmed = 0;

// Exercise the same private channel as the UI. Accept only the exact fake
// challenge generated by the local test executable, never a real login.
async function observeSignIn(id: string, jobId?: string) {
  if (!jobId) return;
  const { attempts, job } = await getMeshJob(jobId);
  const attemptId = attempts.at(-1)?.id;
  if (!attemptId || attemptId === watchingAttempt || job.state !== 'running') return;
  live?.close();
  const current = await attachCloudSession(id, attemptId, (msg) => {
    if (
      msg.kind !== 'device' ||
      msg.verificationUrl !== 'https://auth.openai.com/codex/device' ||
      msg.userCode !== 'TEST-9JQ7'
    )
      return;
    if (current?.send({ kind: 'consent', approved: true })) confirmed++;
  });
  live = current;
  if (current) watchingAttempt = attemptId;
}

const localPassphrase = randomBytes(32).toString('hex');

async function run(command: string, args: Record<string, string>) {
  switch (command) {
    case 'enroll': {
      initDatabase();
      await configureSecretVault({
        mode: 'passphrase',
        passphrase: localPassphrase,
      });
      initSyncRuntime(data, { createSocket });
      const { baseUrl, descriptor } = await discover(origin, { allowLoopbackHttp: true });
      pinBackend({ baseUrl, descriptor });
      const session = await enrollWithEnrollmentCode(args.code, args.name);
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
    case 'lock': {
      lockSecretVault();
      const runtime = getRuntimeStatus();
      return {
        issue: runtime.credentialIssue,
        state: runtime.auth.state,
        expired: runtime.sessionExpired,
      };
    }
    case 'unlock':
      await unlockSecretVault(localPassphrase);
      await resumeSyncAfterCredentialStorageReady();
      await prepareMeshRequest();
      return getRuntimeStatus().auth.enrollmentId;
    case 'peerWorker':
      return (await listDevices(true)).devices.find((device) => device.enrollmentId === args.peer)
        ?.worker;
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
    // Exercise the same scheduler boundary as an approved, named chat task.
    // The fixture only ever targets a locally spawned disposable worker.
    case 'namedTask': {
      const workspaceId = listWorkspaces().find((entry) => entry.name === args.shared)!.id;
      const repoIds = listWorkspaceRepoDefinitions(workspaceId).map((entry) => entry.mappedRepoId!);
      const thread = createChatThread({ workspaceId, repoIds, personaId: 'coder' });
      const { destinations } = await discoverDelegationCapabilities({
        sessionId: 'fixture',
        appThreadId: thread.id,
        workspaceId,
        repoIds,
        provider: 'codex',
        mode: 'read-only',
        features: ['chat'],
      });
      const ios = args.workload === 'ios-simulator';
      const name = ios ? 'iOS Simulator' : 'Headless tests';
      const destination = resolveDelegationDestination(destinations, {
        destinationId: args.destination,
        name,
        workload: ios ? 'ios-simulator' : 'headless-tests',
      });
      if (destination.target.kind !== 'device' || destination.target.enrollmentId !== args.peer)
        throw new Error('Did not resolve the expected fixture worker');
      const run = startChatWorkflowRun({
        workspaceId,
        repoIds,
        permissionCeiling: 'read-only',
        kickoff: args.prompt,
        approvedManifest: assertChatDelegationSources(workspaceId, repoIds),
        origin: {
          threadId: thread.id,
          requestId: randomUUID(),
          fingerprint: randomUUID(),
          reason: args.prompt,
          destinations: { tests: destination.label },
          source: 'committed',
          delegationScope: delegationScopeKey(),
        },
        definition: {
          name,
          edges: [],
          nodes: [
            {
              id: 'tests',
              name,
              personaId: 'coder',
              provider: 'codex',
              prompt: args.prompt,
              model: 'local-fixture',
              reasoningEffort: 'medium',
              executionStrategy: 'focused',
              teamStrategy: 'manual',
              permissionMode: 'read-only',
              position: { x: 0, y: 0 },
              target: destination.target,
            },
          ],
        },
      });
      return run.id;
    }
    case 'pollTask': {
      const run = getWorkflowRun(args.id)!;
      const [task] = run.nodeRuns;
      return {
        state: task.status,
        error: task.error ?? run.error,
        output: task.output,
        remote: task.remote?.state,
      };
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
    case 'readPatch': {
      const turn = getRemoteChat(args.id)!.turns[Number(args.index)];
      const patches = turn.review?.patches;
      if (patches?.length !== 1) throw new Error('Expected one review patch');
      return readRemoteCloudPatch({
        chatId: args.id,
        turnId: turn.id,
        repositoryId: patches[0].repositoryId,
      });
    }
    case 'pollChat': {
      await remoteChatTick();
      const chat = getRemoteChat(args.id)!;
      if (
        chat.credentialChoice === 'codex-account' &&
        ['preparing', 'starting', 'running'].includes(chat.state)
      )
        await observeSignIn(chat.id, chat.jobId ?? chat.prepareJobId);
      return {
        confirmed,
        state: chat.state,
        error: chat.error,
        target: chat.targetEnrollmentId,
        answers: chat.turns.map((turn) => turn.response),
        branches: chat.turns.map((turn) => turn.worktreeBranch),
        reviews: chat.turns.map((turn) => turn.review),
      };
    }
    case 'customerProvision': {
      const connection = addCloudProviderConnection({
        provider: 'vercel-sandbox',
        config: { url: provisioner },
        secret: JSON.stringify({ provisionerKey }),
      });
      await setMeshWorkerOptIn(true);
      const { environmentId, job } = await requestCloudEnvironment({
        provider: 'vercel-sandbox',
        connectionId: connection.id,
        ttlSeconds: 900,
      });
      return { environmentId, id: job.id };
    }
    case 'customerBootstrap':
      return customerBootstrap;
    case 'customerReap':
      await reapCloudEnvironment(args.id);
      return;
    case 'customerTerminated':
      return customerTerminated;
    case 'hosted': {
      const workspace = listWorkspaces().find((entry) => entry.name === args.shared)!;
      const sourceThreadId = randomUUID();
      getDb()
        .prepare(
          `INSERT INTO chat_threads (id,workspace_id,persona_id,title) VALUES (?,?,'codex','Disposable thread')`,
        )
        .run(sourceThreadId, workspace.id);
      updateSettings({ openaiApiKey: args.key });
      const expectedScope = {
        ...activeSyncScope()!,
        enrollmentId: getRuntimeStatus().auth.enrollmentId!,
      };
      const review = await reviewCloudLaunch(workspace.id, expectedScope);
      const chat = await createRemoteChat({
        expectedScope,
        reviewedPin: review.digest,
        workspaceId: workspace.id,
        sourceThreadId,
        ...(args.peer
          ? { target: 'device' as const, targetEnrollmentId: args.peer }
          : { target: 'mezair-hosted-cloud' as const, reviewedTtlSeconds: 1800 }),
        permissionMode: 'on-request',
        provider: 'codex',
        model: 'local-fixture',
        credentialChoice: 'codex-account',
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
        attemptId: attempts.at(-1)?.id,
      };
    }
    case 'revoke':
      await revokeDevice(args.peer);
      return;
    case 'stop':
      live?.close();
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
