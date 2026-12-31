import type { DesktopUpdateState } from '../shared/desktop-update.js';
import type { RemoteCodexAccountAuthChoice } from '../shared/remote-chat';
import type {
  DojoAnalytics,
  DojoPrice,
  DojoRecommendationState,
  DojoRecommendationStatus,
} from '../shared/dojo-types';
import { contextBridge, ipcRenderer } from 'electron';
import type { MezairAPI } from '../shared/ipc-api.js';
import { surfacesBridge } from './surfaces.js';
import { sharesBridge } from './shares.js';
import { libraryBridge } from './library.js';
import type {
  AutomationDaemonStatus,
  AutomationDefinition,
  AutomationDefinitionInput,
  AutomationRun,
  AutomationRunEvent,
  AutomationTriageItem,
  ArgentCommandId,
  ChatArtifactInput,
  ChatArtifactAnnotationInput,
  ChatArtifactAnnotationPatch,
  ChatAttachment,
  ChatFollowUpRequest,
  ChatNavigationTarget,
  CompanionEvent,
  CompanionPolicyState,
  WorkflowNavigationTarget,
  ChatAttachmentInput,
  ChatFileMentionSearchInput,
  ChatMessage,
  ChatGoalSnapshot,
  ChatPlanSnapshot,
  ChatSendOptions,
  ChatThreadPurpose,
  CodexInputResponse,
  CodeReviewMode,
  CodeReviewScopeRef,
  CodeReviewScopeType,
  ComplianceDocType,
  DevServerTarget,
  DojoConfig,
  DojoConfigInput,
  DojoReport,
  DocsRequestContext,
  EmbeddedEditorTarget,
  SimulatorPreviewStartOptions,
  GateId,
  GateTemplateUpdate,
  RepoIndexProgress,
  TerminalClosedEvent,
  TerminalDataEvent,
  TerminalExitEvent,
  WorkItemProvider,
  EditableAgentInput,
  WorkspaceCloneRequest,
  WorkspaceCreateOptions,
  WorkspaceUpdateOptions,
} from '../shared/types.js';
import type { RepoIndexJob } from '../shared/index-jobs.js';
import type {
  FactoryActivateInput,
  FactoryControlInput,
  FactoryDefinition,
  FactoryDefinitionInput,
  FactoryDirectoryItem,
  FactoryOrganizationMember,
  FactoryOrganizationOption,
  FactoryPreview,
  FactoryPreviewOptions,
  FactoryRun,
  FactoryRunControlInput,
  FactorySaveInput,
} from '../shared/factories.js';
import type { RunCommand, RunStatus } from '../shared/run-types.js';
import type { SyncBackendPinInput } from '../shared/sync-backend.js';
import type {
  ApprovalDecision,
  ApprovalRecord,
  CloudEnvironmentProviderConnection,
  CloudEnvironmentRecord,
  EnvironmentProviderId,
  ExecutionAttempt,
  MeshViewChange,
  MeshJobDetail,
  MeshHandoffPage,
  JobSummary,
  MeshWorkerStatus,
  SessionMeshState,
  SyncAttemptActivity,
  SyncConflictResolutionChoice,
  SyncDashboardGrantApproval,
  SyncDashboardGrantDecisionResult,
  SyncDashboardGrantWorkspace,
  SyncDashboardRequest,
  SyncDataExportFileResult,
  SyncDataImportCommitResult,
  SyncDataImportFilePreview,
  SyncDevice,
  SyncDeviceRenameResult,
  SyncDeviceRevokeResult,
  SyncDeviceVerification,
  SyncDiagnostics,
  SyncHostedStatus,
  SyncInitiateHandoffResult,
  SyncIssuedEnrollmentCode,
  SyncSpikeEnrollInput,
  LocalCloudEnvironment,
} from '../shared/sync-runtime.js';
import type {
  SyncDeviceRecoveryResult,
  SyncDeviceSecurityStatus,
  SyncDeviceTrustPolicy,
  SyncEncryptedSyncAccountResetConfirmation,
} from '../shared/sync-device-security.js';
import type {
  AgentUIIntentPresentationPatch,
  AgentUIPlanPatch,
  AgentUIQuestionResolution,
} from '../shared/agent-ui-intents.js';

let attemptObserverSequence = 0;

const api: MezairAPI = {
  providerCloud: {
    check: (provider) => ipcRenderer.invoke('provider-cloud:check', provider),
    listDevinSessions: () => ipcRenderer.invoke('provider-cloud:list-devin'),
    review: (workspaceId, task) => ipcRenderer.invoke('provider-cloud:review', workspaceId, task),
    discard: (reviewId) => ipcRenderer.invoke('provider-cloud:discard', reviewId),
    confirm: (workspaceId, reviewId) =>
      ipcRenderer.invoke('provider-cloud:confirm', workspaceId, reviewId),
    runs: (workspaceId) => ipcRenderer.invoke('provider-cloud:runs', workspaceId),
    stop: (workspaceId, runId) => ipcRenderer.invoke('provider-cloud:stop', workspaceId, runId),
    onChange: (listener) => {
      const changed = (_: Electron.IpcRendererEvent, workspaceId: string) => listener(workspaceId);
      ipcRenderer.on('provider-cloud:changed', changed);
      return () => ipcRenderer.removeListener('provider-cloud:changed', changed);
    },
  },
  grokCloud: {
    hasKey: () => ipcRenderer.invoke('grok-cloud:has-key'),
    saveKey: (key) => ipcRenderer.invoke('grok-cloud:save-key', key),
    clearKey: () => ipcRenderer.invoke('grok-cloud:clear-key'),
    list: (cursor) => ipcRenderer.invoke('grok-cloud:list', cursor),
    launch: (repository, task, requestId) =>
      ipcRenderer.invoke('grok-cloud:launch', repository, task, requestId),
    runs: (agent) => ipcRenderer.invoke('grok-cloud:runs', agent),
    send: (agent, prompt, mode) => ipcRenderer.invoke('grok-cloud:send', agent, prompt, mode),
    cancel: (agent, run) => ipcRenderer.invoke('grok-cloud:cancel', agent, run),
    watch: (agent, run, watchId) => ipcRenderer.invoke('grok-cloud:watch', agent, run, watchId),
    unwatch: (watchId) => ipcRenderer.invoke('grok-cloud:unwatch', watchId),
    onUpdate: (callback) => {
      const listener = (
        _: Electron.IpcRendererEvent,
        value: import('../shared/grok-cloud.js').GrokCloudStreamUpdate,
      ) => callback(value);
      ipcRenderer.on('grok-cloud:update', listener);
      return () => ipcRenderer.removeListener('grok-cloud:update', listener);
    },
  },

  cloudAgentSettings: {
    get: () => ipcRenderer.invoke('cloud-agent-settings:get'),
    setEnabled: (provider, enabled) =>
      ipcRenderer.invoke('cloud-agent-settings:set-enabled', provider, enabled),
    connect: (provider) => ipcRenderer.invoke('cloud-agent-settings:connect', provider),
    disconnect: (provider) => ipcRenderer.invoke('cloud-agent-settings:disconnect', provider),
    cancelConnection: (provider) => ipcRenderer.invoke('cloud-agent-settings:cancel', provider),
  },
  appWindow: {
    getVersion: () => ipcRenderer.invoke('app-window:get-version'),
    getUpdateState: () => ipcRenderer.invoke('app-window:get-update-state'),
    checkForUpdates: () => ipcRenderer.invoke('app-window:check-for-updates'),
    onUpdateState: (callback) => {
      const handler = (_event: Electron.IpcRendererEvent, state: DesktopUpdateState) => callback(state);
      ipcRenderer.on('app-window:update-state', handler);
      return () => ipcRenderer.removeListener('app-window:update-state', handler);
    },
    getChromeState: () => ipcRenderer.invoke('app-window:get-chrome-state'),
    openToolWindow: (route: string, workspaceId?: string) =>
      ipcRenderer.invoke('app-window:open-tool-window', route, workspaceId),
    onChromeStateChanged: (callback: (state: { isFullScreen: boolean }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: { isFullScreen: boolean }) =>
        callback(state);
      ipcRenderer.on('app-window:chrome-state-changed', handler);
      return () => ipcRenderer.removeListener('app-window:chrome-state-changed', handler);
    },
    onNavigateToWorkflow: (callback: (target: WorkflowNavigationTarget) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, target: WorkflowNavigationTarget) =>
        callback(target);
      ipcRenderer.on('app-window:navigate-to-workflow', handler);
      return () => ipcRenderer.removeListener('app-window:navigate-to-workflow', handler);
    },
    onNavigateToChat: (callback: (target: ChatNavigationTarget) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, target: ChatNavigationTarget) =>
        callback(target);
      ipcRenderer.on('app-window:navigate-to-chat', handler);
      return () => ipcRenderer.removeListener('app-window:navigate-to-chat', handler);
    },
  },

  diagnostics: {
    getSnapshot: () => ipcRenderer.invoke('diagnostics:get-snapshot'),
  },

  metrics: {
    // Local-only activation funnel events — recorded in SQLite, never sent.
    track: (event: string, payload?: Record<string, unknown>) =>
      ipcRenderer.invoke('metrics:track', event, payload),
  },

  mobileCompanion: {
    getStatus: () => ipcRenderer.invoke('mobile-companion:get-status'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('mobile-companion:set-enabled', enabled),
    createPairingTicket: () => ipcRenderer.invoke('mobile-companion:create-pairing-ticket'),
    createRaycastToken: () => ipcRenderer.invoke('mobile-companion:create-raycast-token'),
    listDevices: () => ipcRenderer.invoke('mobile-companion:list-devices'),
    revokeDevice: (deviceId: string) =>
      ipcRenderer.invoke('mobile-companion:revoke-device', deviceId),
    listEnrollmentPolicies: () => ipcRenderer.invoke('mobile-companion:list-enrollment-policies'),
    setEnrollmentPolicy: (enrollmentId: string, tier: CompanionPolicyState) =>
      ipcRenderer.invoke('mobile-companion:set-enrollment-policy', enrollmentId, tier),
    removeEnrollmentPolicy: (enrollmentId: string) =>
      ipcRenderer.invoke('mobile-companion:remove-enrollment-policy', enrollmentId),
    onEvent: (callback: (event: CompanionEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, evt: CompanionEvent) => callback(evt);
      ipcRenderer.on('mobile-companion:event', handler);
      return () => ipcRenderer.removeListener('mobile-companion:event', handler);
    },
  },

  overview: {
    sources: () => ipcRenderer.invoke('overview:sources'),
    getLayout: (scope) => ipcRenderer.invoke('overview:get-layout', scope),
    saveLayout: (target, layout) => ipcRenderer.invoke('overview:save-layout', target, layout),
    saveWorkspaceDefault: (workspaceId: string, layout) =>
      ipcRenderer.invoke('overview:save-workspace-default', workspaceId, layout),
    resetLayout: (target) => ipcRenderer.invoke('overview:reset-layout', target),
    loadModule: (request) => ipcRenderer.invoke('overview:load-module', request),
  },

  workspaceNotes: {
    list: (workspaceId?: string, includeReviewed?: boolean) =>
      ipcRenderer.invoke('workspace-notes:list', workspaceId, includeReviewed),
    create: (input) => ipcRenderer.invoke('workspace-notes:create', input),
    accept: (noteId: string) => ipcRenderer.invoke('workspace-notes:accept', noteId),
    dismiss: (noteId: string) => ipcRenderer.invoke('workspace-notes:dismiss', noteId),
  },

  repo: {
    list: () => ipcRenderer.invoke('repo:list'),
    connect: (repoPath: string) => ipcRenderer.invoke('repo:connect', repoPath),
    index: (repoId: string) => ipcRenderer.invoke('repo:index', repoId),
    listIndexJobs: (repoId?: string): Promise<RepoIndexJob[]> =>
      ipcRenderer.invoke('repo:index-jobs', repoId),
    cancelIndex: (repoId: string) => ipcRenderer.invoke('repo:cancel-index', repoId),
    forget: (repoId: string) => ipcRenderer.invoke('repo:forget', repoId),
    getStatus: (repoId: string) => ipcRenderer.invoke('repo:status', repoId),
    resetStatus: (repoId: string) => ipcRenderer.invoke('repo:reset-status', repoId),
    getSummary: (repoId: string) => ipcRenderer.invoke('repo:summary', repoId),
    getMapStatus: (repoId: string) => ipcRenderer.invoke('repo:map-status', repoId),
    getMapGraph: (repoId: string) => ipcRenderer.invoke('repo:map-graph', repoId),
    setMapRefreshMode: (repoId: string, refreshMode: 'manual' | 'on_commit') =>
      ipcRenderer.invoke('repo:set-map-refresh-mode', repoId, refreshMode),
    getArchitecture: (repoId: string) => ipcRenderer.invoke('repo:architecture', repoId),
    selectDirectory: () => ipcRenderer.invoke('dialog:selectDirectory'),
    openInVSCode: (repoPath: string) => ipcRenderer.invoke('repo:open-vscode', repoPath),
    onIndexProgress: (callback: (data: RepoIndexProgress) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: RepoIndexProgress) => callback(data);
      ipcRenderer.on('repo:index-progress', handler);
      return () => ipcRenderer.removeListener('repo:index-progress', handler);
    },
    scan: (folderPath: string, maxDepth?: number) =>
      ipcRenderer.invoke('repo:scan', folderPath, maxDepth),
    onScanProgress: (callback: (data: { path: string; name: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { path: string; name: string }) =>
        callback(data);
      ipcRenderer.on('repo:scan-progress', handler);
      return () => ipcRenderer.removeListener('repo:scan-progress', handler);
    },
    cancelScan: () => ipcRenderer.invoke('repo:cancel-scan'),
    ghAuthStatus: () =>
      ipcRenderer.invoke('repo:gh-auth-status') as Promise<{
        authenticated: boolean;
        username?: string;
        error?: string;
      }>,
    listGithubRepos: () => ipcRenderer.invoke('repo:list-github'),
    listAdoRepos: () => ipcRenderer.invoke('repo:list-ado'),
    clone: (cloneUrl: string, targetDir: string, provider: 'github' | 'ado') =>
      ipcRenderer.invoke('repo:clone', cloneUrl, targetDir, provider),
    onCloneProgress: (
      callback: (data: { repoName: string; cloneUrl: string; message: string }) => void,
    ) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        data: { repoName: string; cloneUrl: string; message: string },
      ) => callback(data);
      ipcRenderer.on('repo:clone-progress', handler);
      return () => ipcRenderer.removeListener('repo:clone-progress', handler);
    },
  },

  externalAgent: {
    list: () => ipcRenderer.invoke('external-agent:list'),
    add: (input) => ipcRenderer.invoke('external-agent:add', input),
    createThread: (workspaceId, personaId, connectionId) =>
      ipcRenderer.invoke('external-agent:create-thread', workspaceId, personaId, connectionId),
    status: (threadId) => ipcRenderer.invoke('external-agent:status', threadId),
    run: (threadId, input) => ipcRenderer.invoke('external-agent:run', threadId, input),
    stop: (threadId) => ipcRenderer.invoke('external-agent:stop', threadId),
  },
  chat: {
    listDelegations: (threadId: string) => ipcRenderer.invoke('chat:list-delegations', threadId),
    readDelegation: (threadId: string, runId: string) =>
      ipcRenderer.invoke('chat:read-delegation', threadId, runId),
    stopDelegation: (threadId: string, runId: string) =>
      ipcRenderer.invoke('chat:stop-delegation', threadId, runId),
    actOnDelegation: (threadId, runId, action, nodeId) =>
      ipcRenderer.invoke('chat:act-on-delegation', threadId, runId, action, nodeId),
    prepareDelegationIntegration: (threadId, runId) =>
      ipcRenderer.invoke('chat:prepare-delegation-integration', threadId, runId),
    integrateDelegation: (threadId, runId, selectedChecks) =>
      ipcRenderer.invoke('chat:integrate-delegation', threadId, runId, selectedChecks),
    retryDelegationVerification: (threadId, runId) =>
      ipcRenderer.invoke('chat:retry-delegation-verification', threadId, runId),
    applyDelegationIntegration: (threadId, runId, repositoryId) =>
      ipcRenderer.invoke('chat:apply-delegation-integration', threadId, runId, repositoryId),
    createTemporaryThread: (personaId: string) =>
      ipcRenderer.invoke('chat:create-temporary-thread', personaId),
    endTemporaryThread: (threadId: string) =>
      ipcRenderer.invoke('chat:end-temporary-thread', threadId),
    linkPullRequest: (threadId, input) =>
      ipcRenderer.invoke('chat:link-pull-request', threadId, input),
    unlinkPullRequest: (threadId, linkId) =>
      ipcRenderer.invoke('chat:unlink-pull-request', threadId, linkId),
    listPullRequestLinks: (threadId) =>
      ipcRenderer.invoke('chat:list-pull-request-links', threadId),
    listPullRequestThreads: (repoId, provider, pullRequestId) =>
      ipcRenderer.invoke('chat:list-pull-request-threads', repoId, provider, pullRequestId),
    refreshPullRequestLink: (threadId, linkId) =>
      ipcRenderer.invoke('chat:refresh-pull-request-link', threadId, linkId),
    attachFirstRepo: (threadId: string, workspaceId: string, repoId: string) =>
      ipcRenderer.invoke('chat:attach-first-repo', threadId, workspaceId, repoId),
    checkoutOptions: (repoId: string) => ipcRenderer.invoke('chat:checkout-options', repoId),
    selectCheckout: (input: import('../shared/types.js').ThreadCheckoutInput) =>
      ipcRenderer.invoke('chat:select-checkout', input),
    startSession: (
      repoIds: string[],
      personaId: string,
      options?: import('../shared/types.js').ChatStartOptions,
    ) => ipcRenderer.invoke('chat:start-session', repoIds, personaId, options),
    startScaffoldSession: (
      workspaceId: string,
      rootPath: string,
      personaId: string,
      options?: Pick<
        import('../shared/types.js').ChatStartOptions,
        'provider' | 'model' | 'codexMode' | 'permissionProfile' | 'threadId'
      >,
    ) =>
      ipcRenderer.invoke('chat:start-scaffold-session', workspaceId, rootPath, personaId, options),
    send: (
      sessionId: string,
      message: string,
      attachments?: ChatAttachment[],
      options?: ChatSendOptions,
    ) => ipcRenderer.invoke('chat:send', sessionId, message, attachments, options),
    onEvent: (callback) => {
      const handler = (_e: Electron.IpcRendererEvent, event: unknown) =>
        callback(event as Parameters<typeof callback>[0]);
      ipcRenderer.on('chat:event', handler);
      return () => ipcRenderer.removeListener('chat:event', handler);
    },
    reportThreadAccess: (choices) => ipcRenderer.invoke('chat:report-thread-access', choices),
    invalidateThreadAccess: (threadId, nextMode) =>
      ipcRenderer.invoke('chat:invalidate-thread-access', threadId, nextMode),
    stopSession: (sessionId: string) => ipcRenderer.invoke('chat:stop-session', sessionId),
    interrupt: (sessionId: string) => ipcRenderer.invoke('chat:interrupt', sessionId),
    steer: (sessionId: string, message: string, attachments?: ChatAttachment[]) =>
      ipcRenderer.invoke('chat:steer', sessionId, message, attachments),
    followUp: (request: ChatFollowUpRequest) => ipcRenderer.invoke('chat:follow-up', request),
    forkProviderThread: (sourceThreadId: string, targetThreadId: string) =>
      ipcRenderer.invoke('chat:fork-provider-thread', sourceThreadId, targetThreadId),
    resolveApproval: (
      sessionId: string,
      requestId: string | number,
      decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
      optionId?: string,
    ) => ipcRenderer.invoke('chat:resolve-approval', sessionId, requestId, decision, optionId),
    resolveInputRequest: (
      sessionId: string,
      requestId: string | number,
      response: CodexInputResponse,
    ) => ipcRenderer.invoke('chat:resolve-input-request', sessionId, requestId, response),
    switchPersona: (repoId: string, personaId: string) =>
      ipcRenderer.invoke('chat:switch-persona', repoId, personaId),
    getPersonas: () => ipcRenderer.invoke('chat:get-personas'),
    getSessionStatus: (sessionId: string) => ipcRenderer.invoke('chat:session-status', sessionId),
    listActiveSessions: () => ipcRenderer.invoke('chat:list-active-sessions'),
    listArtifacts: (threadId: string) => ipcRenderer.invoke('chat:list-artifacts', threadId),
    upsertArtifact: (input: ChatArtifactInput) => ipcRenderer.invoke('chat:upsert-artifact', input),
    discardArtifact: (id: string) => ipcRenderer.invoke('chat:discard-artifact', id),
    readArtifactFile: (id: string) => ipcRenderer.invoke('chat:read-artifact-file', id),
    shareArtifact: (id: string) => ipcRenderer.invoke('chat:share-artifact', id),
    unshareArtifact: (id: string) => ipcRenderer.invoke('chat:unshare-artifact', id),
    artifactSharingAvailable: () => ipcRenderer.invoke('chat:artifact-sharing-available'),
    listArtifactAnnotations: (artifactId: string) =>
      ipcRenderer.invoke('chat:list-artifact-annotations', artifactId),
    createArtifactAnnotation: (input: ChatArtifactAnnotationInput) =>
      ipcRenderer.invoke('chat:create-artifact-annotation', input),
    updateArtifactAnnotation: (id: string, patch: ChatArtifactAnnotationPatch) =>
      ipcRenderer.invoke('chat:update-artifact-annotation', id, patch),
    deleteArtifactAnnotation: (id: string) =>
      ipcRenderer.invoke('chat:delete-artifact-annotation', id),
    listThreads: (workspaceId: string | null) =>
      ipcRenderer.invoke('chat:list-threads', workspaceId),
    threadExists: (threadId: string, workspaceId: string | null) =>
      ipcRenderer.invoke('chat:thread-exists', threadId, workspaceId),
    listCheckpoints: (threadId: string) => ipcRenderer.invoke('chat:list-checkpoints', threadId),
    previewCheckpoint: (threadId: string, messageId: string) =>
      ipcRenderer.invoke('chat:preview-checkpoint', threadId, messageId),
    restoreCheckpoint: (threadId: string, messageId: string, fingerprint: string) =>
      ipcRenderer.invoke('chat:restore-checkpoint', threadId, messageId, fingerprint),
    listWorkItemThreads: (workspaceId: string | null) =>
      ipcRenderer.invoke('chat:list-work-item-threads', workspaceId),
    createThread: (input: {
      modelSelection?: import('../shared/model-selection').ThreadModelSelection;
      workspaceId?: string | null;
      personaId: string;
      purpose?: ChatThreadPurpose;
      sideQuestionOfThreadId?: string;
      title?: string;
      workItemId?: string;
      workItemProvider?: WorkItemProvider;
      workItemTitle?: string;
      repoIds?: string[];
      activeRepoId?: string | null;
    }) => ipcRenderer.invoke('chat:create-thread', input),
    ensureWorkItemThread: (input: {
      workspaceId?: string | null;
      personaId: string;
      workItemId: string;
      workItemProvider: WorkItemProvider;
      workItemTitle: string;
      repoIds?: string[];
      activeRepoId?: string | null;
    }) => ipcRenderer.invoke('chat:ensure-work-item-thread', input),
    updateThread: (
      threadId: string,
      updates: {
        modelSelection?: import('../shared/model-selection').ThreadModelSelection;
        title?: string;
        personaId?: string;
        workItemTitle?: string;
        repoIds?: string[];
        activeRepoId?: string | null;
        settled?: boolean;
        viewed?: boolean;
        titleLocked?: boolean;
      },
    ) => ipcRenderer.invoke('chat:update-thread', threadId, updates),
    deleteThread: (threadId: string) => ipcRenderer.invoke('chat:delete-thread', threadId),
    prepareAttachments: (inputs: ChatAttachmentInput[]) =>
      ipcRenderer.invoke('chat:prepare-attachments', inputs),
    selectAttachments: () => ipcRenderer.invoke('chat:select-attachments'),
    searchFileMentions: (input: ChatFileMentionSearchInput) =>
      ipcRenderer.invoke('chat:search-file-mentions', input),
    saveEntry: (
      threadId: string,
      repoId: string | null,
      sessionId: string | null,
      entry: ChatMessage,
    ) => ipcRenderer.invoke('chat:save-entry', threadId, repoId, sessionId, entry),
    saveEvent: (
      threadId: string,
      repoId: string | null,
      sessionId: string | null,
      event,
      timestamp: string,
    ) => ipcRenderer.invoke('chat:save-event', threadId, repoId, sessionId, event, timestamp),
    loadHistory: (threadId: string) => ipcRenderer.invoke('chat:load-history', threadId),
    loadHistoryPage: (request) => ipcRenderer.invoke('chat:load-history-page', request),
    clearHistory: (threadId: string) => ipcRenderer.invoke('chat:clear-history', threadId),
    saveThreadPlan: (threadId: string, plan: ChatPlanSnapshot) =>
      ipcRenderer.invoke('chat:save-thread-plan', threadId, plan),
    saveThreadGoal: (threadId: string, goal: ChatGoalSnapshot | null) =>
      ipcRenderer.invoke('chat:save-thread-goal', threadId, goal),
    listAgentUIIntents: (threadId: string, includeInactive = true) =>
      ipcRenderer.invoke('chat:list-agent-ui-intents', threadId, includeInactive),
    resolveAgentUIQuestion: (intentId: string, resolution: AgentUIQuestionResolution) =>
      ipcRenderer.invoke('chat:resolve-agent-ui-question', intentId, resolution),
    patchAgentUIPlan: (intentId: string, patch: AgentUIPlanPatch) =>
      ipcRenderer.invoke('chat:patch-agent-ui-plan', intentId, patch),
    updateAgentUIIntentPresentation: (intentId: string, patch: AgentUIIntentPresentationPatch) =>
      ipcRenderer.invoke('chat:update-agent-ui-presentation', intentId, patch),
    dismissAgentUIIntent: (intentId: string) =>
      ipcRenderer.invoke('chat:dismiss-agent-ui-intent', intentId),
    restoreAgentUIIntent: (intentId: string) =>
      ipcRenderer.invoke('chat:restore-agent-ui-intent', intentId),
  },

  workflow: {
    coordinate: (input) => ipcRenderer.invoke('workflow:coordinate', input),
    investigate: (input) => ipcRenderer.invoke('workflow:investigate', input),
    pauseRun: (id: string) => ipcRenderer.invoke('workflow:pause-run', id),
    resumeRun: (id: string) => ipcRenderer.invoke('workflow:resume-run', id),
    retryNode: (id: string, nodeId: string) =>
      ipcRenderer.invoke('workflow:retry-node', id, nodeId),
    decideNode: (id: string, nodeId: string, approved: boolean, note: string) =>
      ipcRenderer.invoke('workflow:decide-node', id, nodeId, approved, note),
    inspectNode: (id: string, nodeId: string) =>
      ipcRenderer.invoke('workflow:inspect-node', id, nodeId),
    convergeRun: (id: string, verification?: string[]) =>
      ipcRenderer.invoke('workflow:converge-run', id, verification),
    listTemplates: () => ipcRenderer.invoke('workflow:list-templates'),
    draftTemplate: (request: string) => ipcRenderer.invoke('workflow:draft-template', request),
    saveTemplate: (input: import('../shared/types.js').WorkflowTemplateInput, id?: string) =>
      ipcRenderer.invoke('workflow:save-template', input, id),
    deleteTemplate: (id: string) => ipcRenderer.invoke('workflow:delete-template', id),
    listRuns: (workspaceId: string) => ipcRenderer.invoke('workflow:list-runs', workspaceId),
    getRun: (id: string) => ipcRenderer.invoke('workflow:get-run', id),
    startRun: (input: {
      templateId: string;
      workspaceId: string;
      repoIds: string[];
      kickoff: string;
      workItemRef?: import('../shared/change-review-types').WorkItemReference;
    }) => ipcRenderer.invoke('workflow:start-run', input),
    askSupervisor: (runId: string, question: string) =>
      ipcRenderer.invoke('workflow:ask-supervisor', runId, question),
    cancelRun: (runId: string) => ipcRenderer.invoke('workflow:cancel-run', runId),
  },

  dbInsights: {
    listArtifacts: (workspaceId: string) =>
      ipcRenderer.invoke('db-insights:list-artifacts', workspaceId),
    addArtifact: (workspaceId: string, filePath: string) =>
      ipcRenderer.invoke('db-insights:add-artifact', workspaceId, filePath),
    removeArtifact: (id: string) => ipcRenderer.invoke('db-insights:remove-artifact', id),
    selectFiles: () => ipcRenderer.invoke('db-insights:select-files'),
    analyze: (workspaceId: string) => ipcRenderer.invoke('db-insights:analyze', workspaceId),
    getLatestAnalysis: (workspaceId: string) =>
      ipcRenderer.invoke('db-insights:get-latest-analysis', workspaceId),
  },

  automations: {
    list: (workspaceId: string) =>
      ipcRenderer.invoke('automations:list', workspaceId) as Promise<AutomationDefinition[]>,
    get: (automationId: string) =>
      ipcRenderer.invoke('automations:get', automationId) as Promise<AutomationDefinition | null>,
    create: (workspaceId: string, input: AutomationDefinitionInput) =>
      ipcRenderer.invoke('automations:create', workspaceId, input) as Promise<AutomationDefinition>,
    update: (automationId: string, input: AutomationDefinitionInput) =>
      ipcRenderer.invoke(
        'automations:update',
        automationId,
        input,
      ) as Promise<AutomationDefinition | null>,
    remove: (automationId: string) =>
      ipcRenderer.invoke('automations:remove', automationId) as Promise<void>,
    runNow: (automationId: string) =>
      ipcRenderer.invoke('automations:run-now', automationId) as Promise<AutomationRun>,
    triage: (workspaceId: string) =>
      ipcRenderer.invoke('automations:triage', workspaceId) as Promise<AutomationTriageItem[]>,
    listRuns: (automationId: string) =>
      ipcRenderer.invoke('automations:list-runs', automationId) as Promise<AutomationRun[]>,
    getRun: (runId: string) =>
      ipcRenderer.invoke('automations:get-run', runId) as Promise<AutomationRun | null>,
    listRunEvents: (runId: string) =>
      ipcRenderer.invoke('automations:list-run-events', runId) as Promise<AutomationRunEvent[]>,
    getDaemonStatus: () =>
      ipcRenderer.invoke('automations:daemon-status') as Promise<AutomationDaemonStatus>,
    setBackgroundWork: (enabled: boolean) =>
      ipcRenderer.invoke(
        'automations:set-background-work',
        enabled,
      ) as Promise<AutomationDaemonStatus>,
    quitAndStop: () => ipcRenderer.invoke('automations:quit-and-stop') as Promise<void>,
  },

  factories: {
    draft: (request: string, workspaceId: string, requestId?: string) =>
      ipcRenderer.invoke(
        'factories:draft',
        request,
        workspaceId,
        requestId,
      ) as Promise<FactoryDefinitionInput>,
    cancelDraft: (requestId) => ipcRenderer.invoke('factories:cancel-draft', requestId),
    onDraftProgress: (callback) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        progress: import('../shared/factories.js').FactoryDraftProgress,
      ) => callback(progress);
      ipcRenderer.on('factories:draft-progress', listener);
      return () => ipcRenderer.removeListener('factories:draft-progress', listener);
    },
    preview: (
      definition: FactoryDefinitionInput,
      factoryId?: string,
      options?: FactoryPreviewOptions,
    ) =>
      ipcRenderer.invoke(
        'factories:preview',
        definition,
        factoryId,
        options,
      ) as Promise<FactoryPreview>,
    save: (input: FactorySaveInput) =>
      ipcRenderer.invoke('factories:save', input) as Promise<FactoryDefinition>,
    activate: (input: FactoryActivateInput) =>
      ipcRenderer.invoke('factories:activate', input) as Promise<FactoryDefinition>,
    list: (workspaceId?: string) =>
      ipcRenderer.invoke('factories:list', workspaceId) as Promise<FactoryDefinition[]>,
    get: (factoryId: string) =>
      ipcRenderer.invoke('factories:get', factoryId) as Promise<FactoryDefinition | null>,
    listRuns: (factoryId: string) =>
      ipcRenderer.invoke('factories:list-runs', factoryId) as Promise<FactoryRun[]>,
    listRunPage: (request) => ipcRenderer.invoke('factories:list-run-page', request),
    getRunSummary: (factoryId) => ipcRenderer.invoke('factories:run-summary', factoryId),
    getRun: (runId: string) =>
      ipcRenderer.invoke('factories:get-run', runId) as Promise<FactoryRun | null>,
    control: (input: FactoryControlInput) =>
      ipcRenderer.invoke('factories:control', input) as Promise<FactoryDefinition>,
    controlRun: (input: FactoryRunControlInput) =>
      ipcRenderer.invoke('factories:control-run', input) as Promise<FactoryRun>,
    listOrganizations: () =>
      ipcRenderer.invoke('factories:organizations') as Promise<FactoryOrganizationOption[]>,
    listOrganizationMembers: (organizationId: string) =>
      ipcRenderer.invoke('factories:organization-members', organizationId) as Promise<
        FactoryOrganizationMember[]
      >,
    validateOrganizationTeam: (
      organizationId: string,
      source: { host: 'github.com'; owner: string; repo: string },
      teamId: string,
    ) =>
      ipcRenderer.invoke(
        'factories:organization-team',
        organizationId,
        source,
        teamId,
      ) as Promise<boolean>,
    registerOrganizationKey: (organizationId: string) =>
      ipcRenderer.invoke('factories:organization-key-register', organizationId) as Promise<string>,
    directory: (organizationId?: string) =>
      ipcRenderer.invoke('factories:directory', organizationId) as Promise<FactoryDirectoryItem[]>,
  },

  dojo: {
    setDelivery: (workspaceId: string, workItem: string, completed: boolean) =>
      ipcRenderer.invoke('dojo:delivery', workspaceId, workItem, completed) as Promise<void>,

    getAnalytics: (workspaceId: string, days: number) =>
      ipcRenderer.invoke('dojo:analytics', workspaceId, days) as Promise<DojoAnalytics>,
    savePrice: (price: Omit<DojoPrice, 'updatedAt'>) =>
      ipcRenderer.invoke('dojo:save-price', price) as Promise<DojoPrice[]>,
    setRecommendationState: (
      workspaceId: string,
      reportId: string,
      key: string,
      status: DojoRecommendationStatus,
    ) =>
      ipcRenderer.invoke(
        'dojo:recommendation-state',
        workspaceId,
        reportId,
        key,
        status,
      ) as Promise<DojoRecommendationState>,

    getConfig: (workspaceId: string) =>
      ipcRenderer.invoke('dojo:get-config', workspaceId) as Promise<DojoConfig>,
    updateConfig: (workspaceId: string, input: DojoConfigInput) =>
      ipcRenderer.invoke('dojo:update-config', workspaceId, input) as Promise<DojoConfig>,
    listReports: (workspaceId: string) =>
      ipcRenderer.invoke('dojo:list-reports', workspaceId) as Promise<DojoReport[]>,
    getReport: (reportId: string) =>
      ipcRenderer.invoke('dojo:get-report', reportId) as Promise<DojoReport | null>,
    runNow: (workspaceId: string) =>
      ipcRenderer.invoke('dojo:run-now', workspaceId) as Promise<DojoReport>,
  },

  agentRuns: {
    list: (workspaceId: string, limit?: number) =>
      ipcRenderer.invoke('agent-runs:list', workspaceId, limit),
  },

  onboard: {
    detect: (repoId: string) => ipcRenderer.invoke('onboard:detect', repoId),
    generateAgentsMd: (repoId: string) => ipcRenderer.invoke('onboard:agents-md', repoId),
    generateDevcontainer: (repoId: string) => ipcRenderer.invoke('onboard:devcontainer', repoId),
    checkEnvironment: (repoId: string) => ipcRenderer.invoke('onboard:check-env', repoId),
    readArtifact: (repoId: string, artifactType: string) =>
      ipcRenderer.invoke('onboard:read-artifact', repoId, artifactType) as Promise<string | null>,
    writeArtifact: (repoId: string, artifactType: string, content: string) =>
      ipcRenderer.invoke('onboard:write', repoId, artifactType, content),
    writeAndCommit: (
      repoId: string,
      artifactType: string,
      content: string,
      commitMessage: string,
    ) =>
      ipcRenderer.invoke('onboard:write-and-commit', repoId, artifactType, content, commitMessage),
    installDep: (command: string) =>
      ipcRenderer.invoke('onboard:install-dep', command) as Promise<{
        success: boolean;
        error?: string;
      }>,
    onInstallOutput: (callback: (line: string) => void) => {
      const handler = (_event: unknown, line: string) => callback(line);
      ipcRenderer.on('onboard:install-output', handler);
      return () => {
        ipcRenderer.removeListener('onboard:install-output', handler);
      };
    },
  },

  changeReview: {
    recordAttention: (id, input) => ipcRenderer.invoke('change-review:recordAttention', id, input),
    linkEvidence: (id, input) => ipcRenderer.invoke('change-review:linkEvidence', id, input),
    unlinkEvidence: (id, linkId) => ipcRenderer.invoke('change-review:unlinkEvidence', id, linkId),
    repairFinding: (id, findingId, input) =>
      ipcRenderer.invoke('change-review:repairFinding', id, findingId, input),
    recordNativeEvidence: (id, input) =>
      ipcRenderer.invoke('change-review:recordNativeEvidence', id, input),
    publish: (id, decisionId, redactedText) =>
      ipcRenderer.invoke('change-review:publish', id, decisionId, redactedText),
    list: (workspaceId) => ipcRenderer.invoke('change-review:list', workspaceId),
    create: (input) => ipcRenderer.invoke('change-review:create', input),
    get: (id) => ipcRenderer.invoke('change-review:get', id),
    refresh: (id) => ipcRenderer.invoke('change-review:refresh', id),
    configure: (id, scenario) => ipcRenderer.invoke('change-review:configure', id, scenario),
    run: (id) => ipcRenderer.invoke('change-review:run', id),
    cancel: (id) => ipcRenderer.invoke('change-review:cancel', id),
    annotate: (id, input) => ipcRenderer.invoke('change-review:annotate', id, input),
    resolveFinding: (id, findingId, state, runId) =>
      ipcRenderer.invoke('change-review:resolveFinding', id, findingId, state, runId),
    decide: (id, input) => ipcRenderer.invoke('change-review:decide', id, input),
    artifact: (id, runId, captureId) =>
      ipcRenderer.invoke('change-review:artifact', id, runId, captureId),
    openTrace: (id, runId, captureId) =>
      ipcRenderer.invoke('change-review:openTrace', id, runId, captureId),
    export: (id, format) => ipcRenderer.invoke('change-review:export', id, format),
  },
  workitems: {
    list: (filters) => ipcRenderer.invoke('workitems:list', filters),
    get: (id: string, connectionId?: string, fresh?: boolean) =>
      ipcRenderer.invoke('workitems:get', id, connectionId, fresh),
    plan: (id: string) => ipcRenderer.invoke('workitems:plan', id),
    generateFixPrompt: (id: string) => ipcRenderer.invoke('workitems:fix-prompt', id),
    listIterations: () => ipcRenderer.invoke('workitems:iterations'),
    search: (query: string) => ipcRenderer.invoke('workitems:search', query),
  },

  security: {
    runAudit: (repoId: string) => ipcRenderer.invoke('security:run-audit', repoId),
    getAudit: (auditId: string) => ipcRenderer.invoke('security:get-audit', auditId),
    getRunningAudit: (repoId: string) => ipcRenderer.invoke('security:get-running-audit', repoId),
    listAudits: (repoId: string) => ipcRenderer.invoke('security:list-audits', repoId),
    getFindings: (auditId: string) => ipcRenderer.invoke('security:get-findings', auditId),
    dismissFinding: (findingId: string) =>
      ipcRenderer.invoke('security:dismiss-finding', findingId),
    createWorkItem: (findingId: string) =>
      ipcRenderer.invoke('security:create-work-item', findingId),
    createWorkItemsBulk: (findingIds: string[]) =>
      ipcRenderer.invoke('security:create-work-items-bulk', findingIds),
    exportReport: (auditId: string) => ipcRenderer.invoke('security:export-report', auditId),
    onAuditProgress: (
      callback: (data: { repoId: string; message: string; percent: number }) => void,
    ) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        data: { repoId: string; message: string; percent: number },
      ) => callback(data);
      ipcRenderer.on('security:audit-progress', handler);
      return () => ipcRenderer.removeListener('security:audit-progress', handler);
    },
  },

  run: {
    detectScripts: (repoId: string) =>
      ipcRenderer.invoke('run:detect-scripts', repoId) as Promise<RunCommand[]>,
    detectAllScripts: (repoIds: string[]) =>
      ipcRenderer.invoke('run:detect-all-scripts', repoIds) as Promise<
        Record<string, RunCommand[]>
      >,
    detectScriptsAi: (repoId: string) =>
      ipcRenderer.invoke('run:detect-scripts-ai', repoId) as Promise<RunCommand[]>,
    saveCustomCommand: (repoId: string, label: string, command: string) =>
      ipcRenderer.invoke('run:save-custom-command', repoId, label, command) as Promise<RunCommand>,
    listSavedCommands: (repoId: string) =>
      ipcRenderer.invoke('run:list-saved-commands', repoId) as Promise<RunCommand[]>,
    pinCommand: (commandId: string) =>
      ipcRenderer.invoke('run:pin-command', commandId) as Promise<void>,
    unpinCommand: (commandId: string) =>
      ipcRenderer.invoke('run:unpin-command', commandId) as Promise<void>,
    deleteCommand: (commandId: string) =>
      ipcRenderer.invoke('run:delete-command', commandId) as Promise<void>,
    start: (repoId: string, command: string) =>
      ipcRenderer.invoke('run:start', repoId, command) as Promise<void>,
    stop: (repoId: string) => ipcRenderer.invoke('run:stop', repoId) as Promise<void>,
    getStatus: (repoId: string) =>
      ipcRenderer.invoke('run:get-status', repoId) as Promise<RunStatus | null>,
    getOutput: (repoId: string) => ipcRenderer.invoke('run:get-output', repoId) as Promise<string>,
    onStarted: (callback: (data: { repoId: string; command: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { repoId: string; command: string }) =>
        callback(data);
      ipcRenderer.on('run:started', handler);
      return () => ipcRenderer.removeListener('run:started', handler);
    },
    onStopped: (
      callback: (data: { repoId: string; exitCode: number | null; signal?: string }) => void,
    ) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        data: { repoId: string; exitCode: number | null; signal?: string },
      ) => callback(data);
      ipcRenderer.on('run:stopped', handler);
      return () => ipcRenderer.removeListener('run:stopped', handler);
    },
  },

  codereview: {
    run: (
      repoId: string,
      mode: CodeReviewMode,
      scopeType: CodeReviewScopeType,
      scopeRef?: CodeReviewScopeRef,
    ) => ipcRenderer.invoke('codereview:run', repoId, mode, scopeType, scopeRef),
    get: (reviewId: string) => ipcRenderer.invoke('codereview:get', reviewId),
    getRunning: (repoId: string) => ipcRenderer.invoke('codereview:get-running', repoId),
    list: (repoId: string) => ipcRenderer.invoke('codereview:list', repoId),
    getFindings: (reviewId: string) => ipcRenderer.invoke('codereview:get-findings', reviewId),
    generateFixPrompt: (findingId: string) =>
      ipcRenderer.invoke('codereview:fix-prompt', findingId),
    generateBulkFixPrompt: (findingIds: string[]) =>
      ipcRenderer.invoke('codereview:fix-prompt-bulk', findingIds),
    dismissFinding: (findingId: string) =>
      ipcRenderer.invoke('codereview:dismiss-finding', findingId),
    postFindingToPullRequest: (findingId: string) =>
      ipcRenderer.invoke('codereview:post-finding-to-pr', findingId),
    postReviewToPullRequest: (reviewId: string) =>
      ipcRenderer.invoke('codereview:post-review-to-pr', reviewId),
    createWorkItem: (findingId: string) =>
      ipcRenderer.invoke('codereview:create-work-item', findingId),
    createWorkItemsBulk: (findingIds: string[]) =>
      ipcRenderer.invoke('codereview:create-work-items-bulk', findingIds),
    exportReport: (reviewId: string) => ipcRenderer.invoke('codereview:export-report', reviewId),
    listCommits: (repoId: string) => ipcRenderer.invoke('codereview:list-commits', repoId),
    listBranches: (repoId: string) => ipcRenderer.invoke('codereview:list-branches', repoId),
    listPullRequests: (repoId: string) =>
      ipcRenderer.invoke('codereview:list-pull-requests', repoId),
    visualisePullRequest: (
      repoId: string,
      pullRequestId: string,
      options?: { force?: boolean; reviewId?: string },
    ) => ipcRenderer.invoke('codereview:visualise-pull-request', repoId, pullRequestId, options),
    getPullRequestVisualisation: (repoId: string, pullRequestId: string) =>
      ipcRenderer.invoke('codereview:get-pull-request-visualisation', repoId, pullRequestId),
    exportPullRequestVisualisation: (repoId: string, pullRequestId: string) =>
      ipcRenderer.invoke('codereview:export-pull-request-visualisation', repoId, pullRequestId),
    getPullRequestDiff: (repoId: string, pullRequestId: string) =>
      ipcRenderer.invoke('codereview:get-pull-request-diff', repoId, pullRequestId),
    getChangeSummary: (reviewId: string) =>
      ipcRenderer.invoke('codereview:get-change-summary', reviewId),
    onProgress: (
      callback: (data: { repoId: string; message: string; percent: number }) => void,
    ) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        data: { repoId: string; message: string; percent: number },
      ) => callback(data);
      ipcRenderer.on('codereview:progress', handler);
      return () => ipcRenderer.removeListener('codereview:progress', handler);
    },
  },

  ba: {
    startSession: (workItemId: string, repoId: string) =>
      ipcRenderer.invoke('ba:sessions:start', workItemId, repoId),
    endSession: (sessionId: string) => ipcRenderer.invoke('ba:sessions:end', sessionId),
    listSessions: (workItemId: string) => ipcRenderer.invoke('ba:sessions:list', workItemId),
    listFindings: (workItemId: string) => ipcRenderer.invoke('ba:findings:list', workItemId),
    createFinding: (finding: Parameters<MezairAPI['ba']['createFinding']>[0]) =>
      ipcRenderer.invoke('ba:findings:create', finding),
    updateFinding: (
      id: string,
      updates: { status: import('../shared/types.js').BaFindingStatus },
    ) => ipcRenderer.invoke('ba:findings:update', id, updates),
    deleteFinding: (id: string) => ipcRenderer.invoke('ba:findings:delete', id),
    createWorkItem: (findingId: string, input: import('../shared/types.js').WorkItemCreateInput) =>
      ipcRenderer.invoke('ba:findings:create-work-item', findingId, input),
    getRepoLink: (workItemId: string) => ipcRenderer.invoke('ba:repo-links:get', workItemId),
    setRepoLink: (workItemId: string, repoId: string) =>
      ipcRenderer.invoke('ba:repo-links:set', workItemId, repoId),
    saveMessage: (opts: Parameters<MezairAPI['ba']['saveMessage']>[0]) =>
      ipcRenderer.invoke('ba:messages:save', opts),
    loadMessages: (sessionId: string) => ipcRenderer.invoke('ba:messages:load', sessionId),
    onSpikeDrift: (callback: (data: { workItemId: string; repoId: string }) => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        data: { workItemId: string; repoId: string },
      ) => callback(data);
      ipcRenderer.on('ba:spike-drift', handler);
      return () => ipcRenderer.removeListener('ba:spike-drift', handler);
    },
    onEvent: (callback: (event: import('../shared/types.js').CodexEvent) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, event: unknown) =>
        callback(event as import('../shared/types.js').CodexEvent);
      ipcRenderer.on('chat:event', handler);
      return () => ipcRenderer.removeListener('chat:event', handler);
    },
  },

  adr: {
    listByWorkspace: (workspaceId: string) =>
      ipcRenderer.invoke('adr:list-by-workspace', workspaceId),
  },

  docs: {
    listProjects: (context: DocsRequestContext) =>
      ipcRenderer.invoke('docs:list-projects', context),
    listPages: (spaceKey: string | undefined, context: DocsRequestContext) =>
      ipcRenderer.invoke('docs:list', spaceKey, context),
    listChildren: (pageId: string, context: DocsRequestContext) =>
      ipcRenderer.invoke('docs:list-children', pageId, context),
    checkStaleness: (pageId: string, repoId: string, context: DocsRequestContext) =>
      ipcRenderer.invoke('docs:check-stale', pageId, repoId, context),
    generateUpdate: (pageId: string, repoId: string, context: DocsRequestContext) =>
      ipcRenderer.invoke('docs:generate-update', pageId, repoId, context),
    createPage: (spaceKey: string, title: string, repoId: string, context: DocsRequestContext) =>
      ipcRenderer.invoke('docs:create', spaceKey, title, repoId, context),
    updatePage: (pageId: string, title: string, content: string, context: DocsRequestContext) =>
      ipcRenderer.invoke('docs:update', pageId, title, content, context),
  },

  settings: {
    getThemeDesignOptions: (force) => ipcRenderer.invoke('settings:theme-design-options', force),
    designTheme: (request) => ipcRenderer.invoke('settings:design-theme', request),
    getSecretStorageStatus: () => ipcRenderer.invoke('settings:secret-storage-status'),
    setupSecretVault: (input) => ipcRenderer.invoke('settings:secret-vault-setup', input),
    unlockSecretVault: (passphrase) =>
      ipcRenderer.invoke('settings:secret-vault-unlock', passphrase),
    lockSecretVault: () => ipcRenderer.invoke('settings:secret-vault-lock'),
    selectSecretStorageProvider: (provider) =>
      ipcRenderer.invoke('settings:secret-storage-select', provider),
    migrateSavedCredentials: () => ipcRenderer.invoke('settings:secret-storage-migrate'),
    get: () => ipcRenderer.invoke('settings:get'),
    update: (settings) => ipcRenderer.invoke('settings:update', settings),
    onThemeChanged: (callback) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        settings: Parameters<typeof callback>[0],
      ) => callback(settings);
      ipcRenderer.on('settings:theme-changed', handler);
      return () => ipcRenderer.removeListener('settings:theme-changed', handler);
    },
    getCodexStatus: () => ipcRenderer.invoke('settings:codex-status'),
    getCodexRuntimeStatus: () => ipcRenderer.invoke('settings:codex-runtime-status'),
    installCodexRuntime: () => ipcRenderer.invoke('settings:codex-runtime-install'),
    getCursorStatus: () => ipcRenderer.invoke('settings:cursor-status'),
    getClaudeStatus: (force) => ipcRenderer.invoke('settings:claude-status', force),
    startClaudeLogin: () => ipcRenderer.invoke('settings:claude-login'),
    getMuseStatus: (force) => ipcRenderer.invoke('settings:muse-status', force),
    getAgyStatus: () => ipcRenderer.invoke('settings:agy-status'),
    getDevinStatus: () => ipcRenderer.invoke('settings:devin-status'),
    startDevinLogin: () => ipcRenderer.invoke('settings:devin-login'),
    getLlmGatewayStatus: (forceModels, billingMode) =>
      ipcRenderer.invoke('settings:llmgateway-status', forceModels, billingMode),
    connectLlmGateway: (billingMode) =>
      ipcRenderer.invoke('settings:llmgateway-connect', billingMode),
    disconnectLlmGateway: () => ipcRenderer.invoke('settings:llmgateway-disconnect'),
    setCodexAgentMaxThreads: (maxThreads) =>
      ipcRenderer.invoke('settings:codex-agent-max-threads', maxThreads),
    checkProviderSetup: (provider) => ipcRenderer.invoke('settings:provider-setup', provider),
    testFoundryConnection: (provider) => ipcRenderer.invoke('settings:test-foundry', provider),
    getLocalLlmCapabilities: () => ipcRenderer.invoke('settings:local-llm-capabilities'),
    testLocalLlm: () => ipcRenderer.invoke('settings:test-local-llm'),
    testWorkItemProviderConnection: () => ipcRenderer.invoke('settings:test-workitem-provider'),
    listLinearTeams: () => ipcRenderer.invoke('settings:linear-teams'),
    testConfluenceConnection: () => ipcRenderer.invoke('settings:test-confluence'),
    testDocsProviderConnection: () => ipcRenderer.invoke('settings:test-docs-provider'),
    testGitConnection: () => ipcRenderer.invoke('settings:test-git'),
    getNotionMcpStatus: () => ipcRenderer.invoke('settings:notion-mcp-status'),
    installNotionMcp: () => ipcRenderer.invoke('settings:notion-mcp-install'),
    startNotionOAuthFlow: () => ipcRenderer.invoke('settings:notion-oauth-start'),
    exchangeNotionOAuthCode: (code: string) =>
      ipcRenderer.invoke('settings:notion-oauth-exchange', code),
    getCodexAgentsFile: () => ipcRenderer.invoke('settings:codex-agents:get'),
    saveCodexAgentsFile: (content: string) =>
      ipcRenderer.invoke('settings:codex-agents:save', content),
    resetOnboarding: () => ipcRenderer.invoke('settings:reset-onboarding'),
  },

  codexRegistry: {
    snapshot: () => ipcRenderer.invoke('codex-registry:snapshot'),
    recommendations: () => ipcRenderer.invoke('codex-registry:recommendations'),
    inspectCollection: (input) => ipcRenderer.invoke('codex-registry:inspect-collection', input),
    installCollection: (input) => ipcRenderer.invoke('codex-registry:install-collection', input),
    saveRecommendations: (input) =>
      ipcRenderer.invoke('codex-registry:save-recommendations', input),
    searchSkills: (query: string) => ipcRenderer.invoke('codex-registry:search-skills', query),
    installSkill: (input) => ipcRenderer.invoke('codex-registry:install-skill', input),
    registerMcp: (input) => ipcRenderer.invoke('codex-registry:register-mcp', input),
  },

  usage: {
    dataset: () => ipcRenderer.invoke('usage:dataset'),
    limits: (provider, force) => ipcRenderer.invoke('usage:limits', provider, force),
  },

  syncBackend: {
    discover: (url: string) => ipcRenderer.invoke('sync-backend:discover', url),
    pin: (input: SyncBackendPinInput) => ipcRenderer.invoke('sync-backend:pin', input),
    status: () => ipcRenderer.invoke('sync-backend:status'),
    disconnect: () => ipcRenderer.invoke('sync-backend:disconnect'),
    resolveReview: (backendId: string) =>
      ipcRenderer.invoke('sync-backend:resolve-review', { backendId }),
    integrationPrompt: () => ipcRenderer.invoke('sync-backend:integration-prompt'),
  },

  syncRuntime: {
    remoteCloudPatch: (input, save) =>
      ipcRenderer.invoke('sync-runtime:remote-cloud-patch', input, save),
    reviewCloudLaunch: (input) => ipcRenderer.invoke('sync-runtime:review-cloud-launch', input),
    openCloudLive: (id, chatId, attemptId) =>
      ipcRenderer.invoke('sync-runtime:cloud-live-open', id, chatId, attemptId),
    sendCloudLive: (id, value) => ipcRenderer.invoke('sync-runtime:cloud-live-input', id, value),
    closeCloudLive: (id) => ipcRenderer.invoke('sync-runtime:cloud-live-close', id),
    onCloudLive: (id, callback) => {
      const listener = (
        _: Electron.IpcRendererEvent,
        key: string,
        msg: import('../shared/cloud-live').CloudOutput,
      ) => {
        if (id === key) callback(msg);
      };
      ipcRenderer.on('sync-runtime:cloud-live-output', listener);
      return () => ipcRenderer.removeListener('sync-runtime:cloud-live-output', listener);
    },
    createRemoteChat: (input) => ipcRenderer.invoke('sync-runtime:remote-chat-create', input),
    hasRemoteChatBinding: (workspaceId, threadId, sessionId) =>
      ipcRenderer.invoke('sync-runtime:remote-chat-bound', { workspaceId, threadId, sessionId }),
    listRemoteChats: (workspaceId) =>
      ipcRenderer.invoke('sync-runtime:remote-chat-list', { workspaceId }),
    getRemoteChat: (id) => ipcRenderer.invoke('sync-runtime:remote-chat-get', { id }),
    sendRemoteChat: (input) => ipcRenderer.invoke('sync-runtime:remote-chat-send', input),
    cancelRemoteChat: (id) => ipcRenderer.invoke('sync-runtime:remote-chat-cancel', { id }),
    endRemoteChat: (id) => ipcRenderer.invoke('sync-runtime:remote-chat-end', { id }),

    status: () => ipcRenderer.invoke('sync-runtime:status'),
    onSessionExpiryChanged: (callback) => {
      const handler = (_event: Electron.IpcRendererEvent, expired: boolean) => callback(expired);
      ipcRenderer.on('sync-runtime:session-expiry-changed', handler);
      return () => ipcRenderer.removeListener('sync-runtime:session-expiry-changed', handler);
    },
    listCloudProviderConnections: (): Promise<CloudEnvironmentProviderConnection[]> =>
      ipcRenderer.invoke('sync-runtime:cloud-provider-connections-list'),
    addCloudProviderConnection: (input: {
      provider: EnvironmentProviderId;
      displayName?: string;
      config: Record<string, unknown>;
      secret?: string;
    }): Promise<CloudEnvironmentProviderConnection> =>
      ipcRenderer.invoke('sync-runtime:cloud-provider-connection-add', input),
    removeCloudProviderConnection: (connectionId: string): Promise<boolean> =>
      ipcRenderer.invoke('sync-runtime:cloud-provider-connection-remove', connectionId),
    listLocalCloudEnvironments: (): Promise<LocalCloudEnvironment[]> =>
      ipcRenderer.invoke('sync-runtime:cloud-environments-local-list'),
    listCloudEnvironments: (
      includeTerminal = false,
    ): Promise<{ environments: CloudEnvironmentRecord[] }> =>
      ipcRenderer.invoke('sync-runtime:cloud-environments-list', includeTerminal),
    getManagedEnvironmentLimits: (): Promise<{
      maxTtlSeconds: number;
      maxConcurrent: number;
      /** Missing on older backends. Admission is checked again when allocating. */
      availableSlots?: number;
    }> => ipcRenderer.invoke('sync-runtime:managed-environment-limits'),
    requestCloudEnvironment: (input: {
      provider: EnvironmentProviderId;
      ttlSeconds: number;
      environmentId?: string;
      imageRef?: string;
      networkPolicy?: string[];
      resources?: { vcpus?: number; memoryMb?: number };
      displayName?: string;
      connectionId?: string;
    }): Promise<{ environmentId: string; job: JobSummary }> =>
      ipcRenderer.invoke('sync-runtime:cloud-environment-request', input),
    reapCloudEnvironment: (environmentId: string): Promise<CloudEnvironmentRecord> =>
      ipcRenderer
        .invoke('sync-runtime:cloud-environment-reap', environmentId)
        .then((result: { environment: CloudEnvironmentRecord }) => result.environment),
    preview: () => ipcRenderer.invoke('sync-runtime:preview'),
    signIn: (displayName?: string) => ipcRenderer.invoke('sync-runtime:sign-in', displayName),
    connectHosted: (displayName?: string) =>
      ipcRenderer.invoke('sync-runtime:connect-hosted', displayName),
    cancelSignIn: () => ipcRenderer.invoke('sync-runtime:cancel-sign-in'),
    enrollWithCode: (code: string, displayName?: string) =>
      ipcRenderer.invoke('sync-runtime:enroll-with-code', { code, displayName }),
    issueEnrollmentCode: (): Promise<SyncIssuedEnrollmentCode> =>
      ipcRenderer.invoke('sync-runtime:issue-enrollment-code'),
    spikeEnroll: (input: SyncSpikeEnrollInput) =>
      ipcRenderer.invoke('sync-runtime:spike-enroll', input),
    enable: () => ipcRenderer.invoke('sync-runtime:enable'),
    signOut: () => ipcRenderer.invoke('sync-runtime:sign-out'),
    conflicts: () => ipcRenderer.invoke('sync-runtime:conflicts'),
    resolveConflict: (conflictId: string, resolution: SyncConflictResolutionChoice) =>
      ipcRenderer.invoke('sync-runtime:resolve-conflict', { conflictId, resolution }),
    diagnostics: (): Promise<SyncDiagnostics> => ipcRenderer.invoke('sync-runtime:diagnostics'),
    refreshHostedEntitlement: (focus = false): Promise<SyncHostedStatus | null> =>
      ipcRenderer.invoke('sync-runtime:hosted-refresh', focus),
    openHostedAccount: (): Promise<void> => ipcRenderer.invoke('sync-runtime:open-hosted-account'),
    setMeshWorker: (enabled: boolean): Promise<MeshWorkerStatus> =>
      ipcRenderer.invoke('sync-runtime:mesh-worker-set', { enabled }),
    setMeshMaximumPermissionMode: (
      mode: import('../../cloud/contract/permissions.js').PermissionMode,
    ): Promise<MeshWorkerStatus> =>
      ipcRenderer.invoke('sync-runtime:mesh-maximum-mode-set', { mode }),
    listDevices: (includeWorkers = false): Promise<SyncDevice[]> =>
      ipcRenderer.invoke('sync-runtime:devices-list', includeWorkers),
    renameDevice: (enrollmentId: string, displayName: string): Promise<SyncDeviceRenameResult> =>
      ipcRenderer.invoke('sync-runtime:device-rename', { enrollmentId, displayName }),
    revokeDevice: (enrollmentId: string): Promise<SyncDeviceRevokeResult> =>
      ipcRenderer.invoke('sync-runtime:device-revoke', { enrollmentId }),
    verifyDevice: (enrollmentId: string): Promise<SyncDeviceVerification> =>
      ipcRenderer.invoke('sync-runtime:device-verify', { enrollmentId }),
    getDeviceSecurityStatus: (): Promise<SyncDeviceSecurityStatus> =>
      ipcRenderer.invoke('sync-runtime:device-security-status'),
    setupDeviceRecovery: (policy: SyncDeviceTrustPolicy): Promise<SyncDeviceRecoveryResult> =>
      ipcRenderer.invoke('sync-runtime:device-recovery-setup', { policy }),
    unlockDeviceRecovery: (code: string): Promise<SyncDeviceSecurityStatus> =>
      ipcRenderer.invoke('sync-runtime:device-recovery-unlock', { code }),
    setNewDeviceTrustPolicy: (policy: SyncDeviceTrustPolicy): Promise<SyncDeviceSecurityStatus> =>
      ipcRenderer.invoke('sync-runtime:device-trust-policy-set', { policy }),
    replaceDeviceRecovery: (): Promise<SyncDeviceRecoveryResult> =>
      ipcRenderer.invoke('sync-runtime:device-recovery-replace'),
    resetEncryptedSyncAccount: (
      confirmation: SyncEncryptedSyncAccountResetConfirmation,
    ): Promise<void> =>
      ipcRenderer.invoke('sync-runtime:encrypted-account-reset', { confirmation }),
    approveDeviceTrust: (enrollmentId: string, verificationCode: string): Promise<void> =>
      ipcRenderer.invoke('sync-runtime:device-approve', { enrollmentId, verificationCode }),
    listDashboardRequests: (): Promise<SyncDashboardRequest[]> =>
      ipcRenderer.invoke('sync-runtime:dashboard-requests'),
    listDashboardWorkspaces: (): Promise<SyncDashboardGrantWorkspace[]> =>
      ipcRenderer.invoke('sync-runtime:dashboard-workspaces'),
    decideDashboardRequest: (
      requestId: string,
      decision: 'approved' | 'denied',
      approval?: SyncDashboardGrantApproval,
    ): Promise<SyncDashboardGrantDecisionResult> =>
      ipcRenderer.invoke('sync-runtime:dashboard-decide', {
        requestId,
        decision,
        ...(approval === undefined ? {} : { approval }),
      }),
    revokeDashboardAccess: (requestId: string): Promise<void> =>
      ipcRenderer.invoke('sync-runtime:dashboard-revoke', { requestId }),
    exportDataToFile: (): Promise<SyncDataExportFileResult> =>
      ipcRenderer.invoke('sync-runtime:data-export-file'),
    previewDataImportFromFile: (): Promise<SyncDataImportFilePreview> =>
      ipcRenderer.invoke('sync-runtime:data-import-preview-file'),
    commitDataImport: (operationId: string): Promise<SyncDataImportCommitResult> =>
      ipcRenderer.invoke('sync-runtime:data-import-commit', { operationId }),
    listMeshJobs: (): Promise<JobSummary[]> => ipcRenderer.invoke('sync-runtime:mesh-jobs-list'),
    getMeshJob: (jobId: string): Promise<{ job: JobSummary; attempts: ExecutionAttempt[] }> =>
      ipcRenderer.invoke('sync-runtime:mesh-job-get', { jobId }),
    cancelMeshJob: (jobId: string): Promise<JobSummary> =>
      ipcRenderer.invoke('sync-runtime:mesh-job-cancel', { jobId }),
    getMeshApprovals: (jobId: string): Promise<ApprovalRecord[]> =>
      ipcRenderer.invoke('sync-runtime:mesh-approvals', { jobId }),
    decideMeshApproval: (
      approvalId: string,
      decision: ApprovalDecision,
      reason?: string,
    ): Promise<{ approval: ApprovalRecord; job: JobSummary; duplicate: boolean }> =>
      ipcRenderer.invoke('sync-runtime:mesh-approval-decide', {
        approvalId,
        decision,
        ...(reason === undefined ? {} : { reason }),
      }),
    listMeshHandoffs: (before?: number, fresh = false): Promise<MeshHandoffPage> =>
      ipcRenderer.invoke('sync-runtime:mesh-handoffs', before, fresh),
    meshDeviceRoster: (fresh = false): Promise<SyncDevice[]> =>
      ipcRenderer.invoke('sync-runtime:mesh-device-roster', fresh),
    getMeshJobDetail: (jobId: string): Promise<MeshJobDetail> =>
      ipcRenderer.invoke('sync-runtime:mesh-job-detail', { jobId }),
    onMeshViewsChanged: (callback) => {
      let initial = true;
      const handler = (_event: Electron.IpcRendererEvent, change: MeshViewChange) => {
        initial = false;
        callback(change);
      };
      ipcRenderer.on('sync-runtime:mesh-views-changed', handler);
      // Listen first. A change racing the initial status is always newer.
      void ipcRenderer
        .invoke('sync-runtime:mesh-views-live')
        .then((live: boolean) => {
          if (initial) callback({ areas: [], live });
        })
        .catch(() => undefined);
      return () => {
        initial = false;
        ipcRenderer.removeListener('sync-runtime:mesh-views-changed', handler);
      };
    },
    getSessionMeshState: (sessionId: string): Promise<SessionMeshState> =>
      ipcRenderer.invoke('sync-runtime:session-mesh-state', { sessionId }),
    initiateSessionHandoff: (
      sessionId: string,
      targetEnrollmentId: string,
      cloudAuthChoice?: RemoteCodexAccountAuthChoice,
      grantApproved?: boolean,
    ): Promise<SyncInitiateHandoffResult> =>
      ipcRenderer.invoke('sync-runtime:session-handoff', {
        sessionId,
        targetEnrollmentId,
        cloudAuthChoice,
        grantApproved,
      }),
    observeAttemptActivity: (
      attemptId: string,
      listener: (item: SyncAttemptActivity) => void,
      replayOnly = false,
    ): (() => void) => {
      const observerId = String(++attemptObserverSequence);
      const channel = 'sync-runtime:attempt-activity';
      const handler = (
        _event: Electron.IpcRendererEvent,
        id: string,
        item: SyncAttemptActivity,
      ) => {
        if (id === observerId) listener(item);
      };
      ipcRenderer.on(channel, handler);
      void ipcRenderer.invoke('sync-runtime:attempt-observe', {
        attemptId,
        observerId,
        replayOnly,
      });
      return () => {
        ipcRenderer.removeListener(channel, handler);
        void ipcRenderer.invoke('sync-runtime:attempt-unobserve', { observerId });
      };
    },
  },

  mezairCloud: {
    snapshot: () => ipcRenderer.invoke('mezair-cloud:snapshot'),
    run: (commandId, cwd) => ipcRenderer.invoke('mezair-cloud:run', commandId, cwd),
    openLens: (cwd) => ipcRenderer.invoke('mezair-cloud:open-lens', cwd),
    executionConnection: () => ipcRenderer.invoke('mezair-cloud:execution-connection'),
    saveExecutionConnection: (input) =>
      ipcRenderer.invoke('mezair-cloud:save-execution-connection', input),
    clearExecutionConnection: () => ipcRenderer.invoke('mezair-cloud:clear-execution-connection'),
    testExecutionConnection: () => ipcRenderer.invoke('mezair-cloud:test-execution-connection'),
    listExecutions: () => ipcRenderer.invoke('mezair-cloud:executions-list'),
    getExecution: (executionId) => ipcRenderer.invoke('mezair-cloud:execution-get', executionId),
    startExecution: (input) => ipcRenderer.invoke('mezair-cloud:execution-start', input),
    executionEvents: (executionId, cursor) =>
      ipcRenderer.invoke('mezair-cloud:execution-events', executionId, cursor),
    resolveExecutionApproval: (input) =>
      ipcRenderer.invoke('mezair-cloud:execution-approval', input),
    steerExecution: (executionId, message) =>
      ipcRenderer.invoke('mezair-cloud:execution-steer', executionId, message),
    collectExecution: (executionId) =>
      ipcRenderer.invoke('mezair-cloud:execution-collect', executionId),
    terminateExecution: (executionId) =>
      ipcRenderer.invoke('mezair-cloud:execution-terminate', executionId),
  },

  diagrams: {
    list: (repoId: string) => ipcRenderer.invoke('diagram:list', repoId),
    read: (repoId: string, filename: string) =>
      ipcRenderer.invoke('diagram:read', repoId, filename),
    write: (repoId: string, filename: string, xml: string) =>
      ipcRenderer.invoke('diagram:write', repoId, filename, xml),
    delete: (repoId: string, filename: string) =>
      ipcRenderer.invoke('diagram:delete', repoId, filename),
    generate: (repoId: string, context: string, existingXml?: string) =>
      ipcRenderer.invoke('diagram:generate', repoId, context, existingXml),
    cancelGenerate: () => ipcRenderer.invoke('diagram:cancel-generate'),
    initialize: (repoId: string) => ipcRenderer.invoke('diagram:initialize', repoId),
    dirExists: (repoId: string) => ipcRenderer.invoke('diagram:dir-exists', repoId),
    openEditor: (repoId: string, filename: string) =>
      ipcRenderer.invoke('diagram:open-editor', repoId, filename),
    checkDrawio: () => ipcRenderer.invoke('diagram:check-drawio'),
  },

  workspace: {
    list: () => ipcRenderer.invoke('workspace:list'),
    logoCandidates: (id: string) => ipcRenderer.invoke('workspace:logo-candidates', id),
    activityFeed: () => ipcRenderer.invoke('workspace:activity-feed'),
    get: (id: string) => ipcRenderer.invoke('workspace:get', id),
    getPreferences: (id: string) => ipcRenderer.invoke('workspace:get-preferences', id),
    create: (opts: WorkspaceCreateOptions) => ipcRenderer.invoke('workspace:create', opts),
    update: (id: string, opts: WorkspaceUpdateOptions) =>
      ipcRenderer.invoke('workspace:update', id, opts),
    delete: (id: string) => ipcRenderer.invoke('workspace:delete', id),
    addRepos: (workspaceId: string, repoIds: string[]) =>
      ipcRenderer.invoke('workspace:add-repos', workspaceId, repoIds),
    removeRepos: (workspaceId: string, repoIds: string[]) =>
      ipcRenderer.invoke('workspace:remove-repos', workspaceId, repoIds),
    updatePreferences: (
      workspaceId: string,
      updates: {
        workitems?: Record<string, unknown>;
        docs?: Record<string, unknown>;
        launch?: Record<string, unknown>;
      },
    ) => ipcRenderer.invoke('workspace:update-preferences', workspaceId, updates),
    clearPreferences: (workspaceId: string, sections?: Array<'workitems' | 'docs' | 'launch'>) =>
      ipcRenderer.invoke('workspace:clear-preferences', workspaceId, sections),
    exportVSCodeWorkspace: (workspaceId: string) =>
      ipcRenderer.invoke('workspace:export-vscode', workspaceId),
    openInNewWindow: (workspaceId: string) =>
      ipcRenderer.invoke('workspace:open-in-new-window', workspaceId),
    repoDefinitions: (workspaceId: string) =>
      ipcRenderer.invoke('workspace:repo-definitions', workspaceId),
    mapRepo: (workspaceId: string, portableId: string, repoId: string) =>
      ipcRenderer.invoke('workspace:map-repo', workspaceId, portableId, repoId),
    syncedSetups: () => ipcRenderer.invoke('workspace:synced-setups'),
    previewCheckouts: (id: string, root?: string, scopeKey?: string) =>
      ipcRenderer.invoke('workspace:preview-checkouts', id, root, scopeKey),
    checkUpdate: (id: string, portableId: string, scopeKey?: string) =>
      ipcRenderer.invoke('workspace:check-update', id, portableId, scopeKey),
    applyUpdate: (id: string, portableId: string, planId: string, scopeKey?: string) =>
      ipcRenderer.invoke('workspace:apply-update', id, portableId, planId, scopeKey),
    startClone: (input: WorkspaceCloneRequest, scopeKey?: string) =>
      ipcRenderer.invoke('workspace:start-clone', input, scopeKey),
    linkRepo: (
      workspaceId: string,
      portableId: string,
      checkoutPath: string,
      options?: { allowRemoteDivergence?: boolean; replaceMissingRepoId?: string },
      scopeKey?: string,
    ) =>
      ipcRenderer.invoke(
        'workspace:link-repo',
        workspaceId,
        portableId,
        checkoutPath,
        options,
        scopeKey,
      ),
    removeCheckout: (
      workspaceId: string,
      portableId: string,
      options?: { deleteCheckout?: boolean },
    ) => ipcRenderer.invoke('workspace:remove-checkout', workspaceId, portableId, options),
    purgeQuarantine: (quarantineId: string) =>
      ipcRenderer.invoke('workspace:purge-quarantine', quarantineId),
    materializationOps: (workspaceId: string) =>
      ipcRenderer.invoke('workspace:materialization-ops', workspaceId),
    bootstrapStatus: (workspaceId: string) =>
      ipcRenderer.invoke('workspace:bootstrap-status', workspaceId),
    bootstrapApprove: (workspaceId: string, options?: { shellApproved?: boolean }) =>
      ipcRenderer.invoke('workspace:bootstrap-approve', workspaceId, options),
    bootstrapRun: (workspaceId: string) =>
      ipcRenderer.invoke('workspace:bootstrap-run', workspaceId),
    bootstrapApprovals: (workspaceId: string) =>
      ipcRenderer.invoke('workspace:bootstrap-approvals', workspaceId),
    bootstrapRevokeApproval: (approvalId: string) =>
      ipcRenderer.invoke('workspace:bootstrap-revoke-approval', approvalId),
  },

  agents: {
    list: () => ipcRenderer.invoke('agents:list'),
    save: (input: EditableAgentInput, agentId?: string) =>
      ipcRenderer.invoke('agents:save', input, agentId),
    delete: (agentId: string) => ipcRenderer.invoke('agents:delete', agentId),
  },

  workspaceScaffold: {
    start: (workspaceId: string, rootPath: string) =>
      ipcRenderer.invoke('workspace-scaffold:start', workspaceId, rootPath),
    getByWorkspace: (workspaceId: string) =>
      ipcRenderer.invoke('workspace-scaffold:get-by-workspace', workspaceId),
    maybeComplete: (workspaceId: string, assistantMessage: string) =>
      ipcRenderer.invoke('workspace-scaffold:maybe-complete', workspaceId, assistantMessage),
    cancel: (workspaceId: string) => ipcRenderer.invoke('workspace-scaffold:cancel', workspaceId),
  },

  launch: {
    getPendingIntent: () => ipcRenderer.invoke('launch:get-pending-intent'),
    clearPendingIntent: () => ipcRenderer.invoke('launch:clear-pending-intent'),
    onIntent: (
      callback: (intent: import('../shared/types.js').OpenInMezairLaunchIntent) => void,
    ) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        intent: import('../shared/types.js').OpenInMezairLaunchIntent,
      ) => callback(intent);
      ipcRenderer.on('launch:intent', handler);
      return () => ipcRenderer.removeListener('launch:intent', handler);
    },
  },

  design: {
    checkReadiness: () => ipcRenderer.invoke('design:check-readiness'),
    registerFigmaMcp: () =>
      ipcRenderer.invoke('design:register-figma-mcp') as Promise<{
        success: boolean;
        error?: string;
      }>,
    installFrontendSkill: () =>
      ipcRenderer.invoke('design:install-frontend-skill') as Promise<{
        success: boolean;
        error?: string;
      }>,
  },

  governance: {
    listBoards: (workspaceId: string) => ipcRenderer.invoke('governance:list-boards', workspaceId),
    createBoard: (workspaceId: string, name: string, description?: string) =>
      ipcRenderer.invoke('governance:create-board', workspaceId, name, description),
    updateBoard: (id: string, opts: { name?: string; description?: string }) =>
      ipcRenderer.invoke('governance:update-board', id, opts),
    deleteBoard: (id: string) => ipcRenderer.invoke('governance:delete-board', id),
    listDocuments: (workspaceId: string, boardId?: string) =>
      ipcRenderer.invoke('governance:list-documents', workspaceId, boardId),
    addDocument: (workspaceId: string, filePath: string, boardId?: string, description?: string) =>
      ipcRenderer.invoke('governance:add-document', workspaceId, filePath, boardId, description),
    updateDocument: (id: string, opts: { boardId?: string | null; description?: string }) =>
      ipcRenderer.invoke('governance:update-document', id, opts),
    removeDocument: (id: string) => ipcRenderer.invoke('governance:remove-document', id),
    selectFiles: () => ipcRenderer.invoke('governance:select-files'),
  },

  lifecycle: {
    createItem: (workspaceId: string, opts: Record<string, unknown>) =>
      ipcRenderer.invoke('lifecycle:create-item', workspaceId, opts),
    updateItem: (id: string, opts: Record<string, unknown>) =>
      ipcRenderer.invoke('lifecycle:update-item', id, opts),
    deleteItem: (id: string) => ipcRenderer.invoke('lifecycle:delete-item', id),
    getItem: (id: string) => ipcRenderer.invoke('lifecycle:get-item', id),
    listItems: (workspaceId: string, filters?: Record<string, unknown>) =>
      ipcRenderer.invoke('lifecycle:list-items', workspaceId, filters),
    linkRepos: (lifecycleItemId: string, repoIds: string[]) =>
      ipcRenderer.invoke('lifecycle:link-repos', lifecycleItemId, repoIds),
    unlinkRepo: (lifecycleItemId: string, repoId: string) =>
      ipcRenderer.invoke('lifecycle:unlink-repo', lifecycleItemId, repoId),
    listStages: (workspaceId: string) => ipcRenderer.invoke('lifecycle:list-stages', workspaceId),
    updateStages: (workspaceId: string, stages: Record<string, unknown>[]) =>
      ipcRenderer.invoke('lifecycle:update-stages', workspaceId, stages),
    resetStages: (workspaceId: string) => ipcRenderer.invoke('lifecycle:reset-stages', workspaceId),

    getGateTemplates: (workspaceId: string) =>
      ipcRenderer.invoke('lifecycle:get-gate-templates', workspaceId),
    updateGateTemplate: (workspaceId: string, gate: GateId, updates: GateTemplateUpdate) =>
      ipcRenderer.invoke('lifecycle:update-gate-template', workspaceId, gate, updates),
    resetGateTemplates: (workspaceId: string) =>
      ipcRenderer.invoke('lifecycle:reset-gate-templates', workspaceId),

    checkReadiness: (lifecycleItemId: string, gate: string) =>
      ipcRenderer.invoke('lifecycle:check-readiness', lifecycleItemId, gate),

    recordGateDecision: (lifecycleItemId: string, opts: Record<string, unknown>) =>
      ipcRenderer.invoke('lifecycle:record-gate-decision', lifecycleItemId, opts),
    listGateDecisions: (lifecycleItemId: string) =>
      ipcRenderer.invoke('lifecycle:list-gate-decisions', lifecycleItemId),

    runImpactAnalysis: (lifecycleItemId: string, opts: Record<string, unknown>) =>
      ipcRenderer.invoke('lifecycle:run-impact-analysis', lifecycleItemId, opts),
    getImpactAnalysis: (id: string) => ipcRenderer.invoke('lifecycle:get-impact-analysis', id),
    listImpactAnalyses: (lifecycleItemId: string) =>
      ipcRenderer.invoke('lifecycle:list-impact-analyses', lifecycleItemId),

    generateHandoverPack: (lifecycleItemId: string) =>
      ipcRenderer.invoke('lifecycle:generate-handover-pack', lifecycleItemId),
    listHandoverPacks: (lifecycleItemId: string) =>
      ipcRenderer.invoke('lifecycle:list-handover-packs', lifecycleItemId),
    exportHandoverPack: (packId: string) =>
      ipcRenderer.invoke('lifecycle:export-handover-pack', packId),

    onAnalysisProgress: (
      callback: (data: { lifecycleItemId: string; message: string; percent: number }) => void,
    ) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        data: { lifecycleItemId: string; message: string; percent: number },
      ) => callback(data);
      ipcRenderer.on('lifecycle:analysis-progress', handler);
      return () => ipcRenderer.removeListener('lifecycle:analysis-progress', handler);
    },
    onHandoverProgress: (
      callback: (data: {
        lifecycleItemId: string;
        section: string;
        message: string;
        percent: number;
      }) => void,
    ) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        data: { lifecycleItemId: string; section: string; message: string; percent: number },
      ) => callback(data);
      ipcRenderer.on('lifecycle:handover-progress', handler);
      return () => ipcRenderer.removeListener('lifecycle:handover-progress', handler);
    },
  },

  terminal: {
    create: (workspaceId: string, repoId: string, cwd: string) =>
      ipcRenderer.invoke('terminal:create', { workspaceId, repoId, cwd }),
    list: (workspaceId: string) => ipcRenderer.invoke('terminal:list', { workspaceId }),
    attach: (terminalId: string, afterSequence?: number) =>
      ipcRenderer.invoke('terminal:attach', { terminalId, afterSequence }),
    detach: (terminalId: string) => ipcRenderer.send('terminal:detach', { terminalId }),
    input: (terminalId: string, data: string) =>
      ipcRenderer.send('terminal:input', { terminalId, data }),
    resize: (terminalId: string, cols: number, rows: number) =>
      ipcRenderer.send('terminal:resize', { terminalId, cols, rows }),
    close: (terminalId: string) => ipcRenderer.invoke('terminal:close', { terminalId }),
    onData: (callback: (data: TerminalDataEvent) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: TerminalDataEvent) => callback(data);
      ipcRenderer.on('terminal:data', handler);
      return () => ipcRenderer.removeListener('terminal:data', handler);
    },
    onExit: (callback: (data: TerminalExitEvent) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: TerminalExitEvent) => callback(data);
      ipcRenderer.on('terminal:exit', handler);
      return () => ipcRenderer.removeListener('terminal:exit', handler);
    },
    onClosed: (callback: (data: TerminalClosedEvent) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: TerminalClosedEvent) => callback(data);
      ipcRenderer.on('terminal:closed', handler);
      return () => ipcRenderer.removeListener('terminal:closed', handler);
    },
  },

  browser: {
    listTargets: () => ipcRenderer.invoke('browser:list-targets'),
    addTarget: (url: string) => ipcRenderer.invoke('browser:add-target', url),
    getBridgeStatus: () => ipcRenderer.invoke('browser:get-bridge-status'),
    startBridge: (id: number, workspaceId: string) =>
      ipcRenderer.invoke('browser:start-bridge', id, workspaceId),
    stopBridge: () => ipcRenderer.invoke('browser:stop-bridge'),
    attachDebugger: (id: number, workspaceId: string) =>
      ipcRenderer.invoke('browser:attach-debugger', id, workspaceId),
    detachDebugger: (id: number) => ipcRenderer.invoke('browser:detach-debugger', id),
    registerMcp: () =>
      ipcRenderer.invoke('browser:register-mcp') as Promise<{ success: boolean; error?: string }>,
    onTargetDetected: (callback: (target: DevServerTarget) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, target: DevServerTarget) => callback(target);
      ipcRenderer.on('browser:target-detected', handler);
      return () => ipcRenderer.removeListener('browser:target-detected', handler);
    },
  },

  simulatorPreview: {
    getStatus: () => ipcRenderer.invoke('simulator-preview:get-status'),
    start: (options?: SimulatorPreviewStartOptions) =>
      ipcRenderer.invoke('simulator-preview:start', options),
    stop: () => ipcRenderer.invoke('simulator-preview:stop'),
  },

  argent: {
    getSnapshot: () => ipcRenderer.invoke('argent:get-snapshot'),
    runCommand: (commandId: ArgentCommandId) => ipcRenderer.invoke('argent:run-command', commandId),
    startSimulatorPreview: () => ipcRenderer.invoke('argent:start-simulator-preview'),
  },

  editor: {
    getStatus: () => ipcRenderer.invoke('editor:get-status'),
    start: (workspaceId: string) => ipcRenderer.invoke('editor:start', workspaceId),
    stop: () => ipcRenderer.invoke('editor:stop'),
    focusTarget: (target: EmbeddedEditorTarget, options?: { startServer?: boolean }) =>
      ipcRenderer.invoke('editor:focus-target', target, options),
    openExternal: (target: EmbeddedEditorTarget) =>
      ipcRenderer.invoke('editor:open-external', target),
  },

  git: {
    status: (repoId: string) => ipcRenderer.invoke('git:status', repoId),
    workspaceStatus: (repoIds: string[]) => ipcRenderer.invoke('git:workspace-status', repoIds),
    stage: (repoId: string, paths: string[]) => ipcRenderer.invoke('git:stage', repoId, paths),
    unstage: (repoId: string, paths: string[]) => ipcRenderer.invoke('git:unstage', repoId, paths),
    discard: (repoId: string, paths: string[]) => ipcRenderer.invoke('git:discard', repoId, paths),
    discardReviewed: (repoId: string, filePath: string, fingerprint: string) =>
      ipcRenderer.invoke('git:discard-reviewed', repoId, filePath, fingerprint),
    applyHunk: (
      repoId: string,
      filePath: string,
      hunkIndex: number,
      fingerprint: string,
      action: 'stage' | 'unstage' | 'discard',
    ) => ipcRenderer.invoke('git:apply-hunk', repoId, filePath, hunkIndex, fingerprint, action),
    commit: (repoId: string, message: string) => ipcRenderer.invoke('git:commit', repoId, message),
    generateCommitMessage: (repoId: string) =>
      ipcRenderer.invoke('git:generate-commit-message', repoId),
    createPullRequest: (repoId: string) => ipcRenderer.invoke('git:create-pull-request', repoId),
    prepareTurnDelivery: (repoId, paths, mode) =>
      ipcRenderer.invoke('git:prepare-turn-delivery', repoId, paths, mode),
    commitTurnDelivery: (repoId, reviewId, message) =>
      ipcRenderer.invoke('git:commit-turn-delivery', repoId, reviewId, message),
    createTurnPullRequest: (repoId, reviewId, message) =>
      ipcRenderer.invoke('git:create-turn-pull-request', repoId, reviewId, message),
    push: (repoId: string, remote?: string, branch?: string, setUpstream?: boolean) =>
      ipcRenderer.invoke('git:push', repoId, remote, branch, setUpstream),
    pull: (repoId: string, remote?: string, branch?: string) =>
      ipcRenderer.invoke('git:pull', repoId, remote, branch),
    fetch: (repoId: string, remote?: string) => ipcRenderer.invoke('git:fetch', repoId, remote),
    log: (repoId: string, count?: number) => ipcRenderer.invoke('git:log', repoId, count),
    branches: (repoId: string) => ipcRenderer.invoke('git:branches', repoId),
    createBranch: (repoId: string, name: string, startPoint?: string) =>
      ipcRenderer.invoke('git:create-branch', repoId, name, startPoint),
    switchBranch: (repoId: string, name: string) =>
      ipcRenderer.invoke('git:switch-branch', repoId, name),
    deleteBranch: (repoId: string, name: string, force?: boolean) =>
      ipcRenderer.invoke('git:delete-branch', repoId, name, force),
    diff: (repoId: string, filePath: string, staged: boolean) =>
      ipcRenderer.invoke('git:diff', repoId, filePath, staged),
    merge: (repoId: string, branch: string) => ipcRenderer.invoke('git:merge', repoId, branch),
  },

  cicd: {
    analyze: (repoId: string) => ipcRenderer.invoke('cicd:analyze', repoId),
    createPipeline: (repoId: string, input) =>
      ipcRenderer.invoke('cicd:create-pipeline', repoId, input),
  },

  voice: {
    requestPermission: () => ipcRenderer.invoke('voice:request-permission'),
    startListening: () => ipcRenderer.invoke('voice:start-listening'),
    stopListening: () => ipcRenderer.invoke('voice:stop-listening'),
    getStatus: () => ipcRenderer.invoke('voice:get-status'),
    onResult: (callback: (text: string) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, text: string) => callback(text);
      ipcRenderer.on('voice:result', handler);
      return () => ipcRenderer.removeListener('voice:result', handler);
    },
    onError: (callback: (error: string) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, error: string) => callback(error);
      ipcRenderer.on('voice:error', handler);
      return () => ipcRenderer.removeListener('voice:error', handler);
    },
    onStatus: (callback: (status: 'listening' | 'stopped' | 'error') => void) => {
      const handler = (_e: Electron.IpcRendererEvent, status: 'listening' | 'stopped' | 'error') =>
        callback(status);
      ipcRenderer.on('voice:status', handler);
      return () => ipcRenderer.removeListener('voice:status', handler);
    },
  },

  dependencies: {
    list: (repoId: string) => ipcRenderer.invoke('dependencies:list', repoId),
    audit: (repoId: string, manager: 'npm' | 'pnpm' | 'yarn' | 'nuget' | 'python') =>
      ipcRenderer.invoke('dependencies:audit', repoId, manager),
    auditLicenses: (repoId: string) => ipcRenderer.invoke('dependencies:audit-licenses', repoId),
    exportSbom: (repoId: string, format: 'cyclonedx-json' | 'spdx-json' | 'csv') =>
      ipcRenderer.invoke('dependencies:export-sbom', repoId, format),
  },

  compliance: {
    connect: (workspaceId: string) => ipcRenderer.invoke('compliance:connect', workspaceId),
    cancel: (workspaceId: string) => ipcRenderer.invoke('compliance:cancel', workspaceId),
    repos: (workspaceId: string, ids: string[]) =>
      ipcRenderer.invoke('compliance:repos', workspaceId, ids),
    suggestions: (workspaceId: string) => ipcRenderer.invoke('compliance:suggestions', workspaceId),
    action: (workspaceId: string, input: import('../shared/compliance-project').ComplianceAction) =>
      ipcRenderer.invoke('compliance:action', workspaceId, input),
    export: (workspaceId: string, projectId: string, packId: string, revision: number) =>
      ipcRenderer.invoke('compliance:export', workspaceId, projectId, packId, revision),
    project: (workspaceId: string, token?: string) =>
      ipcRenderer.invoke('compliance:project', workspaceId, token),
    disconnect: (workspaceId: string) => ipcRenderer.invoke('compliance:disconnect', workspaceId),
    evidence: (
      workspaceId: string,
      input: import('../shared/compliance-project').ComplianceEvidence,
    ) => ipcRenderer.invoke('compliance:evidence', workspaceId, input),
    open: (destination: 'projects' | 'billing' | 'audit', projectId?: string) =>
      ipcRenderer.invoke('compliance:open', destination, projectId),
    generate: (repoId: string, docType: ComplianceDocType) =>
      ipcRenderer.invoke('compliance:generate', repoId, docType),
    list: (repoId: string) => ipcRenderer.invoke('compliance:list', repoId),
    read: (repoId: string, docType: ComplianceDocType) =>
      ipcRenderer.invoke('compliance:read', repoId, docType),
    onProgress: (
      callback: (data: {
        repoId: string;
        docType: ComplianceDocType;
        message: string;
        percent: number;
      }) => void,
    ) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        data: { repoId: string; docType: ComplianceDocType; message: string; percent: number },
      ) => callback(data);
      ipcRenderer.on('compliance:progress', handler);
      return () => ipcRenderer.removeListener('compliance:progress', handler);
    },
  },
  surfaces: surfacesBridge,
  shares: sharesBridge,
  library: libraryBridge,
};

contextBridge.exposeInMainWorld('mezair', api);
contextBridge.exposeInMainWorld('devhub', api);

contextBridge.exposeInMainWorld('brand', {
  get: () => ipcRenderer.invoke('brand:get'),
});
