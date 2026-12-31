import { attachHandoffSignIn } from '../services/mesh-handoff.service.js';
import { isCloudInput, type CloudOutput } from '../../shared/cloud-live.js';
import type { PrivateChannel } from '../services/cloud-live.service.js';
import { isAgentProvider } from '../../shared/agent-providers.js';
import { sharesSourceCredential } from '../../shared/remote-chat.js';
import { hasRemoteChatBinding } from '../services/remote-chat-binding.js';
import {
  createRemoteChat,
  attachCloudSession,
  reviewCloudLaunch,
  readRemoteCloudPatch,
  endRemoteChat,
  listRemoteChats,
  getRemoteChat,
  sendRemoteChat,
  cancelRemoteChat,
} from '../services/remote-chat.service.js';
import { isPermissionMode } from '../../../cloud/contract/permissions.js';
import { isReasoningEffort } from '../../shared/codex-models.js';
import { setMeshMaximumPermissionMode } from '../services/mesh-worker.service.js';
import { writeFile } from 'node:fs/promises';
import { BrowserWindow, ipcMain, dialog } from 'electron';
import {
  cancelHostedSyncSignIn,
  connectHostedSync,
  suggestedDeviceName,
} from '../services/sync-setup.service.js';
import {
  approveDashboardGrant,
  addCloudProviderConnection,
  cancelMeshJob,
  cancelSyncSignIn,
  commitDataImport,
  decideMeshApproval,
  denyDashboardGrant,
  deviceVerificationCode,
  approveDeviceTrust,
  enableSync,
  enrollWithEnrollmentCode,
  exportAccountDataToFile,
  exportSyncDiagnostics,
  getMeshApprovals,
  getMeshJobDetail,
  onMeshViewsChanged,
  meshDeviceRoster,
  meshViewsLive,
  getMeshJob,
  getRuntimeStatus,
  onSessionExpiryChanged,
  getManagedEnvironmentLimits,
  getDeviceSecurityStatus,
  getSessionMeshState,
  initiateSessionHandoff,
  issueEnrollmentCode,
  listConflictViews,
  listCloudEnvironments,
  listCloudProviderConnections,
  listLocalCloudEnvironments,
  listDashboardWorkspaces,
  openHostedAccountPage,
  refreshHostedEntitlement,
  reapCloudEnvironment,
  requestCloudEnvironment,
  listDashboardRequests,
  listDevices,
  listMeshHandoffs,
  listMeshJobs,
  observeAttemptActivity,
  previewAdoption,
  prepareMeshRequest,
  previewDataImportFromFile,
  renameDevice,
  resolveRuntimeConflict,
  revokeDashboardAccess,
  revokeDevice,
  removeCloudProviderConnection,
  replaceDeviceRecovery,
  resetEncryptedSyncAccount,
  setNewDeviceTrustPolicy,
  setMeshWorkerOptIn,
  setupDeviceRecovery,
  signInWithBrowser,
  signOutSync,
  spikeEnroll,
  unlockDeviceRecovery,
} from '../services/sync-runtime.service.js';
import type {
  SyncDeviceTrustPolicy,
  SyncEncryptedSyncAccountResetConfirmation,
} from '../../shared/sync-device-security.js';
import type { ApprovalDecision } from '../../../cloud/contract/jobs.js';
import {
  isEnvironmentProviderId,
  type EnvironmentProviderId,
} from '../../../cloud/contract/environment.js';
import { DASHBOARD_WORKSPACE_SCOPES } from '../services/dashboard-grant.service.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDeviceTrustPolicy(value: unknown): value is SyncDeviceTrustPolicy {
  return value === 'require-approval' || value === 'auto-trust-authenticated';
}

function requiredText(payload: Record<string, unknown>, field: string, maxLength = 512): string {
  const value = payload[field];
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`Invalid ${field}`);
  }
  return value;
}

function enrollmentName(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    value.length > 128 ||
    /[\r\n]/.test(value) ||
    value.includes('\0')
  ) {
    throw new Error('Invalid device name');
  }
  return value.trim() || undefined;
}

function expectedChatScope(payload: Record<string, unknown>) {
  const scope = payload.expectedScope;
  if (!isRecord(scope)) throw new Error('Choose the destination for this account again.');
  return {
    backendId: requiredText(scope, 'backendId'),
    accountId: requiredText(scope, 'accountId'),
    datasetEpoch: requiredText(scope, 'datasetEpoch'),
    enrollmentId: requiredText(scope, 'enrollmentId'),
  };
}

export function registerSyncRuntimeHandlers(): void {
  // Only the subscribing window sees live authentication or terminal IO.
  // Detach on navigation, close or replacement. Nothing enters the event log.
  const live = new Map<number, { id: string; close: () => void; channel?: PrivateChannel }>();
  ipcMain.handle(
    'sync-runtime:cloud-live-open',
    async (event, id: unknown, chatId: unknown, attemptId: unknown) => {
      if (
        typeof id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(id) ||
        typeof chatId !== 'string' ||
        typeof attemptId !== 'string'
      )
        return false;
      const sender = event.sender;
      const key = sender.id;
      live.get(key)?.close();
      const close = () => {
        if (live.get(key) !== entry) return;
        live.delete(key);
        sender.off('destroyed', close);
        sender.off('did-start-navigation', close);
        entry.channel?.close();
      };
      const entry: { id: string; close: () => void; channel?: PrivateChannel } = { id, close };
      live.set(key, entry);
      sender.once('destroyed', close);
      sender.once('did-start-navigation', close);
      try {
        const output = (msg: CloudOutput) => {
          if (live.get(key) === entry && !sender.isDestroyed())
            sender.send('sync-runtime:cloud-live-output', id, msg);
        };
        const channel = chatId.startsWith('handoff:')
          ? attachHandoffSignIn(chatId.slice(8), attemptId, output)
          : await attachCloudSession(chatId, attemptId, output);
        if (!channel || live.get(key) !== entry) {
          channel?.close();
          close();
          return false;
        }
        entry.channel = channel;
        return true;
      } catch {
        close();
        return false;
      }
    },
  );
  ipcMain.handle('sync-runtime:cloud-live-input', (event, id: unknown, msg: unknown) => {
    const entry = live.get(event.sender.id);
    return !!entry && entry.id === id && isCloudInput(msg) && entry.channel?.send(msg) === true;
  });
  ipcMain.handle('sync-runtime:cloud-live-close', (event, id: unknown) => {
    const entry = live.get(event.sender.id);
    if (entry && entry.id === id) entry.close();
  });
  ipcMain.handle(
    'sync-runtime:remote-cloud-patch',
    async (event, payload: unknown, save: unknown) => {
      if (!isRecord(payload)) throw new Error('Choose a cloud patch.');
      const request = {
        chatId: requiredText(payload, 'chatId'),
        turnId: requiredText(payload, 'turnId'),
        repositoryId: requiredText(payload, 'repositoryId'),
      };
      if (save !== true) return readRemoteCloudPatch(request);
      const parent = BrowserWindow.fromWebContents(event.sender);
      if (!parent) throw new Error('Choose a window to save the patch.');
      const result = await dialog.showSaveDialog(parent, {
        title: 'Save cloud changes',
        defaultPath: 'mezair-changes.patch',
        filters: [{ name: 'Git patch', extensions: ['patch'] }],
      });
      if (result.canceled || !result.filePath) return null;
      const patch = await readRemoteCloudPatch(request);
      await writeFile(result.filePath, patch, { flag: 'wx', mode: 0o600 });
      return '';
    },
  );
  ipcMain.handle('sync-runtime:review-cloud-launch', (_event, payload: unknown) => {
    if (!isRecord(payload)) throw new Error('Choose a workspace.');
    return reviewCloudLaunch(requiredText(payload, 'workspaceId'), expectedChatScope(payload));
  });
  ipcMain.handle('sync-runtime:remote-chat-create', async (_event, payload: unknown) => {
    if (
      !isRecord(payload) ||
      !isAgentProvider(payload.provider) ||
      !isPermissionMode(payload.permissionMode)
    ) {
      throw new Error('Remote chat requires a supported provider and permission mode');
    }
    const credentialChoice = payload.credentialChoice;
    const target = payload.target;
    if (target !== undefined && target !== 'device' && target !== 'mezair-hosted-cloud') {
      throw new Error('Unsupported remote chat target');
    }
    const targetEnrollmentId =
      typeof payload.targetEnrollmentId === 'string' ? payload.targetEnrollmentId : undefined;
    const sourceThreadId =
      typeof payload.sourceThreadId === 'string' ? payload.sourceThreadId : undefined;
    if (
      target === 'mezair-hosted-cloud'
        ? sourceThreadId === undefined
        : targetEnrollmentId === undefined
    ) {
      throw new Error(
        target === 'mezair-hosted-cloud'
          ? 'Hosted remote chat requires a source thread id'
          : 'Remote chat requires a target enrollment id',
      );
    }
    if (
      credentialChoice !== 'target-local' &&
      credentialChoice !== 'codex-host-auth' &&
      credentialChoice !== 'codex-account' &&
      credentialChoice !== 'openai-api-key' &&
      credentialChoice !== 'mezair-included' &&
      credentialChoice !== 'claude-terminal' &&
      credentialChoice !== 'cloud-provider'
    ) {
      throw new Error('Unsupported remote credential choice');
    }
    if (credentialChoice === 'mezair-included' && target !== 'mezair-hosted-cloud')
      throw new Error('This route requires a reviewed managed worker.');
    if (target === 'mezair-hosted-cloud' && credentialChoice === 'codex-host-auth')
      throw new Error('Sign in directly on a managed worker.');
    const ttl = payload.reviewedTtlSeconds;
    if (
      target === 'mezair-hosted-cloud' &&
      (typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl < 60 || ttl > 1800)
    )
      throw new Error('Review the available worker time before starting a hosted session.');
    const cloud =
      target === 'mezair-hosted-cloud' ||
      credentialChoice === 'cloud-provider' ||
      credentialChoice === 'claude-terminal' ||
      payload.reviewedPin !== undefined;
    if (
      cloud &&
      (typeof payload.reviewedPin !== 'string' || !/^[a-f0-9]{64}$/.test(payload.reviewedPin))
    )
      throw new Error('Review this checkout before starting the worker.');
    if ((sharesSourceCredential(credentialChoice) || cloud) && payload.grantApproved !== true)
      throw new Error('Confirm credential access for this session before sending.');
    if (payload.reasoningEffort !== undefined && !isReasoningEffort(payload.reasoningEffort)) {
      throw new Error('Remote chat requires a supported reasoning effort');
    }
    await prepareMeshRequest();
    return createRemoteChat({
      expectedScope: expectedChatScope(payload),
      ...(cloud ? { reviewedPin: requiredText(payload, 'reviewedPin') } : {}),
      ...(target === 'mezair-hosted-cloud' && typeof ttl === 'number'
        ? { reviewedTtlSeconds: ttl }
        : {}),
      workspaceId: requiredText(payload, 'workspaceId'),
      ...(target === undefined ? {} : { target }),
      ...(targetEnrollmentId === undefined ? {} : { targetEnrollmentId }),
      ...(sourceThreadId === undefined ? {} : { sourceThreadId }),
      provider: payload.provider,
      model: requiredText(payload, 'model'),
      ...(payload.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: payload.reasoningEffort }),
      permissionMode: payload.permissionMode,
      prompt: requiredText(payload, 'prompt', 100_000),
      credentialChoice,
      ...(payload.requestId === undefined ? {} : { requestId: requiredText(payload, 'requestId') }),
    });
  });
  ipcMain.handle('sync-runtime:remote-chat-bound', (_event, payload: unknown) => {
    if (!isRecord(payload)) throw new Error('Remote chat lookup requires a workspace.');
    return hasRemoteChatBinding(
      requiredText(payload, 'workspaceId'),
      payload.threadId === undefined ? undefined : requiredText(payload, 'threadId'),
      payload.sessionId === undefined ? undefined : requiredText(payload, 'sessionId'),
    );
  });
  ipcMain.handle('sync-runtime:remote-chat-list', (_event, payload: unknown) => {
    if (!isRecord(payload)) throw new Error('Remote chat list requires an object');
    return listRemoteChats(
      payload.workspaceId === undefined ? undefined : requiredText(payload, 'workspaceId'),
    );
  });
  ipcMain.handle('sync-runtime:remote-chat-get', (_event, payload: unknown) => {
    if (!isRecord(payload)) throw new Error('Remote chat get requires an id');
    return getRemoteChat(requiredText(payload, 'id'));
  });
  ipcMain.handle('sync-runtime:remote-chat-send', async (_event, payload: unknown) => {
    if (!isRecord(payload)) throw new Error('Remote chat send requires an object');
    if (payload.permissionMode !== undefined && !isPermissionMode(payload.permissionMode)) {
      throw new Error('Remote chat send requires a supported permission mode');
    }
    if (payload.reasoningEffort !== undefined && !isReasoningEffort(payload.reasoningEffort)) {
      throw new Error('Remote chat send requires a supported reasoning effort');
    }
    await prepareMeshRequest();
    return sendRemoteChat({
      expectedScope: expectedChatScope(payload),
      sessionId: requiredText(payload, 'sessionId'),
      requestId: requiredText(payload, 'requestId'),
      prompt: requiredText(payload, 'prompt', 100_000),
      ...(payload.permissionMode === undefined ? {} : { permissionMode: payload.permissionMode }),
      ...(payload.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: payload.reasoningEffort }),
    });
  });
  ipcMain.handle('sync-runtime:remote-chat-cancel', (_event, payload: unknown) => {
    if (!isRecord(payload)) throw new Error('Remote chat cancellation requires an id');
    return cancelRemoteChat(requiredText(payload, 'id'));
  });
  ipcMain.handle('sync-runtime:remote-chat-end', (_event, payload: unknown) => {
    if (!isRecord(payload)) throw new Error('Hosted remote chat end requires an id');
    return endRemoteChat(requiredText(payload, 'id'));
  });

  onSessionExpiryChanged((expired) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('sync-runtime:session-expiry-changed', expired);
      }
    }
  });
  ipcMain.handle('sync-runtime:status', async () => {
    const status = getRuntimeStatus();
    if (status.auth.state === 'signed-in' && !status.sessionExpired) return status;
    return { ...status, suggestedDeviceName: await suggestedDeviceName() };
  });

  ipcMain.handle('sync-runtime:cloud-provider-connections-list', () =>
    listCloudProviderConnections(),
  );

  ipcMain.handle('sync-runtime:cloud-provider-connection-add', (_event, payload: unknown) => {
    if (!isRecord(payload) || !isEnvironmentProviderId(payload['provider'])) {
      throw new Error('cloud-provider-connection-add requires a known provider');
    }
    const config = payload['config'];
    if (!isRecord(config)) {
      throw new Error('cloud-provider-connection-add requires a config object');
    }
    const displayName = payload['displayName'];
    const secret = payload['secret'];
    if (displayName !== undefined && typeof displayName !== 'string') {
      throw new Error('cloud-provider-connection-add displayName must be a string');
    }
    if (secret !== undefined && typeof secret !== 'string') {
      throw new Error('cloud-provider-connection-add secret must be a string');
    }
    return addCloudProviderConnection({
      provider: payload['provider'] as EnvironmentProviderId,
      config,
      ...(displayName === undefined ? {} : { displayName }),
      ...(secret === undefined ? {} : { secret }),
    });
  });

  ipcMain.handle(
    'sync-runtime:cloud-provider-connection-remove',
    (_event, connectionId: unknown) => {
      if (typeof connectionId !== 'string' || connectionId.trim() === '') {
        throw new Error('cloud-provider-connection-remove requires a connection id');
      }
      return removeCloudProviderConnection(connectionId);
    },
  );

  ipcMain.handle('sync-runtime:cloud-environments-local-list', () => listLocalCloudEnvironments());

  ipcMain.handle('sync-runtime:cloud-environments-list', (_event, includeTerminal: unknown) =>
    listCloudEnvironments(includeTerminal === true),
  );

  ipcMain.handle('sync-runtime:managed-environment-limits', () => getManagedEnvironmentLimits());

  ipcMain.handle('sync-runtime:cloud-environment-request', (_event, payload: unknown) => {
    if (!isRecord(payload) || !isEnvironmentProviderId(payload['provider'])) {
      throw new Error('cloud-environment-request requires a known provider');
    }
    const ttlSeconds = payload['ttlSeconds'];
    if (
      typeof ttlSeconds !== 'number' ||
      !Number.isSafeInteger(ttlSeconds) ||
      ttlSeconds < 60 ||
      ttlSeconds > 7 * 24 * 60 * 60
    ) {
      throw new Error(
        'cloud-environment-request ttlSeconds must be a whole number from 60 seconds to 7 days',
      );
    }
    const optionalStringKeys = [
      'environmentId',
      'imageRef',
      'displayName',
      'connectionId',
    ] as const;
    for (const key of optionalStringKeys) {
      if (payload[key] !== undefined && typeof payload[key] !== 'string') {
        throw new Error(`cloud-environment-request ${key} must be a string`);
      }
    }
    const networkPolicy = payload['networkPolicy'];
    if (
      networkPolicy !== undefined &&
      (!Array.isArray(networkPolicy) || !networkPolicy.every((entry) => typeof entry === 'string'))
    ) {
      throw new Error('cloud-environment-request networkPolicy must be a string array');
    }
    const resources = payload['resources'];
    if (resources !== undefined && !isRecord(resources)) {
      throw new Error('cloud-environment-request resources must be an object');
    }
    if (resources !== undefined) {
      for (const [key, value] of Object.entries(resources)) {
        if (key !== 'vcpus' && key !== 'memoryMb') {
          throw new Error(`cloud-environment-request has unknown resource ${key}`);
        }
        if (
          value !== undefined &&
          (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
        ) {
          throw new Error(`cloud-environment-request ${key} must be a positive whole number`);
        }
      }
    }
    return requestCloudEnvironment({
      provider: payload['provider'] as EnvironmentProviderId,
      ttlSeconds,
      ...(payload['environmentId'] === undefined
        ? {}
        : { environmentId: payload['environmentId'] as string }),
      ...(payload['imageRef'] === undefined ? {} : { imageRef: payload['imageRef'] as string }),
      ...(networkPolicy === undefined ? {} : { networkPolicy: networkPolicy as string[] }),
      ...(resources === undefined
        ? {}
        : { resources: resources as { vcpus?: number; memoryMb?: number } }),
      ...(payload['displayName'] === undefined
        ? {}
        : { displayName: payload['displayName'] as string }),
      ...(payload['connectionId'] === undefined
        ? {}
        : { connectionId: payload['connectionId'] as string }),
    });
  });

  ipcMain.handle('sync-runtime:cloud-environment-reap', (_event, environmentId: unknown) => {
    if (typeof environmentId !== 'string' || environmentId.trim() === '') {
      throw new Error('cloud-environment-reap requires an environment id');
    }
    return reapCloudEnvironment(environmentId);
  });

  ipcMain.handle('sync-runtime:preview', () => previewAdoption());

  ipcMain.handle('sync-runtime:sign-in', (_event, name: unknown) =>
    signInWithBrowser(enrollmentName(name)),
  );
  ipcMain.handle('sync-runtime:connect-hosted', (_event, name: unknown) =>
    connectHostedSync(enrollmentName(name)),
  );
  ipcMain.handle('sync-runtime:cancel-sign-in', () => {
    cancelHostedSyncSignIn();
    cancelSyncSignIn();
  });

  ipcMain.handle('sync-runtime:enroll-with-code', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['code'] !== 'string') {
      throw new Error('enroll-with-code requires a code string');
    }
    return enrollWithEnrollmentCode(payload['code'], enrollmentName(payload['displayName']));
  });

  ipcMain.handle('sync-runtime:issue-enrollment-code', () => issueEnrollmentCode());

  // Dev-fixture enrollment. The service throws when spike is not enabled
  // (production builds never enable it), so this fails closed.
  ipcMain.handle('sync-runtime:spike-enroll', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['accountId'] !== 'string') {
      throw new Error('spike enroll requires an accountId string');
    }
    const enrollmentId = payload['enrollmentId'];
    return spikeEnroll({
      accountId: payload['accountId'],
      ...(typeof enrollmentId === 'string' ? { enrollmentId } : {}),
    });
  });

  ipcMain.handle('sync-runtime:enable', () => enableSync());

  ipcMain.handle('sync-runtime:sign-out', () => signOutSync());

  ipcMain.handle('sync-runtime:conflicts', () => listConflictViews());

  ipcMain.handle('sync-runtime:diagnostics', () => exportSyncDiagnostics());

  // BILL-05: re-check hosted access via session.describe (self-host backends
  // omit the field → returns null). Explicit user/panel trigger — unthrottled.
  ipcMain.handle('sync-runtime:hosted-refresh', (_event, focus?: unknown) =>
    refreshHostedEntitlement(focus === true),
  );

  // Fixed https://mezair.dev/account — never derived from user input or URLs.
  ipcMain.handle('sync-runtime:open-hosted-account', () => openHostedAccountPage());

  ipcMain.handle('sync-runtime:mesh-worker-set', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['enabled'] !== 'boolean') {
      throw new Error('mesh-worker-set requires an enabled boolean');
    }
    return setMeshWorkerOptIn(payload['enabled']);
  });

  ipcMain.handle('sync-runtime:mesh-maximum-mode-set', (_event, payload: unknown) => {
    if (!isRecord(payload) || !isPermissionMode(payload['mode']))
      throw new Error('Invalid Mesh maximum permission mode.');
    return setMeshMaximumPermissionMode(payload['mode']);
  });

  ipcMain.handle('sync-runtime:resolve-conflict', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['conflictId'] !== 'string') {
      throw new Error('resolve-conflict requires a conflictId');
    }
    const resolution = payload['resolution'];
    if (resolution !== 'keep-local' && resolution !== 'use-remote' && resolution !== 'save-copy') {
      throw new Error('resolution must be keep-local, use-remote, or save-copy');
    }
    return resolveRuntimeConflict(payload['conflictId'], resolution);
  });

  ipcMain.handle(
    'sync-runtime:devices-list',
    async (_event, includeWorkers?: boolean) =>
      (await listDevices(includeWorkers === true)).devices,
  );

  ipcMain.handle('sync-runtime:device-rename', (_event, payload: unknown) => {
    if (
      !isRecord(payload) ||
      typeof payload['enrollmentId'] !== 'string' ||
      typeof payload['displayName'] !== 'string'
    ) {
      throw new Error('device-rename requires enrollmentId and displayName strings');
    }
    return renameDevice(payload['enrollmentId'], payload['displayName']);
  });

  ipcMain.handle('sync-runtime:device-revoke', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['enrollmentId'] !== 'string') {
      throw new Error('device-revoke requires an enrollmentId string');
    }
    return revokeDevice(payload['enrollmentId']);
  });

  ipcMain.handle('sync-runtime:device-verify', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['enrollmentId'] !== 'string') {
      throw new Error('device-verify requires an enrollmentId string');
    }
    return deviceVerificationCode(payload['enrollmentId']);
  });

  ipcMain.handle('sync-runtime:device-security-status', () => getDeviceSecurityStatus());

  ipcMain.handle('sync-runtime:device-recovery-setup', (_event, payload: unknown) => {
    if (!isRecord(payload) || !isDeviceTrustPolicy(payload['policy'])) {
      throw new Error(
        'device-recovery-setup requires a require-approval or auto-trust-authenticated policy',
      );
    }
    return setupDeviceRecovery(payload['policy']);
  });

  ipcMain.handle('sync-runtime:device-recovery-unlock', (_event, payload: unknown) => {
    if (
      !isRecord(payload) ||
      typeof payload['code'] !== 'string' ||
      payload['code'].trim() === ''
    ) {
      throw new Error('device-recovery-unlock requires a recovery code');
    }
    return unlockDeviceRecovery(payload['code'].trim());
  });

  ipcMain.handle('sync-runtime:device-trust-policy-set', (_event, payload: unknown) => {
    if (!isRecord(payload) || !isDeviceTrustPolicy(payload['policy'])) {
      throw new Error(
        'device-trust-policy-set requires a require-approval or auto-trust-authenticated policy',
      );
    }
    return setNewDeviceTrustPolicy(payload['policy']);
  });

  ipcMain.handle('sync-runtime:device-recovery-replace', () => replaceDeviceRecovery());

  ipcMain.handle('sync-runtime:encrypted-account-reset', (_event, payload: unknown) => {
    if (!isRecord(payload) || payload['confirmation'] !== 'RESET ENCRYPTED DATA') {
      throw new Error(
        'encrypted-account-reset requires the exact RESET ENCRYPTED DATA confirmation',
      );
    }
    return resetEncryptedSyncAccount(
      payload['confirmation'] as SyncEncryptedSyncAccountResetConfirmation,
    );
  });

  ipcMain.handle('sync-runtime:device-approve', (_event, payload: unknown) => {
    if (
      !isRecord(payload) ||
      typeof payload['enrollmentId'] !== 'string' ||
      payload['enrollmentId'].trim() === '' ||
      typeof payload['verificationCode'] !== 'string' ||
      payload['verificationCode'].trim() === ''
    ) {
      throw new Error('device-approve requires an enrollmentId and matching verificationCode');
    }
    return approveDeviceTrust(payload['enrollmentId'], payload['verificationCode'].trim());
  });

  // DASH-01: browser dashboard authorization — the trusted-device approval
  // surface. Grants carry scoped, sealed projections; the browser never
  // sees account key material.
  ipcMain.handle('sync-runtime:dashboard-requests', () => listDashboardRequests());
  ipcMain.handle('sync-runtime:dashboard-workspaces', () => listDashboardWorkspaces());

  ipcMain.handle('sync-runtime:dashboard-decide', (_event, payload: unknown) => {
    if (
      !isRecord(payload) ||
      typeof payload['requestId'] !== 'string' ||
      (payload['decision'] !== 'approved' && payload['decision'] !== 'denied')
    ) {
      throw new Error('dashboard-decide requires requestId and an approved|denied decision');
    }
    const approval = payload['approval'];
    if (payload['decision'] === 'approved') {
      if (!isRecord(approval)) {
        throw new Error(
          'dashboard-decide approval requires workspaceId, repoIds, and actionScopes',
        );
      }
      if (typeof approval['workspaceId'] !== 'string' || approval['workspaceId'].trim() === '') {
        throw new Error('dashboard-decide workspaceId must be a non-empty string');
      }
      const repoIds = approval['repoIds'];
      if (
        !Array.isArray(repoIds) ||
        repoIds.length === 0 ||
        !repoIds.every((repoId) => typeof repoId === 'string' && repoId.trim() !== '')
      ) {
        throw new Error('dashboard-decide repoIds must contain at least one repository');
      }
      const actionScopes = approval['actionScopes'];
      if (
        !Array.isArray(actionScopes) ||
        !actionScopes.every(
          (scope) =>
            typeof scope === 'string' &&
            DASHBOARD_WORKSPACE_SCOPES.includes(
              scope as (typeof DASHBOARD_WORKSPACE_SCOPES)[number],
            ),
        )
      ) {
        throw new Error('dashboard-decide actionScopes must be known dashboard scopes');
      }
      const rememberBrowser = approval['rememberBrowser'];
      if (rememberBrowser !== undefined && typeof rememberBrowser !== 'boolean') {
        throw new Error('dashboard-decide rememberBrowser must be a boolean');
      }
      return approveDashboardGrant(payload['requestId'], {
        workspaceId: approval['workspaceId'],
        repoIds: repoIds as string[],
        actionScopes: actionScopes as string[],
        ...(rememberBrowser === undefined ? {} : { rememberBrowser }),
      });
    }
    return denyDashboardGrant(payload['requestId']);
  });

  ipcMain.handle('sync-runtime:dashboard-revoke', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['requestId'] !== 'string') {
      throw new Error('dashboard-revoke requires a requestId string');
    }
    return revokeDashboardAccess(payload['requestId']);
  });

  ipcMain.handle('sync-runtime:data-export-file', () => exportAccountDataToFile());

  ipcMain.handle('sync-runtime:data-import-preview-file', () => previewDataImportFromFile());

  ipcMain.handle('sync-runtime:data-import-commit', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['operationId'] !== 'string') {
      throw new Error('data-import-commit requires an operationId string');
    }
    return commitDataImport(payload['operationId']);
  });

  ipcMain.handle('sync-runtime:mesh-jobs-list', () => listMeshJobs());

  ipcMain.handle('sync-runtime:mesh-job-get', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['jobId'] !== 'string') {
      throw new Error('mesh-job-get requires a jobId string');
    }
    return getMeshJob(payload['jobId']);
  });

  ipcMain.handle('sync-runtime:mesh-job-cancel', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['jobId'] !== 'string') {
      throw new Error('mesh-job-cancel requires a jobId string');
    }
    return cancelMeshJob(payload['jobId']);
  });

  ipcMain.handle('sync-runtime:mesh-approvals', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['jobId'] !== 'string') {
      throw new Error('mesh-approvals requires a jobId string');
    }
    return getMeshApprovals(payload['jobId']);
  });

  ipcMain.handle('sync-runtime:mesh-approval-decide', (_event, payload: unknown) => {
    if (
      !isRecord(payload) ||
      typeof payload['approvalId'] !== 'string' ||
      (payload['decision'] !== 'approved' && payload['decision'] !== 'denied')
    ) {
      throw new Error('mesh-approval-decide requires approvalId and an approved|denied decision');
    }
    const reason = payload['reason'];
    return decideMeshApproval(
      payload['approvalId'],
      payload['decision'] as ApprovalDecision,
      typeof reason === 'string' ? reason : undefined,
    );
  });

  ipcMain.handle('sync-runtime:mesh-handoffs', (_event, before?: unknown, fresh?: unknown) => {
    if (
      before !== undefined &&
      (typeof before !== 'number' || !Number.isSafeInteger(before) || before <= 0)
    )
      throw new Error('Invalid handoff page cursor.');
    return listMeshHandoffs(before, fresh === true);
  });
  ipcMain.handle('sync-runtime:mesh-device-roster', (_event, fresh?: unknown) =>
    meshDeviceRoster(fresh === true),
  );
  ipcMain.handle('sync-runtime:mesh-job-detail', (_event, payload: unknown) => {
    if (
      !isRecord(payload) ||
      typeof payload['jobId'] !== 'string' ||
      !payload['jobId'] ||
      payload['jobId'].length > 128
    )
      throw new Error('Invalid job ID.');
    return getMeshJobDetail(payload['jobId']);
  });
  ipcMain.handle('sync-runtime:mesh-views-live', meshViewsLive);
  onMeshViewsChanged((change) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send('sync-runtime:mesh-views-changed', change);
    }
  });

  ipcMain.handle('sync-runtime:session-mesh-state', (_event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['sessionId'] !== 'string') {
      throw new Error('session-mesh-state requires a sessionId string');
    }
    return getSessionMeshState(payload['sessionId']);
  });

  ipcMain.handle('sync-runtime:session-handoff', (_event, payload: unknown) => {
    if (
      !isRecord(payload) ||
      typeof payload['sessionId'] !== 'string' ||
      typeof payload['targetEnrollmentId'] !== 'string'
    ) {
      throw new Error('session-handoff requires sessionId and targetEnrollmentId strings');
    }
    const cloudAuthChoice = payload['cloudAuthChoice'];
    if (
      cloudAuthChoice !== undefined &&
      cloudAuthChoice !== 'codex-host-auth' &&
      cloudAuthChoice !== 'codex-account'
    )
      throw new Error('Unsupported cloud Codex login choice');
    return initiateSessionHandoff(
      payload['sessionId'],
      payload['targetEnrollmentId'],
      cloudAuthChoice,
      payload.grantApproved === true,
    );
  });

  // Attempt activity push channel: per-sender subscriptions scoped by
  // listener. Closing Settings cannot tear down a chat watching the same attempt.
  const attemptObservers = new Map<number, Map<string, () => void>>();
  ipcMain.handle('sync-runtime:attempt-observe', (event, payload: unknown) => {
    if (
      !isRecord(payload) ||
      typeof payload['attemptId'] !== 'string' ||
      typeof payload['observerId'] !== 'string'
    ) {
      throw new Error('attempt-observe requires an attemptId and observerId');
    }
    const { attemptId, observerId } = payload;
    const sender = event.sender;
    let subs = attemptObservers.get(sender.id);
    if (subs === undefined) {
      subs = new Map();
      attemptObservers.set(sender.id, subs);
      const ownedSubscriptions = subs;
      sender.once('destroyed', () => {
        for (const unsubscribe of ownedSubscriptions.values()) unsubscribe();
        attemptObservers.delete(sender.id);
      });
    }
    // Always resubscribe rather than skip when a key exists: the service
    // drops subscriptions on sign-out/backend disconnect, and a surviving
    // map entry would otherwise swallow re-observe requests silently.
    subs.get(observerId)?.();
    subs.set(
      observerId,
      observeAttemptActivity(
        attemptId,
        (item) => {
          if (!sender.isDestroyed()) {
            sender.send('sync-runtime:attempt-activity', observerId, item);
          }
        },
        payload['replayOnly'] === true,
      ),
    );
  });

  ipcMain.handle('sync-runtime:attempt-unobserve', (event, payload: unknown) => {
    if (!isRecord(payload) || typeof payload['observerId'] !== 'string') {
      throw new Error('attempt-unobserve requires an observerId string');
    }
    const subs = attemptObservers.get(event.sender.id);
    subs?.get(payload['observerId'])?.();
    subs?.delete(payload['observerId']);
  });
}
