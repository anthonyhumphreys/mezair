// One actual Desktop service stack per child, with the daemon Electron shim.
// The parent supplies only disposable data and a loopback Worker.
import { randomBytes, randomUUID } from 'node:crypto';
import { initDatabase } from '../../src/main/db/database';
import { configureSecretVault } from '../../src/main/services/auth.service';
import { discover } from '../../src/main/services/sync-backend-client.service';
import { pinBackend } from '../../src/main/services/sync-backend.service';
import {
  approveDeviceTrust,
  deviceVerificationCode,
  enableSync,
  enrollWithEnrollmentCode,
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
import { createWorkspace, listWorkspaces } from '../../src/main/services/workspace.service';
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

async function run(command: string, args: Record<string, string>) {
  switch (command) {
    case 'enroll': {
      initDatabase();
      await configureSecretVault({
        mode: 'passphrase',
        passphrase: randomBytes(32).toString('hex'),
      });
      initSyncRuntime(data);
      const { baseUrl, descriptor } = await discover(origin, { allowLoopbackHttp: true });
      pinBackend({ baseUrl, descriptor });
      const session = await enrollWithEnrollmentCode(args.code);
      return session.enrollmentId;
    }
    case 'setup':
      return (await setupDeviceRecovery('require-approval')).recoveryCode;
    case 'enable':
      enableSync();
      return requestSync();
    case 'sync':
      await requestSync();
      return getRuntimeStatus().lastError;
    case 'security': {
      const { trustState, hasAccountKey, configured } = await getDeviceSecurityStatus();
      return { trustState, hasAccountKey, configured };
    }
    case 'verify':
      return deviceVerificationCode(args.peer).code;
    case 'approve':
      return approveDeviceTrust(args.peer, args.code);
    case 'create': {
      const workspace = createWorkspace({ name: args.shared, syncSelected: true });
      onWorkspaceSyncSelectionChanged(workspace.id, true);
      createWorkspace({ name: args.local, syncSelected: false });
      return requestSync();
    }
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
