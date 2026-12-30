import {
  readThreadAccessStore,
  resolveThreadAccessSelection,
  awaitThreadAccessChange,
  assertThreadAccessReady,
  bindThreadAccessProvider,
} from '../components/chat/thread-access';
import { ChatStateChannels } from './ChatChannels';
import { isPendingChatUserEntry } from '../utils/chat-entry-order';
import {
  canReloadChatHistory,
  createChatNavigationRequests,
} from '../utils/chat-navigation-request';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ExternalAgentAnswer } from '../../shared/ag-ui';
import type { AgentUIIntent, AgentUIPlanIntent } from '../../shared/agent-ui-intents';
import type {
  CodexMode,
  AgentProvider,
  ChatAttachment,
  ChatArtifact,
  ChatArtifactInput,
  ChatArtifactKind,
  ChatAssistantPhase,
  ChatCollaborationMode,
  ChatFollowUpIntent,
  ChatFollowUpRequest,
  ChatFollowUpResult,
  ChatFollowUpStatus,
  ChatStartOptions,
  ChatGoalSnapshot,
  ChatLayout,
  ChatMessage,
  ChatPlanSnapshot,
  ChatSteerResult,
  ChatThread,
  ChatThreadPullRequestInput,
  CodexEvent,
  CodexSession,
  DbInsightAnalysis,
  DbInsightArtifact,
  GovernanceDocument,
  Persona,
  ReasoningEffort,
  RepoInfo,
  WorkItem,
  WorkspaceScaffoldStatus,
} from '../../shared/types';
import { DEFAULT_CODEX_MODEL, resolveModelReasoningEffort } from '../../shared/codex-models';
import type { ThreadModelSelection } from '../../shared/model-selection';
import { useWorkspace, repoIsMapped } from './WorkspaceContext';
import { loadDesignModePreference } from '../utils/design-mode';
import { extractFigmaRefs, formatFigmaRefsForPrompt } from '../utils/figma-url';
import {
  CODEX_SELECTION_CHANGED_EVENT,
  type CodexSelectionChangedDetail,
} from '../utils/codex-selection';
import type { ChatModelOption } from '../utils/chat-model-options';
import {
  INITIAL_CHAT_MODEL_DEFAULTS,
  resolveChatModelState,
  type ChatModelDefaults,
} from '../utils/chat-model-state';
import {
  DEFAULT_MODEL_PICKER_PREFERENCES,
  type ModelPickerPreferences,
} from '../../shared/model-picker';
import { resolveChatFastModeTarget } from '../utils/chat-fast-mode';
import { isAcpAgentProvider, isLocalChatOnlyProvider } from '../../shared/agent-providers';
import { agentEventLabel } from '../utils/agent-display';
import { buildEmptyThreadLabel, buildThreadTitle } from '../utils/thread-display-title';
import { shouldReplaceIntent } from '../utils/intent-revision';
import type { ChatHistoryCursor, ChatHistoryPage } from '../../shared/history-pages';
import { mergeHydratedHistory, mergeUnsavedRows } from '../utils/merge-hydrated-history';

export type ChatEntry = (
  | {
      kind: 'user';
      content: string;
      attachments?: ChatAttachment[];
      id?: string;
      /**
       * H2 — delivery state for composer sends. 'queued' = accepted by the
       * provider but held behind the active turn (ACP); 'failed' = the
       * provider rejected or never received it — kept visible so retry works.
       */
      delivery?: 'queued' | 'delivered' | 'failed' | 'uncertain';
      deliveryIntent?: ChatFollowUpIntent;
      requestId?: string;
      deliveryError?: string;
    }
  | {
      kind: 'assistant';
      content: string;
      id?: string;
      itemId?: string;
      phase?: ChatAssistantPhase;
    }
  | { kind: 'thinking'; content: string; id?: string }
  | { kind: 'event'; event: CodexEvent }
) & { timestamp?: string; historyId?: string; historyEndId?: string };

export interface ChatContextValue {
  personas: Persona[];
  activePersona: Persona | null;
  session: CodexSession | null;
  entries: ChatEntry[];
  repos: RepoInfo[];
  activeRepo: RepoInfo | null;
  activeRepos: RepoInfo[];
  governanceDocs: GovernanceDocument[];
  selectedGovernanceDocs: GovernanceDocument[];
  scaffoldModeActive: boolean;
  scaffoldStatus: WorkspaceScaffoldStatus | null;
  busy: boolean;
  error: string | null;
  model: string;
  modelProvider: AgentProvider;
  modelOptions: ChatModelOption[];
  modelPickerPreferences: ModelPickerPreferences;
  reasoningLevel: ReasoningEffort;
  reasoningOptions: ReasoningEffort[];
  threads: ChatThread[];
  activeThread: ChatThread | null;
  startExternalAgentThread: (connectionId: string) => Promise<void>;
  answerExternalAgent: (answers: ExternalAgentAnswer[]) => Promise<void>;

  isTemporaryChat: boolean;
  startTemporaryChat: () => Promise<void>;
  resumeTemporaryChat: () => Promise<void>;
  showWorkspaceChat: () => void;
  endTemporaryChat: () => Promise<void>;
  activeThreadId: string | null;
  /** False only while the selected thread's history is being hydrated. */
  historyReady: boolean;
  historyHasEarlier: boolean;
  historyLoadingEarlier: boolean;
  loadEarlierHistory: () => Promise<void>;
  /** Last-view timestamp captured before selectThread marks the target viewed. */
  threadViewSnapshot: { threadId: string; lastViewedAt: string | null } | null;
  /** Active side-question thread and the main thread it branched from. */
  sideQuestion: { parentThreadId: string; sideThreadId: string } | null;
  liveThreadStatuses: Record<string, CodexSession['status']>;
  collaborationMode: ChatCollaborationMode;
  activePlan: ChatPlanSnapshot | null;
  agentUIIntents: AgentUIIntent[];
  activeGoal: ChatGoalSnapshot | null;
  activeArtifacts: ChatArtifact[];
  discardArtifact: (artifactId: string) => Promise<void>;
  shareArtifact: (artifactId: string) => Promise<ChatArtifact>;
  unshareArtifact: (artifactId: string) => Promise<ChatArtifact>;
  chatLayout: ChatLayout;
  attachFirstRepo: (repo: RepoInfo) => Promise<void>;
  chooseCheckout: (
    input: Omit<import('../../shared/types').ThreadCheckoutInput, 'threadId'>,
  ) => Promise<void>;
  setActiveRepo: (repo: RepoInfo) => void;
  setActiveRepos: (repos: RepoInfo[]) => void;
  setSelectedGovernanceDocs: (docs: GovernanceDocument[]) => void;
  send: (
    message: string,
    attachments?: ChatAttachment[],
    modelContext?: string,
    fastMode?: boolean,
  ) => Promise<boolean>;
  /**
   * Legacy mid-turn send. New composer intent actions use followUp instead.
   */
  steer: (message: string, attachments?: ChatAttachment[]) => Promise<ChatSteerResult | null>;
  followUp: (
    intent: ChatFollowUpIntent,
    message: string,
    attachments: ChatAttachment[] | undefined,
    requestId: string,
  ) => Promise<ChatFollowUpResult>;
  startSideQuestion: (message: string, attachments?: ChatAttachment[]) => Promise<boolean>;
  returnFromSideQuestion: () => Promise<void>;
  switchPersona: (persona: Persona) => Promise<void>;
  interrupt: () => Promise<void>;
  stopSession: (sessionId: string) => Promise<void>;
  invalidateThreadAccess: (threadId: string, nextMode?: CodexMode) => Promise<void>;
  startNewSession: () => Promise<string | undefined>;
  ensureChatThread: (firstPrompt?: string) => Promise<string>;
  loadHistory: () => Promise<void>;
  clearHistory: () => Promise<void>;
  setModel: (model: string, provider: AgentProvider, reasoningEffort?: ReasoningEffort) => void;
  setReasoningLevel: (level: ReasoningEffort) => void;
  selectThread: (threadId: string) => Promise<void>;
  renameThread: (threadId: string, title: string) => Promise<void>;
  settleThread: (threadId: string, settled: boolean) => Promise<void>;
  deleteThread: (threadId: string) => Promise<void>;
  /** Forks history up to and including `messageIndex`; resolves to the new thread id. */
  forkThread: (
    messageIndex: number,
    before?: boolean,
    expectedSourceId?: string,
  ) => Promise<string | null>;
  setCollaborationMode: (mode: ChatCollaborationMode) => void;
  setChatLayout: (layout: ChatLayout) => Promise<void>;
  selectWorkItemThread: (workItem: WorkItem) => Promise<void>;
  startWorkItemThread: (workItem: WorkItem) => Promise<void>;
  launchPreparedChat: (opts: {
    pullRequest?: ChatThreadPullRequestInput;
    changeReviewId?: string;
    personaId: string;
    repoIds?: string[];
    message: string;
    reasoningLevel?: ReasoningEffort;
    threadTitle?: string;
    workItem?: WorkItem;
    collaborationMode?: ChatCollaborationMode;
  }) => Promise<string | undefined>;
}

const ChatContext = createContext<ChatContextValue | null>(null);
type ChatActionsValue = Pick<ChatContextValue, 'activeRepos' | 'launchPreparedChat'>;
const ChatActionsContext = createContext<ChatActionsValue | null>(null);
export function useChatActions(): ChatActionsValue {
  const value = useContext(ChatActionsContext);
  if (!value) throw new Error('useChatActions must be used within <ChatProvider>');
  return value;
}
type ChatNavigationValue = Pick<
  ChatContextValue,
  | 'threads'
  | 'activeThread'
  | 'busy'
  | 'liveThreadStatuses'
  | 'startNewSession'
  | 'startTemporaryChat'
  | 'isTemporaryChat'
  | 'resumeTemporaryChat'
  | 'showWorkspaceChat'
>;
const ChatNavigationContext = createContext<ChatNavigationValue | null>(null);
const MAX_LIVE_COMMAND_OUTPUT_CHARS = 120_000;
const MAX_LIVE_DIFF_CHARS = 120_000;
const LIVE_STREAM_FLUSH_MS = 80;
const COLLABORATION_MODE_STORAGE_KEY = 'mezair:chat-collaboration-mode';
const CHAT_LAYOUT_CHANGED_EVENT = 'mezair:chat-layout-changed';

type LiveStreamEntryKind = Extract<ChatEntry, { kind: 'assistant' | 'thinking' }>['kind'];

interface LiveAssistantOutput {
  threadId: string;
  segments: LiveAssistantSegment[];
  activeLegacySegmentId?: string;
}

interface LiveAssistantSegment {
  id: string;
  itemId?: string;
  phase?: ChatAssistantPhase;
  content: string;
  persistedContent?: string;
  persistedPhase?: ChatAssistantPhase;
  mainOwned?: boolean;
  firstTextOffset?: number;
  createdAt: string;
}

interface FollowUpAttempt {
  request: ChatFollowUpRequest;
  threadId: string;
  displayMessage: string;
  repoId: string | null;
  personaId: string;
  timestamp: string;
  result?: ChatFollowUpResult;
}

export function useChatContext(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChatContext must be used within <ChatProvider>');
  return ctx;
}

/** Shell consumers do not subscribe to streamed transcript, reasoning or artifact bytes. */
export function useChatNavigation(): ChatNavigationValue {
  const ctx = useContext(ChatNavigationContext);
  if (!ctx) throw new Error('useChatNavigation must be used within <ChatProvider>');
  return ctx;
}

/** Once a conversation starts, even an empty selection is an explicit scope. */
export function threadHasStarted(thread: ChatThread | null, hasSession: boolean): boolean {
  return (
    hasSession ||
    Boolean(thread?.checkoutLocked || thread?.messageCount || thread?.providerThreadId)
  );
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const {
    repos,
    activeWorkspace,
    activeScaffoldSession,
    refreshWorkspaces,
    workspaceAccessDefault,
  } = useWorkspace();
  const navigationRequests = useRef(createChatNavigationRequests());
  const navigationWorkspaceIdRef = useRef(activeWorkspace?.id ?? null);
  if (navigationWorkspaceIdRef.current !== (activeWorkspace?.id ?? null))
    navigationRequests.current.invalidate();
  navigationWorkspaceIdRef.current = activeWorkspace?.id ?? null;
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [activePersona, setActivePersona] = useState<Persona | null>(null);
  const [session, setSession] = useState<CodexSession | null>(null);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [activeRepoState, setActiveRepoState] = useState<RepoInfo | null>(null);
  const [activeReposState, setActiveReposState] = useState<RepoInfo[]>([]);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [temporaryThread, setTemporaryThread] = useState<ChatThread | null>(null);
  const [isTemporaryChat, setIsTemporaryChat] = useState(false);
  const [historyReady, setHistoryReady] = useState(true);
  const pendingFirstMessages = useRef(new Map<string, ChatMessage>());
  const historyResolutionsRef = useRef<{
    threadId: string;
    loadVersion: number;
    messages: Map<string, ChatMessage>;
  } | null>(null);
  const [historyLoadingEarlier, setHistoryLoadingEarlier] = useState(false);
  const [historyCursor, setHistoryCursor] = useState<ChatHistoryCursor | null>(null);
  const historyPageRef = useRef<{
    threadId: string;
    messages: ChatMessage[];
    entries: ChatEntry[];
    cursor: ChatHistoryCursor | null;
  } | null>(null);
  const [threadViewSnapshot, setThreadViewSnapshot] = useState<{
    threadId: string;
    lastViewedAt: string | null;
  } | null>(null);
  const [sideQuestion, setSideQuestion] = useState<{
    parentThreadId: string;
    sideThreadId: string;
  } | null>(null);
  const [liveThreadStatuses, setLiveThreadStatuses] = useState<
    Record<string, CodexSession['status']>
  >({});
  const [governanceDocs, setGovernanceDocs] = useState<GovernanceDocument[]>([]);
  const [selectedGovernanceDocs, setSelectedGovernanceDocs] = useState<GovernanceDocument[]>([]);
  const [dbInsightArtifacts, setDbInsightArtifacts] = useState<DbInsightArtifact[]>([]);
  const [dbInsightAnalysis, setDbInsightAnalysis] = useState<DbInsightAnalysis | null>(null);
  const [activeArtifacts, setActiveArtifacts] = useState<ChatArtifact[]>([]);
  const [agentUIIntents, setAgentUIIntents] = useState<AgentUIIntent[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modelDefaults, setModelDefaults] = useState<ChatModelDefaults>(
    INITIAL_CHAT_MODEL_DEFAULTS,
  );
  const modelSelectionRequestRef = useRef(0);
  // A local chat provider can be picked before a thread exists. Never write it as the app default.
  const [draftModel, setDraftModel] = useState<ThreadModelSelection>();
  useEffect(() => {
    setDraftModel(undefined);
  }, [activeThreadId, activePersona?.id, activeWorkspace?.id, isTemporaryChat]);
  const [collaborationMode, setCollaborationModeState] = useState<ChatCollaborationMode>(() =>
    loadCollaborationMode(),
  );
  const [chatLayout, setChatLayoutState] = useState<ChatLayout>('classic');
  const chatListScope = useMemo<ChatThreadListScope>(
    () => ({
      workspaceId: activeWorkspace?.id ?? null,
      personaId: activePersona?.id ?? null,
      layout: chatLayout,
    }),
    [activePersona?.id, activeWorkspace?.id, chatLayout],
  );
  const chatListScopeRef = useRef(chatListScope);
  chatListScopeRef.current = chatListScope;

  const scaffoldModeActive =
    !isTemporaryChat &&
    !!activeScaffoldSession &&
    activeScaffoldSession.status !== 'completed' &&
    activeScaffoldSession.status !== 'cancelled';
  const scaffoldStatus = activeScaffoldSession?.status ?? null;
  const workspaceChatCwd = deriveWorkspaceChatCwd([
    ...selectedGovernanceDocs.map((doc) => doc.filePath),
    ...(activePersona?.id === 'db-expert'
      ? dbInsightArtifacts.map((artifact) => artifact.filePath)
      : []),
  ]);
  const canStartWorkspaceChat = !!activeWorkspace;
  const scopedThreads = useMemo(
    () => threads.filter((thread) => threadBelongsToChatList(thread, chatListScope)),
    [chatListScope, threads],
  );
  const activeThread = useMemo(
    () =>
      isTemporaryChat
        ? temporaryThread
        : (scopedThreads.find((thread) => thread.id === activeThreadId) ?? null),
    [isTemporaryChat, temporaryThread, scopedThreads, activeThreadId],
  );
  const {
    provider: modelProvider,
    model,
    options: modelOptions,
    reasoningEffort: reasoningLevel,
    reasoningOptions,
  } = useMemo(
    () =>
      resolveChatModelState(activeThread ? activeThread.modelSelection : draftModel, modelDefaults),
    [activeThread, draftModel, modelDefaults],
  );
  const modelPickerPreferences = modelDefaults.pickerPreferences;
  const selectedProviderRef = useRef(modelProvider);
  selectedProviderRef.current = modelProvider;
  const activePlanIntent = agentUIIntents.find(
    (intent): intent is AgentUIPlanIntent =>
      intent.kind === 'plan' &&
      intent.lifecycle !== 'dismissed' &&
      intent.lifecycle !== 'expired' &&
      intent.payload.lifecycle !== 'archived',
  );
  const activePlan = useMemo(
    () =>
      activePlanIntent
        ? planIntentToSnapshot(activePlanIntent)
        : (activeThread?.activePlan ?? null),
    [activePlanIntent, activeThread?.activePlan],
  );
  const activeGoal = activeThread?.activeGoal ?? null;

  useEffect(() => {
    if (!activeThreadId) setAgentUIIntents([]);
  }, [activeThreadId]);

  const sessionRef = useRef<CodexSession | null>(null);
  sessionRef.current = session;
  const threadSessionStops = useRef(new Map<string, Promise<void>>());
  const entriesRef = useRef<ChatEntry[]>([]);
  entriesRef.current = entries;
  const threadsRef = useRef<ChatThread[]>([]);
  threadsRef.current = scopedThreads;
  const activeThreadRef = useRef<ChatThread | null>(null);
  activeThreadRef.current = activeThread;
  const lastSelectedThreadIdsRef = useRef<Record<string, string>>(loadThreadSelectionPreferences());
  const liveSessionsByThreadIdRef = useRef<Record<string, CodexSession>>({});
  const liveOutputBySessionIdRef = useRef<Record<string, LiveAssistantOutput>>({});
  const followUpDeliveryEventsRef = useRef(new Set<string>());
  const followUpAttemptsRef = useRef(new Map<string, FollowUpAttempt>());
  const retiredFollowUpRequestIdsRef = useRef(new Set<string>());
  const livePersistQueueBySessionIdRef = useRef<Record<string, Promise<void>>>({});
  const threadLoadVersionRef = useRef(0);
  const pendingStreamEntryRef = useRef<{
    kind: LiveStreamEntryKind;
    timestamp: string;
    content: string;
    itemId?: string;
    phase?: ChatAssistantPhase;
  } | null>(null);
  const pendingStreamFlushRef = useRef<number | null>(null);

  const clearPendingStreamFlush = useCallback(() => {
    if (!pendingStreamFlushRef.current) return;
    window.clearTimeout(pendingStreamFlushRef.current);
    pendingStreamFlushRef.current = null;
  }, []);

  const discardPendingStreamEntry = useCallback(() => {
    pendingStreamEntryRef.current = null;
    clearPendingStreamFlush();
  }, [clearPendingStreamFlush]);

  const flushPendingStreamEntry = useCallback(() => {
    const pending = pendingStreamEntryRef.current;
    if (!pending) return;

    pendingStreamEntryRef.current = null;
    clearPendingStreamFlush();
    setEntries((prev) => appendLiveStreamEntry(prev, pending.kind, pending.content, pending));
  }, [clearPendingStreamFlush]);

  const schedulePendingStreamFlush = useCallback(() => {
    if (pendingStreamFlushRef.current) return;
    pendingStreamFlushRef.current = window.setTimeout(() => {
      pendingStreamFlushRef.current = null;
      flushPendingStreamEntry();
    }, LIVE_STREAM_FLUSH_MS);
  }, [flushPendingStreamEntry]);

  const queueStreamEntry = useCallback(
    (
      kind: LiveStreamEntryKind,
      content: string,
      metadata?: { itemId?: string; phase?: ChatAssistantPhase; timestamp?: string },
    ) => {
      if (!content) return;

      const pending = pendingStreamEntryRef.current;
      if (
        pending?.kind === kind &&
        (kind !== 'assistant' ||
          (pending.itemId === metadata?.itemId && pending.phase === metadata?.phase))
      ) {
        pending.content += content;
      } else {
        flushPendingStreamEntry();
        pendingStreamEntryRef.current = {
          kind,
          content,
          timestamp: metadata?.timestamp ?? new Date().toISOString(),
          ...metadata,
        };
      }

      schedulePendingStreamFlush();
    },
    [flushPendingStreamEntry, schedulePendingStreamFlush],
  );

  const setCollaborationMode = useCallback((mode: ChatCollaborationMode) => {
    setCollaborationModeState(mode);
    try {
      window.localStorage.setItem(COLLABORATION_MODE_STORAGE_KEY, mode);
    } catch {
      // Storage is a convenience, not a hill worth dying on.
    }
  }, []);

  const applyChatLayout = useCallback((layout: ChatLayout) => {
    setChatLayoutState(layout);
    window.dispatchEvent(new CustomEvent(CHAT_LAYOUT_CHANGED_EVENT, { detail: layout }));
  }, []);

  const setChatLayout = useCallback(
    async (layout: ChatLayout, preserveNavigation = false) => {
      if (!preserveNavigation) navigationRequests.current.invalidate();
      applyChatLayout(layout);
      await window.mezair.settings.update({ chatLayout: layout });
    },
    [applyChatLayout],
  );

  useEffect(() => {
    let cancelled = false;
    window.mezair.settings
      .get()
      .then((settings) => {
        if (!cancelled) setChatLayoutState(settings.chatLayout ?? 'classic');
      })
      .catch(console.error);

    const handleLayoutChanged = (event: Event) => {
      const nextLayout = (event as CustomEvent<ChatLayout>).detail;
      if (nextLayout === 'classic' || nextLayout === 'workitems') {
        setChatLayoutState(nextLayout);
      }
    };

    window.addEventListener(CHAT_LAYOUT_CHANGED_EVENT, handleLayoutChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(CHAT_LAYOUT_CHANGED_EVENT, handleLayoutChanged);
    };
  }, []);

  useEffect(() => {
    return () => {
      discardPendingStreamEntry();
    };
  }, [discardPendingStreamEntry]);

  const applyThreadState = useCallback((thread: ChatThread) => {
    if (thread.temporary) {
      setTemporaryThread(thread);
      return;
    }
    setThreads((prev) => upsertThreadForChatList(prev, thread, chatListScopeRef.current));
  }, []);

  const setLiveThreadStatus = useCallback(
    (threadId: string, status: CodexSession['status'] | null) => {
      setLiveThreadStatuses((prev) => {
        if (status === null) {
          const next = { ...prev };
          delete next[threadId];
          return next;
        }
        return { ...prev, [threadId]: status };
      });
    },
    [],
  );

  const findThreadIdForSession = useCallback((sessionId: string): string | null => {
    for (const [threadId, liveSession] of Object.entries(liveSessionsByThreadIdRef.current)) {
      if (liveSession.id === sessionId) return threadId;
    }
    return null;
  }, []);

  const getLiveAssistantOutput = useCallback(
    (sessionId: string, threadId: string): LiveAssistantOutput => {
      const existing = liveOutputBySessionIdRef.current[sessionId];
      if (existing) {
        if (existing.threadId !== threadId) {
          return { ...existing, threadId };
        }
        return existing;
      }

      return {
        threadId,
        segments: [],
      };
    },
    [],
  );

  const rememberLiveSession = useCallback(
    (threadId: string, liveSession: CodexSession) => {
      liveSessionsByThreadIdRef.current[threadId] = liveSession;
      liveOutputBySessionIdRef.current[liveSession.id] = getLiveAssistantOutput(
        liveSession.id,
        threadId,
      );
      setLiveThreadStatus(threadId, liveSession.status);
    },
    [getLiveAssistantOutput, setLiveThreadStatus],
  );

  const forgetLiveSession = useCallback(
    (sessionId: string) => {
      for (const [threadId, liveSession] of Object.entries(liveSessionsByThreadIdRef.current)) {
        if (liveSession.id === sessionId) {
          delete liveSessionsByThreadIdRef.current[threadId];
          setLiveThreadStatus(threadId, null);
        }
      }
      delete liveOutputBySessionIdRef.current[sessionId];
      delete livePersistQueueBySessionIdRef.current[sessionId];
    },
    [setLiveThreadStatus],
  );

  const updateThreadContext = useCallback(
    async (threadId: string, selectedRepos: RepoInfo[], primaryRepo: RepoInfo | null) => {
      const updated = await window.mezair.chat.updateThread(threadId, {
        repoIds: selectedRepos.map((repo) => repo.id),
        activeRepoId: primaryRepo?.id ?? selectedRepos[0]?.id ?? null,
      });
      if (updated) {
        applyThreadState(updated);
      }
    },
    [applyThreadState],
  );

  const setActiveRepo = useCallback(
    (repo: RepoInfo) => {
      setActiveRepoState(repo);
      setActiveReposState((prev) =>
        prev.some((candidate) => candidate.id === repo.id) ? prev : [repo, ...prev],
      );
      if (activeThreadRef.current && !scaffoldModeActive) {
        const nextRepos = activeReposState.some((candidate) => candidate.id === repo.id)
          ? activeReposState
          : [repo, ...activeReposState];
        void updateThreadContext(activeThreadRef.current.id, nextRepos, repo);
      }
    },
    [activeReposState, scaffoldModeActive, updateThreadContext],
  );

  const setActiveRepos = useCallback(
    (selectedRepos: RepoInfo[]) => {
      const nextPrimary =
        selectedRepos.find((repo) => repo.id === activeRepoState?.id) ?? selectedRepos[0] ?? null;
      setActiveReposState(selectedRepos);
      setActiveRepoState(nextPrimary);
      if (activeThreadRef.current && !scaffoldModeActive) {
        void updateThreadContext(activeThreadRef.current.id, selectedRepos, nextPrimary);
      }
    },
    [activeRepoState?.id, scaffoldModeActive, updateThreadContext],
  );

  const loadThreadIntoState = useCallback(
    async (
      threadId: string,
      availableThreads?: ChatThread[],
      isNavigationCurrent?: () => boolean,
    ) => {
      if (isNavigationCurrent && !isNavigationCurrent()) return;
      const loadVersion = ++threadLoadVersionRef.current;
      discardPendingStreamEntry();
      setHistoryReady(false);
      historyPageRef.current = null;
      historyResolutionsRef.current = { threadId, loadVersion, messages: new Map() };
      setHistoryCursor(null);
      const thread = (availableThreads ?? threadsRef.current).find(
        (candidate) => candidate.id === threadId,
      );
      if (
        !thread ||
        (!thread.temporary && !threadBelongsToWorkspace(thread, activeWorkspace?.id ?? null))
      ) {
        setHistoryReady(true);
        return;
      }
      const threadPersona = findPersonaForThread(thread, personas);
      if (!threadPersona) {
        setError(`Assistant unavailable for thread: ${thread.title}`);
        setHistoryReady(true);
        return;
      }

      let page: ChatHistoryPage;
      let artifacts: ChatArtifact[];
      let intents: AgentUIIntent[];
      try {
        [page, artifacts, intents] = await Promise.all([
          window.mezair.chat.loadHistoryPage({ threadId }),
          thread.temporary ? [] : window.mezair.chat.listArtifacts(threadId),
          thread.temporary ? [] : window.mezair.chat.listAgentUIIntents(threadId, true),
        ]);
      } catch (err) {
        if (loadVersion === threadLoadVersionRef.current) {
          setError(err instanceof Error ? err.message : 'Could not load this conversation.');
          setHistoryReady(true);
        }
        return;
      }
      if (
        loadVersion !== threadLoadVersionRef.current ||
        (isNavigationCurrent && !isNavigationCurrent())
      )
        return;

      const resolvedRepos = (thread.repoIds ?? [])
        .map((repoId) => repos.find((repo) => repo.id === repoId))
        .filter((repo): repo is RepoInfo => Boolean(repo));
      const primaryRepo =
        resolvedRepos.find((repo) => repo.id === thread.activeRepoId) ?? resolvedRepos[0] ?? null;

      setActivePersona((current) => (current?.id === threadPersona.id ? current : threadPersona));
      setActiveThreadId(thread.id);
      setThreadViewSnapshot((current) =>
        current?.threadId === thread.id
          ? current
          : { threadId: thread.id, lastViewedAt: thread.lastViewedAt ?? null },
      );
      setSideQuestion(
        thread.purpose === 'side-question' && thread.sideQuestionOfThreadId
          ? { parentThreadId: thread.sideQuestionOfThreadId, sideThreadId: thread.id }
          : null,
      );
      // Include resolutions received while the reads were pending, then hydrate once.
      const resolutions = historyResolutionsRef.current?.messages;
      // A fast reply can already be streaming while the first prompt is being saved.
      const messages = mergePendingFirstMessage(
        page.messages,
        pendingFirstMessages.current.get(threadId),
      );
      for (const [key, message] of resolutions ?? []) {
        if (message.role !== 'user') continue;
        resolutions?.delete(key);
        if (!messages.some((loaded) => loaded.id === message.id)) messages.push(message);
      }
      const liveSession = liveSessionsByThreadIdRef.current[thread.id];
      const baseline = chatMessagesToEntries(
        resolutions?.size ? [...messages, ...resolutions.values()] : messages,
        { provider: thread.modelSelection?.provider, liveSessionId: liveSession?.id },
      );
      historyPageRef.current = {
        threadId,
        messages,
        entries: baseline,
        cursor: page.before,
      };
      setHistoryCursor(page.before);
      setHistoryLoadingEarlier(false);
      const liveOutput = liveSession ? liveOutputBySessionIdRef.current[liveSession.id] : null;
      setEntries(mergeLiveAssistantSegments(baseline, liveOutput?.segments ?? [], page.before));
      setHistoryReady(true);
      setActiveArtifacts(artifacts);
      setAgentUIIntents(intents);
      setActiveReposState(resolvedRepos);
      setActiveRepoState(primaryRepo);
      setError(null);

      if (liveSession) {
        const liveStatus = await window.mezair.chat.getSessionStatus(liveSession.id);
        if (
          loadVersion !== threadLoadVersionRef.current ||
          (isNavigationCurrent && !isNavigationCurrent())
        )
          return;

        if (liveStatus === 'error') {
          delete liveSessionsByThreadIdRef.current[thread.id];
          delete liveOutputBySessionIdRef.current[liveSession.id];
          setLiveThreadStatus(thread.id, null);
          sessionRef.current = null;
          setSession(null);
          setBusy(false);
        } else {
          const restoredSession = { ...liveSession, status: liveStatus };
          liveSessionsByThreadIdRef.current[thread.id] = restoredSession;
          setLiveThreadStatus(thread.id, liveStatus);
          setSession(restoredSession);
          setBusy(liveStatus === 'busy' || liveStatus === 'starting');
        }
      } else {
        setSession(null);
        if (thread.externalAgentConnectionId) {
          const { busy } = await window.mezair.externalAgent
            .status(thread.id)
            .catch(() => ({ busy: false }));
          if (loadVersion !== threadLoadVersionRef.current) return;
          setBusy(busy);
        } else {
          setBusy(false);
        }
      }

      const threadPreferenceKey = thread.workItemId
        ? getWorkItemThreadPreferenceKey(activeWorkspace?.id ?? null)
        : getClassicThreadPreferenceKey(activeWorkspace?.id ?? null);
      rememberThreadSelection(lastSelectedThreadIdsRef.current, threadPreferenceKey, thread.id);
    },
    [activeWorkspace?.id, discardPendingStreamEntry, personas, repos, setLiveThreadStatus],
  );

  const reloadExternalAgentThread = useCallback(
    async (id: string, errorMessage?: string) => {
      const thread = threadsRef.current.find((candidate) => candidate.id === id);
      if (!thread) return;
      const version = threadLoadVersionRef.current;
      const rows = await window.mezair.chat.listThreads(thread.workspaceId ?? null);
      const updated = rows.find((candidate) => candidate.id === id);
      if (!updated) return;
      applyThreadState(updated);
      if (
        !canReloadChatHistory({
          threadId: id,
          activeThreadId: activeThreadRef.current?.id,
          version,
          currentVersion: threadLoadVersionRef.current,
          requestedHistory: historyResolutionsRef.current,
        })
      )
        return;
      await loadThreadIntoState(id, rows);
      if (
        activeThreadRef.current?.id === id &&
        threadLoadVersionRef.current === version + 1 &&
        errorMessage
      ) {
        setError(errorMessage);
      }
    },
    [applyThreadState, loadThreadIntoState],
  );

  const createThreadRecord = useCallback(
    async (opts?: {
      persona?: Persona | null;
      title?: string;
      repoSelection?: RepoInfo[];
      primaryRepo?: RepoInfo | null;
      workItem?: Pick<WorkItem, 'id' | 'provider' | 'title'>;
      isCurrent?: () => boolean;
      externalAgentConnectionId?: string;
      modelSelection?: ThreadModelSelection;
    }) => {
      const persona = opts?.persona ?? activePersona;
      if (!persona || (opts?.externalAgentConnectionId && !activeWorkspace)) return null;

      const repoSelection = opts?.repoSelection ?? activeReposState;
      const primaryRepo = opts?.externalAgentConnectionId
        ? null
        : (opts?.primaryRepo ?? activeRepoState ?? repoSelection[0] ?? null);
      const created = opts?.externalAgentConnectionId
        ? await window.mezair.externalAgent.createThread(
            activeWorkspace?.id ?? '',
            persona.id,
            opts.externalAgentConnectionId,
          )
        : await window.mezair.chat.createThread({
            workspaceId: activeWorkspace?.id ?? null,
            personaId: persona.id,
            title: opts?.title,
            workItemId: opts?.workItem?.id,
            workItemProvider: opts?.workItem?.provider,
            workItemTitle: opts?.workItem?.title,
            modelSelection: opts?.modelSelection,
            repoIds: repoSelection.map((repo) => repo.id),
            activeRepoId: primaryRepo?.id ?? null,
          });

      applyThreadState(created);
      if (opts?.isCurrent && !opts.isCurrent()) return null;
      threadLoadVersionRef.current += 1;
      activeThreadRef.current = created;
      setActiveThreadId(created.id);
      setHistoryReady(true);
      setThreadViewSnapshot({ threadId: created.id, lastViewedAt: null });
      setSideQuestion(null);
      setActiveReposState(repoSelection);
      setActiveRepoState(primaryRepo);
      rememberThreadSelection(
        lastSelectedThreadIdsRef.current,
        created.workItemId
          ? getWorkItemThreadPreferenceKey(activeWorkspace?.id ?? null)
          : getClassicThreadPreferenceKey(activeWorkspace?.id ?? null),
        created.id,
      );

      return created;
    },
    [activePersona, activeRepoState, activeReposState, activeWorkspace?.id, applyThreadState],
  );

  // Choosing a checkout or run target can save a draft before the first message.
  const createDraftThread = useCallback(
    (title?: string) => createThreadRecord({ title, modelSelection: draftModel }),
    [createThreadRecord, draftModel],
  );

  const ensureChatThread = useCallback(
    async (firstPrompt?: string) => {
      const thread =
        activeThreadRef.current ??
        (await createDraftThread(
          firstPrompt && activePersona
            ? buildThreadTitle(firstPrompt, activePersona.name)
            : undefined,
        ));
      if (!thread) throw new Error('Choose a persona before starting a chat.');
      if (firstPrompt && activePersona && thread.messageCount === 0 && !thread.titleLocked) {
        const updated = await window.mezair.chat.updateThread(thread.id, {
          title: buildThreadTitle(firstPrompt, activePersona.name),
        });
        if (updated && activeThreadRef.current?.id === thread.id) applyThreadState(updated);
      }
      return thread.id;
    },
    [activePersona, applyThreadState, createDraftThread],
  );

  const chooseCheckout = useCallback(
    async (input: Omit<import('../../shared/types').ThreadCheckoutInput, 'threadId'>) => {
      if (busy || session) throw new Error('Start a new thread to choose another checkout.');
      const thread = activeThreadRef.current ?? (await createDraftThread());
      if (!thread) throw new Error('Choose an assistant before selecting a checkout.');
      const version = threadLoadVersionRef.current;
      setBusy(true);
      try {
        const result = await window.mezair.chat.selectCheckout({ ...input, threadId: thread.id });
        await refreshWorkspaces();
        if (threadLoadVersionRef.current !== version) return;
        applyThreadState(result.thread);
        setActiveReposState((current) =>
          current.map((repo) => (repo.id === input.repoId ? result.repo : repo)),
        );
        setActiveRepoState((current) => (current?.id === input.repoId ? result.repo : current));
      } finally {
        if (threadLoadVersionRef.current === version) setBusy(false);
      }
    },
    [busy, session, createDraftThread, refreshWorkspaces, applyThreadState],
  );

  const renameThread = useCallback(
    async (threadId: string, title: string) => {
      const updated = await window.mezair.chat.updateThread(threadId, {
        title,
        titleLocked: true,
      });
      if (updated) {
        applyThreadState(updated);
      }
    },
    [applyThreadState],
  );

  const bumpThreadSummary = useCallback(
    (threadId: string, content: string, timestamp: string, incrementMessageCount = true) => {
      if (temporaryThread?.id === threadId) {
        setTemporaryThread((thread) =>
          thread
            ? {
                ...thread,
                updatedAt: timestamp,
                lastMessageAt: timestamp,
                preview: content,
                messageCount: thread.messageCount + (incrementMessageCount ? 1 : 0),
              }
            : null,
        );
        return;
      }
      setThreads((prev) =>
        sortThreads(
          prev.map((thread) =>
            thread.id === threadId
              ? {
                  ...thread,
                  updatedAt: timestamp,
                  lastMessageAt: timestamp,
                  preview: content.trim(),
                  messageCount: incrementMessageCount
                    ? thread.messageCount + 1
                    : thread.messageCount,
                }
              : thread,
          ),
        ),
      );
    },
    [temporaryThread?.id],
  );

  const persistArtifactsForAssistantMessage = useCallback(
    async (threadId: string, repoId: string | null, sourceMessageId: string, content: string) => {
      if (isTemporaryChat) return;
      const settings = await window.mezair.settings.get().catch(() => null);
      const selection = threadsRef.current.find((thread) => thread.id === threadId)?.modelSelection;
      const artifactInputs = extractChatArtifactInputs(content, {
        threadId,
        repoId,
        sourceMessageId,
        model: selection?.model ?? settings?.openaiModel,
        reasoningEffort: selection?.reasoningEffort ?? settings?.reasoningLevel,
      });
      if (artifactInputs.length === 0) return;

      const saved = await Promise.all(
        artifactInputs.map((artifact) => window.mezair.chat.upsertArtifact(artifact)),
      );

      setActiveArtifacts((prev) => {
        if (activeThreadRef.current?.id !== threadId) return prev;
        return sortArtifactsByUpdatedAt(upsertArtifacts(prev, saved));
      });
    },
    [isTemporaryChat],
  );

  const persistAssistantForSession = useCallback(
    (sessionId: string, options?: { final?: boolean }) => {
      const liveOutput = liveOutputBySessionIdRef.current[sessionId];
      const currentSession =
        sessionRef.current?.id === sessionId
          ? sessionRef.current
          : Object.values(liveSessionsByThreadIdRef.current).find(
              (candidate) => candidate.id === sessionId,
            );
      const threadId = liveOutput?.threadId ?? currentSession?.appThreadId;
      if (!currentSession || !threadId || !liveOutput || liveOutput.segments.length === 0) return;

      const resolvedSegments = resolveAssistantSegmentPhases(liveOutput.segments, !!options?.final);
      const changedSegments = resolvedSegments.filter((segment) => {
        const content = segment.content.trim();
        return (
          (!segment.mainOwned || options?.final) &&
          content &&
          (segment.persistedContent !== content || segment.persistedPhase !== segment.phase)
        );
      });
      if (changedSegments.length === 0) return;

      liveOutputBySessionIdRef.current[sessionId] = {
        ...liveOutput,
        segments: resolvedSegments.map((segment) => ({
          ...segment,
          persistedContent: segment.content.trim(),
          persistedPhase: segment.phase,
        })),
      };

      const artifactRepoId =
        currentSession.repoId ??
        threadsRef.current.find((thread) => thread.id === threadId)?.activeRepoId ??
        threadsRef.current.find((thread) => thread.id === threadId)?.repoIds[0] ??
        null;
      const persistTask = (livePersistQueueBySessionIdRef.current[sessionId] ?? Promise.resolve())
        .catch(() => {
          // Keep later snapshots moving even if an earlier write failed.
        })
        .then(async () => {
          for (const segment of changedSegments) {
            const content = segment.content.trim();
            const phase = segment.phase ?? 'progress';
            if (!segment.mainOwned)
              await window.mezair.chat.saveEntry(
                threadId,
                currentSession.repoId ?? null,
                currentSession.id,
                {
                  id: segment.id,
                  role: phase === 'final' ? 'assistant' : 'system',
                  content,
                  timestamp: segment.createdAt,
                  personaId: currentSession.personaId,
                  threadId,
                  event: {
                    type: 'text',
                    text: content,
                    itemId: segment.itemId,
                    assistantPhase: phase,
                  },
                },
              );

            if (phase === 'final') {
              await persistArtifactsForAssistantMessage(
                threadId,
                artifactRepoId,
                segment.id,
                content,
              );
              bumpThreadSummary(
                threadId,
                content,
                segment.createdAt,
                segment.persistedPhase !== 'final',
              );
            }
          }
        })
        .catch(console.error);

      livePersistQueueBySessionIdRef.current[sessionId] = persistTask;

      if (
        options?.final &&
        currentSession.kind === 'scaffold' &&
        activeWorkspace?.id &&
        activeScaffoldSession?.status === 'active'
      ) {
        const finalContent =
          [...resolvedSegments]
            .reverse()
            .find((segment) => segment.phase === 'final')
            ?.content.trim() ?? '';
        persistTask
          .then(() =>
            window.mezair.workspaceScaffold.maybeComplete(activeWorkspace.id, finalContent),
          )
          .then((result) => {
            if (result.triggered) {
              void refreshWorkspaces();
            }
          })
          .catch(console.error);
      }
    },
    [
      activeScaffoldSession?.status,
      activeWorkspace?.id,
      bumpThreadSummary,
      persistArtifactsForAssistantMessage,
      refreshWorkspaces,
    ],
  );

  const detachLiveSession = useCallback(() => {
    const currentSession = sessionRef.current;
    if (currentSession) {
      persistAssistantForSession(currentSession.id);
    }
    discardPendingStreamEntry();
    setSession(null);
    setBusy(false);
  }, [discardPendingStreamEntry, persistAssistantForSession]);

  const stopThreadLiveSession = useCallback(
    async (threadId: string, nextMode?: CodexMode) => {
      const existing = threadSessionStops.current.get(threadId);
      if (existing) {
        // Record a choice made while an earlier stop is still draining.
        if (nextMode) await window.mezair.chat.invalidateThreadAccess(threadId, nextMode);
        return existing;
      }
      const liveSession = liveSessionsByThreadIdRef.current[threadId];
      // Revoke main authority immediately, including starts which have not returned a session ID.
      const stopRequest = window.mezair.chat.invalidateThreadAccess(threadId, nextMode);
      void stopRequest.catch(() => undefined);
      const stopping = (async () => {
        if (liveSession) {
          flushPendingStreamEntry();
          persistAssistantForSession(liveSession.id);
          await livePersistQueueBySessionIdRef.current[liveSession.id];
          forgetLiveSession(liveSession.id);
        }
        const retired = await stopRequest;
        for (const id of retired) forgetLiveSession(id);
        if (
          sessionRef.current &&
          (sessionRef.current.appThreadId === threadId || retired.includes(sessionRef.current.id))
        ) {
          sessionRef.current = null;
          setSession(null);
          setBusy(false);
          setEntries((previous) =>
            previous.map((entry) =>
              entry.kind === 'user' && entry.delivery === 'queued'
                ? { ...entry, delivery: 'failed' as const }
                : entry,
            ),
          );
        }
      })();
      threadSessionStops.current.set(threadId, stopping);
      try {
        await stopping;
      } finally {
        threadSessionStops.current.delete(threadId);
      }
    },
    [flushPendingStreamEntry, persistAssistantForSession, forgetLiveSession],
  );

  const attachFirstRepo = useCallback(
    async (repo: RepoInfo) => {
      const thread = activeThreadRef.current;
      if (
        busy ||
        !thread?.workspaceId ||
        thread.workspaceId !== activeWorkspace?.id ||
        thread.repoIds.length
      )
        return;
      const version = threadLoadVersionRef.current;
      setError(null);
      try {
        // Retire the old bearer and flush its transcript before granting any repository access.
        await stopThreadLiveSession(thread.id);
        if (threadLoadVersionRef.current !== version || activeThreadRef.current?.id !== thread.id)
          return;
        const updated = await window.mezair.chat.attachFirstRepo(
          thread.id,
          thread.workspaceId,
          repo.id,
        );
        applyThreadState(updated);
        if (threadLoadVersionRef.current !== version || activeThreadRef.current?.id !== thread.id)
          return;
        setActiveReposState([repo]);
        setActiveRepoState(repo);
      } catch (reason) {
        if (activeThreadRef.current?.id === thread.id)
          setError(reason instanceof Error ? reason.message : 'Could not attach the repository.');
      }
    },
    [activeWorkspace?.id, applyThreadState, busy, stopThreadLiveSession],
  );

  const stopSessionLive = useCallback(
    async (sessionId: string) => {
      const threadId = findThreadIdForSession(sessionId);
      if (threadId) {
        await stopThreadLiveSession(threadId);
        return;
      }
      await window.mezair.chat.stopSession(sessionId).catch(console.error);
      if (sessionRef.current?.id === sessionId) {
        setSession(null);
        setBusy(false);
        // H2 — main drops the pending-send queue when the session dies without
        // a final queue_update; anything still marked queued will never send.
        setEntries((prev) =>
          prev.map((entry) =>
            entry.kind === 'user' && entry.delivery === 'queued'
              ? { ...entry, delivery: 'failed' as const }
              : entry,
          ),
        );
      }
    },
    [findThreadIdForSession, stopThreadLiveSession],
  );

  useEffect(() => {
    window.mezair.chat.getPersonas().then((loadedPersonas) => {
      setPersonas(loadedPersonas);
      if (loadedPersonas.length > 0) {
        const coderPersona = loadedPersonas.find((persona) => persona.id === 'coder');
        setActivePersona(
          scaffoldModeActive ? (coderPersona ?? loadedPersonas[0]) : loadedPersonas[0],
        );
      }
    });
  }, [scaffoldModeActive]);

  useEffect(() => {
    if (!scaffoldModeActive || personas.length === 0) return;
    const coderPersona = personas.find((persona) => persona.id === 'coder');
    if (coderPersona && activePersona?.id !== coderPersona.id) {
      setActivePersona(coderPersona);
    }
  }, [scaffoldModeActive, personas, activePersona?.id]);

  useEffect(() => {
    const applySelection = async (selection?: CodexSelectionChangedDetail) => {
      const requestId = ++modelSelectionRequestRef.current;
      const settings = await window.mezair.settings.get();
      // Settings broadcasts the draft selection before its autosave completes.
      const provider = selection?.provider ?? settings.llmProvider;
      const enabledProviders = [
        ...new Set<AgentProvider>([provider, ...(settings.enabledLlmProviders ?? [])]),
      ];
      if (requestId !== modelSelectionRequestRef.current) return;
      // Apply the selection now; probing the provider CLIs for their catalogues can take seconds.
      setModelDefaults((current) => ({
        ...current,
        provider,
        model: selection?.model ?? settings.openaiModel ?? DEFAULT_CODEX_MODEL,
        reasoningEffort: selection?.reasoningEffort ?? settings.reasoningLevel,
        enabledProviders,
        pickerPreferences: settings.modelPicker ?? DEFAULT_MODEL_PICKER_PREFERENCES,
      }));
      // AGY can query the network. Let its choices arrive independently of the other CLIs.
      if (enabledProviders.includes('agy')) {
        void window.mezair.settings
          .getAgyStatus()
          .catch(() => null)
          .then((agyStatus) => {
            // A new default choice can invalidate the settings read while discovery is in flight.
            // Only update the catalogue, and only while this provider is still enabled.
            setModelDefaults((current) =>
              current.enabledProviders.includes('agy') ? { ...current, agyStatus } : current,
            );
          });
      }
      const [codexStatus, cursorStatus, devinStatus, llmGatewayStatus, claudeStatus, museStatus] =
        await Promise.all([
          enabledProviders.some((provider) => ['codex', 'openai', 'azure'].includes(provider))
            ? window.mezair.settings.getCodexStatus().catch(() => null)
            : Promise.resolve(null),
          enabledProviders.includes('cursor')
            ? window.mezair.settings.getCursorStatus().catch(() => null)
            : Promise.resolve(null),
          enabledProviders.includes('devin')
            ? window.mezair.settings.getDevinStatus().catch(() => null)
            : Promise.resolve(null),
          enabledProviders.includes('llmgateway')
            ? window.mezair.settings.getLlmGatewayStatus().catch(() => null)
            : Promise.resolve(null),
          enabledProviders.includes('claude')
            ? window.mezair.settings.getClaudeStatus().catch(() => null)
            : Promise.resolve(null),
          enabledProviders.includes('muse')
            ? window.mezair.settings.getMuseStatus().catch(() => null)
            : Promise.resolve(null),
        ]);
      if (requestId !== modelSelectionRequestRef.current) return;
      setModelDefaults((current) => ({
        ...current,
        codexStatus,
        cursorStatus,
        devinStatus,
        llmGatewayStatus,
        claudeStatus,
        museStatus,
      }));
    };
    const handleSelectionChanged = (event: Event) => {
      void applySelection((event as CustomEvent<CodexSelectionChangedDetail>).detail).catch(
        console.error,
      );
    };

    void applySelection().catch(console.error);
    window.addEventListener(CODEX_SELECTION_CHANGED_EVENT, handleSelectionChanged);
    return () => {
      modelSelectionRequestRef.current += 1;
      window.removeEventListener(CODEX_SELECTION_CHANGED_EVENT, handleSelectionChanged);
    };
  }, []);

  /**
   * A conversation that has started keeps its own model, so changing it there must not move the
   * app-wide default. Before that, the picker sets the default, which the new chat then follows.
   */
  const saveModelSelection = useCallback(
    (selection: Required<ThreadModelSelection>, effortOnly = false) => {
      const thread = activeThreadRef.current;
      if (!thread && isLocalChatOnlyProvider(selection.provider)) {
        setDraftModel(selection);
        return;
      }
      setDraftModel(undefined);
      if (
        thread &&
        (isLocalChatOnlyProvider(selection.provider) ||
          thread.modelSelection ||
          threadHasStarted(thread, Boolean(liveSessionsByThreadIdRef.current[thread.id])))
      ) {
        applyThreadState({ ...thread, modelSelection: selection });
        void window.mezair.chat
          .updateThread(thread.id, { modelSelection: selection })
          .catch((error) => {
            // Undo only this choice, so the next send does not treat it as saved.
            const undo = <T extends ChatThread | null>(current: T): T =>
              current?.id === thread.id && current.modelSelection === selection
                ? { ...current, modelSelection: thread.modelSelection }
                : current;
            setThreads((current) => current.map(undo));
            setTemporaryThread(undo);
            setError(error instanceof Error ? error.message : 'Could not save the model.');
          });
        return;
      }
      if (effortOnly) {
        const { reasoningEffort } = selection;
        setModelDefaults((current) => ({ ...current, reasoningEffort }));
        void window.mezair.settings
          .update({ reasoningLevel: reasoningEffort })
          .catch(console.error);
        return;
      }
      // A settings read already in flight must not undo this choice.
      modelSelectionRequestRef.current += 1;
      setModelDefaults((current) => ({ ...current, ...selection }));
      void window.mezair.settings
        .update({
          llmProvider: selection.provider,
          openaiModel: selection.model,
          reasoningLevel: selection.reasoningEffort,
        })
        .catch(console.error);
    },
    [applyThreadState],
  );

  const updateModel = useCallback(
    (nextModel: string, nextProvider: AgentProvider, requestedReasoning?: ReasoningEffort) => {
      const option = modelOptions.find(
        (candidate) => candidate.provider === nextProvider && candidate.id === nextModel,
      );
      const candidateReasoning =
        requestedReasoning ??
        (nextProvider === 'muse' ? option?.defaultReasoningEffort : reasoningLevel);
      const nextReasoning =
        isAcpAgentProvider(nextProvider) && nextProvider !== 'muse'
          ? reasoningLevel
          : resolveModelReasoningEffort(option, candidateReasoning);
      if (activeWorkspace)
        bindThreadAccessProvider(activeWorkspace.id, activeThreadId, modelProvider);
      if (nextProvider !== modelProvider && activeThreadId) {
        void stopThreadLiveSession(activeThreadId).catch((error) =>
          setError(
            error instanceof Error ? error.message : 'Could not stop the previous provider.',
          ),
        );
      }
      selectedProviderRef.current = nextProvider;
      saveModelSelection({
        provider: nextProvider,
        model: nextModel,
        reasoningEffort: nextReasoning,
      });
    },
    [
      activeThreadId,
      activeWorkspace,
      modelOptions,
      modelProvider,
      reasoningLevel,
      saveModelSelection,
      stopThreadLiveSession,
    ],
  );

  const updateReasoningLevel = useCallback(
    (level: ReasoningEffort) =>
      saveModelSelection({ provider: modelProvider, model, reasoningEffort: level }, true),
    [model, modelProvider, saveModelSelection],
  );

  useEffect(() => {
    if (!activeWorkspace) {
      setGovernanceDocs([]);
      setSelectedGovernanceDocs([]);
      setDbInsightArtifacts([]);
      setDbInsightAnalysis(null);
      return;
    }
    void Promise.all([
      window.mezair.governance.listDocuments(activeWorkspace.id),
      window.mezair.dbInsights.listArtifacts(activeWorkspace.id),
      window.mezair.dbInsights.getLatestAnalysis(activeWorkspace.id),
    ])
      .then(([docs, artifacts, latestAnalysis]) => {
        setGovernanceDocs(docs);
        setDbInsightArtifacts(artifacts);
        setDbInsightAnalysis(latestAnalysis);
        setSelectedGovernanceDocs((prev) =>
          prev.filter((doc) => docs.some((candidate) => candidate.id === doc.id)),
        );
      })
      .catch((err) => {
        console.error('Failed to load workspace chat context:', err);
      });
  }, [activeWorkspace]);

  useEffect(() => {
    if (scaffoldModeActive) {
      setActiveReposState([]);
      setActiveRepoState(null);
      setThreads([]);
      setActiveThreadId(null);
      setHistoryReady(true);
      setThreadViewSnapshot(null);
      setSideQuestion(null);
      setActiveArtifacts([]);
      return;
    }

    if (activeThread) {
      const threadRepos = activeThread.repoIds
        .map((repoId) => repos.find((repo) => repo.id === repoId))
        .filter((repo): repo is RepoInfo => Boolean(repo));
      if (threadRepos.length !== activeThread.repoIds.length) {
        setActiveReposState([]);
        setActiveRepoState(null);
        setError(
          'A repository for this thread is unavailable. Reconnect its checkout before continuing.',
        );
        return;
      }
      // Indexing changes workspace readiness, never a running conversation's grant.
      if (
        threadRepos.length > 0 ||
        threadHasStarted(
          activeThread,
          Boolean(liveSessionsByThreadIdRef.current[activeThread.id]),
        ) ||
        activeThread.temporary ||
        activeThread.externalAgentConnectionId
      ) {
        const nextPrimary =
          threadRepos.find((repo) => repo.id === activeThread.activeRepoId) ??
          threadRepos[0] ??
          null;
        const nextRepoIds = threadRepos.map((repo) => repo.id);

        setActiveReposState((current) =>
          sameIdList(
            current.map((repo) => repo.id),
            nextRepoIds,
          )
            ? current
            : threadRepos,
        );
        setActiveRepoState((current) =>
          current?.id === nextPrimary?.id && current === nextPrimary ? current : nextPrimary,
        );
        return;
      }
    }

    // A new chat can use its sole connected checkout while indexing is still running.
    const defaults =
      repos.length === 1 && repos[0].status !== 'error' ? repos : repos.filter(repoIsMapped);
    setActiveReposState((current) => {
      if (current.length === 0 && defaults.length > 0) {
        return defaults;
      }

      const validRepos = current.filter((repo) =>
        repos.some((candidate) => candidate.id === repo.id),
      );
      if (validRepos.length !== current.length) {
        return validRepos.length > 0 ? validRepos : defaults;
      }

      return current;
    });
    setActiveRepoState((current) => {
      if (!current) return defaults[0] ?? null;
      return repos.find((repo) => repo.id === current.id) ?? defaults[0] ?? null;
    });
  }, [repos, scaffoldModeActive, activeThread]);

  useEffect(() => {
    if (!scaffoldModeActive || !activeWorkspace || !activeScaffoldSession || !activePersona) return;
    if (activeScaffoldSession.status !== 'active') return;
    if (session?.kind === 'scaffold') return;

    let cancelled = false;
    void (async () => {
      try {
        const started = await window.mezair.chat.startScaffoldSession(
          activeWorkspace.id,
          activeScaffoldSession.rootPath,
          activePersona.id,
        );
        if (!cancelled) {
          setSession(started);
          setEntries([]);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to start scaffold session');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    scaffoldModeActive,
    activeWorkspace?.id,
    activeScaffoldSession?.id,
    activeScaffoldSession?.rootPath,
    activeScaffoldSession?.status,
    activePersona?.id,
    session?.kind,
  ]);

  useEffect(() => {
    if (session?.kind !== 'scaffold') return;
    if (activeScaffoldSession?.status !== 'completed') return;

    void window.mezair.chat.stopSession(session.id).catch(console.error);
    setSession(null);
    setBusy(false);
  }, [session, activeScaffoldSession?.status]);

  useEffect(() => {
    if (!session || isTemporaryChat) return;

    const sessionStillMatchesWorkspace =
      session.kind === 'scaffold'
        ? !!activeWorkspace && session.workspaceId === activeWorkspace.id
        : session.kind === 'workspace'
          ? !!activeWorkspace && session.workspaceId === activeWorkspace.id
          : !!session.repoId && repos.some((repo) => repo.id === session.repoId);

    if (sessionStillMatchesWorkspace) return;

    detachLiveSession();
  }, [activeWorkspace, detachLiveSession, isTemporaryChat, repos, session]);

  useEffect(() => {
    if (isTemporaryChat) return;
    const knownRepoIds = new Set(repos.map((repo) => repo.id));
    for (const [threadId, liveSession] of Object.entries(liveSessionsByThreadIdRef.current)) {
      const workspaceMatches =
        liveSession.kind === 'scaffold' || liveSession.kind === 'workspace'
          ? !activeWorkspace ||
            !liveSession.workspaceId ||
            liveSession.workspaceId === activeWorkspace.id
          : !liveSession.repoId || knownRepoIds.has(liveSession.repoId);

      if (workspaceMatches) continue;

      if (sessionRef.current?.id === liveSession.id) {
        detachLiveSession();
      }
      setLiveThreadStatus(threadId, liveSession.status);
    }
  }, [activeWorkspace, detachLiveSession, isTemporaryChat, repos, setLiveThreadStatus]);

  useEffect(() => {
    if (personas.length === 0 || scaffoldModeActive || isTemporaryChat) return;
    if (chatLayout !== 'classic') return;

    let cancelled = false;
    const requestedWorkspaceId = activeWorkspace?.id ?? null;
    setThreads([]);
    setActiveThreadId(null);
    setHistoryReady(false);
    setThreadViewSnapshot(null);
    setSideQuestion(null);
    setEntries([]);
    setActiveArtifacts([]);
    void (async () => {
      try {
        threadLoadVersionRef.current += 1;
        detachLiveSession();
        const [listedThreads, activeSessions] = await Promise.all([
          window.mezair.chat.listThreads(requestedWorkspaceId),
          window.mezair.chat.listActiveSessions().catch((err) => {
            console.error('Failed to restore active chat sessions:', err);
            return [];
          }),
        ]);
        if (cancelled) return;

        const nextThreads = sortThreads(
          listedThreads.filter((thread) => threadBelongsToWorkspace(thread, requestedWorkspaceId)),
        );
        const listedThreadIds = new Set(nextThreads.map((thread) => thread.id));
        for (const activeSession of activeSessions) {
          if (
            activeSession.appThreadId &&
            listedThreadIds.has(activeSession.appThreadId) &&
            activeSession.status !== 'error'
          ) {
            rememberLiveSession(activeSession.appThreadId, activeSession);
          }
        }

        setThreads(nextThreads);
        setError(null);

        const preferredThreadId =
          lastSelectedThreadIdsRef.current[getClassicThreadPreferenceKey(requestedWorkspaceId)];
        const nextThreadId =
          (preferredThreadId && nextThreads.some((thread) => thread.id === preferredThreadId)
            ? preferredThreadId
            : nextThreads[0]?.id) ?? null;

        if (!nextThreadId) {
          setActiveThreadId(null);
          setHistoryReady(true);
          setThreadViewSnapshot(null);
          setSideQuestion(null);
          setEntries([]);
          setActiveArtifacts([]);
          return;
        }

        await loadThreadIntoState(nextThreadId, nextThreads);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load chat threads');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeWorkspace?.id,
    chatLayout,
    isTemporaryChat,
    scaffoldModeActive,
    detachLiveSession,
    loadThreadIntoState,
    rememberLiveSession,
  ]);

  useEffect(() => {
    if (
      personas.length === 0 ||
      scaffoldModeActive ||
      isTemporaryChat ||
      chatLayout !== 'workitems'
    )
      return;

    let cancelled = false;
    const requestedWorkspaceId = activeWorkspace?.id ?? null;
    setThreads([]);
    setActiveThreadId(null);
    setHistoryReady(false);
    setThreadViewSnapshot(null);
    setSideQuestion(null);
    setEntries([]);
    setActiveArtifacts([]);
    void (async () => {
      try {
        threadLoadVersionRef.current += 1;
        detachLiveSession();
        const [listedThreads, activeSessions] = await Promise.all([
          window.mezair.chat.listWorkItemThreads(requestedWorkspaceId),
          window.mezair.chat.listActiveSessions().catch((err) => {
            console.error('Failed to restore active chat sessions:', err);
            return [];
          }),
        ]);
        if (cancelled) return;

        const nextThreads = sortThreads(
          listedThreads.filter((thread) => threadBelongsToWorkspace(thread, requestedWorkspaceId)),
        );
        const listedThreadIds = new Set(nextThreads.map((thread) => thread.id));
        for (const activeSession of activeSessions) {
          if (
            activeSession.appThreadId &&
            listedThreadIds.has(activeSession.appThreadId) &&
            activeSession.status !== 'error'
          ) {
            rememberLiveSession(activeSession.appThreadId, activeSession);
          }
        }

        setThreads(nextThreads);
        setError(null);

        const preferredThreadId =
          lastSelectedThreadIdsRef.current[
            getWorkItemThreadPreferenceKey(activeWorkspace?.id ?? null)
          ];
        const nextThreadId =
          (preferredThreadId && nextThreads.some((thread) => thread.id === preferredThreadId)
            ? preferredThreadId
            : nextThreads[0]?.id) ?? null;

        if (!nextThreadId) {
          setActiveThreadId(null);
          setHistoryReady(true);
          setThreadViewSnapshot(null);
          setSideQuestion(null);
          setEntries([]);
          setActiveArtifacts([]);
          setSession(null);
          setBusy(false);
          return;
        }

        await loadThreadIntoState(nextThreadId, nextThreads);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load work item chat threads');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeWorkspace?.id,
    chatLayout,
    isTemporaryChat,
    scaffoldModeActive,
    detachLiveSession,
    loadThreadIntoState,
    rememberLiveSession,
  ]);

  const persistThreadPlan = useCallback(
    (threadId: string, plan: ChatPlanSnapshot) => {
      window.mezair.chat
        .saveThreadPlan(threadId, plan)
        .then((updated) => {
          if (updated) applyThreadState(updated);
        })
        .catch(console.error);
    },
    [applyThreadState],
  );

  const persistThreadGoal = useCallback(
    (threadId: string, goal: ChatGoalSnapshot | null) => {
      window.mezair.chat
        .saveThreadGoal(threadId, goal)
        .then((updated) => {
          if (updated) applyThreadState(updated);
        })
        .catch(console.error);
    },
    [applyThreadState],
  );

  useEffect(() => {
    const cleanup = window.mezair.chat.onEvent((rawEvent) => {
      const event = boundEventPayload(
        rawEvent as CodexEvent & { sessionId?: string; appThreadId?: string },
      );
      const eventSessionId = event.sessionId;
      if (event.externalAgent && event.appThreadId) {
        const id = event.appThreadId;
        const active = activeThreadRef.current?.id === id;
        if (event.type === 'status') {
          const running = event.status === 'thinking';
          if (active && !running) flushPendingStreamEntry();
          setLiveThreadStatus(id, running ? 'busy' : null);
          if (active) {
            setBusy(running);
            if (event.errorMessage) setError(event.errorMessage);
          }
          if (!running) void reloadExternalAgentThread(id, event.errorMessage).catch(console.error);
        } else if (active && event.type === 'text' && event.text) {
          queueStreamEntry('assistant', event.text, { itemId: event.itemId });
        }
        return;
      }
      if (event.type === 'model_selection') {
        const { appThreadId, modelSelection } = event;
        setThreads((previous) =>
          previous.map((thread) =>
            thread.id === appThreadId ? { ...thread, modelSelection } : thread,
          ),
        );
        return;
      }
      if (event.type === 'companion_turn' && event.companionTurn) {
        const { thread, session: companionSession, message } = event.companionTurn;
        const previous = liveSessionsByThreadIdRef.current[thread.id];
        if (previous && previous.id !== companionSession.id) forgetLiveSession(previous.id);
        rememberLiveSession(thread.id, companionSession);
        applyThreadState(thread);
        // A history read already in flight may have started before this message was saved.
        if (!historyPageRef.current && historyResolutionsRef.current?.threadId === thread.id)
          historyResolutionsRef.current.messages.set(message.id, message);
        if (activeThreadRef.current?.id !== thread.id) return;
        flushPendingStreamEntry();
        // The reply can arrive before React renders this session.
        sessionRef.current = companionSession;
        setSession(companionSession);
        // A phone can confirm and dispatch the prompt before this window adopts the session.
        setBusy(companionSession.status === 'busy' || companionSession.status === 'starting');
        setError(null);
        setEntries((entries) =>
          entries.some((entry) => entry.kind === 'user' && entry.id === message.id)
            ? entries
            : [...entries, ...chatMessagesToEntries([message])],
        );
        return;
      }
      if (event.type === 'access_update' && event.access && eventSessionId) {
        const threadId = findThreadIdForSession(eventSessionId);
        const current = threadId ? liveSessionsByThreadIdRef.current[threadId] : undefined;
        if (threadId && current)
          rememberLiveSession(threadId, {
            ...current,
            mode: event.access.mode,
            appliedMode: event.access.appliedMode,
          });
        if (sessionRef.current?.id === eventSessionId)
          setSession((previous) =>
            previous
              ? { ...previous, mode: event.access!.mode, appliedMode: event.access!.appliedMode }
              : previous,
          );
        return;
      }

      const eventThreadId =
        (eventSessionId ? findThreadIdForSession(eventSessionId) : null) ??
        event.appThreadId ??
        null;
      if (
        eventThreadId &&
        historyResolutionsRef.current?.threadId === eventThreadId &&
        (event.type === 'request_resolved' ||
          event.type === 'agent_ui_intent_resolved' ||
          event.type === 'follow_up_delivery')
      ) {
        const key = `${event.type}:${event.sessionId ?? ''}:${event.resolvedRequestId ?? event.agentUIIntentId ?? event.followUpRequestId ?? ''}`;
        historyResolutionsRef.current.messages.set(key, {
          id: `live:${key}`,
          role: 'system',
          content: '',
          timestamp: new Date().toISOString(),
          event,
        });
      }
      const mainPersistsEvent = event.persistedBy === 'main';
      const isActiveSession = !!eventSessionId && eventSessionId === sessionRef.current?.id;
      const eventSession =
        eventSessionId && sessionRef.current?.id === eventSessionId
          ? sessionRef.current
          : eventSessionId
            ? Object.values(liveSessionsByThreadIdRef.current).find(
                (candidate) => candidate.id === eventSessionId,
              )
            : null;

      if (event.type === 'follow_up_delivery' && event.followUpRequestId && event.followUpStatus) {
        followUpDeliveryEventsRef.current.add(event.followUpRequestId);
        const attempt = followUpAttemptsRef.current.get(event.followUpRequestId);
        if (attempt) {
          attempt.result = {
            requestId: event.followUpRequestId,
            intent: event.followUpIntent ?? attempt.request.intent,
            status: event.followUpStatus,
            queueDepth: event.followUpQueueDepth ?? 0,
            startedAt: event.followUpStartedAt ?? attempt.result?.startedAt,
            error: event.followUpError,
          };
        }
      }

      if (eventSessionId && !isActiveSession && !eventThreadId) return;

      const receivedAt = new Date().toISOString();
      if (eventThreadId && shouldPersistEvidenceEvent(event) && !mainPersistsEvent) {
        window.mezair.chat
          .saveEvent(
            eventThreadId,
            eventSession?.repoId ?? null,
            eventSessionId ?? null,
            event,
            receivedAt,
          )
          .catch(console.error);
      }

      if (event.type === 'agent_ui_intent' && event.agentUIIntent) {
        const intent = event.agentUIIntent;
        if (activeThreadRef.current?.id === intent.scope.threadId) {
          setAgentUIIntents((previous) => upsertAgentUIIntentState(previous, intent));
        }
        if (intent.kind === 'plan') {
          const snapshot =
            intent.lifecycle === 'dismissed' || intent.payload.lifecycle === 'archived'
              ? undefined
              : planIntentToSnapshot(intent);
          setThreads((previous) =>
            previous.map((thread) =>
              thread.id === intent.scope.threadId ? { ...thread, activePlan: snapshot } : thread,
            ),
          );
        }
      } else if (event.type === 'agent_ui_intent_resolved' && event.agentUIIntentId) {
        setAgentUIIntents((previous) =>
          previous.map((intent) =>
            intent.id === event.agentUIIntentId
              ? { ...intent, lifecycle: 'resolved' as const, resolvedAt: receivedAt }
              : intent,
          ),
        );
      }

      if (event.type === 'thread_metadata' && eventThreadId) {
        setThreads((previous) =>
          sortThreads(
            previous.map((thread) =>
              thread.id === eventThreadId
                ? {
                    ...thread,
                    title: event.threadTitle ?? thread.title,
                    summary: event.threadSummary ?? thread.summary,
                    settledAt:
                      event.threadSettledAt !== undefined
                        ? (event.threadSettledAt ?? undefined)
                        : thread.settledAt,
                  }
                : thread,
            ),
          ),
        );
      }

      if (eventThreadId && event.type === 'subagent_update') {
        const result = getCompletedSubagentResult(event);
        if (result) {
          void persistArtifactsForAssistantMessage(
            eventThreadId,
            eventSession?.repoId ?? null,
            `subagent-${event.subagent?.id ?? generateId()}`,
            result,
          ).catch(console.error);
        }
      }

      if (eventSessionId && eventThreadId) {
        const attentionUpdate = getThreadAttentionUpdate(event);
        if (attentionUpdate) {
          setThreads((prev) =>
            sortThreads(
              prev.map((thread) =>
                thread.id === eventThreadId
                  ? {
                      ...thread,
                      ...attentionUpdate,
                      settledAt: attentionUpdate.settledAt,
                    }
                  : thread,
              ),
            ),
          );
        }
        if (event.type === 'status') {
          const nextStatus: CodexSession['status'] =
            event.status === 'complete' ? 'ready' : event.status === 'error' ? 'error' : 'busy';
          setLiveThreadStatus(eventThreadId, nextStatus);
          const liveSession = liveSessionsByThreadIdRef.current[eventThreadId];
          if (liveSession) {
            liveSessionsByThreadIdRef.current[eventThreadId] = {
              ...liveSession,
              status: nextStatus,
            };
          }
          if (isActiveSession) {
            setSession((prev) =>
              prev?.id === eventSessionId ? { ...prev, status: nextStatus } : prev,
            );
          }
        } else if (event.type === 'text' && event.text) {
          const liveOutput = getLiveAssistantOutput(eventSessionId, eventThreadId);
          liveOutputBySessionIdRef.current[eventSessionId] = appendLiveAssistantSegment(
            liveOutput,
            event,
            receivedAt,
          );
        } else if (event.type === 'queue_update') {
          // H2 — keep queue depth truthful on the session objects so the
          // composer chip and transcript can show pending sends.
          const depth = event.queuedSendCount ?? 0;
          const liveSession = liveSessionsByThreadIdRef.current[eventThreadId];
          if (liveSession) {
            liveSessionsByThreadIdRef.current[eventThreadId] = {
              ...liveSession,
              queuedSendCount: depth,
            };
          }
          if (isActiveSession) {
            setSession((prev) =>
              prev?.id === eventSessionId ? { ...prev, queuedSendCount: depth } : prev,
            );
          }
        } else {
          const liveOutput = liveOutputBySessionIdRef.current[eventSessionId];
          if (liveOutput?.activeLegacySegmentId) {
            liveOutputBySessionIdRef.current[eventSessionId] = {
              ...liveOutput,
              activeLegacySegmentId: undefined,
            };
          }
        }
      }

      if (eventSessionId && !isActiveSession) {
        if (event.type === 'status' && event.status === 'complete') {
          if (!mainPersistsEvent) persistAssistantForSession(eventSessionId, { final: true });
          const completedOutput = liveOutputBySessionIdRef.current[eventSessionId];
          if (completedOutput) {
            liveOutputBySessionIdRef.current[eventSessionId] = {
              ...completedOutput,
              activeLegacySegmentId: undefined,
            };
          }
        } else if (event.type === 'plan_update' && event.plan && eventThreadId) {
          if (!mainPersistsEvent) persistThreadPlan(eventThreadId, event.plan);
        } else if (event.type === 'goal_update' && event.goal && eventThreadId) {
          if (!mainPersistsEvent) persistThreadGoal(eventThreadId, event.goal);
        } else if (event.type === 'goal_cleared' && eventThreadId) {
          if (!mainPersistsEvent) persistThreadGoal(eventThreadId, null);
        }
        return;
      }

      if (event.type === 'status' && event.status === 'complete') {
        flushPendingStreamEntry();
        setEntries((prev) => resolveCompletedAssistantEntries(prev));
        setBusy(false);
        if (eventSessionId) {
          if (!mainPersistsEvent) persistAssistantForSession(eventSessionId, { final: true });
          const completedOutput = liveOutputBySessionIdRef.current[eventSessionId];
          if (completedOutput) {
            liveOutputBySessionIdRef.current[eventSessionId] = {
              ...completedOutput,
              activeLegacySegmentId: undefined,
            };
          }
        }
      } else if (event.type === 'status' && event.status === 'error') {
        flushPendingStreamEntry();
        setBusy(false);
        setError(
          event.errorMessage ??
            `${agentEventLabel(event, sessionRef.current?.provider)} could not complete this turn.`,
        );
      } else if (event.type === 'status') {
        // A companion can start this turn, so the composer has not marked it busy.
        if (event.status === 'thinking') setBusy(true);
      } else if (event.type === 'thinking' && event.text) {
        queueStreamEntry('thinking', event.text, { timestamp: receivedAt });
      } else if (event.type === 'text' && event.text) {
        queueStreamEntry('assistant', event.text, {
          timestamp: receivedAt,
          itemId: event.itemId,
          phase: event.assistantPhase,
        });
      } else if (event.type === 'plan_update' && event.plan) {
        flushPendingStreamEntry();
        const targetThreadId = eventThreadId ?? activeThreadRef.current?.id;
        if (targetThreadId && !mainPersistsEvent) persistThreadPlan(targetThreadId, event.plan);
        setEntries((prev) => [...prev, { kind: 'event', event, timestamp: receivedAt }]);
      } else if (event.type === 'agent_ui_intent' && event.agentUIIntent) {
        flushPendingStreamEntry();
        setEntries((previous) => upsertAgentUIIntentEntry(previous, event, receivedAt));
      } else if (event.type === 'agent_ui_intent_resolved' && event.agentUIIntentId) {
        flushPendingStreamEntry();
        setEntries((previous) =>
          removeResolvedAgentUIIntentEntry(previous, event.agentUIIntentId!),
        );
      } else if (event.type === 'goal_update' && event.goal) {
        flushPendingStreamEntry();
        const targetThreadId = eventThreadId ?? activeThreadRef.current?.id;
        if (targetThreadId && !mainPersistsEvent) persistThreadGoal(targetThreadId, event.goal);
        setEntries((prev) => [...prev, { kind: 'event', event, timestamp: receivedAt }]);
      } else if (event.type === 'goal_cleared') {
        flushPendingStreamEntry();
        const targetThreadId = eventThreadId ?? activeThreadRef.current?.id;
        if (targetThreadId && !mainPersistsEvent) persistThreadGoal(targetThreadId, null);
        setEntries((prev) => [...prev, { kind: 'event', event, timestamp: receivedAt }]);
      } else if (event.type === 'command_exec') {
        flushPendingStreamEntry();
        setEntries((prev) => upsertCommandEntry(prev, event, receivedAt));
      } else if (event.type === 'tool_call') {
        flushPendingStreamEntry();
        setEntries((prev) => upsertToolCallEntry(prev, event, receivedAt));
      } else if (event.type === 'file_edit') {
        flushPendingStreamEntry();
        setEntries((prev) => {
          const last = prev[prev.length - 1];
          if (
            last?.kind === 'event' &&
            last.event.type === 'file_edit' &&
            last.event.filePath === event.filePath
          ) {
            const updated = [...prev];
            updated[updated.length - 1] = { ...last, event };
            return updated;
          }
          return [...prev, { kind: 'event', event, timestamp: receivedAt }];
        });
      } else if (event.type === 'subagent_update' && event.subagent) {
        flushPendingStreamEntry();
        setEntries((prev) => upsertSubagentEntry(prev, event, receivedAt));
      } else if (event.type === 'thread_status') {
        flushPendingStreamEntry();
        setEntries((prev) => upsertThreadStatusEntry(prev, event, receivedAt));
      } else if (event.type === 'request_resolved' && event.resolvedRequestId !== undefined) {
        flushPendingStreamEntry();
        const resolvedRequestId = event.resolvedRequestId;
        setEntries((prev) => removeResolvedRequestEntry(prev, resolvedRequestId, event.sessionId));
      } else if (
        event.type === 'follow_up_delivery' &&
        event.followUpRequestId &&
        event.followUpStatus
      ) {
        flushPendingStreamEntry();
        if (activeThreadRef.current?.id === eventThreadId) {
          setEntries((previous) =>
            updateFollowUpEntry(previous, event.followUpRequestId!, {
              ...(event.followUpStartedAt ? { timestamp: event.followUpStartedAt } : {}),
              delivery: followUpStatusToEntryDelivery(event.followUpStatus!),
              deliveryIntent: event.followUpIntent,
              deliveryError: event.followUpError,
            }),
          );
          if (event.followUpStatus === 'failed' && event.followUpError) {
            setError(event.followUpError);
          }
        }
      } else if (event.type === 'queue_update') {
        // H2 — as the provider queue drains, the oldest queued sends have been
        // delivered; clear their 'queued' marker oldest-first.
        flushPendingStreamEntry();
        setEntries((prev) => releaseQueuedUserEntries(prev, event.queuedSendCount ?? 0));
      } else if (event.type === 'usage' || event.type === 'usage_context') {
        // H5 — collect usage events as turn data; composeChatTurns folds them
        // into the per-turn footer instead of rendering a work row.
        flushPendingStreamEntry();
        setEntries((prev) => [...prev, { kind: 'event', event, timestamp: receivedAt }]);
      } else if (event.type === 'thread_metadata') {
        // Title/summary refreshes land after the turn settles; they update the
        // thread list above and are not turn activity.
      } else {
        flushPendingStreamEntry();
        setEntries((prev) => [...prev, { kind: 'event', event, timestamp: receivedAt }]);
      }
    });
    return cleanup;
  }, [
    applyThreadState,
    forgetLiveSession,
    findThreadIdForSession,
    flushPendingStreamEntry,
    getLiveAssistantOutput,
    rememberLiveSession,
    persistAssistantForSession,
    persistArtifactsForAssistantMessage,
    persistThreadGoal,
    persistThreadPlan,
    queueStreamEntry,
    reloadExternalAgentThread,
    setLiveThreadStatus,
  ]);

  const buildEnrichedMessage = useCallback(
    (
      message: string,
      overrides?: {
        artifacts?: DbInsightArtifact[];
        analysis?: DbInsightAnalysis | null;
        personaId?: string;
      },
    ): string => {
      const sections: string[] = [];
      const nextArtifacts = overrides?.artifacts ?? dbInsightArtifacts;
      const nextAnalysis = overrides?.analysis ?? dbInsightAnalysis;
      const personaId = overrides?.personaId ?? activePersona?.id;

      if (selectedGovernanceDocs.length > 0) {
        const docList = selectedGovernanceDocs
          .map((doc) => `- ${doc.fileName}: ${doc.filePath}`)
          .join('\n');
        sections.push(
          `[Governance context — read these files if relevant to your answer]\n${docList}`,
        );
      }

      if (personaId === 'db-expert') {
        const artifactList =
          nextArtifacts.length > 0
            ? nextArtifacts
                .map((artifact) => `- ${artifact.fileName}: ${artifact.filePath}`)
                .join('\n')
            : 'No DB export files are currently attached to this workspace.';

        const analysisSummary = nextAnalysis
          ? [
              `[DB Insights context — prefer this analysis and these source exports]`,
              `Summary: ${nextAnalysis.summary}`,
              `Counts: ${nextAnalysis.tableCount} table(s), ${nextAnalysis.procedureCount} stored procedure(s), ${nextAnalysis.viewCount} view(s), ${nextAnalysis.functionCount} function(s).`,
              nextAnalysis.tables.length > 0
                ? `Key tables:\n${nextAnalysis.tables
                    .slice(0, 8)
                    .map((table) => `- ${table.qualifiedName} (${table.columnCount} columns)`)
                    .join('\n')}`
                : 'Key tables:\n- None detected yet.',
              nextAnalysis.storedProcedures.length > 0
                ? `Key stored procedures:\n${nextAnalysis.storedProcedures
                    .slice(0, 8)
                    .map((procedure) => `- ${procedure.qualifiedName}`)
                    .join('\n')}`
                : 'Key stored procedures:\n- None detected yet.',
              `Source exports:\n${artifactList}`,
            ].join('\n')
          : `[DB Insights context]\nNo completed DB Insights analysis is available yet.\nSource exports:\n${artifactList}`;

        sections.push(analysisSummary);
      }

      if (personaId === 'design') {
        const figmaContext = formatFigmaRefsForPrompt(extractFigmaRefs(message));
        if (figmaContext) {
          sections.push(figmaContext);
        }
      }

      const activeThread = activeThreadRef.current;

      if (activeThread?.workItemId) {
        const providerLabel = activeThread.workItemProvider
          ? activeThread.workItemProvider === 'github'
            ? 'GitHub Issues'
            : activeThread.workItemProvider.toUpperCase()
          : 'Work item';
        sections.push(
          [
            '[Work item context]',
            `${providerLabel} ${activeThread.workItemId}: ${
              activeThread.workItemTitle ?? activeThread.title
            }`,
            'Treat this chat as the working thread for that work item unless the user explicitly changes scope.',
          ].join('\n'),
        );
      }

      if (collaborationMode === 'plan') {
        sections.push(
          [
            '[Collaboration mode: Plan]',
            'Work in planning mode for this turn. Use the plan tool to create or update a concrete implementation plan. Do not make file edits or run implementation commands unless the user explicitly asks to implement.',
          ].join('\n'),
        );
      } else if (activeThreadRef.current?.activePlan?.steps.length) {
        const plan = activeThreadRef.current.activePlan;
        sections.push(
          [
            '[Saved implementation plan]',
            plan.explanation ? `Context: ${plan.explanation}` : null,
            ...plan.steps.map((step) => `- [${formatPlanStatus(step.status)}] ${step.step}`),
            'When the user asks to implement, use this plan as the working checklist and update progress as steps complete.',
          ]
            .filter((line): line is string => Boolean(line))
            .join('\n'),
        );
      }

      if (sections.length === 0) return message;
      return `${sections.join('\n\n')}\n\n${message}`;
    },
    [
      selectedGovernanceDocs,
      activePersona?.id,
      dbInsightArtifacts,
      dbInsightAnalysis,
      collaborationMode,
    ],
  );

  /** H2 — flag a rendered user entry as queued/not-sent without touching history. */
  const markUserEntryDelivery = useCallback((entryId: string, delivery: 'queued' | 'failed') => {
    setEntries((prev) =>
      prev.map((entry) =>
        entry.kind === 'user' && entry.id === entryId ? { ...entry, delivery } : entry,
      ),
    );
  }, []);

  const runExternalAgent = useCallback(
    async (thread: ChatThread, input: { message: string } | { answers: ExternalAgentAnswer[] }) => {
      let pendingEntryId: string | undefined;
      try {
        threadLoadVersionRef.current += 1;
        setError(null);
        const run = window.mezair.externalAgent.run(thread.id, input);
        if ('message' in input) {
          const id = generateId();
          pendingEntryId = id;
          setEntries((previous) => [
            ...previous,
            { kind: 'user', content: input.message, id, timestamp: new Date().toISOString() },
          ]);
        }
        await run;
        return true;
      } catch (error) {
        if (activeThreadRef.current?.id === thread.id) {
          if (pendingEntryId)
            setEntries((entries) =>
              entries.filter((entry) => entry.kind !== 'user' || entry.id !== pendingEntryId),
            );
          setError(error instanceof Error ? error.message : 'External agent run failed.');
        }
        return false;
      }
    },
    [],
  );

  const answerExternalAgent = useCallback(
    async (answers: ExternalAgentAnswer[]) => {
      const thread = activeThreadRef.current;
      if (thread?.externalAgentConnectionId) await runExternalAgent(thread, { answers });
    },
    [runExternalAgent],
  );

  const send = useCallback(
    async (
      message: string,
      attachments: ChatAttachment[] = [],
      modelContext?: string,
      fastMode = false,
    ) => {
      const externalThread = activeThreadRef.current;
      if (externalThread?.externalAgentConnectionId) {
        if (attachments.length || modelContext) {
          setError('External agent chats accept plain messages.');
          return false;
        }
        return runExternalAgent(externalThread, { message });
      }
      const displayMessage = normaliseOutgoingMessage(message, attachments);
      const attachmentPrompt = buildAttachmentPrompt(displayMessage, attachments);
      const modelMessage = modelContext
        ? `${modelContext}\n\n${attachmentPrompt}`
        : attachmentPrompt;
      let nextArtifacts = isTemporaryChat ? [] : dbInsightArtifacts;
      let nextAnalysis = isTemporaryChat ? null : dbInsightAnalysis;

      if (activePersona?.id === 'db-expert' && activeWorkspace && !isTemporaryChat) {
        try {
          const [latestArtifacts, latestAnalysis] = await Promise.all([
            window.mezair.dbInsights.listArtifacts(activeWorkspace.id),
            window.mezair.dbInsights.getLatestAnalysis(activeWorkspace.id),
          ]);
          nextArtifacts = latestArtifacts;
          nextAnalysis = latestAnalysis;
          setDbInsightArtifacts(latestArtifacts);
          setDbInsightAnalysis(latestAnalysis);
        } catch (err) {
          console.error('Failed to refresh DB Insights chat context:', err);
        }
      }

      if (!activePersona) return false;

      const enriched = isTemporaryChat
        ? modelMessage
        : buildEnrichedMessage(modelMessage, {
            artifacts: nextArtifacts,
            analysis: nextAnalysis,
          });
      const fastModeTarget = resolveChatFastModeTarget(modelProvider, model, modelOptions);
      const turnModel = fastMode && fastModeTarget.available ? fastModeTarget.model : model;
      const serviceTier = fastModeTarget.available
        ? fastMode
          ? fastModeTarget.serviceTier
          : null
        : undefined;

      let thread = activeThreadRef.current;
      if (!thread) {
        thread = isTemporaryChat
          ? temporaryThread
          : await createDraftThread(buildThreadTitle(displayMessage, activePersona.name));
      }
      if (!thread) return false;

      const pendingStop = threadSessionStops.current.get(thread.id);
      if (pendingStop) {
        await pendingStop;
        if (activeThreadRef.current?.id !== thread.id) return false;
      }
      const primaryRepo = activeRepoState ?? activeReposState[0] ?? null;
      const selectedRepoIds = activeReposState.map((repo) => repo.id);
      if (
        !isTemporaryChat &&
        (thread.activeRepoId !== (primaryRepo?.id ?? undefined) ||
          !sameIdList(thread.repoIds, selectedRepoIds))
      ) {
        const updatedThread = await window.mezair.chat.updateThread(thread.id, {
          repoIds: selectedRepoIds,
          activeRepoId: primaryRepo?.id ?? null,
        });
        if (updatedThread) {
          thread = updatedThread;
          applyThreadState(updatedThread);
        }
      }

      if (!isTemporaryChat && thread.messageCount === 0) {
        const title = buildThreadTitle(displayMessage, activePersona.name);
        if (thread.title !== title) {
          const renamedThread = await window.mezair.chat.updateThread(thread.id, { title });
          if (renamedThread) {
            thread = renamedThread;
            applyThreadState(renamedThread);
          }
        }
      }

      const recorded = thread.modelSelection;
      if (
        recorded?.provider !== modelProvider ||
        recorded.model !== model ||
        recorded.reasoningEffort !== reasoningLevel
      ) {
        // From its first message a thread stays on this model when the default changes.
        const pinnedThread = await window.mezair.chat.updateThread(thread.id, {
          modelSelection: { provider: modelProvider, model, reasoningEffort: reasoningLevel },
        });
        if (pinnedThread) {
          thread = pinnedThread;
          applyThreadState(pinnedThread);
        }
      }

      if (activeWorkspace) await awaitThreadAccessChange(activeWorkspace.id, thread.id);
      let threadPermissionMode: CodexMode = 'read-only';
      let permissionProfile: import('../../shared/agent-access').PermissionProfile = 'default';
      try {
        if (activeWorkspace) assertThreadAccessReady(activeWorkspace.id, thread.id);
        if (!isTemporaryChat && thread.purpose !== 'side-question') {
          const selection = resolveThreadAccessSelection(
            readThreadAccessStore(activeWorkspace?.id ?? ''),
            thread.id,
            workspaceAccessDefault,
            modelProvider,
          );
          threadPermissionMode = selection.mode;
          permissionProfile = selection.permissionProfile;
        }
      } catch (error) {
        setError(error instanceof Error ? error.message : 'Choose a replacement access setting.');
        return false;
      }
      const timestamp = new Date().toISOString();
      const userEntry: ChatEntry = {
        kind: 'user',
        timestamp,
        content: displayMessage,
        attachments,
        id: generateId(),
      };
      // A provider switch may finish while thread updates or access checks are pending.
      const selectionIsCurrent = () =>
        activeThreadRef.current?.id === thread.id && selectedProviderRef.current === modelProvider;
      if (!selectionIsCurrent()) return false;
      const threadLiveSession = liveSessionsByThreadIdRef.current[thread.id] ?? null;
      const renderedSession = sessionRef.current;
      const renderedSessionThreadId = renderedSession
        ? findThreadIdForSession(renderedSession.id)
        : null;
      const renderedSessionBelongsToThread =
        renderedSession?.appThreadId === thread.id || renderedSessionThreadId === thread.id;
      const liveOrRenderedSessionForThread =
        threadLiveSession ?? (renderedSessionBelongsToThread ? renderedSession : null);
      // Reopening another thread can restore a session from the previous provider.
      const currentSessionForThread = reusableChatSession(
        liveOrRenderedSessionForThread,
        selectedRepoIds,
        activePersona.id,
        modelProvider,
      );
      if (liveOrRenderedSessionForThread && !currentSessionForThread) {
        if (['busy', 'starting'].includes(liveOrRenderedSessionForThread.status)) {
          setError('Wait for the current turn before changing chat sessions.');
          return false;
        }
        await stopThreadLiveSession(thread.id);
        if (!selectionIsCurrent()) return false;
      }
      if (currentSessionForThread) {
        await livePersistQueueBySessionIdRef.current[currentSessionForThread.id];
        if (!selectionIsCurrent()) return false;
      }
      const providerMessage =
        isTemporaryChat && !currentSessionForThread
          ? buildTemporaryHistoryPrompt(entriesRef.current, enriched)
          : enriched;

      if (!currentSessionForThread) {
        let startedSession: CodexSession | null;
        try {
          const designOptions = isTemporaryChat
            ? {}
            : buildDesignChatStartOptions(activePersona.id, modelMessage);
          const workspaceOptions = isTemporaryChat
            ? {
                threadId: thread.id,
                provider: modelProvider,
                model: turnModel,
                codexMode: 'read-only' as const,
                temporaryChat: true,
              }
            : activeWorkspace
              ? {
                  workspace: {
                    workspaceId: activeWorkspace.id,
                    ...(activeReposState.length === 0 && workspaceChatCwd
                      ? { cwd: workspaceChatCwd }
                      : {}),
                  },
                  threadId: thread.id,
                  provider: modelProvider,
                  model: turnModel,
                  codexMode: threadPermissionMode,
                  permissionProfile,
                  ...designOptions,
                }
              : {
                  threadId: thread.id,
                  provider: modelProvider,
                  model: turnModel,
                  codexMode: threadPermissionMode,
                  permissionProfile,
                  ...designOptions,
                };
          startedSession = isTemporaryChat
            ? await window.mezair.chat.startSession([], activePersona.id, workspaceOptions)
            : scaffoldModeActive && activeWorkspace && activeScaffoldSession
              ? await window.mezair.chat.startScaffoldSession(
                  activeWorkspace.id,
                  activeScaffoldSession.rootPath,
                  activePersona.id,
                  {
                    provider: modelProvider,
                    model: turnModel,
                    codexMode: threadPermissionMode,
                    permissionProfile,
                    threadId: thread.id,
                  },
                )
              : activeReposState.length > 0
                ? await window.mezair.chat.startSession(
                    activeReposState.map((repo) => repo.id),
                    activePersona.id,
                    workspaceOptions,
                  )
                : canStartWorkspaceChat && activeWorkspace
                  ? await window.mezair.chat.startSession([], activePersona.id, {
                      workspace: {
                        workspaceId: activeWorkspace.id,
                        cwd: workspaceChatCwd,
                      },
                      threadId: thread.id,
                      provider: modelProvider,
                      model: turnModel,
                      codexMode: threadPermissionMode,
                      permissionProfile,
                      ...designOptions,
                    })
                  : null;
        } catch (err) {
          if (selectionIsCurrent()) {
            setError(err instanceof Error ? err.message : 'Failed to start session');
            setBusy(false);
          }
          return false;
        }

        if (!startedSession) return false;
        // Navigation during a slow provider launch must not cancel the submitted turn.
        // Only continue in the background for the unchanged, pinned source thread.
        const foreground = activeThreadRef.current?.id === thread.id;
        const valid = foreground
          ? selectionIsCurrent()
          : !isTemporaryChat &&
            !scaffoldModeActive &&
            canFinishBackgroundStart(thread, threadsRef.current, modelProvider, model);
        if (!valid || threadSessionStops.current.has(thread.id)) {
          await window.mezair.chat.stopSession(startedSession.id).catch(console.error);
          return false;
        }

        const messageRecord: ChatMessage = {
          id: userEntry.id!,
          role: 'user',
          content: displayMessage,
          timestamp,
          personaId: activePersona.id,
          threadId: thread.id,
          attachments,
        };
        pendingFirstMessages.current.set(thread.id, messageRecord);
        rememberLiveSession(thread.id, startedSession);
        setLiveThreadStatus(thread.id, 'busy');
        if (foreground) {
          sessionRef.current = startedSession;
          setSession(startedSession);
          setEntries((prev) => [...prev, userEntry]);
          setBusy(true);
          setError(null);
        }

        // H2 — the provider must accept the message before it is persisted;
        // on rejection the entry stays visible but marked as not sent.
        try {
          await window.mezair.chat.send(startedSession.id, providerMessage, attachments, {
            collaborationMode,
            permissionMode: threadPermissionMode,
            permissionProfile,
            model: turnModel,
            reasoningEffort: reasoningLevel,
            serviceTier,
            checkpointKey: isTemporaryChat ? undefined : userEntry.id,
            visibleUserMessage: { id: userEntry.id!, content: displayMessage, timestamp },
          });
        } catch (err) {
          pendingFirstMessages.current.delete(thread.id);
          setLiveThreadStatus(thread.id, null);
          if (activeThreadRef.current?.id === thread.id) {
            markUserEntryDelivery(userEntry.id!, 'failed');
            setBusy(false);
            setError(err instanceof Error ? err.message : 'Send failed');
          }
          return false;
        }

        try {
          await window.mezair.chat.saveEntry(
            thread.id,
            startedSession.repoId ?? null,
            startedSession.id,
            messageRecord,
          );
          // The user may have reopened this thread before persistence finished.
          if (!historyPageRef.current && historyResolutionsRef.current?.threadId === thread.id)
            historyResolutionsRef.current.messages.set(messageRecord.id, messageRecord);
          bumpThreadSummary(thread.id, buildThreadPreview(displayMessage, attachments), timestamp);
        } catch (err) {
          // Delivery already succeeded — a local persistence failure must not
          // mark the accepted message as unsent.
          console.error('[Chat] Failed to persist user message:', err);
        } finally {
          pendingFirstMessages.current.delete(thread.id);
        }
        return true;
      }

      if (session?.id !== currentSessionForThread.id) {
        setSession(currentSessionForThread);
      }
      setEntries((prev) => [...prev, userEntry]);
      setBusy(true);
      setLiveThreadStatus(thread.id, 'busy');
      setError(null);

      // H2 — persist only after the provider accepts the message; on
      // rejection keep the entry rendered but marked as not sent.
      try {
        await window.mezair.chat.send(currentSessionForThread.id, providerMessage, attachments, {
          collaborationMode,
          permissionMode: threadPermissionMode,
          permissionProfile,
          model: turnModel,
          reasoningEffort: reasoningLevel,
          serviceTier,
          checkpointKey: isTemporaryChat ? undefined : userEntry.id,
          visibleUserMessage: { id: userEntry.id!, content: displayMessage, timestamp },
        });
      } catch (err) {
        markUserEntryDelivery(userEntry.id!, 'failed');
        const stillRunning =
          (await window.mezair.chat
            .getSessionStatus(currentSessionForThread.id)
            .catch(() => null)) === 'busy';
        const owner = liveSessionsByThreadIdRef.current[thread.id];
        if (owner && owner.id !== currentSessionForThread.id) return false;
        setLiveThreadStatus(thread.id, stillRunning ? 'busy' : null);
        if (sessionRef.current?.id !== currentSessionForThread.id) return false;
        setBusy(stillRunning);
        setError(err instanceof Error ? err.message : 'Send failed');
        return false;
      }

      try {
        await window.mezair.chat.saveEntry(
          thread.id,
          currentSessionForThread.repoId ?? null,
          currentSessionForThread.id,
          {
            id: userEntry.id!,
            role: 'user',
            content: displayMessage,
            timestamp,
            personaId: currentSessionForThread.personaId,
            threadId: thread.id,
            attachments,
          },
        );
        bumpThreadSummary(thread.id, buildThreadPreview(displayMessage, attachments), timestamp);
      } catch (err) {
        // Delivery already succeeded — a local persistence failure must not
        // mark the accepted message as unsent.
        console.error('[Chat] Failed to persist user message:', err);
      }
      return true;
    },
    [
      runExternalAgent,
      session,
      stopThreadLiveSession,
      activePersona,
      activeRepoState,
      activeReposState,
      activeScaffoldSession,
      activeWorkspace,
      workspaceAccessDefault,
      isTemporaryChat,
      applyThreadState,
      buildEnrichedMessage,
      bumpThreadSummary,
      canStartWorkspaceChat,
      collaborationMode,
      createDraftThread,
      temporaryThread,
      dbInsightArtifacts,
      dbInsightAnalysis,
      findThreadIdForSession,
      markUserEntryDelivery,
      model,
      modelOptions,
      modelProvider,
      reasoningLevel,
      rememberLiveSession,
      scaffoldModeActive,
      setLiveThreadStatus,
      workspaceChatCwd,
    ],
  );

  const steer = useCallback(
    async (
      message: string,
      attachments: ChatAttachment[] = [],
    ): Promise<ChatSteerResult | null> => {
      const currentSession = sessionRef.current;
      if (!currentSession) return null;

      const displayMessage = normaliseOutgoingMessage(message, attachments);
      const modelMessage = buildAttachmentPrompt(displayMessage, attachments);
      const enriched = isTemporaryChat ? modelMessage : buildEnrichedMessage(modelMessage);
      const threadId = findThreadIdForSession(currentSession.id) ?? currentSession.appThreadId;

      let result: ChatSteerResult;
      try {
        result = await window.mezair.chat.steer(currentSession.id, enriched, attachments);
      } catch {
        // The provider could not accept the message (no active Codex turn,
        // dead session, unknown queue state). The caller keeps the draft.
        return null;
      }

      // The provider accepted the send — only now render and persist it (H2).
      // 'queued' (ACP) is a normal user message held for the next turn, never a
      // [steer] entry; 'sent' means the session went idle mid-call and the
      // prompt was delivered immediately.
      const queued = result.disposition === 'queued';
      if (queued) {
        setSession((prev) =>
          prev?.id === currentSession.id ? { ...prev, queuedSendCount: result.queueDepth } : prev,
        );
      }
      if (threadId) {
        const timestamp = new Date().toISOString();
        const content =
          result.disposition === 'steered' ? `[steer] ${displayMessage}` : displayMessage;
        const userEntry: ChatEntry = {
          kind: 'user',
          content,
          attachments,
          id: result.requestId ?? generateId(),
          timestamp: result.startedAt ?? (queued ? undefined : timestamp),
          ...(result.requestId
            ? { requestId: result.requestId, deliveryIntent: 'queue' as const }
            : {}),
          ...(queued ? { delivery: 'queued' as const } : {}),
        };
        setEntries((prev) => [...prev, userEntry]);
        try {
          await window.mezair.chat.saveEntry(
            threadId,
            currentSession.repoId ?? null,
            currentSession.id,
            {
              id: userEntry.id!,
              role: 'user',
              content,
              timestamp,
              personaId: currentSession.personaId,
              threadId,
              attachments,
            },
          );
          bumpThreadSummary(threadId, content, timestamp);
        } catch (err) {
          // The provider already accepted the message — keep it rendered even
          // if the local history write fails.
          console.error('[Chat] Failed to persist accepted message:', err);
        }
      }
      return result;
    },
    [buildEnrichedMessage, bumpThreadSummary, findThreadIdForSession, isTemporaryChat],
  );

  const followUp = useCallback(
    async (
      intent: ChatFollowUpIntent,
      message: string,
      attachments: ChatAttachment[] = [],
      requestId: string,
    ): Promise<ChatFollowUpResult> => {
      let attempt = followUpAttemptsRef.current.get(requestId);
      const retryingUncertainAttempt = !!attempt;
      if (!attempt && retiredFollowUpRequestIdsRef.current.has(requestId)) {
        throw new Error('This delivery ID has expired. Reuse the prompt with a new delivery ID.');
      }
      if (attempt) {
        const requestedDisplayMessage = normaliseOutgoingMessage(message, attachments);
        if (
          attempt.request.intent !== intent ||
          attempt.displayMessage !== requestedDisplayMessage ||
          JSON.stringify(attempt.request.attachments ?? []) !== JSON.stringify(attachments)
        ) {
          throw new Error('This delivery ID is already tied to a different follow-up.');
        }
      } else {
        const currentSession = sessionRef.current;
        if (!currentSession) throw new Error('There is no active chat session.');
        if (currentSession.capabilities?.followUp[intent] !== true) {
          throw new Error(
            `This provider cannot ${intent === 'guide' ? 'guide' : 'queue'} a follow-up.`,
          );
        }

        const threadId = findThreadIdForSession(currentSession.id) ?? currentSession.appThreadId;
        if (!threadId) throw new Error('The active session is not attached to a chat thread.');

        if (followUpAttemptsRef.current.size >= 64) {
          const settledRequestId = [...followUpAttemptsRef.current].find(
            ([, cachedAttempt]) =>
              cachedAttempt.result?.status === 'delivered' ||
              cachedAttempt.result?.status === 'failed',
          )?.[0];
          if (!settledRequestId) {
            throw new Error(
              'Too many follow-ups still have pending delivery. Wait for them to resolve before sending another.',
            );
          }
          followUpAttemptsRef.current.delete(settledRequestId);
          followUpDeliveryEventsRef.current.delete(settledRequestId);
          retiredFollowUpRequestIdsRef.current.add(settledRequestId);
        }

        const displayMessage = normaliseOutgoingMessage(message, attachments);
        attempt = {
          request: {
            sessionId: currentSession.id,
            requestId,
            intent,
            message: isTemporaryChat
              ? buildAttachmentPrompt(displayMessage, attachments)
              : buildEnrichedMessage(buildAttachmentPrompt(displayMessage, attachments)),
            attachments: [...attachments],
          },
          threadId,
          displayMessage,
          repoId: currentSession.repoId ?? null,
          personaId: currentSession.personaId,
          timestamp: new Date().toISOString(),
        };
        followUpAttemptsRef.current.set(requestId, attempt);
      }

      const { request, threadId, displayMessage, repoId, personaId } = attempt;
      const requestAttachments = request.attachments ?? [];
      const userEntry: ChatEntry = {
        kind: 'user',
        content: displayMessage,
        attachments: requestAttachments,
        id: requestId,
        requestId,
        timestamp: attempt.result?.startedAt,
        delivery: attempt.result?.status ?? 'uncertain',
        deliveryIntent: request.intent,
        ...(attempt.result?.error ? { deliveryError: attempt.result.error } : {}),
      };
      if (retryingUncertainAttempt && attempt.result) {
        if (activeThreadRef.current?.id === threadId) {
          setEntries((previous) => upsertFollowUpEntry(previous, userEntry));
        }
        return attempt.result;
      }
      if (
        retryingUncertainAttempt &&
        !Object.values(liveSessionsByThreadIdRef.current).some(
          (liveSession) => liveSession.id === request.sessionId,
        ) &&
        sessionRef.current?.id !== request.sessionId
      ) {
        const unavailableError =
          'The original session is no longer available, so delivery cannot be confirmed. Check the conversation before sending again.';
        if (activeThreadRef.current?.id === threadId) {
          setEntries((previous) =>
            updateFollowUpEntry(previous, requestId, {
              delivery: 'uncertain',
              deliveryIntent: request.intent,
              deliveryError: unavailableError,
            }),
          );
        }
        throw new Error(unavailableError);
      }
      if (activeThreadRef.current?.id === threadId) {
        flushPendingStreamEntry();
        setEntries((previous) => upsertFollowUpEntry(previous, userEntry));
      }

      let result: ChatFollowUpResult;
      try {
        result = await window.mezair.chat.followUp(request);
      } catch (err) {
        if (attempt.result) {
          result = attempt.result;
        } else {
          const message = err instanceof Error ? err.message : 'Delivery could not be confirmed.';
          if (activeThreadRef.current?.id === threadId) {
            setEntries((previous) =>
              updateFollowUpEntry(previous, requestId, {
                delivery: 'uncertain',
                deliveryIntent: request.intent,
                deliveryError: message,
              }),
            );
          }
          throw err;
        }
      }

      const hasCorrelatedDeliveryEvent = followUpDeliveryEventsRef.current.has(requestId);
      if (hasCorrelatedDeliveryEvent && attempt.result) {
        result = attempt.result;
      } else if (result.status !== 'failed' || !retryingUncertainAttempt) {
        attempt.result = result;
      }
      if (result.status === 'failed' && retryingUncertainAttempt && !hasCorrelatedDeliveryEvent) {
        const unavailableError =
          'The original session could not confirm this follow-up. Delivery is unknown; check the conversation before trying again.';
        if (activeThreadRef.current?.id === threadId) {
          setEntries((previous) =>
            updateFollowUpEntry(previous, requestId, {
              delivery: 'uncertain',
              deliveryIntent: request.intent,
              deliveryError: unavailableError,
            }),
          );
        }
        throw new Error(unavailableError);
      }
      if (result.status === 'failed') {
        if (activeThreadRef.current?.id === threadId) {
          setEntries((previous) =>
            updateFollowUpEntry(previous, requestId, {
              delivery: 'failed',
              deliveryIntent: request.intent,
              deliveryError: result.error ?? 'The provider could not confirm delivery.',
            }),
          );
        }
      } else {
        const queued = result.status === 'queued';
        if (activeThreadRef.current?.id === threadId) {
          setEntries((previous) =>
            updateFollowUpEntry(previous, requestId, {
              ...(result.startedAt ? { timestamp: result.startedAt } : {}),
              delivery: queued ? 'queued' : 'delivered',
              deliveryIntent: request.intent,
              deliveryError: undefined,
            }),
          );
        }
        if (queued) {
          setSession((previous) =>
            previous?.id === request.sessionId
              ? { ...previous, queuedSendCount: result.queueDepth }
              : previous,
          );
          const liveSession = liveSessionsByThreadIdRef.current[threadId];
          if (liveSession) {
            liveSessionsByThreadIdRef.current[threadId] = {
              ...liveSession,
              queuedSendCount: result.queueDepth,
            };
          }
        }
      }

      const timestamp = attempt.timestamp;
      try {
        await window.mezair.chat.saveEntry(threadId, repoId, request.sessionId, {
          id: requestId,
          role: 'user',
          content: displayMessage,
          timestamp,
          personaId,
          threadId,
          attachments: requestAttachments,
          ...(result.status === 'failed' && !hasCorrelatedDeliveryEvent && !retryingUncertainAttempt
            ? {
                event: {
                  type: 'follow_up_delivery' as const,
                  sessionId: request.sessionId,
                  appThreadId: threadId,
                  followUpRequestId: requestId,
                  followUpIntent: request.intent,
                  followUpStatus: 'failed' as const,
                  followUpQueueDepth: result.queueDepth,
                  followUpError: result.error,
                },
              }
            : {}),
        });
        bumpThreadSummary(threadId, displayMessage, timestamp);
      } catch (err) {
        // The provider accepted the follow-up; a local history failure must
        // not change the delivery status or encourage a duplicate send.
        console.error('[Chat] Failed to persist accepted follow-up:', err);
      }
      return result;
    },
    [
      buildEnrichedMessage,
      bumpThreadSummary,
      findThreadIdForSession,
      isTemporaryChat,
      flushPendingStreamEntry,
    ],
  );

  const startSideQuestion = useCallback(
    async (message: string, attachments: ChatAttachment[] = []): Promise<boolean> => {
      const parentThread = activeThreadRef.current;
      const parentSession = sessionRef.current;
      const parentPersona = activePersona;
      const sourceEntries = entriesRef.current
        .filter(
          (entry): entry is Extract<ChatEntry, { kind: 'user' | 'assistant' }> =>
            entry.kind === 'user' || entry.kind === 'assistant',
        )
        .map((entry) => ({ ...entry }));
      if (
        !parentThread ||
        isTemporaryChat ||
        !parentPersona ||
        !parentSession ||
        parentSession.capabilities?.readOnlySession !== true ||
        parentThread.purpose === 'side-question' ||
        scaffoldModeActive ||
        chatLayout === 'workitems'
      ) {
        return false;
      }

      const requestedWorkspaceId = activeWorkspace?.id ?? null;
      const isNavigationCurrent = navigationRequests.current.begin();
      const isStillViewingParent = () =>
        isNavigationCurrent() &&
        navigationWorkspaceIdRef.current === requestedWorkspaceId &&
        activeThreadRef.current?.id === parentThread.id;

      const displayMessage = normaliseOutgoingMessage(message, attachments);
      const prompt = buildSideQuestionContext(parentThread.title, sourceEntries);
      const question = buildAttachmentPrompt(displayMessage, attachments);
      const sideQuestionPrompt = `${prompt}\n\n[Side question]\n${question}`;
      const enriched = isTemporaryChat
        ? sideQuestionPrompt
        : buildEnrichedMessage(sideQuestionPrompt, { personaId: parentPersona.id });
      const title = buildSideQuestionTitle(displayMessage);
      const repoSelection = parentThread.repoIds
        .map((repoId) => repos.find((repo) => repo.id === repoId))
        .filter((repo): repo is RepoInfo => Boolean(repo));
      const primaryRepo =
        repoSelection.find((repo) => repo.id === parentThread.activeRepoId) ??
        repoSelection[0] ??
        null;
      const questionEntryId = generateId();
      const snapshotStartedAt = Date.now();
      const timestampBase = snapshotStartedAt - sourceEntries.length - 2;
      const questionTimestamp = new Date(snapshotStartedAt - 1).toISOString();

      const provider = parentSession.provider ?? modelProvider;
      const sideModel = provider === modelProvider ? model : undefined;
      let sideThread: ChatThread;
      try {
        sideThread = await window.mezair.chat.createThread({
          workspaceId: parentThread.workspaceId ?? activeWorkspace?.id ?? null,
          personaId: parentThread.personaId,
          title,
          repoIds: repoSelection.map((repo) => repo.id),
          activeRepoId: primaryRepo?.id ?? null,
          purpose: 'side-question',
          sideQuestionOfThreadId: parentThread.id,
          modelSelection: { provider, model: sideModel, reasoningEffort: reasoningLevel },
        });
        applyThreadState(sideThread);
      } catch (err) {
        if (isStillViewingParent()) {
          setError(
            err instanceof Error ? err.message : 'Could not create a read-only side question.',
          );
        }
        return false;
      }

      if (!isStillViewingParent()) {
        await window.mezair.chat.deleteThread(sideThread.id).catch(console.error);
        setThreads((previous) => previous.filter((thread) => thread.id !== sideThread.id));
        return false;
      }

      try {
        for (const [index, entry] of sourceEntries.entries()) {
          await window.mezair.chat.saveEntry(sideThread.id, primaryRepo?.id ?? null, null, {
            id: generateId(),
            role: entry.kind === 'assistant' && entry.phase === 'progress' ? 'system' : entry.kind,
            content: entry.content,
            timestamp: new Date(timestampBase + index).toISOString(),
            personaId: parentPersona.id,
            threadId: sideThread.id,
            ...(entry.kind === 'user' && entry.attachments
              ? { attachments: entry.attachments }
              : {}),
            ...(entry.kind === 'assistant'
              ? {
                  event: {
                    type: 'text' as const,
                    text: entry.content,
                    itemId: entry.itemId,
                    assistantPhase: entry.phase,
                  },
                }
              : {}),
          });
        }
      } catch (err) {
        await window.mezair.chat.deleteThread(sideThread.id).catch(console.error);
        setThreads((previous) => previous.filter((thread) => thread.id !== sideThread.id));
        if (isStillViewingParent()) {
          setError(err instanceof Error ? err.message : 'Could not copy the conversation context.');
        }
        return false;
      }

      if (!isStillViewingParent()) {
        await window.mezair.chat.deleteThread(sideThread.id).catch(console.error);
        setThreads((previous) => previous.filter((thread) => thread.id !== sideThread.id));
        return false;
      }

      let sideSession: CodexSession | null = null;
      try {
        const designOptions = buildDesignChatStartOptions(parentPersona.id, displayMessage);
        const startOptions: ChatStartOptions = {
          threadId: sideThread.id,
          provider,
          model: sideModel,
          codexMode: 'read-only',
          ...(activeWorkspace
            ? {
                workspace: {
                  workspaceId: activeWorkspace.id,
                  ...(repoSelection.length === 0 && workspaceChatCwd
                    ? { cwd: workspaceChatCwd }
                    : {}),
                },
              }
            : {}),
          ...designOptions,
        };
        sideSession =
          repoSelection.length > 0
            ? await window.mezair.chat.startSession(
                repoSelection.map((repo) => repo.id),
                parentPersona.id,
                startOptions,
              )
            : activeWorkspace && canStartWorkspaceChat
              ? await window.mezair.chat.startSession([], parentPersona.id, startOptions)
              : null;
        if (!sideSession) throw new Error('A workspace is required to start the side question.');
        rememberLiveSession(sideThread.id, sideSession);

        if (!isStillViewingParent()) {
          await window.mezair.chat.stopSession(sideSession.id).catch(console.error);
          forgetLiveSession(sideSession.id);
          setLiveThreadStatus(sideThread.id, null);
          await window.mezair.chat.deleteThread(sideThread.id).catch(console.error);
          setThreads((previous) => previous.filter((thread) => thread.id !== sideThread.id));
          return false;
        }

        await window.mezair.chat.saveEntry(
          sideThread.id,
          sideSession.repoId ?? null,
          sideSession.id,
          {
            id: questionEntryId,
            role: 'user',
            content: displayMessage,
            timestamp: questionTimestamp,
            personaId: parentPersona.id,
            threadId: sideThread.id,
            attachments,
          },
        );

        await window.mezair.chat.send(sideSession.id, enriched, attachments, {
          collaborationMode: 'default',
          model: sideModel,
          reasoningEffort: reasoningLevel,
        });
      } catch (err) {
        if (sideSession) {
          const latestSession = liveSessionsByThreadIdRef.current[sideThread.id] ?? sideSession;
          liveSessionsByThreadIdRef.current[sideThread.id] = { ...latestSession, status: 'error' };
          setLiveThreadStatus(sideThread.id, 'error');
          await window.mezair.chat.stopSession(sideSession.id).catch(console.error);
        }
        if (isStillViewingParent()) {
          setError(err instanceof Error ? err.message : 'Could not send the side question.');
        }
        return false;
      }

      bumpThreadSummary(
        sideThread.id,
        buildThreadPreview(displayMessage, attachments),
        questionTimestamp,
      );

      let refreshedSideThread = sideThread;
      try {
        refreshedSideThread =
          (await window.mezair.chat.updateThread(sideThread.id, {})) ?? sideThread;
      } catch (err) {
        console.error('[Chat] Failed to refresh the side-question thread summary:', err);
      }

      const sessionSnapshot = liveSessionsByThreadIdRef.current[sideThread.id] ?? sideSession;
      const statusAfterSend = await window.mezair.chat
        .getSessionStatus(sideSession.id)
        .catch(() => {
          return sessionSnapshot.status;
        });
      liveSessionsByThreadIdRef.current[sideThread.id] = {
        ...sessionSnapshot,
        status: statusAfterSend,
      };
      persistAssistantForSession(sideSession.id, {
        final: statusAfterSend === 'ready' || statusAfterSend === 'error',
      });
      await livePersistQueueBySessionIdRef.current[sideSession.id]?.catch(console.error);

      let sideHistory: ChatMessage[] = [];
      try {
        sideHistory = await window.mezair.chat.loadHistory(sideThread.id);
      } catch (err) {
        console.error('[Chat] Failed to hydrate the side-question history:', err);
      }
      const liveOutput = liveOutputBySessionIdRef.current[sideSession.id];
      const sideEntries = mergeLiveAssistantSegments(
        chatMessagesToEntries(sideHistory),
        liveOutput?.segments ?? [],
        null,
      );

      const statusAfterHydration = await window.mezair.chat
        .getSessionStatus(sideSession.id)
        .catch(() => liveSessionsByThreadIdRef.current[sideThread.id]?.status ?? statusAfterSend);
      const latestSideSession = liveSessionsByThreadIdRef.current[sideThread.id] ?? sideSession;
      const activationSession = { ...latestSideSession, status: statusAfterHydration };
      liveSessionsByThreadIdRef.current[sideThread.id] = activationSession;
      const latestHistoryMessage = [...sideHistory]
        .reverse()
        .find((entry) => entry.role === 'user' || entry.role === 'assistant');
      const latestLiveSegment = [...(liveOutput?.segments ?? [])]
        .reverse()
        .find((segment) => segment.content.trim());
      const summaryContent =
        latestLiveSegment?.content.trim() ??
        latestHistoryMessage?.content ??
        buildThreadPreview(displayMessage, attachments);
      const summaryTimestamp =
        latestLiveSegment?.createdAt ?? latestHistoryMessage?.timestamp ?? questionTimestamp;
      const sideMessageCount = sideHistory.filter(
        (entry) => entry.role === 'user' || entry.role === 'assistant',
      ).length;
      applyThreadState({
        ...refreshedSideThread,
        preview: summaryContent,
        messageCount: sideMessageCount,
        lastMessageAt: summaryTimestamp,
      });
      if (!isStillViewingParent()) return true;
      setActivePersona(parentPersona);
      setActiveThreadId(sideThread.id);
      setThreadViewSnapshot({ threadId: sideThread.id, lastViewedAt: null });
      setHistoryReady(true);
      setSideQuestion({ parentThreadId: parentThread.id, sideThreadId: sideThread.id });
      setEntries(sideEntries);
      setActiveReposState(repoSelection);
      setActiveRepoState(primaryRepo);
      setSession(activationSession);
      setBusy(statusAfterHydration === 'busy' || statusAfterHydration === 'starting');
      setError(null);
      setLiveThreadStatus(sideThread.id, statusAfterHydration);
      rememberThreadSelection(
        lastSelectedThreadIdsRef.current,
        getClassicThreadPreferenceKey(activeWorkspace?.id ?? null),
        sideThread.id,
      );
      return true;
    },
    [
      activePersona,
      activeWorkspace,
      applyThreadState,
      buildEnrichedMessage,
      bumpThreadSummary,
      canStartWorkspaceChat,
      chatLayout,
      model,
      modelProvider,
      persistAssistantForSession,
      reasoningLevel,
      rememberLiveSession,
      forgetLiveSession,
      repos,
      scaffoldModeActive,
      setLiveThreadStatus,
      workspaceChatCwd,
    ],
  );

  const switchPersona = useCallback(
    async (persona: Persona) => {
      navigationRequests.current.invalidate();
      if (scaffoldModeActive) return;
      threadLoadVersionRef.current += 1;
      detachLiveSession();
      setActivePersona(persona);
      setBusy(false);
      setError(null);

      const currentThread = activeThreadRef.current;
      const matchingThread = threadsRef.current.find((thread) => {
        if (thread.personaId !== persona.id) return false;
        if (chatLayout !== 'workitems' || !currentThread?.workItemId) return !thread.settledAt;
        return (
          thread.workItemId === currentThread.workItemId &&
          thread.workItemProvider === currentThread.workItemProvider &&
          !thread.settledAt
        );
      });
      const fallbackThread =
        matchingThread ??
        threadsRef.current.find((thread) => {
          if (thread.personaId !== persona.id) return false;
          if (chatLayout !== 'workitems' || !currentThread?.workItemId) return true;
          return (
            thread.workItemId === currentThread.workItemId &&
            thread.workItemProvider === currentThread.workItemProvider
          );
        });

      if (fallbackThread) {
        await loadThreadIntoState(fallbackThread.id);
        return;
      }

      setEntries([]);
      setActiveArtifacts([]);
      setAgentUIIntents([]);
      setActiveThreadId(null);
      setSession(null);

      if (
        chatLayout === 'workitems' &&
        currentThread?.workItemId &&
        currentThread.workItemProvider &&
        currentThread.workItemTitle
      ) {
        await createThreadRecord({
          persona,
          title: buildEmptyThreadLabel(persona.name),
          workItem: {
            id: currentThread.workItemId,
            provider: currentThread.workItemProvider,
            title: currentThread.workItemTitle,
          },
        });
      }
    },
    [chatLayout, createThreadRecord, detachLiveSession, loadThreadIntoState, scaffoldModeActive],
  );

  const selectWorkItemThread = useCallback(
    async (workItem: WorkItem) => {
      navigationRequests.current.invalidate();
      if (scaffoldModeActive || !activePersona) return;

      try {
        threadLoadVersionRef.current += 1;
        detachLiveSession();
        setBusy(false);
        setError(null);

        const existingThread =
          threadsRef.current.find(
            (thread) =>
              thread.workItemId === workItem.id &&
              thread.workItemProvider === workItem.provider &&
              !thread.settledAt,
          ) ??
          threadsRef.current.find(
            (thread) =>
              thread.workItemId === workItem.id && thread.workItemProvider === workItem.provider,
          );
        const primaryRepo = activeRepoState ?? activeReposState[0] ?? null;
        const thread =
          existingThread ??
          (await window.mezair.chat.ensureWorkItemThread({
            workspaceId: activeWorkspace?.id ?? null,
            personaId: activePersona.id,
            workItemId: workItem.id,
            workItemProvider: workItem.provider,
            workItemTitle: workItem.title,
            repoIds: activeReposState.map((repo) => repo.id),
            activeRepoId: primaryRepo?.id ?? null,
          }));

        const listedThreads = await window.mezair.chat.listWorkItemThreads(
          activeWorkspace?.id ?? null,
        );
        const nextThreads = sortThreads([
          thread,
          ...listedThreads.filter((candidate) => candidate.id !== thread.id),
        ]);
        setThreads(nextThreads);
        applyThreadState(thread);
        rememberThreadSelection(
          lastSelectedThreadIdsRef.current,
          getWorkItemThreadPreferenceKey(activeWorkspace?.id ?? null),
          thread.id,
        );
        await loadThreadIntoState(thread.id, nextThreads);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to open work item thread');
      }
    },
    [
      activePersona,
      activeRepoState,
      activeReposState,
      activeWorkspace?.id,
      applyThreadState,
      detachLiveSession,
      loadThreadIntoState,
      scaffoldModeActive,
    ],
  );

  const startWorkItemThread = useCallback(
    async (workItem: WorkItem) => {
      navigationRequests.current.invalidate();
      if (scaffoldModeActive || !activePersona) return;
      threadLoadVersionRef.current += 1;
      detachLiveSession();
      setEntries([]);
      setActiveArtifacts([]);
      setBusy(false);
      setError(null);
      await createThreadRecord({
        title: buildEmptyThreadLabel(activePersona.name),
        workItem,
      });
    },
    [activePersona, createThreadRecord, detachLiveSession, scaffoldModeActive],
  );

  const startExternalAgentThread = useCallback(
    async (connectionId: string) => {
      if (!activeWorkspace || scaffoldModeActive || !activePersona || chatLayout !== 'classic')
        return;
      const isCurrent = navigationRequests.current.begin();
      const created = await createThreadRecord({
        externalAgentConnectionId: connectionId,
        repoSelection: [],
        isCurrent,
      });
      if (!created || !isCurrent()) return;
      detachLiveSession();
      setEntries([]);
      setActiveArtifacts([]);
      setAgentUIIntents([]);
      setError(null);
      setIsTemporaryChat(false);
    },
    [
      activeWorkspace,
      scaffoldModeActive,
      activePersona,
      chatLayout,
      createThreadRecord,
      detachLiveSession,
    ],
  );

  const interrupt = useCallback(async () => {
    if (activeThreadRef.current?.externalAgentConnectionId) {
      await window.mezair.externalAgent.stop(activeThreadRef.current.id);
      return;
    }
    if (!session) return;
    try {
      await window.mezair.chat.interrupt(session.id);
      setBusy(false);
    } catch (err) {
      console.error('Interrupt failed:', err);
    }
  }, [session]);

  const startNewSession = useCallback(async () => {
    const isNavigationCurrent = navigationRequests.current.begin();
    if (scaffoldModeActive || !activePersona || chatLayout === 'workitems') return;
    threadLoadVersionRef.current += 1;
    detachLiveSession();
    setEntries([]);
    setActiveArtifacts([]);
    setBusy(false);
    setError(null);
    const created = await createThreadRecord({
      title: buildEmptyThreadLabel(activePersona.name),
      isCurrent: isNavigationCurrent,
    });
    return created?.id;
  }, [activePersona, chatLayout, createThreadRecord, detachLiveSession, scaffoldModeActive]);

  const startTemporaryChat = useCallback(async () => {
    const isNavigationCurrent = navigationRequests.current.begin();
    if (temporaryThread) {
      threadLoadVersionRef.current += 1;
      setIsTemporaryChat(true);
      setActiveThreadId(temporaryThread.id);
      setActivePersona(
        personas.find((persona) => persona.id === temporaryThread.personaId) ?? null,
      );
      setActiveReposState([]);
      setActiveRepoState(null);
      setSelectedGovernanceDocs([]);
      setHistoryReady(false);
      await loadThreadIntoState(temporaryThread.id, [temporaryThread]);
      return;
    }
    const persona =
      activePersona ?? personas.find((candidate) => candidate.id === 'coder') ?? personas[0];
    if (!persona) throw new Error('No chat persona is available.');

    detachLiveSession();
    const created = await window.mezair.chat.createTemporaryThread(persona.id);
    if (!isNavigationCurrent()) {
      await window.mezair.chat.endTemporaryThread(created.id);
      return;
    }
    threadLoadVersionRef.current += 1;
    setIsTemporaryChat(true);
    setTemporaryThread(created);
    setActiveThreadId(created.id);
    setActivePersona(persona);
    setEntries([]);
    setAgentUIIntents([]);
    setActiveArtifacts([]);
    setActiveReposState([]);
    setActiveRepoState(null);
    setSelectedGovernanceDocs([]);
    setSideQuestion(null);
    setThreadViewSnapshot({ threadId: created.id, lastViewedAt: null });
    setHistoryReady(true);
    setBusy(false);
    setError(null);
  }, [activePersona, detachLiveSession, loadThreadIntoState, personas, temporaryThread]);

  const resumeTemporaryChat = useCallback(async () => {
    navigationRequests.current.invalidate();
    if (!temporaryThread) {
      if (!activePersona && personas.length === 0) return;
      await startTemporaryChat();
      return;
    }
    threadLoadVersionRef.current += 1;
    setIsTemporaryChat(true);
    setActiveThreadId(temporaryThread.id);
    setActivePersona(personas.find((persona) => persona.id === temporaryThread.personaId) ?? null);
    setActiveReposState([]);
    setActiveRepoState(null);
    setSelectedGovernanceDocs([]);
    setHistoryReady(false);
    setError(null);
    await loadThreadIntoState(temporaryThread.id, [temporaryThread]);
  }, [activePersona, loadThreadIntoState, personas, startTemporaryChat, temporaryThread]);

  const showWorkspaceChat = useCallback(() => {
    navigationRequests.current.invalidate();
    if (!isTemporaryChat) return;
    threadLoadVersionRef.current += 1;
    setIsTemporaryChat(false);
    setActiveThreadId(null);
    setEntries([]);
    setActiveArtifacts([]);
    setAgentUIIntents([]);
    setSideQuestion(null);
    setThreadViewSnapshot(null);
    setSession(null);
    setBusy(false);
    setError(null);
  }, [isTemporaryChat]);

  const endTemporaryChat = useCallback(async () => {
    if (!temporaryThread) return;
    threadLoadVersionRef.current += 1;
    await stopThreadLiveSession(temporaryThread.id);
    await window.mezair.chat.endTemporaryThread(temporaryThread.id).catch(() => false);
    delete liveSessionsByThreadIdRef.current[temporaryThread.id];
    setTemporaryThread(null);
    setIsTemporaryChat(false);
    setActiveThreadId(null);
    setEntries([]);
    setActiveArtifacts([]);
    setAgentUIIntents([]);
    setActiveReposState([]);
    setActiveRepoState(null);
    setSelectedGovernanceDocs([]);
    setSideQuestion(null);
    setThreadViewSnapshot(null);
    setSession(null);
    setBusy(false);
    setError(null);
  }, [stopThreadLiveSession, temporaryThread]);

  const selectThread = useCallback(
    async (threadId: string) => {
      if (scaffoldModeActive) return;
      const isNavigationCurrent = navigationRequests.current.begin();
      threadLoadVersionRef.current += 1;
      const requestedWorkspaceId = activeWorkspace?.id ?? null;
      setHistoryReady(false);
      let available = threadsRef.current;
      let target = available.find((thread) => thread.id === threadId);
      if (!target) {
        try {
          const [classic, workitems] = await Promise.all([
            window.mezair.chat.listThreads(activeWorkspace?.id ?? null),
            window.mezair.chat.listWorkItemThreads(activeWorkspace?.id ?? null),
          ]);
          if (!isNavigationCurrent() || navigationWorkspaceIdRef.current !== requestedWorkspaceId)
            return;
          target = [...classic, ...workitems].find(
            (thread) =>
              thread.id === threadId &&
              threadBelongsToWorkspace(thread, activeWorkspace?.id ?? null),
          );
          if (!target) {
            setError('This thread is unavailable in the current workspace.');
            setHistoryReady(true);
            return;
          }
          available = target.workItemId ? workitems : classic;
          rememberThreadSelection(
            lastSelectedThreadIdsRef.current,
            target.workItemId
              ? getWorkItemThreadPreferenceKey(activeWorkspace?.id ?? null)
              : getClassicThreadPreferenceKey(activeWorkspace?.id ?? null),
            target.id,
          );
          await setChatLayout(target.workItemId ? 'workitems' : 'classic', true);
          if (!isNavigationCurrent() || navigationWorkspaceIdRef.current !== requestedWorkspaceId)
            return;
          setThreads(sortThreads(available));
        } catch (reason) {
          if (!isNavigationCurrent() || navigationWorkspaceIdRef.current !== requestedWorkspaceId)
            return;
          setError(reason instanceof Error ? reason.message : 'Could not open the linked thread.');
          setHistoryReady(true);
          return;
        }
      }
      setThreadViewSnapshot({ threadId, lastViewedAt: target.lastViewedAt ?? null });
      const viewedAt = new Date().toISOString();
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === threadId ? { ...thread, lastViewedAt: viewedAt } : thread,
        ),
      );
      void window.mezair.chat
        .updateThread(threadId, { viewed: true })
        .then((updated) => {
          if (
            updated &&
            isNavigationCurrent() &&
            navigationWorkspaceIdRef.current === requestedWorkspaceId
          )
            applyThreadState(updated);
        })
        .catch((error) => console.error('Failed to mark thread as viewed:', error));
      await loadThreadIntoState(threadId, available, isNavigationCurrent);
    },
    [activeWorkspace?.id, applyThreadState, loadThreadIntoState, scaffoldModeActive, setChatLayout],
  );

  const returnFromSideQuestion = useCallback(async () => {
    if (!sideQuestion) return;
    await selectThread(sideQuestion.parentThreadId);
  }, [selectThread, sideQuestion]);

  const settleThread = useCallback(
    async (threadId: string, settled: boolean) => {
      const updated = await window.mezair.chat.updateThread(threadId, { settled });
      if (!updated) return;

      const nextThreads = sortThreads([
        updated,
        ...threadsRef.current.filter((thread) => thread.id !== threadId),
      ]);
      setThreads(nextThreads);

      if (!settled || activeThreadRef.current?.id !== threadId) return;
      const nextActiveThread = nextThreads.find((thread) => !thread.settledAt);
      if (nextActiveThread) {
        await loadThreadIntoState(nextActiveThread.id, nextThreads);
      }
    },
    [loadThreadIntoState],
  );

  const deleteThread = useCallback(
    async (threadId: string) => {
      navigationRequests.current.invalidate();
      const remainingThreads = threadsRef.current.filter((thread) => thread.id !== threadId);
      try {
        const delegated = await window.mezair.chat.listDelegations(threadId);
        if (
          delegated.some(
            (run) =>
              ['queued', 'running', 'paused'].includes(run.status) || run.cancellationPending,
          )
        )
          throw new Error(
            'Stop the delegated work and wait for its workers to finish before deleting this chat.',
          );
        await stopThreadLiveSession(threadId);
        await window.mezair.chat.deleteThread(threadId);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not delete this chat. Try again.');
        return;
      }
      setThreads(remainingThreads);

      if (activeThreadRef.current?.id !== threadId) {
        return;
      }

      setEntries([]);
      setActiveArtifacts([]);
      setBusy(false);
      setError(null);

      const nextThread = remainingThreads[0] ?? null;
      if (!nextThread) {
        setActiveThreadId(null);
        setActiveArtifacts([]);
        return;
      }

      await loadThreadIntoState(nextThread.id, remainingThreads);
    },
    [loadThreadIntoState, stopThreadLiveSession],
  );

  const loadEarlierHistory = useCallback(async () => {
    const previous = historyPageRef.current;
    if (
      !previous?.cursor ||
      previous.threadId !== activeThreadRef.current?.id ||
      historyLoadingEarlier
    )
      return;
    const version = threadLoadVersionRef.current;
    setHistoryLoadingEarlier(true);
    try {
      const page = await window.mezair.chat.loadHistoryPage({
        threadId: previous.threadId,
        before: previous.cursor,
      });
      if (
        version !== threadLoadVersionRef.current ||
        previous !== historyPageRef.current ||
        previous.threadId !== activeThreadRef.current?.id
      )
        return;
      const messages = [...page.messages, ...previous.messages];
      const hydrated = chatMessagesToEntries(
        [...messages, ...Array.from(historyResolutionsRef.current?.messages.values() ?? [])],
        {
          provider: activeThreadRef.current?.modelSelection?.provider,
          liveSessionId: liveSessionsByThreadIdRef.current[previous.threadId]?.id,
        },
      );
      setEntries((current) => mergeHydratedHistory(hydrated, previous.entries, current));
      historyPageRef.current = {
        threadId: previous.threadId,
        messages,
        entries: hydrated,
        cursor: page.before,
      };
      setHistoryCursor(page.before);
    } catch (cause) {
      if (version === threadLoadVersionRef.current)
        setError(cause instanceof Error ? cause.message : 'Could not load earlier messages.');
    } finally {
      if (version === threadLoadVersionRef.current) setHistoryLoadingEarlier(false);
    }
  }, [historyLoadingEarlier]);

  const forkThread = useCallback(
    async (messageIndex: number, before = false, expectedSourceId?: string) => {
      const isNavigationCurrent = navigationRequests.current.begin();
      if (scaffoldModeActive || !activePersona || chatLayout === 'workitems') return null;

      if (activeThreadRef.current?.externalAgentConnectionId) return null;
      const sourceId = activeThreadRef.current?.id;
      if (expectedSourceId && expectedSourceId !== sourceId)
        throw new Error('The source conversation changed. Your edit is kept.');
      const selected = entriesRef.current[messageIndex];
      let forkEntries = entriesRef.current;
      let forkIndex = messageIndex;
      if (
        sourceId &&
        historyPageRef.current?.threadId === sourceId &&
        historyPageRef.current.cursor
      ) {
        const full = chatMessagesToEntries(await window.mezair.chat.loadHistory(sourceId));
        if (!isNavigationCurrent() || activeThreadRef.current?.id !== sourceId)
          throw new Error('The source conversation changed. Your edit is kept.');
        forkEntries = mergeHydratedHistory(
          full,
          historyPageRef.current.entries,
          entriesRef.current,
        );
        forkIndex = forkEntries.findIndex(
          (entry) =>
            entry === selected ||
            (selected?.historyId && entry.historyId === selected.historyId) ||
            (selected &&
              'id' in selected &&
              selected.id &&
              'id' in entry &&
              entry.id === selected.id),
        );
        if (forkIndex < 0) {
          if (before) throw new Error('The original message could not be found in history.');
          return null;
        }
      }
      if (before) forkIndex -= 1;
      // The provider's thread holds everything said so far. Only reuse it when
      // the fork point is the end of the conversation; an earlier fork point
      // starts a fresh provider thread seeded from the copied transcript, so the
      // agent does not remember turns that are not in the branch.
      const forkAtTail = !forkEntries
        .slice(forkIndex + 1)
        .some((entry) => entry.kind === 'user' || entry.kind === 'assistant');
      const ancestorEntries = forkEntries
        .slice(0, forkIndex + 1)
        .filter(
          (entry): entry is Extract<ChatEntry, { kind: 'user' | 'assistant' }> =>
            entry.kind === 'user' || entry.kind === 'assistant',
        );
      if (ancestorEntries.length === 0) return null;

      threadLoadVersionRef.current += 1;
      detachLiveSession();
      setBusy(false);
      setError(null);

      const forkedThread = await createThreadRecord({
        isCurrent: () => isNavigationCurrent() && activeThreadRef.current?.id === sourceId,
        title: buildForkThreadTitle(
          activeThreadRef.current?.title,
          ancestorEntries[ancestorEntries.length - 1]?.content,
        ),
        modelSelection: { provider: modelProvider, model, reasoningEffort: reasoningLevel },
      });
      if (!forkedThread) {
        if (before) throw new Error('Could not create the edited conversation branch.');
        return null;
      }
      const sourceThreadId = sourceId;

      const primaryRepo = activeRepoState ?? activeReposState[0] ?? null;
      const forkTimestampBase = Date.now();
      for (const [index, entry] of ancestorEntries.entries()) {
        await window.mezair.chat.saveEntry(forkedThread.id, primaryRepo?.id ?? null, null, {
          id: generateId(),
          role: entry.kind === 'assistant' && entry.phase === 'progress' ? 'system' : entry.kind,
          content: entry.content,
          timestamp: new Date(forkTimestampBase + index).toISOString(),
          personaId: activePersona.id,
          threadId: forkedThread.id,
          ...(entry.kind === 'user' && entry.attachments ? { attachments: entry.attachments } : {}),
          ...(entry.kind === 'assistant'
            ? {
                event: {
                  type: 'text' as const,
                  text: entry.content,
                  itemId: entry.itemId,
                  assistantPhase: entry.phase,
                },
              }
            : {}),
        });
      }

      const refreshedThread = await window.mezair.chat.updateThread(forkedThread.id, {});
      if (refreshedThread) {
        applyThreadState({
          ...refreshedThread,
          preview: ancestorEntries[ancestorEntries.length - 1]?.content,
          messageCount: ancestorEntries.length,
          lastMessageAt: new Date(forkTimestampBase + ancestorEntries.length - 1).toISOString(),
        });
      }

      if (sourceThreadId && forkAtTail) {
        window.mezair.chat
          .forkProviderThread(sourceThreadId, forkedThread.id)
          .then((providerForkedThread) => {
            if (providerForkedThread) applyThreadState(providerForkedThread);
          })
          .catch(console.error);
      }

      if (!isNavigationCurrent())
        throw new Error('The source conversation changed. Your edit is kept.');
      setEntries(ancestorEntries.map((entry) => ({ ...entry })));
      setSession(null);
      return forkedThread.id;
    },
    [
      activePersona,
      activeRepoState,
      activeReposState,
      applyThreadState,
      createThreadRecord,
      detachLiveSession,
      chatLayout,
      model,
      modelProvider,
      reasoningLevel,
      scaffoldModeActive,
    ],
  );

  const launchPreparedChat = useCallback(
    async (opts: {
      pullRequest?: ChatThreadPullRequestInput;
      changeReviewId?: string;
      personaId: string;
      repoIds?: string[];
      message: string;
      reasoningLevel?: ReasoningEffort;
      threadTitle?: string;
      workItem?: WorkItem;
      collaborationMode?: ChatCollaborationMode;
    }) => {
      if (scaffoldModeActive) return;
      const isNavigationCurrent = navigationRequests.current.begin();

      const targetPersona = personas.find((persona) => persona.id === opts.personaId);
      if (!targetPersona) {
        setError(`Persona not found: ${opts.personaId}`);
        return;
      }

      const selectedRepos =
        opts.repoIds && opts.repoIds.length > 0
          ? repos.filter((repo) => opts.repoIds?.includes(repo.id))
          : [];

      threadLoadVersionRef.current += 1;
      detachLiveSession();

      setSession(null);
      setEntries([]);
      setBusy(false);
      setError(null);
      setActivePersona(targetPersona);

      // A launched chat is a new thread: start it from the default, not the thread that was open.
      const launch = resolveChatModelState(undefined, modelDefaults);
      const modelSelection = {
        provider: launch.provider,
        model: launch.model,
        reasoningEffort: opts.reasoningLevel ?? launch.reasoningEffort,
      };

      const useWorkItemThread = !!opts.workItem;
      const targetLayout = useWorkItemThread ? 'workitems' : 'classic';
      if (chatLayout !== targetLayout) await setChatLayout(targetLayout, true);
      if (!isNavigationCurrent()) return;
      const requestedMode = opts.collaborationMode ?? collaborationMode;
      setCollaborationMode(requestedMode);
      const createdThread = useWorkItemThread
        ? await window.mezair.chat.createThread({
            workspaceId: activeWorkspace?.id ?? null,
            personaId: targetPersona.id,
            title: opts.threadTitle ?? buildThreadTitle(opts.message, targetPersona.name),
            workItemId: opts.workItem!.id,
            workItemProvider: opts.workItem!.provider,
            workItemTitle: opts.workItem!.title,
            repoIds: selectedRepos.map((repo) => repo.id),
            activeRepoId: selectedRepos[0]?.id ?? null,
            pullRequest: opts.pullRequest,
            modelSelection,
          })
        : await window.mezair.chat.createThread({
            workspaceId: activeWorkspace?.id ?? null,
            personaId: targetPersona.id,
            title: opts.threadTitle ?? buildThreadTitle(opts.message, targetPersona.name),
            repoIds: selectedRepos.map((repo) => repo.id),
            activeRepoId: selectedRepos[0]?.id ?? null,
            pullRequest: opts.pullRequest,
            modelSelection,
          });

      if (!isNavigationCurrent()) return;
      const listedThreads = useWorkItemThread
        ? await window.mezair.chat.listWorkItemThreads(activeWorkspace?.id ?? null)
        : await window.mezair.chat.listThreads(activeWorkspace?.id ?? null);
      if (!isNavigationCurrent()) return;
      const nextThreads = sortThreads(listedThreads);
      setThreads(nextThreads);
      setActiveThreadId(createdThread.id);
      setActiveReposState(selectedRepos);
      setActiveRepoState(selectedRepos[0] ?? null);
      rememberThreadSelection(
        lastSelectedThreadIdsRef.current,
        createdThread.workItemId
          ? getWorkItemThreadPreferenceKey(activeWorkspace?.id ?? null)
          : getClassicThreadPreferenceKey(activeWorkspace?.id ?? null),
        createdThread.id,
      );

      const enrichedMessage = buildEnrichedMessage(opts.message, {
        personaId: targetPersona.id,
      });

      try {
        if (activeWorkspace) await awaitThreadAccessChange(activeWorkspace.id, createdThread.id);
        if (activeWorkspace) assertThreadAccessReady(activeWorkspace.id, createdThread.id);
        const preparedAccess = resolveThreadAccessSelection(
          readThreadAccessStore(activeWorkspace?.id ?? ''),
          createdThread.id,
          workspaceAccessDefault,
          launch.provider,
        );
        const designOptions = buildDesignChatStartOptions(targetPersona.id, opts.message);
        const nextSession =
          selectedRepos.length > 0
            ? await window.mezair.chat.startSession(
                selectedRepos.map((repo) => repo.id),
                targetPersona.id,
                {
                  workspace: activeWorkspace ? { workspaceId: activeWorkspace.id } : undefined,
                  threadId: createdThread.id,
                  changeReviewId: opts.changeReviewId,
                  provider: launch.provider,
                  model: launch.model,
                  codexMode: preparedAccess.mode,
                  permissionProfile: preparedAccess.permissionProfile,
                  ...designOptions,
                },
              )
            : canStartWorkspaceChat && activeWorkspace
              ? await window.mezair.chat.startSession([], targetPersona.id, {
                  workspace: {
                    workspaceId: activeWorkspace.id,
                    ...(workspaceChatCwd ? { cwd: workspaceChatCwd } : {}),
                  },
                  threadId: createdThread.id,
                  provider: launch.provider,
                  model: launch.model,
                  codexMode: preparedAccess.mode,
                  permissionProfile: preparedAccess.permissionProfile,
                  ...designOptions,
                })
              : null;

        if (!isNavigationCurrent()) return;
        if (!nextSession) {
          setError('Unable to start chat for this request.');
          return;
        }

        const timestamp = new Date().toISOString();
        const userEntryId = generateId();

        await window.mezair.chat.saveEntry(
          createdThread.id,
          nextSession.repoId ?? null,
          nextSession.id,
          {
            id: userEntryId,
            role: 'user',
            content: opts.message,
            timestamp,
            personaId: targetPersona.id,
            threadId: createdThread.id,
          },
        );
        if (!isNavigationCurrent()) return;
        rememberLiveSession(createdThread.id, nextSession);
        setSession(nextSession);
        setEntries([{ kind: 'user', content: opts.message, id: userEntryId, timestamp }]);
        setBusy(true);
        setLiveThreadStatus(createdThread.id, 'busy');
        bumpThreadSummary(createdThread.id, opts.message, timestamp);

        await window.mezair.chat.send(nextSession.id, enrichedMessage, [], {
          collaborationMode: requestedMode,
          permissionMode: preparedAccess.mode,
          permissionProfile: preparedAccess.permissionProfile,
          model: launch.model,
          reasoningEffort: modelSelection.reasoningEffort,
          checkpointKey: userEntryId,
        });
        if (!isNavigationCurrent()) return;
        return createdThread.id;
      } catch (err) {
        if (!isNavigationCurrent()) return;
        setBusy(false);
        setError(err instanceof Error ? err.message : 'Failed to launch chat');
      }
    },
    [
      activeWorkspace,
      workspaceAccessDefault,
      buildEnrichedMessage,
      bumpThreadSummary,
      canStartWorkspaceChat,
      chatLayout,
      setChatLayout,
      setCollaborationMode,
      collaborationMode,
      modelDefaults,
      personas,
      rememberLiveSession,
      repos,
      scaffoldModeActive,
      setLiveThreadStatus,
      detachLiveSession,
      workspaceChatCwd,
    ],
  );

  const loadHistoryFn = useCallback(async () => {
    if (!activeThreadId || scaffoldModeActive) return;
    await loadThreadIntoState(activeThreadId);
  }, [activeThreadId, loadThreadIntoState, scaffoldModeActive]);

  const clearHistoryFn = useCallback(async () => {
    if (!activeThreadId || scaffoldModeActive) return;
    try {
      await window.mezair.chat.clearHistory(activeThreadId);
      setEntries([]);
      setActiveArtifacts([]);
      setThreads((prev) =>
        prev.map((thread) =>
          thread.id === activeThreadId
            ? { ...thread, preview: undefined, lastMessageAt: undefined, messageCount: 0 }
            : thread,
        ),
      );
    } catch (err) {
      console.error('Failed to clear history:', err);
      if (
        activeThreadRef.current?.id === activeThreadId &&
        activeThreadRef.current.externalAgentConnectionId
      ) {
        setError(err instanceof Error ? err.message : 'Could not clear external agent history.');
      }
    }
  }, [activeThreadId, scaffoldModeActive]);

  const discardArtifact = useCallback(async (artifactId: string) => {
    const discarded = await window.mezair.chat.discardArtifact(artifactId);
    if (discarded) {
      setActiveArtifacts((prev) => prev.filter((artifact) => artifact.id !== artifactId));
    }
  }, []);

  const shareArtifact = useCallback(async (artifactId: string) => {
    const updated = await window.mezair.chat.shareArtifact(artifactId);
    setActiveArtifacts((prev) =>
      prev.map((artifact) => (artifact.id === artifactId ? updated : artifact)),
    );
    return updated;
  }, []);

  const unshareArtifact = useCallback(async (artifactId: string) => {
    const updated = await window.mezair.chat.unshareArtifact(artifactId);
    setActiveArtifacts((prev) =>
      prev.map((artifact) => (artifact.id === artifactId ? updated : artifact)),
    );
    return updated;
  }, []);

  const navigationValue = useMemo<ChatNavigationValue>(
    () => ({
      threads: scopedThreads,
      activeThread,
      busy,
      liveThreadStatuses,
      startNewSession,
      startTemporaryChat,
      isTemporaryChat,
      resumeTemporaryChat,
      showWorkspaceChat,
    }),
    [
      scopedThreads,
      activeThread,
      busy,
      liveThreadStatuses,
      startNewSession,
      startTemporaryChat,
      isTemporaryChat,
      resumeTemporaryChat,
      showWorkspaceChat,
    ],
  );

  const actionsValue = useMemo(
    () => ({ activeRepos: activeReposState, launchPreparedChat }),
    [activeReposState, launchPreparedChat],
  );
  const chatValue: ChatContextValue = {
    personas,
    activePersona,
    session,
    entries,
    repos,
    activeRepo: activeRepoState,
    activeRepos: activeReposState,
    governanceDocs,
    selectedGovernanceDocs,
    scaffoldModeActive,
    scaffoldStatus,
    busy,
    error,
    model,
    modelProvider,
    modelOptions,
    modelPickerPreferences,
    reasoningLevel,
    reasoningOptions,
    threads: scopedThreads,
    activeThread,
    isTemporaryChat,
    startTemporaryChat,
    resumeTemporaryChat,
    showWorkspaceChat,
    endTemporaryChat,
    activeThreadId: activeThread?.id ?? null,
    historyReady,
    historyHasEarlier: historyCursor?.threadId === activeThreadId,
    historyLoadingEarlier,
    loadEarlierHistory,
    threadViewSnapshot,
    sideQuestion,
    liveThreadStatuses,
    collaborationMode,
    activePlan,
    agentUIIntents,
    activeGoal,
    activeArtifacts,
    discardArtifact,
    shareArtifact,
    unshareArtifact,
    chatLayout,
    setActiveRepo,
    setActiveRepos,
    setSelectedGovernanceDocs,
    send,
    steer,
    followUp,
    startSideQuestion,
    returnFromSideQuestion,
    switchPersona,
    interrupt,
    startExternalAgentThread,
    answerExternalAgent,
    stopSession: stopSessionLive,
    invalidateThreadAccess: stopThreadLiveSession,
    startNewSession,
    attachFirstRepo,
    chooseCheckout,
    ensureChatThread,
    loadHistory: loadHistoryFn,
    clearHistory: clearHistoryFn,
    setModel: updateModel,
    setReasoningLevel: updateReasoningLevel,
    selectThread,
    renameThread,
    settleThread,
    deleteThread,
    forkThread,
    setCollaborationMode,
    setChatLayout,
    selectWorkItemThread,
    startWorkItemThread,
    launchPreparedChat,
  };
  return (
    <ChatContext.Provider value={chatValue}>
      <ChatStateChannels value={chatValue}>
        <ChatNavigationContext.Provider value={navigationValue}>
          <ChatActionsContext.Provider value={actionsValue}>{children}</ChatActionsContext.Provider>
        </ChatNavigationContext.Provider>
      </ChatStateChannels>
    </ChatContext.Provider>
  );
}

function boundEventPayload<T extends CodexEvent>(event: T): T {
  if (event.type === 'command_exec' && event.output) {
    return { ...event, output: limitTail(event.output, MAX_LIVE_COMMAND_OUTPUT_CHARS) };
  }

  if (event.type === 'file_edit' && event.diff) {
    return { ...event, diff: limitMiddle(event.diff, MAX_LIVE_DIFF_CHARS) };
  }

  return event;
}

export function planIntentToSnapshot(intent: AgentUIPlanIntent): ChatPlanSnapshot {
  return {
    explanation: intent.payload.description,
    steps: intent.payload.steps.map((step) => ({
      step: step.title,
      status:
        step.status === 'done'
          ? 'completed'
          : step.status === 'in_progress' || step.status === 'blocked'
            ? 'in_progress'
            : 'pending',
    })),
    updatedAt: intent.updatedAt,
  };
}

function upsertAgentUIIntentState(
  intents: AgentUIIntent[],
  incoming: AgentUIIntent,
): AgentUIIntent[] {
  const index = intents.findIndex((intent) => intent.id === incoming.id);
  if (index >= 0 && !shouldReplaceIntent(intents[index], incoming)) return intents;
  const next =
    index < 0
      ? [incoming, ...intents]
      : intents.map((intent, i) => (i === index ? incoming : intent));
  return next.toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
}

function upsertAgentUIIntentEntry(
  entries: ChatEntry[],
  event: CodexEvent,
  timestamp?: string,
): ChatEntry[] {
  const intentId = event.agentUIIntent?.id;
  if (!intentId) return [...entries, { kind: 'event', event, timestamp }];
  const index = entries.findIndex(
    (entry) =>
      entry.kind === 'event' &&
      entry.event.type === 'agent_ui_intent' &&
      entry.event.agentUIIntent?.id === intentId,
  );
  if (index < 0) return [...entries, { kind: 'event', event, timestamp }];
  const existing = entries[index];
  const current = existing.kind === 'event' ? existing.event.agentUIIntent : undefined;
  if (current && event.agentUIIntent && !shouldReplaceIntent(current, event.agentUIIntent)) {
    return entries;
  }
  const updated = [...entries];
  updated[index] =
    existing.kind === 'event' ? { ...existing, event } : { kind: 'event', event, timestamp };
  return updated;
}

function shouldPersistEvidenceEvent(event: CodexEvent): boolean {
  if (event.type === 'command_exec') return !!event.command || !!event.output;
  if (event.type === 'subagent_update') return true;
  if (event.type === 'thinking') return !!event.text;
  return (
    event.type === 'turn_outcome' ||
    event.type === 'follow_up_delivery' ||
    event.type === 'file_edit' ||
    event.type === 'tool_call' ||
    event.type === 'approval_request' ||
    event.type === 'input_request' ||
    event.type === 'request_resolved' ||
    event.type === 'plan_update' ||
    event.type === 'agent_ui_intent' ||
    event.type === 'agent_ui_intent_resolved' ||
    event.type === 'goal_update' ||
    event.type === 'goal_cleared' ||
    event.type === 'error'
  );
}

/** Merge command snapshots and output deltas by provider item id and session. */
export function upsertCommandEntry(
  entries: ChatEntry[],
  event: CodexEvent,
  timestamp?: string,
): ChatEntry[] {
  const sameScope = (candidate: CodexEvent) =>
    (candidate.sessionId ?? candidate.appThreadId) === (event.sessionId ?? event.appThreadId);
  const outputOnly = !event.command;
  const index = event.itemId
    ? entries.findIndex(
        (entry) =>
          entry.kind === 'event' &&
          entry.event.type === 'command_exec' &&
          entry.event.itemId === event.itemId &&
          sameScope(entry.event),
      )
    : outputOnly
      ? findRunningCommandIndex(entries, sameScope)
      : entries.length - 1;
  // Output that can't be attributed to a command would render as a blank,
  // unlabeled row; the command's completion carries its aggregated output.
  if (outputOnly && index < 0) return entries;
  const existing = entries[index];
  if (
    existing?.kind !== 'event' ||
    existing.event.type !== 'command_exec' ||
    !sameScope(existing.event) ||
    (!event.itemId &&
      !outputOnly &&
      (existing.event.itemId || existing.event.command !== event.command))
  ) {
    if (outputOnly) return entries;
    return [...entries, { kind: 'event', event, timestamp }];
  }
  // A late delta after completion would duplicate the aggregated output.
  if (outputOnly && existing.event.exitCode !== undefined) return entries;
  const updated = [...entries];
  updated[index] = {
    ...existing,
    timestamp: existing.timestamp ?? timestamp,
    event: {
      ...existing.event,
      ...event,
      command: event.command || existing.event.command,
      output: event.command
        ? event.output || existing.event.output
        : appendBoundedTail(existing.event.output ?? '', event.output ?? ''),
      toolStatus: event.toolStatus ?? existing.event.toolStatus,
      exitCode: event.exitCode ?? existing.event.exitCode,
    },
  };
  return updated;
}

/** Most recent command in scope that hasn't finished (no exit code yet), searching back a little. */
function findRunningCommandIndex(
  entries: ChatEntry[],
  sameScope: (candidate: CodexEvent) => boolean,
): number {
  for (let index = entries.length - 1; index >= 0 && index >= entries.length - 40; index -= 1) {
    const entry = entries[index];
    if (entry.kind !== 'event' || entry.event.type !== 'command_exec') continue;
    if (!sameScope(entry.event)) continue;
    return entry.event.exitCode === undefined && entry.event.command ? index : -1;
  }
  return -1;
}

/** Merge tool lifecycle snapshots so each operation keeps one row as it updates. */
function upsertToolCallEntry(
  entries: ChatEntry[],
  event: CodexEvent,
  timestamp?: string,
): ChatEntry[] {
  const itemId = event.itemId;
  if (!itemId) {
    const last = entries[entries.length - 1];
    // Bare updates with no id attach to the most recent tool call when one is
    // still running, instead of piling up anonymous rows.
    if (
      last?.kind === 'event' &&
      last.event.type === 'tool_call' &&
      !event.toolOutput &&
      event.toolStatus === 'running'
    ) {
      return entries;
    }
    return [...entries, { kind: 'event', event, timestamp }];
  }
  const existingIndex = entries.findIndex(
    (entry) =>
      entry.kind === 'event' &&
      entry.event.type === 'tool_call' &&
      entry.event.itemId === itemId &&
      (entry.event.sessionId ?? entry.event.appThreadId) === (event.sessionId ?? event.appThreadId),
  );
  if (existingIndex < 0) return [...entries, { kind: 'event', event, timestamp }];
  const existing = entries[existingIndex];
  if (existing.kind !== 'event') return entries;
  const updated = [...entries];
  updated[existingIndex] = {
    ...existing,
    event: {
      ...existing.event,
      ...event,
      // ACP sends full content snapshots on each update; keep the newest.
      toolOutput: event.toolOutput ?? existing.event.toolOutput,
      toolInput:
        event.toolInput && Object.keys(event.toolInput).length > 0
          ? event.toolInput
          : existing.event.toolInput,
      toolName: event.toolName ?? existing.event.toolName,
      toolStatus: event.toolStatus ?? existing.event.toolStatus,
    },
  };
  return updated;
}

function upsertSubagentEntry(
  entries: ChatEntry[],
  event: CodexEvent,
  timestamp?: string,
): ChatEntry[] {
  const subagentId = event.subagent?.id;
  if (!subagentId) return [...entries, { kind: 'event', event, timestamp }];
  const existingIndex = entries.findIndex(
    (entry) =>
      entry.kind === 'event' &&
      entry.event.type === 'subagent_update' &&
      entry.event.subagent?.id === subagentId,
  );
  if (existingIndex < 0) return [...entries, { kind: 'event', event, timestamp }];
  const updated = [...entries];
  updated[existingIndex] = {
    kind: 'event',
    event,
    timestamp: entries[existingIndex].timestamp ?? timestamp,
  };
  return updated;
}

function upsertThreadStatusEntry(
  entries: ChatEntry[],
  event: CodexEvent,
  timestamp?: string,
): ChatEntry[] {
  const filtered = entries.filter(
    (entry) =>
      !(
        entry.kind === 'event' &&
        entry.event.type === 'thread_status' &&
        entry.event.protocolThreadId === event.protocolThreadId
      ),
  );
  if (!event.threadActiveFlags || event.threadActiveFlags.length === 0) return filtered;
  return [...filtered, { kind: 'event', event, timestamp }];
}

function getCompletedSubagentResult(event: CodexEvent): string | null {
  if (
    event.type !== 'subagent_update' ||
    (event.subagent?.status !== 'completed' && event.subagent?.status !== 'failed')
  ) {
    return null;
  }
  const messages = event.subagent.agents
    .map((agent) => agent.message?.trim())
    .filter((message): message is string => Boolean(message));
  return messages.length > 0 ? messages.join('\n\n') : null;
}

function removeResolvedRequestEntry(
  entries: ChatEntry[],
  requestId: string | number,
  sessionId?: string,
): ChatEntry[] {
  return entries.filter(
    (entry) =>
      !(
        entry.kind === 'event' &&
        entry.event.sessionId === sessionId &&
        ((entry.event.type === 'approval_request' && entry.event.approvalRequestId === requestId) ||
          (entry.event.type === 'input_request' && entry.event.inputRequestId === requestId))
      ),
  );
}

function removeResolvedAgentUIIntentEntry(entries: ChatEntry[], intentId: string): ChatEntry[] {
  return entries.filter(
    (entry) =>
      !(
        entry.kind === 'event' &&
        entry.event.type === 'agent_ui_intent' &&
        entry.event.agentUIIntent?.id === intentId
      ),
  );
}

/**
 * H2 — when the provider queue drains, the earliest queued sends have been
 * delivered as real prompts. Clear the 'queued' marker oldest-first so the
 * remaining depth still renders as waiting.
 */
function releaseQueuedUserEntries(entries: ChatEntry[], depth: number): ChatEntry[] {
  const queuedIndexes: number[] = [];
  entries.forEach((entry, index) => {
    if (entry.kind === 'user' && entry.delivery === 'queued' && !entry.requestId)
      queuedIndexes.push(index);
  });
  if (queuedIndexes.length <= depth) return entries;
  const released = new Set(queuedIndexes.slice(0, queuedIndexes.length - depth));
  return [
    ...entries.filter((_, index) => !released.has(index)),
    ...entries.flatMap((entry, index): ChatEntry[] =>
      released.has(index) && entry.kind === 'user' ? [{ ...entry, delivery: undefined }] : [],
    ),
  ];
}

function followUpStatusToEntryDelivery(
  status: ChatFollowUpStatus,
): NonNullable<Extract<ChatEntry, { kind: 'user' }>['delivery']> {
  return status;
}

function upsertFollowUpEntry(entries: ChatEntry[], incoming: Extract<ChatEntry, { kind: 'user' }>) {
  const existingIndex = entries.findIndex(
    (entry) => entry.kind === 'user' && entry.requestId === incoming.requestId,
  );
  if (existingIndex < 0) return [...entries, incoming];
  return entries.map((entry, index) =>
    index === existingIndex ? { ...entry, ...incoming } : entry,
  );
}

export function updateFollowUpEntry(
  entries: ChatEntry[],
  requestId: string,
  patch: Partial<Extract<ChatEntry, { kind: 'user' }>>,
): ChatEntry[] {
  const index = entries.findIndex(
    (entry) => entry.kind === 'user' && (entry.requestId === requestId || entry.id === requestId),
  );
  const existing = entries[index];
  if (existing?.kind !== 'user') return entries;
  const updated = { ...existing, requestId, ...patch };
  // Queue delivery marks the start of the next turn, after all output already received.
  if (
    existing.deliveryIntent === 'queue' &&
    isPendingChatUserEntry(existing) &&
    patch.delivery === 'delivered'
  ) {
    const preceding = entries.slice(0, index);
    const waiting: ChatEntry[] = [];
    for (const entry of entries.slice(index + 1)) {
      if (
        entry.kind === 'user' &&
        entry.deliveryIntent === 'queue' &&
        (entry.delivery === 'queued' || entry.delivery === 'uncertain')
      ) {
        waiting.push(entry);
      } else {
        preceding.push(entry);
      }
    }
    return [...preceding, updated, ...waiting];
  }
  return entries.map((entry, position) => (position === index ? updated : entry));
}

function buildSideQuestionContext(threadTitle: string, entries: ChatEntry[]): string {
  const transcript = entries
    .filter(
      (entry): entry is Extract<ChatEntry, { kind: 'user' | 'assistant' }> =>
        entry.kind === 'user' || entry.kind === 'assistant',
    )
    .map((entry) => `${entry.kind === 'user' ? 'User' : 'Assistant'}: ${entry.content.trim()}`)
    .filter((line) => !line.endsWith(':'))
    .join('\n\n');
  const boundedTranscript = limitTail(transcript, 36_000);
  return [
    '[Read-only side question context]',
    `Source conversation: ${threadTitle}`,
    'Use this transcript only as context for answering the question below. Do not make changes.',
    boundedTranscript || '(No earlier messages.)',
  ].join('\n\n');
}

function buildSideQuestionTitle(message: string): string {
  const firstLine = message.split(/\r?\n/, 1)[0].trim();
  const title = firstLine.length > 48 ? `${firstLine.slice(0, 45).trimEnd()}…` : firstLine;
  return `Side question · ${title || 'Conversation context'}`;
}

export function chatMessagesToEntries(
  history: ChatMessage[],
  requests?: { provider?: AgentProvider; liveSessionId?: string },
): ChatEntry[] {
  const entries: ChatEntry[] = [];
  const followUpDeliveries = new Map<
    string,
    { status: ChatFollowUpStatus; intent?: ChatFollowUpIntent; error?: string; startedAt?: string }
  >();

  const initialDeliveries = new Map<
    string,
    { delivery: ChatFollowUpStatus; deliveryIntent?: ChatFollowUpIntent }
  >();
  for (const message of history) {
    const event = message.event;
    if (
      event?.type === 'follow_up_delivery' &&
      event.followUpRequestId &&
      event.followUpStatus &&
      !initialDeliveries.has(event.followUpRequestId)
    ) {
      initialDeliveries.set(event.followUpRequestId, {
        // Some histories only contain the final receipt. A queued prompt still
        // belongs at that delivery boundary, rather than its submission row.
        delivery:
          event.followUpIntent === 'queue' && event.followUpStatus === 'delivered'
            ? 'queued'
            : event.followUpStatus,
        deliveryIntent: event.followUpIntent,
      });
    }
  }

  for (const message of history) {
    try {
      const event =
        message.event && message.sessionId && !message.event.sessionId
          ? { ...message.event, sessionId: message.sessionId }
          : message.event;
      // A resumed Muse conversation gets a new process. Never restore a decision
      // from the old one, even if Desktop exited before saving its resolution.
      if (
        requests?.provider === 'muse' &&
        (event?.type === 'approval_request' || event?.type === 'input_request') &&
        (!requests.liveSessionId || event.sessionId !== requests.liveSessionId)
      )
        continue;
      if (event?.type === 'request_resolved' && event.resolvedRequestId !== undefined) {
        const remaining = removeResolvedRequestEntry(
          entries,
          event.resolvedRequestId,
          event.sessionId,
        );
        entries.splice(0, entries.length, ...remaining);
        continue;
      }

      if (event?.type === 'agent_ui_intent_resolved' && event.agentUIIntentId) {
        const remaining = removeResolvedAgentUIIntentEntry(entries, event.agentUIIntentId);
        entries.splice(0, entries.length, ...remaining);
        continue;
      }

      if (event?.type === 'follow_up_delivery' && event.followUpRequestId && event.followUpStatus) {
        followUpDeliveries.set(event.followUpRequestId, {
          status: event.followUpStatus,
          startedAt:
            event.followUpStartedAt ?? followUpDeliveries.get(event.followUpRequestId)?.startedAt,
          intent: event.followUpIntent,
          error: event.followUpError,
        });
        const next = updateFollowUpEntry(entries, event.followUpRequestId, {
          ...(event.followUpStartedAt ? { timestamp: event.followUpStartedAt } : {}),
          delivery: event.followUpStatus,
          deliveryIntent: event.followUpIntent,
          deliveryError: event.followUpError,
        });
        entries.splice(0, entries.length, ...next);
        if (message.role !== 'user') continue;
      }

      // H14 — `file_read` is a dead renderer surface; legacy persisted rows are
      // dropped at load instead of rendering as ghost activity.
      if (event?.type === 'file_read') continue;

      if (message.role === 'user') {
        entries.push({
          kind: 'user',
          content: message.content,
          attachments: message.attachments,
          id: message.id,
          timestamp: message.timestamp,
          ...(initialDeliveries.has(message.id)
            ? { requestId: message.id, ...initialDeliveries.get(message.id) }
            : {}),
        });
        continue;
      }

      if (event?.type === 'text') {
        entries.push({
          kind: 'assistant',
          content: event.text ?? message.content,
          id: message.id,
          timestamp: message.timestamp,
          itemId: event.itemId,
          phase: event.assistantPhase,
        });
        continue;
      }

      if (message.role === 'assistant') {
        // Legacy history was persisted as one flattened assistant row without metadata.
        entries.push({
          kind: 'assistant',
          content: message.content,
          id: message.id,
          timestamp: message.timestamp,
        });
        continue;
      }

      if (event?.type === 'thinking' && event.text) {
        // Persisted reasoning reloads as the same coalescing 'thinking' entry
        // kind the live stream produces.
        const next = appendLiveStreamEntry(entries, 'thinking', event.text, {
          timestamp: message.timestamp,
        });
        const last = next.length - 1;
        next[last] = {
          ...next[last],
          historyId: next[last].historyId ?? message.id,
          historyEndId: message.id,
        };
        entries.splice(0, entries.length, ...next);
        continue;
      }

      if (event?.type === 'command_exec') {
        const next = upsertCommandEntry(entries, event, message.timestamp);
        entries.splice(0, entries.length, ...next);
        continue;
      }

      if (event?.type === 'tool_call') {
        const next = upsertToolCallEntry(entries, event, message.timestamp);
        entries.splice(0, entries.length, ...next);
        continue;
      }

      if (event?.type === 'subagent_update') {
        const next = upsertSubagentEntry(entries, event, message.timestamp);
        entries.splice(0, entries.length, ...next);
        continue;
      }

      if (event?.type === 'agent_ui_intent') {
        const next = upsertAgentUIIntentEntry(entries, event, message.timestamp);
        entries.splice(0, entries.length, ...next);
        continue;
      }

      if (event?.type === 'turn_outcome' && event.turnOutcome === 'completed') {
        const completed = resolveCompletedAssistantEntries(entries);
        entries.splice(0, entries.length, ...completed);
      }
      if (event) entries.push({ kind: 'event', event, timestamp: message.timestamp });
    } finally {
      for (let index = entries.length - 1; index >= 0 && !entries[index].historyId; index--) {
        entries[index] = { ...entries[index], historyId: message.id };
      }
    }
  }

  return entries.map((entry) => {
    if (entry.kind !== 'user' || !entry.id) return entry;
    const delivery = followUpDeliveries.get(entry.id);
    if (!delivery) return entry;
    return {
      ...entry,
      requestId: entry.id,
      ...(delivery.startedAt ? { timestamp: delivery.startedAt } : {}),
      delivery: followUpStatusToEntryDelivery(delivery.status),
      deliveryIntent: delivery.intent,
      deliveryError: delivery.error,
    };
  });
}

function appendLiveStreamEntry(
  entries: ChatEntry[],
  kind: LiveStreamEntryKind,
  content: string,
  metadata?: { itemId?: string; phase?: ChatAssistantPhase; timestamp?: string },
): ChatEntry[] {
  const last = entries[entries.length - 1];
  if (
    last?.kind === kind &&
    (kind !== 'assistant' ||
      (last.kind === 'assistant' &&
        last.itemId === metadata?.itemId &&
        last.phase === metadata?.phase))
  ) {
    const updated = [...entries];
    updated[updated.length - 1] = { ...last, content: last.content + content };
    return updated;
  }

  return [
    ...entries,
    kind === 'assistant'
      ? {
          kind,
          content,
          itemId: metadata?.itemId,
          phase: metadata?.phase,
          timestamp: metadata?.timestamp,
        }
      : { kind, content, timestamp: metadata?.timestamp },
  ];
}

export function mergeLiveAssistantSegments(
  baseline: ChatEntry[],
  segments: LiveAssistantSegment[],
  before: ChatHistoryCursor | null,
): ChatEntry[] {
  if (!segments.length) return baseline;
  const entries = [...baseline];
  const positions = new Map<string, number>();
  entries.forEach((entry, index) => {
    if (entry.kind === 'assistant' && entry.id) positions.set(entry.id, index);
  });
  for (const segment of segments) {
    if (!segment.content.trim()) continue;
    const index = positions.get(segment.id);
    // The session cache spans every page. An absent row at or before the
    // oldest loaded timestamp can belong to an earlier page, including ties.
    if (index === undefined && before && segment.createdAt <= before.timestamp) continue;
    const existing = index === undefined ? undefined : entries[index];
    // A window opened mid-turn may have only a suffix of the host's reply.
    if (segment.firstTextOffset && existing) continue;
    const liveEntry: ChatEntry = {
      ...(existing?.kind === 'assistant' ? existing : {}),
      kind: 'assistant',
      content: segment.content,
      id: segment.id,
      timestamp: existing?.timestamp ?? segment.createdAt,
      itemId: segment.itemId,
      phase: segment.phase,
    };
    if (index === undefined) {
      positions.set(segment.id, entries.length);
      entries.push(liveEntry);
    } else entries[index] = liveEntry;
  }
  // Overlay by original index first, then interleave absent segments by first receipt.
  const fresh = entries.splice(baseline.length);
  return mergeUnsavedRows(entries, fresh);
}

function appendLiveAssistantSegment(
  output: LiveAssistantOutput,
  event: CodexEvent,
  receivedAt: string,
): LiveAssistantOutput {
  const itemId = event.itemId;
  const existingIndex = itemId
    ? output.segments.findIndex((segment) => segment.itemId === itemId)
    : output.activeLegacySegmentId
      ? output.segments.findIndex((segment) => segment.id === output.activeLegacySegmentId)
      : -1;

  if (existingIndex >= 0) {
    const segments = [...output.segments];
    const existing = segments[existingIndex];
    segments[existingIndex] = {
      ...existing,
      phase: event.assistantPhase ?? existing.phase,
      content: existing.content + (event.text ?? ''),
    };
    return { ...output, segments };
  }

  const segment: LiveAssistantSegment = {
    id: event.persistedBy === 'main' && itemId ? itemId : generateId(),
    mainOwned: event.persistedBy === 'main',
    firstTextOffset: event.textOffset,
    itemId,
    phase: event.assistantPhase,
    content: event.text ?? '',
    createdAt: receivedAt,
  };
  return {
    ...output,
    segments: [...output.segments, segment],
    activeLegacySegmentId: itemId ? output.activeLegacySegmentId : segment.id,
  };
}

function resolveAssistantSegmentPhases(
  segments: LiveAssistantSegment[],
  completed: boolean,
): LiveAssistantSegment[] {
  if (!completed || segments.length === 0) return segments;

  const firstUnresolvedIndex = segments.findIndex((segment) => !segment.phase);
  if (firstUnresolvedIndex < 0) return segments;

  const hasExplicitFinalAfterUnresolved = segments.some(
    (segment, index) => index > firstUnresolvedIndex && segment.phase === 'final',
  );
  let fallbackFinalIndex = -1;
  if (!hasExplicitFinalAfterUnresolved) {
    for (let index = segments.length - 1; index >= firstUnresolvedIndex; index -= 1) {
      if (!segments[index].phase) {
        fallbackFinalIndex = index;
        break;
      }
    }
  }

  return segments.map((segment, index) => ({
    ...segment,
    phase: segment.phase ?? (index === fallbackFinalIndex ? 'final' : 'progress'),
  }));
}

export function resolveCompletedAssistantEntries(entries: ChatEntry[]): ChatEntry[] {
  let turnStart = entries.length - 1;
  while (
    turnStart >= 0 &&
    (entries[turnStart].kind !== 'user' || isPendingChatUserEntry(entries[turnStart]))
  )
    turnStart -= 1;

  const turnEntries = entries.slice(turnStart + 1);
  const firstUnknown = turnEntries.findIndex((entry) => entry.kind === 'assistant' && !entry.phase);
  if (firstUnknown < 0) return entries;
  const hasLaterFinal = turnEntries.some(
    (entry, index) => index > firstUnknown && entry.kind === 'assistant' && entry.phase === 'final',
  );

  const lastAssistantOffset = turnEntries.findLastIndex((entry) => entry.kind === 'assistant');
  if (lastAssistantOffset < 0) return entries;

  return entries.map((entry, index) => {
    if (index <= turnStart || entry.kind !== 'assistant' || entry.phase) return entry;
    return {
      ...entry,
      phase: !hasLaterFinal && index === turnStart + 1 + lastAssistantOffset ? 'final' : 'progress',
    };
  });
}

function appendBoundedTail(current: string, addition: string): string {
  return limitTail(current + addition, MAX_LIVE_COMMAND_OUTPUT_CHARS);
}

function limitMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;

  const marker = `\n... truncated ${text.length - maxChars} chars ...\n`;
  const available = Math.max(maxChars - marker.length, 0);
  const headLength = Math.ceil(available * 0.65);
  const tailLength = available - headLength;
  return `${text.slice(0, headLength)}${marker}${tailLength > 0 ? text.slice(-tailLength) : ''}`;
}

function limitTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;

  const marker = `\n... truncated ${text.length - maxChars} chars ...\n`;
  const available = Math.max(maxChars - marker.length, 0);
  return `${marker}${text.slice(-available)}`;
}

let counter = 0;
function generateId(): string {
  return `${Date.now()}-${++counter}`;
}

function deriveWorkspaceChatCwd(paths: string[]): string | undefined {
  const validPaths = paths.filter((value): value is string => value.length > 0);

  if (validPaths.length === 0) return undefined;

  const directories = validPaths.map((value) => value.replace(/[\\/][^\\/]+$/, ''));
  if (directories.length === 1) return directories[0];

  const splitPaths = directories.map((value) => value.split(/[\\/]+/).filter(Boolean));
  const commonParts: string[] = [];

  for (let index = 0; index < splitPaths[0].length; index += 1) {
    const segment = splitPaths[0][index];
    if (splitPaths.every((parts) => parts[index] === segment)) {
      commonParts.push(segment);
      continue;
    }
    break;
  }

  if (commonParts.length === 0) {
    return directories[0];
  }

  const prefix = directories[0].startsWith('/') ? '/' : '';
  return `${prefix}${commonParts.join('/')}`;
}

function upsertThread(threads: ChatThread[], thread: ChatThread): ChatThread[] {
  return sortThreads([thread, ...threads.filter((candidate) => candidate.id !== thread.id)]);
}

function sortThreads(threads: ChatThread[]): ChatThread[] {
  return [...threads].sort((left, right) => {
    if (Boolean(left.settledAt) !== Boolean(right.settledAt)) {
      return left.settledAt ? 1 : -1;
    }

    if (left.settledAt && right.settledAt) {
      const settledDifference = Date.parse(right.settledAt) - Date.parse(left.settledAt);
      if (settledDifference !== 0) return settledDifference;
    }

    const createdTimeDifference = Date.parse(right.createdAt) - Date.parse(left.createdAt);
    if (createdTimeDifference !== 0) return createdTimeDifference;
    return right.id.localeCompare(left.id);
  });
}

function getThreadAttentionUpdate(
  event: CodexEvent,
): Partial<
  Pick<ChatThread, 'attentionState' | 'attentionUpdatedAt' | 'activeTurnStartedAt' | 'settledAt'>
> | null {
  const now = new Date().toISOString();
  if (event.type === 'approval_request') {
    return {
      attentionState: 'approval',
      attentionUpdatedAt: now,
      activeTurnStartedAt: undefined,
      settledAt: undefined,
    };
  }
  if (event.type === 'input_request') {
    return {
      attentionState: 'input',
      attentionUpdatedAt: now,
      activeTurnStartedAt: undefined,
      settledAt: undefined,
    };
  }
  if (event.type === 'agent_ui_intent' && event.agentUIIntent?.kind === 'question') {
    const pending =
      event.agentUIIntent.lifecycle === 'pending' || event.agentUIIntent.lifecycle === 'presented';
    return {
      attentionState: pending ? 'input' : 'working',
      attentionUpdatedAt: now,
      activeTurnStartedAt: undefined,
      settledAt: undefined,
    };
  }
  if (event.type === 'agent_ui_intent_resolved') {
    return {
      attentionState: 'working',
      attentionUpdatedAt: now,
      activeTurnStartedAt: now,
      settledAt: undefined,
    };
  }
  if (event.type === 'error' || (event.type === 'status' && event.status === 'error')) {
    return {
      attentionState: 'failed',
      attentionUpdatedAt: now,
      activeTurnStartedAt: undefined,
    };
  }
  if (event.type === 'status' && (event.status === 'thinking' || event.status === 'executing')) {
    return {
      attentionState: 'working',
      attentionUpdatedAt: now,
      activeTurnStartedAt: now,
      settledAt: undefined,
    };
  }
  if (event.type === 'status' && event.status === 'complete') {
    return {
      attentionState: 'complete',
      attentionUpdatedAt: now,
      activeTurnStartedAt: undefined,
    };
  }
  if (event.type === 'thread_status') {
    if (event.threadActiveFlags?.includes('waitingOnApproval')) {
      return {
        attentionState: 'approval',
        attentionUpdatedAt: now,
        activeTurnStartedAt: undefined,
        settledAt: undefined,
      };
    }
    if (event.threadActiveFlags?.includes('waitingOnUserInput')) {
      return {
        attentionState: 'input',
        attentionUpdatedAt: now,
        activeTurnStartedAt: undefined,
        settledAt: undefined,
      };
    }
  }
  return null;
}

export function mergePendingFirstMessage(
  history: ChatMessage[],
  pending?: ChatMessage,
): ChatMessage[] {
  const messages = [...history];
  if (pending && !messages.some((message) => message.id === pending.id)) {
    const next = messages.findIndex((message) => message.timestamp > pending.timestamp);
    messages.splice(next < 0 ? messages.length : next, 0, pending);
  }
  return messages;
}

export function canFinishBackgroundStart(
  source: ChatThread,
  threads: ChatThread[],
  provider: AgentProvider,
  model: string,
): boolean {
  const current = threads.find((thread) => thread.id === source.id);
  return Boolean(
    current &&
    current.workspaceId === source.workspaceId &&
    current.personaId === source.personaId &&
    current.activeRepoId === source.activeRepoId &&
    sameIdList(current.repoIds, source.repoIds) &&
    current.modelSelection?.provider === provider &&
    current.modelSelection.model === model,
  );
}

export function reusableChatSession(
  session: CodexSession | null,
  repoIds: string[],
  personaId: string,
  provider: AgentProvider,
): CodexSession | null {
  if (!session || session.status === 'error') return null;
  const sessionRepoIds = session.repoIds ?? (session.repoId ? [session.repoId] : []);
  return session.provider === provider &&
    session.personaId === personaId &&
    sameIdList(sessionRepoIds, repoIds)
    ? session
    : null;
}

function sameIdList(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function getClassicThreadPreferenceKey(workspaceId: string | null): string {
  return `${workspaceId ?? 'global'}:classic`;
}

function getWorkItemThreadPreferenceKey(workspaceId: string | null): string {
  return `${workspaceId ?? 'global'}:workitems`;
}

const THREAD_SELECTION_STORAGE_KEY = 'mezair.chat.last-selected-threads';

function loadThreadSelectionPreferences(): Record<string, string> {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(THREAD_SELECTION_STORAGE_KEY) ?? '{}',
    ) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}

function rememberThreadSelection(
  preferences: Record<string, string>,
  preferenceKey: string,
  threadId: string,
): void {
  preferences[preferenceKey] = threadId;
  try {
    window.localStorage.setItem(THREAD_SELECTION_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Thread continuity is useful, but storage failure should not break chat selection.
  }
}

export function threadBelongsToWorkspace(
  thread: Pick<ChatThread, 'workspaceId'>,
  workspaceId: string | null,
): boolean {
  return (thread.workspaceId ?? null) === workspaceId;
}

export function findPersonaForThread(
  thread: Pick<ChatThread, 'personaId'>,
  personas: Persona[],
): Persona | undefined {
  return personas.find((persona) => persona.id === thread.personaId);
}

export interface ChatThreadListScope {
  workspaceId: string | null;
  personaId: string | null;
  layout: ChatLayout;
}

export function threadBelongsToChatList(
  thread: Pick<ChatThread, 'workspaceId' | 'personaId' | 'workItemId'>,
  scope: ChatThreadListScope,
): boolean {
  if (!threadBelongsToWorkspace(thread, scope.workspaceId)) return false;
  if (scope.layout === 'workitems') return Boolean(thread.workItemId);
  return !thread.workItemId;
}

export function upsertThreadForChatList(
  threads: ChatThread[],
  thread: ChatThread,
  scope: ChatThreadListScope,
): ChatThread[] {
  return threadBelongsToChatList(thread, scope) ? upsertThread(threads, thread) : threads;
}

function normaliseOutgoingMessage(message: string, attachments: ChatAttachment[]): string {
  const trimmed = message.trim();
  if (trimmed) return trimmed;
  if (attachments.length === 0) return '';
  if (attachments.length === 1) return `Review ${attachments[0].name}`;
  return `Review ${attachments.length} attached files`;
}

function buildThreadPreview(message: string, attachments: ChatAttachment[]): string {
  if (attachments.length === 0) return message;
  const names = attachments.map((attachment) => attachment.name).join(', ');
  return message.trim() ? `${message.trim()} [${names}]` : `Attached: ${names}`;
}

function buildAttachmentPrompt(message: string, attachments: ChatAttachment[]): string {
  if (attachments.length === 0) return message;

  const manifest = attachments
    .map((attachment, index) =>
      [
        `${index + 1}. ${attachment.name}`,
        `kind: ${attachment.kind}`,
        `type: ${attachment.mimeType}`,
        `size: ${formatAttachmentBytes(attachment.size)}`,
        `path: ${attachment.path}`,
      ].join(' | '),
    )
    .join('\n');

  return `[Attached files]\n${manifest}\n\n${message}`;
}

function buildDesignChatStartOptions(
  personaId: string,
  message: string,
): Partial<ChatStartOptions> {
  if (personaId !== 'design') return {};

  const figmaContext = formatFigmaRefsForPrompt(extractFigmaRefs(message));
  return {
    designMode: loadDesignModePreference(),
    ...(figmaContext ? { figmaContext } : {}),
  };
}

function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${kilobytes.toFixed(1)} KB`;
  return `${(kilobytes / 1024).toFixed(1)} MB`;
}

function buildTemporaryHistoryPrompt(entries: ChatEntry[], message: string): string {
  const transcript = entries
    .filter(
      (entry): entry is Extract<ChatEntry, { kind: 'user' | 'assistant' }> =>
        entry.kind === 'user' || entry.kind === 'assistant',
    )
    .slice(-20)
    .map((entry) => `${entry.kind === 'user' ? 'User' : 'Assistant'}: ${entry.content.trim()}`)
    .filter((entry) => entry !== 'User: ' && entry !== 'Assistant: ');
  if (transcript.length === 0) return message;
  const history = transcript.join('\n\n').slice(-20_000);
  return `Earlier conversation in this temporary chat:\n${history}\n\nCurrent request:\n${message}`;
}

function buildForkThreadTitle(
  currentTitle: string | undefined,
  content: string | undefined,
): string {
  if (content?.trim()) {
    return `Fork: ${truncate(content.trim(), 44)}`;
  }
  if (currentTitle) {
    return `Fork: ${truncate(currentTitle, 44)}`;
  }
  return 'Forked Thread';
}

function loadCollaborationMode(): ChatCollaborationMode {
  try {
    const stored = window.localStorage.getItem(COLLABORATION_MODE_STORAGE_KEY);
    return stored === 'plan' || stored === 'default' ? stored : 'default';
  } catch {
    return 'default';
  }
}

interface ArtifactExtractionContext {
  threadId: string;
  repoId: string | null;
  sourceMessageId: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

type ArtifactContentEncoding = NonNullable<ChatArtifactInput['contentEncoding']>;

function extractChatArtifactInputs(
  content: string,
  context: ArtifactExtractionContext,
): ChatArtifactInput[] {
  const artifacts: ChatArtifactInput[] = [];
  const fencePattern = /```artifact(?::([^\s`]+))?([^\n`]*)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;

  while ((match = fencePattern.exec(content)) !== null) {
    const headerPath = match[1]?.trim();
    const metadata = parseArtifactMetadata(match[2] ?? '');
    const artifactContent = match[3]?.replace(/\s+$/, '') ?? '';
    const relativePath = metadata.path ?? headerPath ?? buildDefaultArtifactPath(artifacts.length);
    const kind = metadata.kind ?? inferArtifactKind(relativePath);
    const title = metadata.title ?? buildArtifactTitle(relativePath);

    if (!artifactContent.trim()) continue;

    artifacts.push({
      threadId: context.threadId,
      repoId: context.repoId,
      sourceMessageId: context.sourceMessageId,
      title,
      kind,
      storage: metadata.storage,
      relativePath,
      content: artifactContent,
      contentEncoding: metadata.encoding,
      status: 'draft',
      visibility: 'local',
      source: 'assistant',
      model: context.model,
      reasoningEffort: context.reasoningEffort,
    });
  }

  return artifacts;
}

function parseArtifactMetadata(value: string): {
  path?: string;
  title?: string;
  kind?: ChatArtifactKind;
  encoding?: ArtifactContentEncoding;
  storage?: ChatArtifactInput['storage'];
} {
  const metadata: {
    path?: string;
    title?: string;
    kind?: ChatArtifactKind;
    encoding?: ArtifactContentEncoding;
    storage?: ChatArtifactInput['storage'];
  } = {};
  const tokenPattern = /(\w+)=(?:"([^"]+)"|'([^']+)'|([^\s]+))/g;
  let match: RegExpExecArray | null;

  while ((match = tokenPattern.exec(value)) !== null) {
    const key = match[1];
    const tokenValue = match[2] ?? match[3] ?? match[4] ?? '';
    if (key === 'path') metadata.path = tokenValue;
    if (key === 'title') metadata.title = tokenValue;
    if (key === 'kind' && isChatArtifactKind(tokenValue)) metadata.kind = tokenValue;
    if (key === 'encoding' && isArtifactContentEncoding(tokenValue)) {
      metadata.encoding = tokenValue;
    }
    if ((key === 'storage' || key === 'persist') && isArtifactStorage(tokenValue)) {
      metadata.storage = tokenValue;
    }
  }

  return metadata;
}

function isArtifactStorage(value: string): value is NonNullable<ChatArtifactInput['storage']> {
  return value === 'repository' || value === 'session';
}

function isChatArtifactKind(value: string): value is ChatArtifactKind {
  return (
    value === 'markdown' ||
    value === 'mermaid' ||
    value === 'code' ||
    value === 'html' ||
    value === 'docx' ||
    value === 'pptx' ||
    value === 'pdf' ||
    value === 'csv' ||
    value === 'xlsx' ||
    value === 'diagram' ||
    value === 'data' ||
    value === 'text'
  );
}

function isArtifactContentEncoding(value: string): value is ArtifactContentEncoding {
  return value === 'utf8' || value === 'base64' || value === 'file';
}

function inferArtifactKind(relativePath: string): ChatArtifactKind {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'markdown';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.mmd') || lower.endsWith('.mermaid')) return 'mermaid';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.pptx')) return 'pptx';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.json') || lower.endsWith('.yaml')) return 'data';
  if (/\.(ts|tsx|js|jsx|css|sql|py|go|rs|java|cs)$/.test(lower)) return 'code';
  return 'text';
}

function buildDefaultArtifactPath(index: number): string {
  return `artifact-${index + 1}.md`;
}

function buildArtifactTitle(relativePath: string): string {
  const fileName = relativePath.split('/').filter(Boolean).pop() ?? relativePath;
  return fileName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
}

function upsertArtifacts(existing: ChatArtifact[], nextArtifacts: ChatArtifact[]): ChatArtifact[] {
  const byId = new Map(existing.map((artifact) => [artifact.id, artifact]));
  for (const artifact of nextArtifacts) {
    byId.set(artifact.id, artifact);
  }
  return [...byId.values()];
}

function sortArtifactsByUpdatedAt(artifacts: ChatArtifact[]): ChatArtifact[] {
  return [...artifacts].sort((left, right) => {
    const leftTime = Date.parse(left.updatedAt);
    const rightTime = Date.parse(right.updatedAt);
    return rightTime - leftTime;
  });
}

function formatPlanStatus(status: ChatPlanSnapshot['steps'][number]['status']): string {
  switch (status) {
    case 'completed':
      return 'done';
    case 'in_progress':
      return 'doing';
    case 'pending':
    default:
      return 'todo';
  }
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1).trimEnd()}…` : value;
}
