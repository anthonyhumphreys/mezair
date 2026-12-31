import { CloudLaunchConsent } from './CloudLaunchConsent';
import { CloudSessionLive } from './CloudSessionLive';
import { LOST_CHAT_TARGET, grantDescription, workerProviderLabel } from './remote-launch';
import { lastCloudExchange } from './cloud-exchange';
import { localOnlyProvider, OPEN_CLAUDE_TERMINAL } from '../../../shared/remote-chat';
import {
  useChatModel,
  useChatArtifacts,
  useChatExecution,
  useChatCommands,
} from '../../contexts/ChatChannels';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AgentUIPlanIntent, AgentUIQuestionIntent } from '../../../shared/agent-ui-intents';
import type {
  CodexMode,
  AgentProvider,
  ChatAttachment,
  ChatBusyEnterAction,
  ChatCheckpointRestoreResult,
  ChatLayout,
  Persona,
  ReasoningEffort,
  UserRole,
} from '../../../shared/types';
import { ROLE_FEATURES, ROLE_RECOMMENDED_PERSONAS } from '../../../shared/types';
import { ChatInput, type ChatSlashCommand } from './ChatInput';
import { ChatComposerDock } from './shared/ChatComposerDock';
import { ChatThreadRail } from './ChatThreadRail';
import { WorkItemThreadRail } from './WorkItemThreadRail';
import { ChatHeader } from './ChatHeader';
import { ExternalAgentInterrupts, ExternalAgentLauncher } from './ExternalAgentControls';
import type { ExternalAgentThreadStatus } from '../../../shared/ag-ui';
import { ChatTranscript } from './ChatTranscript';
import { deriveChatPaneState, type ChatPaneKind } from './ChatPaneState';
import { ChatPersonaPicker } from './ChatPersonaPicker';
import { ChatSidePanels } from './ChatSidePanels';
import { ChatReviewFeedbackProvider } from './ChatReviewFeedbackContext';
import {
  formatChatReviewFeedbackPrompt,
  type ChatReviewFeedbackDraft,
} from './chat-review-feedback';
import { useChatScroll } from './useChatScroll';
import { buildFindingFollowUpPrompt } from './ChatFindingCard';
import {
  PendingQuestionPrompt,
  PendingRequestPointer,
  PlanChip,
  WorkflowActionConfirmation,
} from './ChatPromptOverlays';
import { ChatAttentionSlot, type ChatAttentionItem } from './ChatAttentionSlot';
import { CheckpointRewindDialog, useThreadCheckpoints } from './turn-changes/CheckpointRewind';
import { adjacentThreadId, nextThreadNeedingYou } from './chat-thread-nav';
import { isEditableShortcutTarget } from '../../utils/keyboard';
import { useChatErrorRecovery } from './useChatErrorRecovery';
import { createChatTurnComposer } from './chat-turns';
import { buildChatRequestTargetDomId, getPendingQuestionTarget } from './chat-run-outcome';
import { threadHasStarted, useChatContext } from '../../contexts/ChatContext';
import { useWorkspace, repoIsMapped } from '../../contexts/WorkspaceContext';
import { WorkspaceReadinessStrip } from '../workspace/WorkspaceReadinessStrip';
import { getStarterPrompts } from '../../utils/starter-prompts';
import { DesignProvider } from '../../contexts/DesignContext';
import { RepoSelector } from '../shared/RepoSelector';
import { AttachThreadRepo, FirstCommitNotice } from './ThreadRepositoryNotice';
import { ThreadCheckoutPicker } from './ThreadCheckoutPicker';
import { GovernanceSelector } from '../shared/GovernanceSelector';
import { extractFindings, type ExtractedFinding } from '../../utils/finding-parser';
import type { ExecutionStrategy } from '../../utils/execution-strategy';
import { useChatRunTarget } from './useChatRunTarget';
import { ChatRunTargetSelect } from './ChatRunTargetSelect';
import { WorkspaceSetupPanel } from '../workspace/WorkspaceSetupPanel';
import { CredentialStorageSetup } from '../onboard/CredentialStorageSetup';
import { Dialog } from '../ui/Dialog';
import { useCredentialStorage } from '../../hooks/useCredentialStorage';
import { RemoteThreadTranscript } from './RemoteThreadTranscript';
import { SettingsLink } from '../shared/SettingsLink';
import { SessionOwnershipChip } from './SessionOwnershipChip';
import {
  buildExecutionTopology,
  createExecutionEntriesSelector,
} from '../../utils/execution-topology';
import { CHAT_PREFILL_EVENT, CHAT_SEND_EVENT } from './chat-prefill';
import { resolveChatFastModeTarget } from '../../utils/chat-fast-mode';
import { useChatPanels, type ChatPanelId } from './useChatPanels';
import { SurfacesProvider } from '../surfaces/SurfacesProvider';
import { SurfaceStage } from '../surfaces/SurfaceStage';
import { useChatViewData } from './useChatViewData';
import { useChatRouteIntents } from './useChatRouteIntents';
import { useChatWorkflowAction } from './useChatWorkflowAction';
import { useThreadAccess } from './useThreadAccess';
import {
  chatAccessOptionsForProvider,
  beginThreadAccessChange,
  remoteThreadAccessError,
  requestedChatAccessMode,
  resolveChatAccessDisplay,
  resolveThreadAccessDisplay,
  type ChatAccessOption,
} from './thread-access';
import { isAcpAgentProvider, isLocalChatOnlyProvider } from '../../../shared/agent-providers';
import { agentProviderLabel } from '../../utils/agent-display';
import { buildMessageReusePrefill, shouldFocusChatComposerFromKey } from './chat-view-utils';
import { WORKSPACE_REPOSITORIES_PATH } from '../../utils/sidebar-navigation';
import { composerRecoveryScope, useScopedComposerRecovery } from './useScopedComposerRecovery';

// Re-exported for the existing `../ChatView` import path used by tests.
export {
  buildMessageReusePrefill,
  getChatTurnLiveState,
  getNewChatThreadActionLabel,
  isNearChatBottom,
  shouldFocusChatComposerFromKey,
  shouldShowTurnActivityStatus,
} from './chat-view-utils';

const ITSM_PERSONA_IDS = new Set(ROLE_RECOMMENDED_PERSONAS.itsm ?? []);

/** H13 — slash-command copy names the agent the thread actually runs on. */
function buildSlashCommands(agentLabel: string): ChatSlashCommand[] {
  return [
    {
      id: 'new',
      command: '/new',
      label: 'New thread',
      description: 'Start a fresh chat thread.',
      insertText: '/new',
    },
    {
      id: 'plan',
      command: '/plan',
      label: 'Plan work item',
      description: `Ask ${agentLabel} to plan an ADO work item.`,
      insertText: '/plan ADO-',
    },
    {
      id: 'fix',
      command: '/fix',
      label: 'Fix work item',
      description: `Ask ${agentLabel} to implement an ADO work item.`,
      insertText: '/fix ADO-',
    },
    {
      id: 'review',
      command: '/review',
      label: 'Review my changes',
      description: `Ask ${agentLabel} to review your current changes as a Review surface.`,
      insertText: 'Review my current changes and publish a review surface.',
    },
    {
      id: 'review-item',
      command: '/review-item',
      label: 'Review work item',
      description: `Ask ${agentLabel} to review an ADO work item.`,
      insertText: '/review ADO-',
    },
    {
      id: 'visualize',
      command: '/visualize',
      label: 'Visualize',
      description: `Ask ${agentLabel} to answer visually with a sketch.`,
      insertText: 'Answer visually with a sketch: ',
    },
  ];
}

interface ChatViewProps {
  userRole: UserRole;
}

const EMPTY_FINDINGS: (ExtractedFinding & { idx: number })[] = [];

export function ChatView({ userRole }: ChatViewProps) {
  const {
    personas,
    activePersona,
    entries,
    activeRepos,
    selectedGovernanceDocs,
    setSelectedGovernanceDocs,
    scaffoldModeActive,
    scaffoldStatus,
    error,
    threads,
    activeThread,
    startExternalAgentThread,
    answerExternalAgent,
    activeThreadId,
    isTemporaryChat,
    endTemporaryChat,
    chatLayout,
    sideQuestion,
    historyReady,
    historyHasEarlier,
    historyLoadingEarlier,
    loadEarlierHistory,
    threadViewSnapshot,
    setActiveRepos,
    attachFirstRepo,
    chooseCheckout,
    selectThread,
    renameThread,
    settleThread,
    deleteThread,
    forkThread,
    setChatLayout,
    selectWorkItemThread,
    startWorkItemThread,
  } = useChatContext();
  const {
    model,
    modelProvider,
    modelOptions,
    modelPickerPreferences,
    reasoningLevel,
    reasoningOptions,
    collaborationMode,
    setModel,
    setReasoningLevel,
    setCollaborationMode,
  } = useChatModel();
  const { activeArtifacts, discardArtifact } = useChatArtifacts();
  const { session, busy, liveThreadStatuses, activePlan, agentUIIntents, activeGoal } =
    useChatExecution();
  const {
    send,
    followUp,
    startSideQuestion,
    returnFromSideQuestion,
    switchPersona,
    interrupt,
    stopSession,
    invalidateThreadAccess,
    startNewSession,
    ensureChatThread,
  } = useChatCommands();

  const {
    repos,
    featureAvailability,
    activeScaffoldSession,
    activeWorkspace,
    workspaceAccessDefault,
    setWorkspaceAccessDefault,
  } = useWorkspace();
  const navigate = useNavigate();

  const [showFindings, setShowFindings] = useState(true);
  const [checkoutReview, setCheckoutReview] = useState<string>();
  const [unlockMesh, setUnlockMesh] = useState(false);
  const [dismissedFindings, setDismissedFindings] = useState<Set<number>>(new Set());
  const recoveryPersona =
    !isTemporaryChat && chatLayout === 'workitems'
      ? 'workitem-layout'
      : (activePersona?.id ?? 'no-persona');
  const composerScope = composerRecoveryScope(activeWorkspace?.id, activeThreadId, recoveryPersona);
  const composerScopeRef = useRef(composerScope);
  composerScopeRef.current = composerScope;
  const {
    prefill: composerPrefill,
    setPrefill: setComposerPrefill,
    recover: recoverComposer,
    acknowledge: acknowledgePrefill,
    markTextApplied: markPrefillTextApplied,
  } = useScopedComposerRecovery(composerScope);
  const [reviewRevision, setReviewRevision] = useState(0);
  const [executionStrategy, setExecutionStrategy] = useState<ExecutionStrategy>('auto');
  const [fastMode, setFastMode] = useState(false);
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  // H2 — transient composer notice (queued-send ack / rejected send).
  const [pendingChatActions, setPendingChatActions] = useState<
    Array<{
      id: string;
      text: string;
      threadId?: string;
      personaId?: string;
      attachments?: ChatAttachment[];
      complete?: (success: boolean) => void;
      scope: string;
    }>
  >([]);
  const pendingChatAction = pendingChatActions[0] ?? null;
  const [actionSubmitting, setActionSubmitting] = useState(false);
  const actionInFlight = useRef(false);
  const requestChatAction = useCallback(
    (
      text: string,
      threadId?: string,
      personaId?: string,
      attachments: ChatAttachment[] = [],
      complete?: (success: boolean) => void,
    ) => {
      const action = {
        id: crypto.randomUUID(),
        text,
        threadId,
        personaId,
        attachments,
        complete,
        scope: composerRecoveryScope(
          activeWorkspace?.id,
          threadId ?? activeThreadId,
          recoveryPersona === 'workitem-layout' ? recoveryPersona : (personaId ?? recoveryPersona),
        ),
      };
      setPendingChatActions((pending) => [...pending, action]);
    },
    [activeWorkspace?.id, activeThreadId, recoveryPersona],
  );
  const [sendNotice, setSendNotice] = useState<string | null>(null);
  const [designSidebarCollapsed, setDesignSidebarCollapsed] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const panelsGroupRef = useRef<HTMLDivElement>(null);
  const appliedItsmDefaultRef = useRef(false);

  const focusPanelsControl = useCallback(() => {
    window.requestAnimationFrame(() => {
      panelsGroupRef.current
        ?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"], [role="radio"]')
        ?.focus();
    });
  }, []);

  // --- Extracted hooks -------------------------------------------------------

  const isBaPersona = activePersona?.id === 'ba';
  const isDesignPersona = activePersona?.id === 'design';
  const isDbExpertPersona = activePersona?.id === 'db-expert';
  const isItsmPersona = activePersona ? ITSM_PERSONA_IDS.has(activePersona.id) : false;
  const isWorkItemLayout = !isTemporaryChat && chatLayout === 'workitems';
  const browserAvailable = ROLE_FEATURES[userRole].includes('browser');

  const planIntents = useMemo(
    () => agentUIIntents.filter((intent): intent is AgentUIPlanIntent => intent.kind === 'plan'),
    [agentUIIntents],
  );
  const visiblePlanIntent = planIntents.find(
    (intent) =>
      intent.lifecycle !== 'dismissed' &&
      intent.lifecycle !== 'expired' &&
      intent.payload.lifecycle !== 'archived' &&
      !intent.presentation.hidden,
  );

  // The sticky Plan chip follows the plan still in progress.
  const stickyPlanIntent =
    visiblePlanIntent?.payload.lifecycle === 'active' ? visiblePlanIntent : undefined;
  const stickyPlanSnapshot =
    !visiblePlanIntent && activePlan?.steps.some((step) => step.status !== 'completed')
      ? activePlan
      : null;

  const panels = useChatPanels(activeWorkspace?.id);

  const { activeSessions, executionSessionStates, setExecutionSessionStates } = useChatViewData();

  const {
    pendingWorkflowAction,
    confirmingWorkflowAction,
    workflowActionError,
    handleComposerSend,
    confirmWorkflowAction,
    keepWorkflowPromptInChat,
  } = useChatWorkflowAction({
    activeWorkspace,
    executionStrategy,
    fastMode,
    send,
    startNewSession,
  });

  const retireThreadAccess = useCallback(
    async (nextMode?: CodexMode) => {
      if (activeThreadId) await invalidateThreadAccess(activeThreadId, nextMode);
    },
    [activeThreadId, invalidateThreadAccess],
  );
  // CH1 — per-thread access level, persisted per workspace. ST9: the
  // Settings → Workspace default applies to threads without an override.
  const threadAccess = useThreadAccess(activeWorkspace?.id, activeThreadId, {
    workspaceDefault: workspaceAccessDefault,
    provider: modelProvider,
    onBeforeChange: retireThreadAccess,
    onWorkspaceDefaultChange: setWorkspaceAccessDefault,
  });

  const [temporaryStarter, setTemporaryStarter] = useState<{ id: string; text: string }>();
  const handleSuggestionClick = useCallback(
    (text: string) => {
      const starter = { id: crypto.randomUUID(), text };
      if (isTemporaryChat) setTemporaryStarter(starter);
      else setComposerPrefill(starter);
      setComposerFocusRequest((request) => request + 1);
    },
    [isTemporaryChat, setComposerPrefill],
  );

  useChatRouteIntents({
    personas,
    activePersona,
    switchPersona,
    selectThread,
    onPrefill: (text) => setComposerPrefill({ id: `route-${Date.now()}`, text }),
    onSend: requestChatAction,
    openPreview: panels.openPreview,
    threadCount: threads.length,
  });

  // --- Persona / layout derivations ------------------------------------------

  const fastModeTarget = useMemo(
    () => resolveChatFastModeTarget(modelProvider, model, modelOptions),
    [model, modelOptions, modelProvider],
  );
  const mentionRepoIds = useMemo(() => activeRepos.map((repo) => repo.id), [activeRepos]);

  useEffect(() => {
    if (!fastModeTarget.available && fastMode) setFastMode(false);
  }, [fastMode, fastModeTarget.available]);

  // ITSM role defaults to the service-desk persona once.
  useEffect(() => {
    if (userRole !== 'itsm') {
      appliedItsmDefaultRef.current = false;
      return;
    }
    if (appliedItsmDefaultRef.current || personas.length === 0 || !activePersona) return;
    appliedItsmDefaultRef.current = true;
    if (activePersona.id !== 'coder') return;
    const serviceDesk = personas.find((persona) => persona.id === 'service-desk');
    if (serviceDesk) void switchPersona(serviceDesk);
  }, [activePersona, personas, switchPersona, userRole]);

  // --- Findings (BA persona) --------------------------------------------------

  const findings = useMemo(() => {
    if (!isBaPersona) return EMPTY_FINDINGS;
    const all: (ExtractedFinding & { idx: number })[] = [];
    let idx = 0;
    for (const entry of entries) {
      if (entry.kind === 'assistant') {
        for (const f of extractFindings(entry.content)) {
          all.push({ ...f, idx: idx++ });
        }
      }
    }
    return all;
  }, [entries, isBaPersona]);

  const openFindings = useMemo(
    () => findings.filter((f) => !dismissedFindings.has(f.idx)),
    [findings, dismissedFindings],
  );
  const composeTurns = useMemo(createChatTurnComposer, []);
  const composedTurns = useMemo(
    () => composeTurns(entries, { active: busy }),
    [busy, composeTurns, entries],
  );
  const nextTranscriptSurfaces = useMemo(
    () => composedTurns.flatMap((turn) => turn.surfaces.map((surface) => surface.intent)),
    [composedTurns],
  );

  const surfacesRef = useRef(nextTranscriptSurfaces);
  if (
    surfacesRef.current.length !== nextTranscriptSurfaces.length ||
    surfacesRef.current.some((surface, index) => surface !== nextTranscriptSurfaces[index])
  )
    surfacesRef.current = nextTranscriptSurfaces;
  const transcriptSurfaces = surfacesRef.current;

  const pendingQuestionTarget = useMemo(
    () => getPendingQuestionTarget(composedTurns),
    [composedTurns],
  );
  const handleJumpToQuestion = useCallback((targetId: string) => {
    const target = document.getElementById(buildChatRequestTargetDomId(targetId));
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'auto' });
    const control = target.querySelector<HTMLElement>(
      'input:not([disabled]), textarea:not([disabled]), button:not([disabled]), select:not([disabled])',
    );
    (control ?? target).focus({ preventScroll: true });
  }, []);

  // --- Composer preference ---------------------------------------------------
  const [busyEnterAction, setBusyEnterAction] = useState<ChatBusyEnterAction>('guide');
  useEffect(() => {
    let cancelled = false;
    window.mezair.settings
      .get()
      .then((settings) => {
        if (!cancelled) setBusyEnterAction(settings.chatBusyEnter ?? 'guide');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // --- Checkpoints, rewind, edit-and-resend, retry ---------------------------
  const { checkpointIds, refresh: refreshCheckpoints } = useThreadCheckpoints(
    isTemporaryChat ? null : activeThreadId,
    busy,
  );
  const workspaceKey = activeWorkspace?.id ?? null;
  const [rewindTarget, setRewindTarget] = useState<{
    threadId: string;
    messageId: string;
    workspaceId: string | null;
    undo?: boolean;
    complete?: (result: ChatCheckpointRestoreResult | null) => void;
  } | null>(null);
  const rewindTargetRef = useRef(rewindTarget);
  rewindTargetRef.current = rewindTarget;
  useEffect(() => () => rewindTargetRef.current?.complete?.(null), []);
  const [rewindUndo, setRewindUndo] = useState<{
    threadId: string;
    workspaceId: string | null;
    undoKey: string;
    filesChanged: number;
    warning?: string;
  } | null>(null);
  const closeRewind = useCallback(() => {
    rewindTarget?.complete?.(null);
    setRewindTarget(null);
  }, [rewindTarget]);
  useEffect(() => {
    if (rewindTarget && rewindTarget.workspaceId !== workspaceKey) closeRewind();
  }, [workspaceKey, rewindTarget, closeRewind]);

  const handleRewind = useCallback(
    (messageId: string) => {
      if (activeThreadId)
        setRewindTarget({ threadId: activeThreadId, messageId, workspaceId: workspaceKey });
    },
    [activeThreadId, workspaceKey],
  );

  const undoRewind = useCallback(() => {
    if (!rewindUndo || rewindUndo.workspaceId !== workspaceKey) return;
    setRewindTarget({
      threadId: rewindUndo.threadId,
      messageId: rewindUndo.undoKey,
      workspaceId: workspaceKey,
      undo: true,
    });
  }, [rewindUndo, workspaceKey]);

  const handleEditResend = useCallback(
    async (
      sourceIndex: number,
      messageId: string | undefined,
      text: string,
      restoreFiles: boolean,
      attachments: ChatAttachment[] = [],
    ): Promise<boolean> => {
      if (busy || (!text.trim() && !attachments.length)) return false;
      const sourceThreadId = activeThreadId;
      const sourceScope = composerScope;
      const retainAfterNavigation = () => {
        if (composerScopeRef.current !== sourceScope)
          recoverComposer(sourceScope, { id: crypto.randomUUID(), text, attachments });
      };
      try {
        if (restoreFiles && messageId && sourceThreadId) {
          const result = await new Promise<ChatCheckpointRestoreResult | null>((complete) =>
            setRewindTarget({
              threadId: sourceThreadId,
              messageId,
              workspaceId: workspaceKey,
              complete,
            }),
          );
          if (!result || result.warning) {
            retainAfterNavigation();
            return false;
          }
        }
        // The edited message replaces this one in a new branch; the original
        // conversation stays as it was.
        if (composerScopeRef.current !== sourceScope)
          throw new Error('The source conversation changed. Your edit is kept.');
        const forkId = await forkThread(sourceIndex, true, sourceThreadId ?? undefined);
        if (!forkId && composerScopeRef.current !== sourceScope)
          throw new Error('The source conversation changed. Your edit is kept.');
        const branchId = forkId ?? (await startNewSession());
        if (!branchId) throw new Error('Could not create the new conversation. Your edit is kept.');
        return await new Promise<boolean>((resolve) =>
          requestChatAction(text, branchId ?? undefined, undefined, attachments, resolve),
        );
      } catch (err) {
        retainAfterNavigation();
        setSendNotice(err instanceof Error ? err.message : 'Could not resend the edited message.');
        return false;
      }
    },
    [
      activeThreadId,
      busy,
      composerScope,
      recoverComposer,
      forkThread,
      requestChatAction,
      startNewSession,
      workspaceKey,
    ],
  );

  const handleRetry = useCallback(
    (content: string, attachments: ChatAttachment[] = []) => {
      if (!busy && (content.trim() || attachments.length))
        requestChatAction(content, activeThreadId ?? undefined, undefined, attachments);
    },
    [activeThreadId, busy, requestChatAction],
  );

  const feedbackThreadRef = useRef(activeThreadId);
  feedbackThreadRef.current = activeThreadId;
  const handleComposeFeedback = useCallback(
    (draft: ChatReviewFeedbackDraft) => {
      if (draft.threadId !== feedbackThreadRef.current) {
        setSendNotice('Open the source conversation to add this review feedback.');
        return;
      }
      requestChatAction(formatChatReviewFeedbackPrompt(draft), draft.threadId);
    },
    [requestChatAction],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!shouldFocusChatComposerFromKey(event)) return;
      event.preventDefault();
      setComposerFocusRequest((request) => request + 1);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Agent-UI surfaces can prefill the composer via a window event.
  useEffect(() => {
    const handlePrefill = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string }>).detail;
      if (!detail?.text) return;
      setComposerPrefill({ id: `agent-ui-${Date.now()}`, text: detail.text });
      setComposerFocusRequest((current) => current + 1);
    };
    window.addEventListener(CHAT_PREFILL_EVENT, handlePrefill);
    return () => window.removeEventListener(CHAT_PREFILL_EVENT, handlePrefill);
  }, [setComposerPrefill]);

  // --- Handlers ---------------------------------------------------------------

  const handleSwitchPersona = useCallback(
    (persona: Persona) => {
      panels.closeActivity();
      void switchPersona(persona);
    },
    [panels.closeActivity, switchPersona],
  );

  const runTargetInput = useMemo(
    () => ({
      workspaceId: isTemporaryChat || scaffoldModeActive ? undefined : activeWorkspace?.id,
      needsSetup: activeWorkspace?.definitionState === 'needs-setup',
      threadId: activeThreadId,
      sourceSessionId: session?.id,
      provider: modelProvider,
      model,
      permissionMode:
        activePersona?.capabilities.canWriteFiles === false ||
        activeThread?.purpose === 'side-question'
          ? 'read-only'
          : threadAccess.level,
      reasoningEffort: reasoningLevel,
      workspaceDefault: workspaceAccessDefault,
      accessError: threadAccess.selectionError,
      accessChanging: threadAccess.changing,
      permissionProfile: threadAccess.permissionProfile,
      ensureThread: ensureChatThread,
    }),
    [
      isTemporaryChat,
      scaffoldModeActive,
      activeWorkspace?.id,
      activeWorkspace?.definitionState,
      activeThreadId,
      session?.id,
      modelProvider,
      model,
      activePersona?.capabilities.canWriteFiles,
      activeThread?.purpose,
      threadAccess.level,
      workspaceAccessDefault,
      threadAccess.selectionError,
      threadAccess.changing,
      threadAccess.permissionProfile,
      reasoningLevel,
      ensureChatThread,
    ],
  );
  const runTarget = useChatRunTarget(runTargetInput);
  useEffect(() => {
    if (runTarget.credentialIssue !== 'locked' || runTarget.remote) setUnlockMesh(false);
  }, [runTarget.credentialIssue, runTarget.remote]);
  const { showJumpToLatest, jumpToLatest: handleJumpToLatest } = useChatScroll({
    containerRef: messagesContainerRef,
    scopeKey: activeThreadId ? `${activeWorkspace?.id ?? 'no-workspace'}:${activeThreadId}` : null,
    contentVersion: entries,
    contentReady: historyReady && (!runTarget.record || isTemporaryChat),
  });
  const personaColour = activePersona?.colour ?? 'var(--color-accent)';
  const targetSelect = useMemo(
    () => ({
      target: runTarget.target,
      setTarget: runTarget.setTarget,
      checkDestinations: runTarget.checkDestinations,
      hosted: runTarget.hosted,
      busy: runTarget.busy || runTarget.missingRecord,
      record: runTarget.record,
      hostedAgentsEnabled: runTarget.hostedAgentsEnabled,
      devices: runTarget.devices,
      meshHosts: runTarget.meshHosts,
      localOnly: localOnlyProvider(modelProvider),
      terminalPilot: modelProvider === 'claude' && runTarget.terminalEnabled,
    }),
    [
      runTarget.target,
      runTarget.setTarget,
      runTarget.checkDestinations,
      runTarget.hosted,
      runTarget.busy,
      runTarget.missingRecord,
      runTarget.record,
      runTarget.hostedAgentsEnabled,
      runTarget.devices,
      runTarget.meshHosts,
      runTarget.terminalEnabled,
      modelProvider,
    ],
  );
  // --- Keyboard: stop, jump to request, move between threads -----------------
  const keyboardStateRef = useRef({
    busy,
    threads,
    activeThreadId,
    pendingQuestionTarget,
    remote: runTarget.remote,
  });
  keyboardStateRef.current = {
    busy,
    threads,
    activeThreadId,
    pendingQuestionTarget,
    remote: runTarget.remote,
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const state = keyboardStateRef.current;
      const mod = event.metaKey || event.ctrlKey;
      const overlayOpen = Boolean(document.querySelector('[role="dialog"], [role="menu"]'));

      if (event.key === 'Escape' && !mod && !event.shiftKey && !event.altKey) {
        if (!state.busy || overlayOpen) return;
        const target = event.target as HTMLElement | null;
        const inComposerOrPage =
          !target ||
          target === document.body ||
          target.closest('[data-chat-scroll-container]') !== null ||
          target.getAttribute('aria-label') === 'Chat message';
        if (!inComposerOrPage) return;
        event.preventDefault();
        if (state.remote) void runTarget.stop();
        else interrupt();
        return;
      }
      if (!mod || event.altKey || overlayOpen) return;

      if (event.shiftKey && event.key.toLowerCase() === 'a') {
        const pending = state.pendingQuestionTarget;
        if (!pending) return;
        event.preventDefault();
        handleJumpToQuestion(pending.id);
        return;
      }
      if (event.shiftKey && event.key.toLowerCase() === 'j') {
        const next = nextThreadNeedingYou(state.threads, state.activeThreadId);
        if (!next) return;
        event.preventDefault();
        void selectThread(next);
        return;
      }
      if (!event.shiftKey && (event.key === '[' || event.key === ']')) {
        if (
          isEditableShortcutTarget(event.target) &&
          (event.target as HTMLElement).tagName !== 'TEXTAREA'
        )
          return;
        const next = adjacentThreadId(
          state.threads,
          state.activeThreadId,
          event.key === ']' ? 1 : -1,
        );
        if (!next || next === state.activeThreadId) return;
        event.preventDefault();
        void selectThread(next);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleJumpToQuestion, interrupt, runTarget.stop, selectThread]);

  const cloudExchange = useMemo(
    () =>
      busy || isTemporaryChat || scaffoldModeActive
        ? undefined
        : lastCloudExchange(composedTurns, runTarget.remote, runTarget.record),
    [busy, isTemporaryChat, scaffoldModeActive, composedTurns, runTarget.remote, runTarget.record],
  );
  const leadingControls = useMemo(
    () =>
      !scaffoldModeActive && !isTemporaryChat ? (
        <>
          <ChatPersonaPicker
            personas={personas}
            activePersona={activePersona}
            userRole={userRole}
            personaColour={personaColour}
            onSelect={handleSwitchPersona}
          />
          <ChatRunTargetSelect run={targetSelect} disabled={busy || !activeWorkspace} />
          {!targetSelect.localOnly &&
          !runTarget.remote &&
          runTarget.credentialIssue === 'locked' ? (
            <button
              type="button"
              className="px-2 text-xs font-medium text-accent hover:underline"
              onClick={() => setUnlockMesh(true)}
            >
              Unlock Mesh
            </button>
          ) : (
            !targetSelect.record &&
            !targetSelect.localOnly &&
            !runTarget.remote &&
            targetSelect.devices.length === 0 && (
              <p className="basis-full px-2 text-xs leading-5 text-text-secondary">
                {runTarget.connectionError ? (
                  <>
                    {runTarget.connectionError}{' '}
                    <button
                      type="button"
                      className="mr-2 font-medium text-accent hover:underline"
                      onClick={() => void runTarget.refreshDestinations()}
                    >
                      Refresh
                    </button>
                    <SettingsLink to="sync">Open Sync & Mesh</SettingsLink>
                  </>
                ) : (
                  <>
                    <SettingsLink to="sync">Set up Mesh</SettingsLink> to run on a trusted device.
                  </>
                )}
              </p>
            )
          )}
        </>
      ) : undefined,
    [
      scaffoldModeActive,
      isTemporaryChat,
      personas,
      activePersona,
      userRole,
      personaColour,
      handleSwitchPersona,
      targetSelect,
      runTarget.connectionError,
      runTarget.refreshDestinations,
      runTarget.remote,
      runTarget.credentialIssue,
      busy,
      activeWorkspace,
    ],
  );
  const startedThread = threadHasStarted(activeThread, Boolean(session));
  const contextControls = useMemo(
    () =>
      scaffoldModeActive || isTemporaryChat ? null : (
        <>
          {/* Once attached, a started thread keeps its repositories and checkouts. */}
          {startedThread ? (
            <span
              className="max-w-48 truncate px-1 text-xs text-text-secondary"
              title={activeRepos.map((repo) => repo.path).join('\n')}
            >
              {activeRepos.map((repo) => repo.name).join(', ')}
            </span>
          ) : (
            <RepoSelector
              variant="dropdown"
              mode="multi"
              indexedOnly={false}
              placement="top"
              selectedRepoIds={activeRepos.map((repo) => repo.id)}
              onMultiSelect={setActiveRepos}
            />
          )}
          <ThreadCheckoutPicker
            key={activeThreadId ?? 'new'}
            repos={activeRepos}
            checkouts={activeThread?.checkouts ?? []}
            disabled={busy || startedThread}
            onChoose={chooseCheckout}
          />
          <GovernanceSelector
            placement="top"
            selectedDocIds={selectedGovernanceDocs.map((document) => document.id)}
            onSelectionChange={setSelectedGovernanceDocs}
          />
        </>
      ),
    [
      scaffoldModeActive,
      isTemporaryChat,
      activeRepos,
      startedThread,
      activeThread?.checkouts,
      activeThreadId,
      busy,
      chooseCheckout,
      selectedGovernanceDocs,
      setActiveRepos,
      setSelectedGovernanceDocs,
    ],
  );
  const stopRemote = useCallback(() => {
    void runTarget.stop();
  }, [runTarget.stop]);
  // H13 — label strings name the provider the session actually runs on.
  const agentProvider = runTarget.record?.provider ?? session?.provider ?? modelProvider;
  const agentLabel = runTarget.record
    ? workerProviderLabel(runTarget.record.provider, runTarget.record.credentialChoice)
    : (agentProviderLabel(agentProvider) ?? 'The agent');
  // H12 — goals are a Codex capability; when no session is live yet, fall back
  // to provider truth (ACP providers never support them).
  const capabilities = runTarget.remote ? undefined : session?.capabilities;
  const goalsSupported =
    !runTarget.remote && (capabilities?.goals ?? !isAcpAgentProvider(agentProvider));
  // H9 — provider-truthful access options and the applied provider-side mode.
  const accessOptions = useMemo(
    () =>
      chatAccessOptionsForProvider(agentProvider, capabilities?.accessModes).filter(
        (option) =>
          !runTarget.remote || (option.collaborationMode !== 'plan' && !option.permissionProfile),
      ),
    [agentProvider, capabilities?.accessModes, runTarget.remote],
  );
  const personaReadOnly = activePersona?.capabilities.canWriteFiles === false;
  const requestedAccessMode = runTarget.remote
    ? undefined
    : requestedChatAccessMode(
        agentProvider,
        threadAccess.level,
        threadAccess.permissionProfile,
        collaborationMode,
        personaReadOnly,
      );
  const accessAppliedMode = runTarget.remote ? undefined : session?.appliedMode;
  const accessSelectionError =
    threadAccess.selectionError ??
    (runTarget.remote
      ? remoteThreadAccessError({
          permissionProfile: threadAccess.permissionProfile,
          permissionMode: runTargetInput.permissionMode,
        })
      : undefined);
  // CH1 — one wording per thread: the open thread's badge is the composer chip's
  // display; other threads resolve the same way on the provider they would run with.
  const activeAccessDisplay = useMemo(
    () =>
      resolveChatAccessDisplay(
        accessOptions,
        threadAccess.level,
        accessAppliedMode ?? requestedAccessMode,
        accessSelectionError,
      ),
    [
      accessOptions,
      threadAccess.level,
      accessAppliedMode,
      requestedAccessMode,
      accessSelectionError,
    ],
  );
  const threadAccessDisplays = useMemo(
    () =>
      Object.fromEntries(
        threads.map((thread) => [
          thread.id,
          thread.id === activeThreadId
            ? activeAccessDisplay
            : resolveThreadAccessDisplay(
                threadAccess.store,
                thread.id,
                workspaceAccessDefault,
                modelProvider,
                personas.find((persona) => persona.id === thread.personaId)?.capabilities
                  .canWriteFiles === false,
              ),
        ]),
      ),
    [
      threads,
      activeThreadId,
      activeAccessDisplay,
      threadAccess.store,
      workspaceAccessDefault,
      modelProvider,
      personas,
    ],
  );

  const slashCommands = useMemo(() => buildSlashCommands(agentLabel), [agentLabel]);
  const combinedThreadStatuses = useMemo(
    () => ({ ...liveThreadStatuses, ...runTarget.threadStatuses }),
    [liveThreadStatuses, runTarget.threadStatuses],
  );

  const externalThreadId = activeThread?.externalAgentConnectionId ? activeThread.id : undefined;
  const showRepoNotice =
    historyReady &&
    !isTemporaryChat &&
    !scaffoldModeActive &&
    !runTarget.remote &&
    !externalThreadId &&
    activeThread?.purpose !== 'side-question';
  const canAttachRepo =
    showRepoNotice &&
    startedThread &&
    activeThread?.workspaceId &&
    activeThread.repoIds.length === 0 &&
    repos.length > 0;
  const firstCommitRepo =
    showRepoNotice &&
    activeRepos.length === 1 &&
    activeRepos[0].branchCount === 0 &&
    featureAvailability.repoFeaturesEnabled &&
    ROLE_FEATURES[userRole].includes('git')
      ? activeRepos[0]
      : null;
  const [externalStatus, setExternalStatus] = useState<{
    threadId: string;
    interrupts: ExternalAgentThreadStatus['interrupts'];
  }>();
  useEffect(() => {
    if (!externalThreadId) return;
    let current = true;
    let version = 0;
    const refresh = () => {
      const request = ++version;
      void window.mezair.externalAgent
        .status(externalThreadId)
        .then(({ interrupts }) => {
          if (current && request === version)
            setExternalStatus({ threadId: externalThreadId, interrupts });
        })
        .catch(console.error);
    };
    refresh();
    const unsubscribe = window.mezair.chat.onEvent((event) => {
      if (
        event.externalAgent &&
        event.appThreadId === externalThreadId &&
        event.type === 'status' &&
        event.status !== 'thinking'
      )
        refresh();
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [externalThreadId]);
  const externalInterrupts =
    externalStatus?.threadId === externalThreadId ? (externalStatus?.interrupts ?? []) : [];

  const sendsInFlight = useRef(new Set<string>());
  const handleChatInputSend = useCallback(
    async (message: string, attachments: ChatAttachment[] = []): Promise<boolean> => {
      if (sendsInFlight.current.has(composerScope)) return false;
      sendsInFlight.current.add(composerScope);
      try {
        if (externalThreadId) return await send(message, attachments);
        if (runTarget.remote) return await runTarget.send(message, attachments);
        if (busy) {
          setSendNotice(
            'Choose Guide current run or Queue next to send while the agent is working.',
          );
          return Promise.resolve(false);
        }
        const accepted = await handleComposerSend(message, attachments);
        if (accepted && composerScopeRef.current === composerScope) setSendNotice(null);
        return accepted;
      } finally {
        sendsInFlight.current.delete(composerScope);
      }
    },
    [
      busy,
      composerScope,
      externalThreadId,
      handleComposerSend,
      runTarget.remote,
      runTarget.send,
      send,
    ],
  );

  const handleCollaborationChange = useCallback(
    (mode: 'default' | 'plan') => {
      void beginThreadAccessChange(activeWorkspace?.id ?? '', activeThreadId, async () => {
        await retireThreadAccess();
        setCollaborationMode(mode);
      }).catch((error) =>
        setSendNotice(error instanceof Error ? error.message : 'Could not change access.'),
      );
    },
    [activeWorkspace?.id, activeThreadId, retireThreadAccess, setCollaborationMode],
  );
  const handleAccessOptionSelect = useCallback(
    (option: ChatAccessOption) => {
      if (option.collaborationMode === 'plan') {
        handleCollaborationChange('plan');
        return;
      }
      if (!option.level) return;
      void threadAccess
        .setLevel(option.level, option.permissionProfile ?? 'default')
        .then(() => {
          if (collaborationMode === 'plan') setCollaborationMode('default');
        })
        .catch((error) =>
          setSendNotice(error instanceof Error ? error.message : 'Could not change access.'),
        );
    },
    [collaborationMode, setCollaborationMode, threadAccess.setLevel, handleCollaborationChange],
  );

  const handleModelChange = useCallback(
    (nextModel: string, nextProvider: AgentProvider, reasoningEffort?: ReasoningEffort) => {
      if (busy) return;
      setFastMode(false);
      setModel(nextModel, nextProvider, reasoningEffort);
    },
    [busy, setModel],
  );

  const handleReasoningChange = useCallback(
    (nextLevel: ReasoningEffort) => {
      setReasoningLevel(nextLevel);
    },
    [setReasoningLevel],
  );

  const handleChatLayoutChange = useCallback(
    (layout: ChatLayout) => {
      void setChatLayout(layout);
    },
    [setChatLayout],
  );

  const handleFindingFollowUp = useCallback(
    (finding: ExtractedFinding & { idx: number }) => {
      requestChatAction(buildFindingFollowUpPrompt(finding));
    },
    [requestChatAction],
  );

  const handleSetGoal = useCallback(
    (objective: string, tokenBudget: string) => {
      if (!goalsSupported) return;
      const trimmedObjective = objective.trim();
      if (!trimmedObjective) return;

      const parsedBudget = Number.parseInt(tokenBudget, 10);
      const budgetText =
        Number.isFinite(parsedBudget) && parsedBudget > 0
          ? ` with a ${parsedBudget.toLocaleString()} token budget`
          : '';

      panels.setGoalPopoverOpen(false);
      void send(`Set a goal${budgetText}: ${trimmedObjective}`);
    },
    [panels.setGoalPopoverOpen, send, goalsSupported],
  );

  const handleCompleteGoal = useCallback(() => {
    if (!goalsSupported) return;
    panels.setGoalPopoverOpen(false);
    void send('Mark the active goal complete.');
  }, [panels.setGoalPopoverOpen, send, goalsSupported]);

  const handleBranch = useCallback(
    (messageIndex: number) => {
      void forkThread(messageIndex);
    },
    [forkThread],
  );

  const handleReuseMessage = useCallback(
    (messageIndex: number, content: string) => {
      setComposerPrefill({
        id: `reuse-${messageIndex}-${Date.now()}`,
        text: buildMessageReusePrefill(content),
      });
      setComposerFocusRequest((prev) => prev + 1);
    },
    [setComposerPrefill],
  );

  const availableChatModelOptions = useMemo(
    () =>
      modelOptions.filter((option) => {
        if (runTarget.remote && isLocalChatOnlyProvider(option.provider)) return false;
        if (option.provider === 'muse' && (scaffoldModeActive || personaReadOnly || isItsmPersona))
          return false;
        if (isTemporaryChat || activeThread?.purpose === 'side-question')
          return !isAcpAgentProvider(option.provider);
        return true;
      }),
    [
      activeThread?.purpose,
      isTemporaryChat,
      modelOptions,
      runTarget.remote,
      scaffoldModeActive,
      personaReadOnly,
      isItsmPersona,
    ],
  );

  const museRestriction = () => {
    if (modelProvider !== 'muse' || runTarget.remote) return;
    if (!modelOptions.some((option) => option.provider === 'muse'))
      return 'Muse Code is disabled. Enable it in Providers & models or choose another provider.';
    if (
      scaffoldModeActive ||
      isTemporaryChat ||
      personaReadOnly ||
      isItsmPersona ||
      activeThread?.purpose === 'side-question'
    )
      return 'Choose another provider for this chat. Muse Code requires a writable repository in Build mode.';
    if (activeRepos.length !== 1) return 'Select one repository to use Muse Code.';
  };

  // CH5 — classified error notice with retry / provider-switch recovery.
  const errorRecovery = useChatErrorRecovery({
    entries,
    modelOptions: availableChatModelOptions,
    modelProvider,
    onReusePrompt: (message, attachments) => {
      setComposerPrefill({ id: `recover-${Date.now()}`, text: message, attachments });
      setComposerFocusRequest((current) => current + 1);
    },
    onModelChange: handleModelChange,
  });

  // --- Derived view state ------------------------------------------------------

  // C5 — fall back to the accent token, not a hard-coded red.
  // C2/3.5 — repo-grounded starter prompts once a repo is mapped; persona
  // suggestions stay as the fallback in ChatEmptyState.
  const starterPrompts = useMemo(
    () =>
      !isTemporaryChat && repos.some(repoIsMapped)
        ? getStarterPrompts({ repos, userRole })
        : undefined,
    [isTemporaryChat, repos, userRole],
  );
  const scaffoldBusy = scaffoldStatus === 'syncing' || scaffoldStatus === 'indexing';
  const workspaceChatReady =
    isTemporaryChat || scaffoldModeActive || featureAvailability.chatEnabled;
  const chatInputDisabled =
    scaffoldBusy || !workspaceChatReady || (isWorkItemLayout && !activeThread?.workItemId);
  useEffect(() => {
    const receive = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text;
      if (text?.trim()) requestChatAction(text, activeThreadId ?? undefined);
    };
    window.addEventListener(CHAT_SEND_EVENT, receive);
    return () => window.removeEventListener(CHAT_SEND_EVENT, receive);
  }, [activeThreadId, requestChatAction]);

  useEffect(() => {
    if (!pendingChatAction || actionInFlight.current || !historyReady) return;
    if (
      pendingChatAction.scope !== composerScope ||
      (pendingChatAction.personaId && pendingChatAction.personaId !== activePersona?.id)
    ) {
      setPendingChatActions((pending) =>
        pending.filter((action) => action.id !== pendingChatAction.id),
      );
      pendingChatAction.complete?.(false);
      recoverComposer(pendingChatAction.scope, {
        id: pendingChatAction.id,
        text: pendingChatAction.text,
        attachments: pendingChatAction.attachments,
      });
      setSendNotice(
        'The requested conversation could not be opened or is no longer active. No prompt was sent. Open it and try the action again.',
      );
      return;
    }
    actionInFlight.current = true;
    setActionSubmitting(true);
    const submit = async () => {
      try {
        if (chatInputDisabled || pendingWorkflowAction || runTarget.record?.state === 'ended') {
          throw new Error('Chat is not ready. The requested prompt is in the composer.');
        }
        if (!runTarget.remote && busy && session?.capabilities?.followUp.queue) {
          const result = await followUp(
            'queue',
            pendingChatAction.text,
            pendingChatAction.attachments ?? [],
            pendingChatAction.id,
          );
          if (result.status === 'failed')
            throw new Error(result.error ?? 'The action could not be queued.');
          setSendNotice(result.status === 'queued' ? 'Queued after the current run.' : null);
        } else {
          const accepted = await handleChatInputSend(
            pendingChatAction.text,
            pendingChatAction.attachments ?? [],
          );
          if (!accepted)
            throw new Error('The action was not sent. The requested prompt is in the composer.');
        }
        pendingChatAction.complete?.(true);
      } catch (error) {
        pendingChatAction.complete?.(false);
        recoverComposer(pendingChatAction.scope, {
          id: pendingChatAction.id,
          text: pendingChatAction.text,
          attachments: pendingChatAction.attachments,
        });
        setSendNotice(error instanceof Error ? error.message : 'The action could not be sent.');
      } finally {
        actionInFlight.current = false;
        setActionSubmitting(false);
        setPendingChatActions((pending) =>
          pending.filter((action) => action.id !== pendingChatAction.id),
        );
      }
    };
    void submit();
  }, [
    pendingChatAction,
    actionSubmitting,
    historyReady,
    activeThreadId,
    activePersona?.id,
    chatInputDisabled,
    pendingWorkflowAction,
    runTarget.record?.state,
    runTarget.remote,
    busy,
    session?.capabilities?.followUp.queue,
    followUp,
    handleChatInputSend,
    composerScope,
    recoverComposer,
  ]);

  const composerDraftKey = `mezair:chat-draft:${composerScope}`;

  const isEmpty = entries.length === 0 && !error;
  const pendingQuestions = useMemo(
    () =>
      agentUIIntents.filter(
        (intent): intent is AgentUIQuestionIntent =>
          intent.kind === 'question' &&
          (intent.lifecycle === 'pending' || intent.lifecycle === 'presented'),
      ),
    [agentUIIntents],
  );
  const selectExecutionEntries = useMemo(createExecutionEntriesSelector, []);
  const executionEntries = selectExecutionEntries(entries);
  const executionTopology = useMemo(
    () =>
      buildExecutionTopology({
        entries: executionEntries,
        sessions: session
          ? [session, ...activeSessions.filter((item) => item.id !== session.id)]
          : activeSessions,
        sessionStates: executionSessionStates,
        threadId: activeThreadId,
        rootLabel: activeThread?.title ?? 'New thread',
        rootSummary: activeThread?.summary,
      }),
    [
      activeSessions,
      session,
      executionSessionStates,
      activeThread?.title,
      activeThread?.summary,
      activeThreadId,
      executionEntries,
    ],
  );
  const visibleSessionId = executionTopology.nodes.find(
    (node) => node.kind === 'session',
  )?.sessionId;

  // The thread changes before getSessionStatus restores its live session.
  const resolvingSession = activeThreadId && session && session.appThreadId !== activeThreadId;

  // C4 — one enum drives every non-transcript pane state.
  const paneKind: ChatPaneKind = deriveChatPaneState({
    scaffoldModeActive,
    chatEnabled: isTemporaryChat || featureAvailability.chatEnabled,
    isEmpty,
    hasError: Boolean(error),
    isWorkItemLayout,
    activeThreadHasWorkItem: Boolean(activeThread?.workItemId),
  });

  // Local-only activation events. The main process keeps only the first
  // composer-enabled event for the active journey, so ChatView remounts do not
  // create duplicate funnel steps.
  const composerEnabledWorkspacesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (chatInputDisabled) return;
    const key = activeWorkspace?.id ?? 'no-workspace';
    if (composerEnabledWorkspacesRef.current.has(key)) return;
    composerEnabledWorkspacesRef.current.add(key);
    void window.mezair.metrics.track('chat_composer_enabled').catch(() => {});
  }, [chatInputDisabled, activeWorkspace?.id]);

  const prevPaneKindRef = useRef<ChatPaneKind | null>(null);
  useEffect(() => {
    if (paneKind === 'blocked' && prevPaneKindRef.current !== 'blocked') {
      void window.mezair.metrics.track('chat_blocked_shown').catch(() => {});
    }
    prevPaneKindRef.current = paneKind;
  }, [paneKind, activeWorkspace?.id, featureAvailability.repoFeatureReason]);

  const showItsmWorkbench =
    !isTemporaryChat &&
    userRole === 'itsm' &&
    isItsmPersona &&
    panels.itsmWorkbenchOpen &&
    !panels.previewMode;
  const showPanelsCluster = !isTemporaryChat && !isDesignPersona && !isBaPersona;
  const showActivitySidebar =
    panels.activityOpen &&
    !scaffoldModeActive &&
    showPanelsCluster &&
    !showItsmWorkbench &&
    !panels.previewMode;
  const reviewRepos = useMemo(
    () => (isTemporaryChat || scaffoldModeActive || runTarget.remote ? [] : activeRepos),
    [activeRepos, isTemporaryChat, runTarget.remote, scaffoldModeActive],
  );
  const showReviewPanel =
    panels.reviewOpen && showPanelsCluster && !showItsmWorkbench && reviewRepos.length > 0;
  const sidePanels = useMemo(
    () => (
      <ChatSidePanels
        previewMode={isTemporaryChat ? null : panels.previewMode}
        previewInitialUrl={panels.previewInitialUrl}
        onClosePreview={() => panels.setActivePanel(null)}
        isBaPersona={isBaPersona}
        hasFindings={findings.length > 0}
        openFindings={openFindings}
        showFindings={showFindings}
        onToggleFindings={() => setShowFindings((open) => !open)}
        onFindingFollowUp={handleFindingFollowUp}
        onDismissFinding={(idx) => setDismissedFindings((prev) => new Set(prev).add(idx))}
        isDesignPersona={isDesignPersona && !isTemporaryChat}
        designSidebarCollapsed={designSidebarCollapsed}
        onToggleDesignSidebar={() => setDesignSidebarCollapsed((c) => !c)}
        showItsmWorkbench={showItsmWorkbench}
        workspaceId={isTemporaryChat ? null : (activeWorkspace?.id ?? null)}
        onItsmPrompt={requestChatAction}
        showActivitySidebar={showActivitySidebar}
        review={
          showReviewPanel
            ? { repos: reviewRepos, busy, refreshKey: reviewRevision, onClose: panels.closeReview }
            : null
        }
        activity={{
          workspaceName: isTemporaryChat
            ? 'Temporary chat'
            : (activeWorkspace?.name ?? 'workspace'),
          workspaceId: activeWorkspace?.id,
          topology: executionTopology,
          lastViewedAt:
            threadViewSnapshot?.threadId === activeThreadId
              ? threadViewSnapshot.lastViewedAt
              : null,
          attentionUpdatedAt: activeThread?.attentionUpdatedAt,
          attentionState: activeThread?.attentionState,
          pendingQuestionTarget,
          onJumpToQuestion: handleJumpToQuestion,
          activeGoal,
          busy,
          goalOpen: panels.goalPopoverOpen,
          onGoalOpenChange: panels.setGoalPopoverOpen,
          onSetGoal: handleSetGoal,
          onCompleteGoal: handleCompleteGoal,
          onClose: () => {
            panels.closeActivity();
            focusPanelsControl();
          },
          onOpenThread: (threadId) => void selectThread(threadId),
          onStop: (sessionId) => {
            setExecutionSessionStates((states) => ({ ...states, [sessionId]: 'stopped' }));
            void stopSession(sessionId);
          },
          goalsSupported,
          agentLabel,
        }}
      />
    ),
    [
      isTemporaryChat,
      panels.previewMode,
      panels.previewInitialUrl,
      panels.setActivePanel,
      isBaPersona,
      findings.length,
      openFindings,
      showFindings,
      handleFindingFollowUp,
      isDesignPersona,
      designSidebarCollapsed,
      showItsmWorkbench,
      activeWorkspace?.id,
      activeWorkspace?.name,
      requestChatAction,
      showActivitySidebar,
      executionTopology,
      threadViewSnapshot,
      activeThreadId,
      activeThread?.attentionUpdatedAt,
      activeThread?.attentionState,
      pendingQuestionTarget,
      handleJumpToQuestion,
      activeGoal,
      busy,
      panels.goalPopoverOpen,
      panels.setGoalPopoverOpen,
      handleSetGoal,
      handleCompleteGoal,
      panels.closeActivity,
      focusPanelsControl,
      selectThread,
      setExecutionSessionStates,
      stopSession,
      goalsSupported,
      showReviewPanel,
      reviewRevision,
      reviewRepos,
      panels.closeReview,
      agentLabel,
    ],
  );
  const destinationName = runTarget.hosted
    ? 'Mezair Cloud Agents'
    : runTarget.target === LOST_CHAT_TARGET
      ? runTarget.missingRecord
        ? 'Remote chat disconnected'
        : 'Choose destination'
      : runTarget.remote
        ? (runTarget.devices.find((device) => device.enrollmentId === runTarget.target)
            ?.displayName ?? 'Remote device')
        : 'This device';
  const needsProvider = runTarget.cloud && !runTarget.record && !runTarget.providerReady;
  const workerLabel = workerProviderLabel(modelProvider, runTarget.credential);
  const grant = runTarget.requiresGrant
    ? grantDescription(runTarget.credential, workerLabel)
    : null;
  const destinationBlocked =
    !!runTarget.launchError ||
    needsProvider ||
    (runTarget.requiresGrant && !runTarget.grantApproved);
  // Run-target details live with the run-target picker, not above the composer.
  const runTargetNotes =
    runTarget.legacyRecords.length > 0 ||
    (runTarget.hosted && !runTarget.record && runTarget.sessionLimitSeconds !== null) ||
    (runTarget.remote && !runTarget.record && modelProvider === 'codex') ? (
      <>
        {runTarget.legacyRecords.length > 0 && (
          <label className="flex basis-full items-center gap-2 text-xs text-text-secondary">
            Earlier remote chats
            <select
              aria-label="Earlier remote chats"
              value={runTarget.legacyId ?? ''}
              disabled={runTarget.sending}
              onChange={(event) => runTarget.setLegacyId(event.target.value || null)}
              className="max-w-72 rounded-md border border-border bg-bg-secondary px-2 py-1 text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <option value="">Current chat</option>
              {runTarget.legacyRecords.map((chat) => (
                <option key={chat.id} value={chat.id}>
                  {chat.turns[0]?.prompt.slice(0, 60) ?? 'Remote chat'}
                </option>
              ))}
            </select>
          </label>
        )}
        {runTarget.hosted && !runTarget.record && runTarget.sessionLimitSeconds !== null && (
          <p className="basis-full text-xs text-text-secondary">
            {runTarget.availableSlots !== undefined && (
              <>
                {runTarget.availableSlots} {runTarget.availableSlots === 1 ? 'slot' : 'slots'}{' '}
                available.{' '}
              </>
            )}
            {runTarget.allowance && (
              <>
                {Math.floor(runTarget.allowance.computeSecondsRemaining / 60)} compute minutes
                left.{' '}
              </>
            )}
            Pauses after 5 idle minutes. Up to{' '}
            {runTarget.sessionLimitSeconds >= 3600
              ? `${runTarget.sessionLimitSeconds / 3600} hours`
              : `${Math.floor(runTarget.sessionLimitSeconds / 60)} minutes`}{' '}
            per active cloud session.
          </p>
        )}
        {runTarget.remote &&
          runTarget.target !== LOST_CHAT_TARGET &&
          !runTarget.record &&
          modelProvider === 'codex' && (
            <label className="grid min-w-0 basis-full text-xs text-text-secondary">
              Codex sign-in
              <select
                aria-label="Codex remote authentication"
                className="mt-2 rounded-md border border-border bg-surface px-2 py-1.5 text-xs text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                value={runTarget.credentialChoice}
                disabled={runTarget.sending}
                onChange={(event) => {
                  runTarget.approveGrant(false);
                  runTarget.setCredentialChoice(
                    event.target.value as typeof runTarget.credentialChoice,
                  );
                }}
              >
                {!runTarget.cloud && (
                  <option value="target-local">Use the destination's existing login</option>
                )}
                {!runTarget.hosted && (
                  <option value="codex-host-auth" disabled={!runTarget.codexAuth?.hostLogin}>
                    Copy my reusable Codex login
                    {!runTarget.codexAuth?.hostLogin && ' (unavailable)'}
                  </option>
                )}
                <option
                  value="codex-account"
                  disabled={runTarget.hosted && !runTarget.routes?.includes('codex-account')}
                >
                  Sign in on the worker
                </option>
                {(!runTarget.hosted || runTarget.routes?.includes('openai-api')) && (
                  <option value="openai-api-key" disabled={!runTarget.codexAuth?.savedApiKey}>
                    Use my OpenAI API key{!runTarget.codexAuth?.savedApiKey && ' (unavailable)'}
                  </option>
                )}
                {runTarget.hosted && runTarget.routes?.includes('mezair-included') && (
                  <option
                    value="mezair-included"
                    disabled={!runTarget.allowance?.includedRequestsRemaining}
                  >
                    Included inference · {runTarget.allowance?.includedModel} ·{' '}
                    {runTarget.allowance?.includedRequestsRemaining ?? 0} requests left
                  </option>
                )}
              </select>
            </label>
          )}
      </>
    ) : null;
  const composerLeadingControls =
    leadingControls || runTargetNotes ? (
      <>
        {leadingControls}
        {runTargetNotes}
      </>
    ) : undefined;

  const contextUsage = useMemo(() => {
    for (let index = composedTurns.length - 1; index >= 0; index -= 1) {
      const usage = composedTurns[index].usage;
      if (
        usage?.contextUsed !== undefined &&
        usage.contextSize !== undefined &&
        usage.contextSize > 0
      )
        return { used: usage.contextUsed, size: usage.contextSize };
    }
    return null;
  }, [composedTurns]);

  // --- Composer attention ----------------------------------------------------
  // One slot, most urgent first: confirmations that gate input, questions,
  // approvals waiting in the transcript, then blocking errors and notices.
  const queuedCount = session?.queuedSendCount ?? 0;
  const attentionItems: ChatAttentionItem[] = [];
  if (pendingWorkflowAction) {
    attentionItems.push({
      id: 'workflow',
      label: 'Workflow confirmation',
      node: (
        <WorkflowActionConfirmation
          pending={pendingWorkflowAction}
          confirming={confirmingWorkflowAction}
          error={workflowActionError}
          onConfirm={() => void confirmWorkflowAction()}
          onKeepInChat={keepWorkflowPromptInChat}
        />
      ),
    });
  }
  if (pendingQuestions[0]) {
    attentionItems.push({
      id: `question:${pendingQuestions[0].id}`,
      label: pendingQuestions[0].payload.title ?? 'Question',
      node: (
        <PendingQuestionPrompt
          key={pendingQuestions[0].id}
          intent={pendingQuestions[0]}
          additionalCount={Math.max(0, pendingQuestions.length - 1)}
        />
      ),
    });
  }
  if (pendingQuestionTarget && pendingQuestionTarget.kind !== 'intent') {
    attentionItems.push({
      id: `request:${pendingQuestionTarget.id}`,
      label: pendingQuestionTarget.kind === 'approval' ? 'Approval' : 'Input request',
      node: (
        <PendingRequestPointer target={pendingQuestionTarget} onReview={handleJumpToQuestion} />
      ),
    });
  }
  if (runTarget.remote && runTarget.error) {
    attentionItems.push({
      id: 'remote-error',
      label: 'Remote error',
      node: (
        <p
          role="alert"
          className="rounded-xl border border-error/30 bg-error/5 px-4 py-2.5 text-sm text-error"
        >
          {runTarget.error}
        </p>
      ),
    });
  }
  if (runTarget.launchError) {
    attentionItems.push({
      id: 'hosted-provider',
      label:
        runTarget.credentialIssue === 'locked'
          ? 'Unlock Mesh'
          : runTarget.needsCheckout
            ? 'Connect repositories'
            : 'Choose a compatible destination',
      node:
        runTarget.credentialIssue === 'locked' ? (
          <RemoteVaultUnlock onReady={runTarget.refreshDestinations} />
        ) : (
          <p className="rounded-xl border border-border bg-bg-secondary px-4 py-2.5 text-xs text-text-secondary">
            {runTarget.launchError}{' '}
            {runTarget.needsCheckout && activeWorkspace && (
              <button
                type="button"
                className="font-medium text-accent hover:underline"
                onClick={() => setCheckoutReview(activeWorkspace.id)}
              >
                Set up checkouts
              </button>
            )}
            {!runTarget.needsCheckout && (runTarget.workerState || runTarget.connectionError) && (
              <button
                type="button"
                className="mr-2 font-medium text-accent hover:underline"
                onClick={() => void runTarget.refreshDestinations()}
              >
                Refresh devices
              </button>
            )}
            {(runTarget.target === LOST_CHAT_TARGET || runTarget.connectionError) && (
              <SettingsLink to="sync">Open Sync</SettingsLink>
            )}
            {runTarget.credential === 'openai-api-key' && !runTarget.codexAuth?.savedApiKey && (
              <SettingsLink to="providers#openai-key">OpenAI API key</SettingsLink>
            )}
          </p>
        ),
    });
  } else if (needsProvider) {
    attentionItems.push({
      id: 'hosted-provider',
      label: 'Cloud agent setup',
      node: (
        <p className="rounded-xl border border-border bg-bg-secondary px-4 py-2.5 text-xs text-text-secondary">
          Allow {workerLabel} and check its connection in{' '}
          <SettingsLink to="sync#cloud-agents">Cloud agent settings</SettingsLink> before sending.
        </p>
      ),
    });
  } else if (runTarget.requiresGrant) {
    attentionItems.push({
      id: 'remote-grant',
      label: 'Confirm remote access',
      node: (
        <CloudLaunchConsent
          run={runTarget}
          agent={workerLabel}
          destination={destinationName}
          mode={runTargetInput.permissionMode}
          grant={grant}
        />
      ),
    });
  }
  if (sendNotice) {
    attentionItems.push({
      id: 'send-notice',
      label: 'Notice',
      node: (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-info/25 bg-info/5 px-4 py-2.5 text-xs text-text-secondary"
        >
          <span className="min-w-0">{sendNotice}</span>
          <button
            type="button"
            onClick={() => setSendNotice(null)}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
          >
            Dismiss
          </button>
        </div>
      ),
    });
  }

  if (rewindUndo && rewindUndo.workspaceId === workspaceKey) {
    attentionItems.push({
      id: 'rewind-undo',
      label: 'Rewind',
      node: (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-border bg-bg-secondary px-4 py-2.5 text-xs text-text-secondary"
        >
          <span className="min-w-0">
            {rewindUndo.warning ??
              `Rewound ${rewindUndo.filesChanged} file${rewindUndo.filesChanged === 1 ? '' : 's'}. The previous versions were saved first.`}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={undoRewind}
              className="rounded-md px-2 py-1 font-medium text-text-primary hover:bg-bg-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-50"
            >
              Undo rewind
            </button>
            <button
              type="button"
              onClick={() => setRewindUndo(null)}
              className="rounded-md px-2 py-1 text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            >
              Dismiss
            </button>
          </span>
        </div>
      ),
    });
  }

  const showPlanChip =
    !pendingQuestions[0] && !isTemporaryChat && Boolean(stickyPlanIntent || stickyPlanSnapshot);
  const isSideQuestionThread = activeThread?.purpose === 'side-question';
  const composerStatus =
    showPlanChip || queuedCount > 0 || isSideQuestionThread ? (
      <>
        {showPlanChip && (
          <PlanChip
            key={stickyPlanIntent?.id ?? 'snapshot'}
            intent={stickyPlanIntent}
            snapshot={stickyPlanIntent ? null : stickyPlanSnapshot}
          />
        )}
        {queuedCount > 0 && (
          <span
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full border border-info/25 bg-bg-primary px-2.5 py-1 text-xs text-text-secondary"
            title={`${agentLabel} will pick ${queuedCount === 1 ? 'it' : 'them'} up when the current turn finishes.`}
          >
            <span className="tabular-nums font-medium text-info">{queuedCount}</span>
            queued for the next turn
          </span>
        )}
        {isSideQuestionThread && (
          <span
            role="status"
            className="inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg-primary px-2.5 py-1 text-xs text-text-secondary"
          >
            Side question · read-only
            {sideQuestion?.sideThreadId === activeThreadId && (
              <button
                type="button"
                onClick={() => void returnFromSideQuestion()}
                className="rounded-md px-1 font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
              >
                Back to main task
              </button>
            )}
          </span>
        )}
      </>
    ) : null;

  const content = (
    <div className="flex h-full flex-col">
      {/* CH4 — title + PR chip + one segmented Panels control. */}
      <ChatHeader
        externalAgentControl={
          activeWorkspace &&
          !scaffoldModeActive &&
          !isTemporaryChat &&
          !isWorkItemLayout &&
          featureAvailability.chatEnabled ? (
            <ExternalAgentLauncher onOpenThread={startExternalAgentThread} />
          ) : undefined
        }
        title={
          isTemporaryChat
            ? 'Temporary chat'
            : activeThread && !scaffoldModeActive
              ? activeThread.title
              : 'New thread'
        }
        workspaceName={
          externalThreadId
            ? 'External AG-UI agent'
            : isTemporaryChat
              ? 'Temporary chat'
              : [
                  activeWorkspace?.name ?? 'No workspace',
                  // Name each repository's checkout branch, so a worktree thread says where it works.
                  activeRepos
                    .map(
                      (repo) =>
                        activeThread?.checkouts?.find((checkout) => checkout.repoId === repo.id)
                          ?.branch || repo.defaultBranch,
                    )
                    .filter(Boolean)
                    .join(', '),
                ]
                  .filter(Boolean)
                  .join(' · ')
        }
        scaffoldModeActive={scaffoldModeActive}
        scaffoldStatus={scaffoldStatus}
        pullRequestThread={
          !isTemporaryChat && activeThread && !scaffoldModeActive
            ? {
                threadId: activeThread.id,
                preferredRepoId: activeThread.activeRepoId ?? undefined,
                repoIds: activeThread.repoIds ?? [],
              }
            : null
        }
        showPanels={showPanelsCluster}
        activePanel={
          showActivitySidebar
            ? 'activity'
            : panels.previewMode
              ? 'preview'
              : showReviewPanel
                ? 'review'
                : null
        }
        onSelectPanel={(panel: ChatPanelId | null) => panels.setActivePanel(panel)}
        goal={isTemporaryChat ? null : activeGoal}
        onOpenGoal={
          showPanelsCluster && !scaffoldModeActive
            ? () => {
                panels.setActivePanel('activity');
                panels.setGoalPopoverOpen(true);
              }
            : undefined
        }
        showSurfaces={!isTemporaryChat && !scaffoldModeActive}
        previewAvailable={browserAvailable}
        reviewAvailable={reviewRepos.length > 0}
        activityRunningCount={executionTopology.runningCount}
        showItsmToggle={userRole === 'itsm' && isItsmPersona}
        itsmWorkbenchActive={showItsmWorkbench}
        onToggleItsmWorkbench={panels.toggleItsmWorkbench}
        panelsGroupRef={panelsGroupRef}
      />

      {isTemporaryChat && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 py-2.5 xl:px-6">
          <p className="min-w-0 text-xs text-text-secondary">
            Temporary chat · Text only, with no workspace or repository context. Kept only while
            Mezair is open.
          </p>
          <button
            type="button"
            onClick={() => void endTemporaryChat().then(() => navigate('/chat', { replace: true }))}
            className="shrink-0 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            End temporary chat
          </button>
        </div>
      )}

      {!scaffoldModeActive && (visibleSessionId || resolvingSession) && (
        <SessionOwnershipChip sessionId={visibleSessionId} provider={agentProvider} />
      )}

      <div className="flex flex-1 overflow-hidden">
        {!isTemporaryChat &&
          !scaffoldModeActive &&
          (isWorkItemLayout ? (
            <WorkItemThreadRail
              threads={threads}
              activeThreadId={activeThreadId}
              liveThreadStatuses={combinedThreadStatuses}
              onSelectWorkItem={selectWorkItemThread}
              onSelectThread={selectThread}
              onCreateThread={startWorkItemThread}
              onRenameThread={renameThread}
              onSettleThread={settleThread}
              onDeleteThread={deleteThread}
              chatLayout={chatLayout}
              onChatLayoutChange={handleChatLayoutChange}
              accessDisplays={threadAccessDisplays}
            />
          ) : (
            <ChatThreadRail
              personas={personas}
              repos={repos}
              threads={threads}
              activeThreadId={activeThreadId}
              liveThreadStatuses={combinedThreadStatuses}
              onSelectThread={selectThread}
              onCreateThread={startNewSession}
              onRenameThread={renameThread}
              onSettleThread={settleThread}
              onDeleteThread={deleteThread}
              chatLayout={chatLayout}
              onChatLayoutChange={handleChatLayoutChange}
              accessDisplays={threadAccessDisplays}
            />
          ))}

        {/* Chat column — the surface stage overlays it; rail and sidebar stay visible. */}
        <div className="relative flex min-w-0 flex-1 flex-col">
          <SurfaceStage />
          {/* Readiness where the user is (§3) — compact strip above the
            transcript while repos are being prepared. */}
          {!isTemporaryChat && !scaffoldModeActive && repos.length > 0 && (
            <WorkspaceReadinessStrip
              hideWhenReady
              className="mx-4 mt-3 shrink-0 xl:mx-6"
              onOpenWorkspace={() => navigate(WORKSPACE_REPOSITORIES_PATH)}
            />
          )}
          {canAttachRepo ? (
            <AttachThreadRepo
              key={activeThread.id}
              repos={repos}
              busy={busy}
              onAttach={attachFirstRepo}
            />
          ) : firstCommitRepo ? (
            <FirstCommitNotice key={firstCommitRepo.id} repo={firstCommitRepo} busy={busy} />
          ) : null}
          {runTarget.record && !isTemporaryChat ? (
            <RemoteThreadTranscript
              run={runTarget}
              priorTurns={runTarget.legacyId ? [] : composedTurns}
              personaName={activePersona?.name ?? 'Assistant'}
              personaColour={personaColour}
              onReuseMessage={handleReuseMessage}
            />
          ) : (
            <ChatTranscript
              paneKind={paneKind}
              scaffoldRootPath={activeScaffoldSession?.rootPath}
              blockedReason={
                isTemporaryChat
                  ? 'Temporary chat is ready.'
                  : (featureAvailability.repoFeatureReason ?? 'Connect and index a repo first.')
              }
              onOpenWorkspace={() => navigate(WORKSPACE_REPOSITORIES_PATH)}
              personaId={activePersona?.id ?? 'coder'}
              hasRepos={activeRepos.length > 0}
              hasGovernanceDocs={selectedGovernanceDocs.length > 0}
              isDbExpertPersona={isDbExpertPersona}
              starterPrompts={starterPrompts}
              onSuggestionClick={handleSuggestionClick}
              scaffoldBusyMessage={
                scaffoldBusy
                  ? scaffoldStatus === 'syncing'
                    ? 'Scaffold completion was detected. Mezair is connecting the new repositories to this workspace.'
                    : 'Repositories are being indexed now. Other views stay locked until indexing finishes, then the rest of the workspace will unlock.'
                  : undefined
              }
              turns={composedTurns}
              hasEarlier={historyHasEarlier}
              loadingEarlier={historyLoadingEarlier}
              onLoadEarlier={loadEarlierHistory}
              scrollScopeKey={
                activeThreadId ? `${activeWorkspace?.id ?? 'no-workspace'}:${activeThreadId}` : null
              }
              activeThreadId={activeThreadId}
              changeReviewThreadId={!isTemporaryChat ? (activeThreadId ?? undefined) : undefined}
              busy={busy}
              isBaPersona={isBaPersona}
              personaName={activePersona?.name ?? 'Assistant'}
              personaColour={personaColour}
              onBranch={
                isTemporaryChat || isWorkItemLayout || externalThreadId ? undefined : handleBranch
              }
              onReuseMessage={handleReuseMessage}
              changesRepos={isTemporaryChat ? [] : repos}
              changesPreferredRepoId={isTemporaryChat ? undefined : activeThread?.activeRepoId}
              error={error}
              errorProviders={externalThreadId ? [] : errorRecovery.providers}
              onErrorRetry={externalThreadId ? undefined : errorRecovery.onRetry}
              errorRetryLabel={errorRecovery.retryLabel}
              onSwitchProvider={externalThreadId ? undefined : errorRecovery.onSwitchProvider}
              messagesContainerRef={messagesContainerRef}
              messagesEndRef={messagesEndRef}
              showJumpToLatest={showJumpToLatest}
              onJumpToLatest={handleJumpToLatest}
              checkpointIds={checkpointIds}
              onRewind={isTemporaryChat ? undefined : handleRewind}
              onEditResend={
                isTemporaryChat || isWorkItemLayout || runTarget.remote || externalThreadId
                  ? undefined
                  : (sourceIndex, messageId, text, restoreFiles, attachments) =>
                      handleEditResend(sourceIndex, messageId, text, restoreFiles, attachments)
              }
              onRetry={runTarget.remote ? undefined : handleRetry}
            />
          )}
          {rewindTarget && rewindTarget.workspaceId === workspaceKey && (
            <CheckpointRewindDialog
              open
              threadId={rewindTarget.threadId}
              messageId={rewindTarget.messageId}
              undo={rewindTarget.undo}
              repos={repos}
              onClose={closeRewind}
              onRestored={(result) => {
                setReviewRevision((value) => value + 1);
                if (rewindTarget.undo) {
                  if (result.warning) setSendNotice(result.warning);
                  else {
                    setRewindUndo(null);
                    setSendNotice('Rewind undone. The files are back to how they were before it.');
                  }
                } else
                  setRewindUndo({
                    threadId: rewindTarget.threadId,
                    workspaceId: rewindTarget.workspaceId,
                    ...result,
                  });
                rewindTarget.complete?.(result);
                refreshCheckpoints();
              }}
            />
          )}

          <ChatComposerDock
            viewportKey={runTarget.record && !isTemporaryChat ? 'remote' : activeThreadId}
          >
            {/* One attention area above the composer: the most urgent item, then quiet status. */}
            <ChatAttentionSlot items={attentionItems} status={composerStatus} />
            {runTarget.busy &&
              runTarget.record &&
              runTarget.attemptId &&
              (runTarget.record.credentialChoice === 'codex-account' ||
                runTarget.record.credentialChoice === 'claude-terminal' ||
                (runTarget.record.provider === 'cursor' &&
                  runTarget.record.credentialChoice === 'cloud-provider' &&
                  runTarget.record.state === 'running')) && (
                <CloudSessionLive
                  key={runTarget.attemptId}
                  chatId={runTarget.record.id}
                  attemptId={runTarget.attemptId}
                  grok={runTarget.record.provider === 'cursor'}
                  terminal={runTarget.record.credentialChoice === 'claude-terminal'}
                  stop={stopRemote}
                />
              )}
            {runTarget.terminal && !runTarget.record && (
              <button
                type="button"
                className="mb-2 rounded-md bg-accent px-3 py-2 text-sm text-white disabled:opacity-50"
                disabled={destinationBlocked || runTarget.busy || chatInputDisabled}
                onClick={() => void runTarget.send(OPEN_CLAUDE_TERMINAL)}
              >
                Open private Claude Code terminal
              </button>
            )}
            {externalThreadId ? (
              <>
                <ExternalAgentInterrupts
                  key={externalThreadId}
                  interrupts={externalInterrupts}
                  busy={busy}
                  onAnswer={answerExternalAgent}
                />
                <ChatInput
                  key={externalThreadId}
                  onSend={handleChatInputSend}
                  onStop={interrupt}
                  disabled={chatInputDisabled || externalInterrupts.length > 0}
                  busy={busy}
                  personaColour={personaColour}
                  allowAttachments={false}
                  draftKey={composerDraftKey}
                  setupSummary="External AG-UI agent"
                  messagePlaceholder="Message the external agent…"
                  focusRequest={composerFocusRequest}
                  prefill={composerPrefill}
                  onPrefillApplied={acknowledgePrefill}
                  onPrefillTextApplied={markPrefillTextApplied}
                />
              </>
            ) : (
              <ChatInput
                messagePlaceholder={
                  runTarget.terminal ? 'Enter prompts only in the private terminal' : undefined
                }
                onSend={handleChatInputSend}
                followUpCapabilities={
                  runTarget.remote ? undefined : session?.capabilities?.followUp
                }
                onFollowUp={runTarget.remote ? undefined : followUp}
                sideQuestionAvailable={
                  !isTemporaryChat &&
                  !runTarget.remote &&
                  !scaffoldModeActive &&
                  !isWorkItemLayout &&
                  session?.capabilities?.readOnlySession === true &&
                  activeThread?.purpose !== 'side-question'
                }
                onSideQuestion={startSideQuestion}
                destinationBlocked={destinationBlocked}
                providerRestriction={museRestriction()}
                onStop={runTarget.remote ? stopRemote : interrupt}
                disabled={
                  chatInputDisabled ||
                  runTarget.terminal ||
                  pendingWorkflowAction !== null ||
                  runTarget.record?.state === 'ended'
                }
                busy={runTarget.remote ? runTarget.busy : busy}
                personaColour={personaColour}
                model={runTarget.record?.model ?? model}
                modelProvider={runTarget.record?.provider ?? modelProvider}
                modelOptions={availableChatModelOptions}
                modelPickerPreferences={modelPickerPreferences}
                onModelChange={runTarget.record ? undefined : handleModelChange}
                reasoningLevel={reasoningLevel}
                reasoningOptions={reasoningOptions}
                onReasoningChange={handleReasoningChange}
                executionStrategy={executionStrategy}
                onExecutionStrategyChange={runTarget.remote ? undefined : setExecutionStrategy}
                codexMode={
                  isTemporaryChat || isItsmPersona || activeThread?.purpose === 'side-question'
                    ? 'read-only'
                    : threadAccess.level
                }
                onCodexModeChange={
                  scaffoldModeActive || isTemporaryChat
                    ? undefined
                    : (mode) =>
                        handleAccessOptionSelect({
                          level: mode,
                          label: '',
                          description: '',
                          elevated: false,
                        })
                }
                codexModeDisabled={
                  threadAccess.changing ||
                  (runTarget.remote ? runTarget.busy : busy) ||
                  isTemporaryChat ||
                  personaReadOnly ||
                  isItsmPersona ||
                  activeThread?.purpose === 'side-question'
                }
                accessOptions={accessOptions}
                accessAppliedMode={accessAppliedMode}
                accessRequestedMode={requestedAccessMode}
                accessSelectionError={accessSelectionError}
                onAccessOptionSelect={scaffoldModeActive ? undefined : handleAccessOptionSelect}
                collaborationMode={runTarget.remote ? 'default' : collaborationMode}
                onCollaborationModeChange={
                  scaffoldModeActive || isTemporaryChat || runTarget.remote
                    ? undefined
                    : handleCollaborationChange
                }
                fastMode={fastMode}
                fastModeAvailable={!runTarget.remote && fastModeTarget.available}
                onFastModeChange={scaffoldModeActive || runTarget.remote ? undefined : setFastMode}
                showSyntaxHint={isEmpty}
                setupSummary={[activePersona?.name ?? 'Agent', destinationName].join(' · ')}
                cloudExchange={cloudExchange}
                cloudWorkspaceId={
                  isTemporaryChat || scaffoldModeActive ? undefined : activeWorkspace?.id
                }
                leadingControls={composerLeadingControls}
                contextControls={contextControls}
                prefill={isTemporaryChat ? temporaryStarter : composerPrefill}
                onPrefillApplied={
                  isTemporaryChat ? () => setTemporaryStarter(undefined) : acknowledgePrefill
                }
                onPrefillTextApplied={isTemporaryChat ? undefined : markPrefillTextApplied}
                draftKey={isTemporaryChat ? undefined : composerDraftKey}
                allowAttachments={!isTemporaryChat}
                mentionRepoIds={mentionRepoIds}
                slashCommands={isTemporaryChat ? undefined : slashCommands}
                focusRequest={composerFocusRequest}
                busyEnterAction={busyEnterAction}
                contextUsage={runTarget.remote ? null : contextUsage}
              />
            )}
          </ChatComposerDock>
        </div>

        {sidePanels}
      </div>
    </div>
  );

  const surfacesContent = (
    <SurfacesProvider
      threadId={activeThreadId}
      workspaceName={isTemporaryChat ? 'Temporary chat' : (activeWorkspace?.name ?? '')}
      transcriptSurfaces={transcriptSurfaces}
      intents={agentUIIntents}
      artifacts={activeArtifacts}
      discardArtifact={discardArtifact}
      readOnly={
        isItsmPersona ||
        activeThread?.purpose === 'side-question' ||
        threadAccess.level === 'read-only'
      }
    >
      {content}
      {unlockMesh && runTarget.credentialIssue === 'locked' && !runTarget.remote && (
        <Dialog
          open
          title="Reconnect Mesh"
          size="sm"
          onClose={() => setUnlockMesh(false)}
          footer={
            <button
              type="button"
              className="text-sm text-text-secondary hover:text-text-primary"
              onClick={() => setUnlockMesh(false)}
            >
              Cancel
            </button>
          }
        >
          <RemoteVaultUnlock
            onReady={async () => {
              await runTarget.refreshDestinations();
              setUnlockMesh(false);
            }}
          />
        </Dialog>
      )}
      {activeWorkspace && checkoutReview === activeWorkspace.id && (
        <WorkspaceSetupPanel
          workspaceId={activeWorkspace.id}
          workspaceName={activeWorkspace.name}
          onClose={() => setCheckoutReview(undefined)}
        />
      )}
    </SurfacesProvider>
  );

  if (isDesignPersona) {
    return (
      <ChatReviewFeedbackProvider
        threadId={activeThreadId}
        onComposeFeedback={handleComposeFeedback}
      >
        <DesignProvider>{surfacesContent}</DesignProvider>
      </ChatReviewFeedbackProvider>
    );
  }

  return (
    <ChatReviewFeedbackProvider threadId={activeThreadId} onComposeFeedback={handleComposeFeedback}>
      {surfacesContent}
    </ChatReviewFeedbackProvider>
  );
}

function RemoteVaultUnlock({ onReady }: { onReady: () => Promise<void> }) {
  const storage = useCredentialStorage();
  return (
    <CredentialStorageSetup
      storage={{ ...storage, isReady: storage.status?.vault.state === 'ready' }}
      forSync
      actionLabel="reconnect Mesh"
      onReady={onReady}
    />
  );
}
