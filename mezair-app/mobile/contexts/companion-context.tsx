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
import { AppState, Linking } from 'react-native';
import { router, type RelativePathString } from 'expo-router';
import type {
  ChatMessage,
  ChatAttachment,
  ChatAttachmentInput,
  ChatFileMentionSearchResult,
  CodexRegisteredSkill,
  MobileApprovalRequest,
  MobileChatThreadSummary,
  MobileOverview,
  MobileStartChatInput,
  MobileStartChatResult,
  MobileWorkspaceSignalDetail,
} from '../../src/shared/types';
import {
  activateConnection,
  canPollCompanion,
  clearConnection,
  fetchOverview,
  fetchChatSkills,
  fetchThreadHistory,
  fetchWorkspaceSignalDetail,
  interruptSession,
  loadConnectionState,
  openDesktop,
  pairWithDesktop,
  prepareChatAttachments,
  parsePairingPayload,
  removeConnection,
  resolveApproval,
  resolveApprovalByKey,
  saveConnection,
  searchChatFileMentions,
  sendThreadMessage,
  startWorkflow as startCompanionWorkflow,
  subscribeToCompanionEvents,
  type CompanionConnection,
} from '@/lib/mezair-api';
import {
  clearLiveActivitySnapshot,
  clearWidgetSnapshot,
  publishLiveActivitySnapshot,
  publishConnectionWidgetSnapshot,
  publishWidgetSnapshot,
  replyToWatchRequest,
  subscribeToWatchRequests,
  type WatchRequestEvent,
} from '@/lib/widget-bridge';
import {
  checkDriveSelection,
  disableDrive,
  subscribeDrive,
  syncDriveWorkspaces,
} from '@/lib/drive-mode-bridge';
import { createRefreshQueue, sessionEnded } from '@/lib/mesh-refresh';
import { useAccountHosts } from '@/hooks/use-account-hosts';
import { startMobileMeshNetworkMonitor } from '@/lib/mesh-network';
import {
  loadCachedOverview,
  loadSelectedWorkspaceId,
  saveCachedOverview,
  saveSelectedWorkspaceId,
} from '@/lib/companion-cache';

interface CompanionContextValue {
  accountHosts: ReturnType<typeof useAccountHosts>;
  connection: CompanionConnection | null;
  connections: CompanionConnection[];
  overview: MobileOverview | null;
  selectedWorkspaceId: string | null;
  usingCachedOverview: boolean;
  hostStatus: 'connecting' | 'connected' | 'unreachable';
  threads: MobileChatThreadSummary[];
  selectedThreadId: string | null;
  loadedThread: { threadId: string; messages: ChatMessage[] } | null;
  loading: boolean;
  live: boolean;
  lastUpdatedAt: string | null;
  error: string | null;
  pendingThreadId: string | null;
  consumePendingThread: () => void;
  pairFromQr: (rawQrPayload: string, deviceName: string) => Promise<void>;
  setManualConnection: (
    connection: Pick<CompanionConnection, 'baseUrl' | 'token' | 'deviceName'> &
      Partial<CompanionConnection>,
  ) => Promise<void>;
  selectHost: (connectionId: string) => Promise<void>;
  forgetHost: (connectionId: string) => Promise<void>;
  disconnect: () => Promise<void>;
  refreshConnections: () => Promise<void>;
  refresh: () => Promise<void>;
  selectWorkspace: (workspaceId: string) => Promise<void>;
  followDesktopWorkspace: () => Promise<void>;
  selectThread: (threadId: string | null) => Promise<void>;
  startWorkflow: (input: MobileStartChatInput) => Promise<MobileStartChatResult | null>;
  sendMessage: (
    threadId: string,
    sessionId: string | undefined,
    input: string | Parameters<typeof sendThreadMessage>[3],
  ) => Promise<void>;
  prepareAttachments: (attachments: ChatAttachmentInput[]) => Promise<ChatAttachment[]>;
  searchFiles: (input: {
    repoIds: string[];
    query?: string;
    limit?: number;
  }) => Promise<ChatFileMentionSearchResult[]>;
  searchSkills: (query?: string) => Promise<CodexRegisteredSkill[]>;
  fetchSignalDetail: (signalId: string) => Promise<MobileWorkspaceSignalDetail | null>;
  resolve: (
    approval: MobileApprovalRequest,
    decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
  ) => Promise<void>;
  interrupt: (sessionId: string) => Promise<void>;
  openOnDesktop: () => Promise<void>;
}

const CompanionContext = createContext<CompanionContextValue | null>(null);

export function CompanionProvider({ children }: { children: ReactNode }) {
  useEffect(subscribeDrive, []);
  const [connection, setConnection] = useState<CompanionConnection | null>(null);
  const [connections, setConnections] = useState<CompanionConnection[]>([]);
  const [overview, setOverview] = useState<MobileOverview | null>(null);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [hostStatus, setHostStatus] = useState<CompanionContextValue['hostStatus']>('connecting');
  const [usingCachedOverview, setUsingCachedOverview] = useState(false);
  const [threads, setThreads] = useState<MobileChatThreadSummary[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [history, setHistory] = useState<{
    connection: CompanionConnection;
    threadId: string;
    messages: ChatMessage[];
  } | null>(null);
  const loadedThread = history?.connection === connection ? history : null;
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [actionError, setError] = useState<string | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const error = overviewError ?? actionError;
  const [pendingThreadId, setPendingThreadId] = useState<string | null>(null);
  const overviewRef = useRef<MobileOverview | null>(null);
  const focusedThread = useRef<string | null>(null);
  const threadRequestIdRef = useRef(0);
  const overviewRequestIdRef = useRef(0);
  const selectedWorkspaceIdRef = useRef<string | null>(null);

  const publishPairedHostSnapshot = useCallback(
    (
      nextConnection: CompanionConnection | null = connection,
      nextConnectionCount = connections.length,
    ) => {
      if (nextConnection || nextConnectionCount > 0) {
        void publishConnectionWidgetSnapshot(nextConnection, nextConnectionCount);
        return;
      }
      void clearWidgetSnapshot();
    },
    [connection, connections.length],
  );

  const queues = useRef<{
    overview: ReturnType<typeof createRefreshQueue>;
    history: ReturnType<typeof createRefreshQueue>;
  } | null>(null);

  const applyOverview = useCallback((nextOverview: MobileOverview, cached = false) => {
    // The last busy poll may have been skipped during reconnect. Fetch the final
    // messages before the refreshed overview retires the active-thread timer.
    if (
      !cached &&
      sessionEnded(focusedThread.current, overviewRef.current?.threads, nextOverview.threads)
    ) {
      void queues.current?.history.refresh();
    }
    overviewRef.current = nextOverview;
    setOverview(nextOverview);
    setThreads(nextOverview.threads);
    setLastUpdatedAt(nextOverview.generatedAt);
    setUsingCachedOverview(cached);
    if (!cached) {
      setHostStatus('connected');
      setOverviewError(null);
    }
    void publishWidgetSnapshot(nextOverview);
    void publishLiveActivitySnapshot(nextOverview);
  }, []);

  const lastDriveRoster = useRef<string | null>(null);
  const refresh = useCallback(
    async (workspaceIdOverride?: string | null) => {
      const workspaceId =
        workspaceIdOverride === undefined ? selectedWorkspaceIdRef.current : workspaceIdOverride;
      const requestId = ++overviewRequestIdRef.current;
      if (!connection) {
        overviewRef.current = null;
        setOverview(null);
        setThreads([]);
        setLoading(false);
        setLive(false);
        publishPairedHostSnapshot(null, connections.length);
        void clearLiveActivitySnapshot();
        return;
      }

      try {
        const nextOverview = await fetchOverview(connection, workspaceId);
        if (requestId !== overviewRequestIdRef.current) return;
        const ids = nextOverview.workspaces.map((workspace) => workspace.id).sort();
        const roster = JSON.stringify([connection.id, ids]);
        if (lastDriveRoster.current !== roster) {
          lastDriveRoster.current = roster;
          void syncDriveWorkspaces(connection, ids).catch(() => {
            if (lastDriveRoster.current === roster) lastDriveRoster.current = null;
          });
        }
        applyOverview(nextOverview);
        void saveCachedOverview(connection.id, nextOverview);
      } catch (err) {
        if (requestId !== overviewRequestIdRef.current) return;
        setHostStatus('unreachable');
        setOverviewError(err instanceof Error ? err.message : 'Unable to reach Mezair on your Mac.');
        if (!overviewRef.current) {
          const cached = await loadCachedOverview(connection.id);
          if (requestId !== overviewRequestIdRef.current) return;
          if (cached) applyOverview(cached, true);
        }
        publishPairedHostSnapshot(connection, connections.length);
      } finally {
        if (requestId === overviewRequestIdRef.current) setLoading(false);
      }
    },
    [applyOverview, connection, connections.length, publishPairedHostSnapshot],
  );

  useEffect(() => {
    if (!connection) {
      void refresh();
      selectedWorkspaceIdRef.current = null;
      setSelectedWorkspaceId(null);
      return;
    }
    let cancelled = false;
    void loadSelectedWorkspaceId(connection.id)
      .catch(() => null)
      .then((workspaceId) => {
        if (cancelled) return;
        void checkDriveSelection(connection).catch(() => undefined);
        selectedWorkspaceIdRef.current = workspaceId;
        setSelectedWorkspaceId(workspaceId);
        void refresh(workspaceId);
      });
    return () => {
      cancelled = true;
      overviewRequestIdRef.current++;
      threadRequestIdRef.current++;
    };
  }, [connection, refresh]);

  const selectWorkspace = useCallback(
    async (workspaceId: string) => {
      if (!connection) return;
      setLoading(true);
      setError(null);
      selectedWorkspaceIdRef.current = workspaceId;
      setSelectedWorkspaceId(workspaceId);
      await Promise.all([
        saveSelectedWorkspaceId(connection.id, workspaceId).catch((err: unknown) => {
          setError(err instanceof Error ? err.message : 'Failed to remember workspace selection.');
        }),
        refresh(workspaceId),
      ]);
    },
    [connection, refresh],
  );

  const followDesktopWorkspace = useCallback(async () => {
    if (!connection) return;
    setLoading(true);
    setError(null);
    selectedWorkspaceIdRef.current = null;
    setSelectedWorkspaceId(null);
    await Promise.all([
      saveSelectedWorkspaceId(connection.id, null).catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Failed to remember workspace selection.');
      }),
      refresh(null),
    ]);
  }, [connection, refresh]);

  useEffect(() => {
    let cancelled = false;
    loadConnectionState()
      .then((state) => {
        if (cancelled) return;
        const activeConnection =
          state.connections.find((candidate) => candidate.id === state.activeConnectionId) ?? null;
        setConnections(state.connections);
        setConnection(activeConnection);
        if (state.connections.length > 0) {
          void publishConnectionWidgetSnapshot(activeConnection, state.connections.length);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load pairings.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  useEffect(() => {
    if (connection?.authMode !== 'account') return;
    return startMobileMeshNetworkMonitor();
  }, [connection?.authMode]);

  const resetHostState = useCallback(
    async (nextConnection: CompanionConnection | null, nextConnectionCount: number) => {
      overviewRequestIdRef.current++;
      overviewRef.current = null;
      lastDriveRoster.current = null;
      setError(null);
      setOverviewError(null);
      setHostStatus('connecting');
      setUsingCachedOverview(false);
      setOverview(null);
      setThreads([]);
      focusedThread.current = null;
      threadRequestIdRef.current++;
      setSelectedThreadId(null);
      setHistory(null);
      setLastUpdatedAt(null);
      setLive(false);
      if (nextConnection || nextConnectionCount > 0) {
        await publishConnectionWidgetSnapshot(nextConnection, nextConnectionCount);
      } else {
        await clearWidgetSnapshot();
      }
      await clearLiveActivitySnapshot();
    },
    [],
  );

  const pairFromQr = useCallback(
    async (rawQrPayload: string, deviceName: string) => {
      setLoading(true);
      setError(null);
      try {
        const payload = parsePairingPayload(rawQrPayload);
        await disableDrive();
        await pairWithDesktop(payload, deviceName);
        const state = await loadConnectionState();
        const nextConnection =
          state.connections.find((candidate) => candidate.id === state.activeConnectionId) ?? null;
        setConnections(state.connections);
        setConnection(nextConnection);
        await resetHostState(nextConnection, state.connections.length);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Pairing failed.');
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [resetHostState],
  );

  const setManualConnection = useCallback(
    async (
      nextConnection: Pick<CompanionConnection, 'baseUrl' | 'token' | 'deviceName'> &
        Partial<CompanionConnection>,
    ) => {
      await disableDrive();
      await saveConnection(nextConnection);
      const state = await loadConnectionState();
      const activeConnection =
        state.connections.find((candidate) => candidate.id === state.activeConnectionId) ?? null;
      setConnections(state.connections);
      setConnection(activeConnection);
      await resetHostState(activeConnection, state.connections.length);
    },
    [resetHostState],
  );

  const refreshConnections = useCallback(async (signal?: AbortSignal) => {
    const state = await loadConnectionState();
    if (signal?.aborted) return;
    const activeConnection =
      state.connections.find((candidate) => candidate.id === state.activeConnectionId) ?? null;
    const changed = activeConnection?.id !== connection?.id;
    if (changed) await disableDrive();
    // Sign-out and newer discovery attempts cancel the old host list, even during Drive cleanup.
    if (signal?.aborted) return;
    setConnections(state.connections);
    setConnection((current) =>
      current !== null &&
      activeConnection !== null &&
      sameConnectionRoute(current, activeConnection)
        ? current
        : activeConnection,
    );
    if (changed) {
      await resetHostState(activeConnection, state.connections.length);
    } else {
      await publishConnectionWidgetSnapshot(activeConnection, state.connections.length);
    }
  }, [connection?.id, resetHostState]);

  const accountHosts = useAccountHosts(
    Boolean(connection) && hostStatus === 'connected',
    refreshConnections,
  );

  const selectHost = useCallback(
    async (connectionId: string) => {
      await disableDrive();
      const nextConnection = await activateConnection(connectionId);
      const state = await loadConnectionState();
      setConnections(state.connections);
      setConnection(nextConnection);
      await resetHostState(nextConnection, state.connections.length);
    },
    [resetHostState],
  );

  const forgetHost = useCallback(
    async (connectionId: string) => {
      if (connection?.id === connectionId) await disableDrive();
      const nextState = await removeConnection(connectionId);
      const activeConnection =
        nextState.connections.find((candidate) => candidate.id === nextState.activeConnectionId) ??
        null;
      setConnections(nextState.connections);
      setConnection(activeConnection);
      if (connection?.id === connectionId)
        await resetHostState(activeConnection, nextState.connections.length);
    },
    [connection?.id, resetHostState],
  );

  const disconnect = useCallback(async () => {
    await disableDrive();
    await clearConnection();
    const state = await loadConnectionState();
    const activeConnection =
      state.connections.find((candidate) => candidate.id === state.activeConnectionId) ?? null;
    setConnections(state.connections);
    setConnection(activeConnection);
    await resetHostState(activeConnection, state.connections.length);
  }, [resetHostState]);

  const selectThread = useCallback(
    async (threadId: string | null) => {
      const requestId = ++threadRequestIdRef.current;
      focusedThread.current = threadId;
      setSelectedThreadId(threadId);
      // Blur releases demand and fences in-flight reads without erasing the transcript.
      if (!connection || !threadId) return;
      setError(null);
      try {
        const messages = await fetchThreadHistory(connection, threadId);
        if (requestId === threadRequestIdRef.current) {
          setHistory((previous) =>
            previous?.connection === connection &&
            previous.threadId === threadId &&
            previous.messages === messages
              ? previous
              : { connection, threadId, messages },
          );
        }
      } catch (err) {
        if (requestId !== threadRequestIdRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load chat history.');
      }
    },
    [connection],
  );

  const startWorkflow = useCallback(
    async (input: MobileStartChatInput): Promise<MobileStartChatResult | null> => {
      if (!connection) return null;
      setLoading(true);
      setError(null);
      try {
        const result = await startCompanionWorkflow(connection, input);
        await Promise.all([
          refresh(),
          focusedThread.current === result.thread.id && selectThread(result.thread.id),
        ]);
        return result;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to start remote workflow.');
        return null;
      } finally {
        setLoading(false);
      }
    },
    [connection, refresh, selectThread],
  );

  useEffect(() => {
    if (!connection) return;

    const handleUrl = (url: string | null) => {
      const action = parseCompanionUrl(url);
      if (!action) return;
      if (action.type === 'workflow') {
        void startWorkflow({
          actionId: action.actionId,
          workspaceId: action.workspaceId ?? selectedWorkspaceId ?? undefined,
        });
        return;
      }
      if (action.type === 'thread') {
        setPendingThreadId(action.threadId);
        return;
      }
      router.navigate(action.route);
    };

    void Linking.getInitialURL().then(handleUrl);
    const subscription = Linking.addEventListener('url', (event) => handleUrl(event.url));
    return () => subscription.remove();
  }, [connection, selectedWorkspaceId, startWorkflow]);

  const health = overview?.workflow?.health;
  const intervalMs = health === 'busy' || health === 'needs-approval' ? 2_500 : 12_000;
  const activeThreadSession = threads.find(
    (thread) => thread.id === selectedThreadId,
  )?.activeSessionId;

  useEffect(() => {
    if (!connection) {
      setLive(false);
      return;
    }
    const overview = createRefreshQueue(() => refresh());
    const history = createRefreshQueue(async () => {
      if (focusedThread.current) await selectThread(focusedThread.current);
    });
    queues.current = { overview, history };
    const unsubscribe = subscribeToCompanionEvents(
      connection,
      (event) => {
        setLive(true);
        if (event.event?.eventKind === 'activity') {
          overview.activity();
          history.activity();
        } else if (event.type !== 'ready' && event.type !== 'heartbeat') {
          void overview.refresh();
          void history.refresh();
        }
      },
      () => {
        setLive(false);
        // QR hosts still poll over REST when their optional event stream closes.
        if (connection.authMode === 'account') setHostStatus('unreachable');
      },
    );
    return () => {
      queues.current = null;
      overview.dispose();
      history.dispose();
      unsubscribe();
    };
  }, [connection, refresh, selectThread]);

  useEffect(() => {
    if (!connection) return;
    const timer = setInterval(() => {
      if (canPollCompanion(connection)) void queues.current?.overview.refresh(true);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [connection, intervalMs]);

  useEffect(() => {
    if (!connection || !activeThreadSession) return;
    const timer = setInterval(() => {
      if (canPollCompanion(connection)) void queues.current?.history.refresh(true);
    }, 2_000);
    return () => clearInterval(timer);
  }, [activeThreadSession, connection]);

  const handleWatchRequest = useCallback(
    async (event: WatchRequestEvent) => {
      if (!connection) {
        await replyToWatchRequest(event.requestId, null);
        return;
      }

      try {
        const message = event.message ?? {};
        if (message.type === 'resolveApproval') {
          const sessionId = stringValue(message.sessionId);
          const requestKey = stringValue(message.requestKey);
          const decision = watchDecision(message.decision);
          if (sessionId && requestKey && decision) {
            await resolveApprovalByKey(connection, sessionId, requestKey, decision);
          }
        } else if (message.type === 'sendMessage') {
          const threadId = stringValue(message.threadId);
          const text = stringValue(message.message);
          if (threadId && text) {
            await sendThreadMessage(
              connection,
              threadId,
              stringValue(message.activeSessionId),
              text,
            );
          }
        } else if (message.type === 'interrupt') {
          const sessionId = stringValue(message.sessionId);
          if (sessionId) await interruptSession(connection, sessionId);
        }

        const requestedWorkspaceId = selectedWorkspaceIdRef.current;
        const nextOverview = await fetchOverview(connection, requestedWorkspaceId);
        if (requestedWorkspaceId === selectedWorkspaceIdRef.current) applyOverview(nextOverview);
        await replyToWatchRequest(event.requestId, nextOverview);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Watch relay failed.');
        await replyToWatchRequest(event.requestId, overviewRef.current);
      }
    },
    [applyOverview, connection],
  );

  useEffect(() => {
    if (!connection) return;
    return subscribeToWatchRequests(handleWatchRequest);
  }, [connection, handleWatchRequest]);

  const sendMessage = useCallback(
    async (
      threadId: string,
      sessionId: string | undefined,
      input: string | Parameters<typeof sendThreadMessage>[3],
    ) => {
      if (!connection) return;
      setError(null);
      try {
        await sendThreadMessage(connection, threadId, sessionId, input);
        await Promise.all([
          refresh(),
          focusedThread.current === threadId && selectThread(threadId),
        ]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to send message.');
        throw err;
      }
    },
    [connection, refresh, selectThread],
  );

  const prepareAttachments = useCallback(
    async (attachments: ChatAttachmentInput[]): Promise<ChatAttachment[]> => {
      if (!connection) return [];
      return prepareChatAttachments(connection, attachments);
    },
    [connection],
  );

  const searchFiles = useCallback(
    async (input: {
      repoIds: string[];
      query?: string;
      limit?: number;
    }): Promise<ChatFileMentionSearchResult[]> => {
      if (!connection) return [];
      return searchChatFileMentions(connection, input);
    },
    [connection],
  );

  const searchSkills = useCallback(
    async (query = ''): Promise<CodexRegisteredSkill[]> => {
      if (!connection) return [];
      return fetchChatSkills(connection, query);
    },
    [connection],
  );

  const fetchSignalDetail = useCallback(
    async (signalId: string): Promise<MobileWorkspaceSignalDetail | null> => {
      if (!connection) return null;
      try {
        return await fetchWorkspaceSignalDetail(connection, signalId);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load signal detail.');
        return null;
      }
    },
    [connection],
  );

  const resolve = useCallback(
    async (
      approval: MobileApprovalRequest,
      decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
    ) => {
      if (!connection) return;
      await resolveApproval(connection, approval, decision);
      await refresh();
    },
    [connection, refresh],
  );

  const interrupt = useCallback(
    async (sessionId: string) => {
      if (!connection) return;
      await interruptSession(connection, sessionId);
      await refresh();
    },
    [connection, refresh],
  );

  const openOnDesktop = useCallback(async () => {
    if (!connection) return;
    await openDesktop(connection);
  }, [connection]);

  const consumePendingThread = useCallback(() => setPendingThreadId(null), []);

  const value = useMemo(
    () => ({
      accountHosts,
      connection,
      connections,
      overview,
      selectedWorkspaceId,
      usingCachedOverview,
      hostStatus,
      threads,
      selectedThreadId,
      loadedThread,
      loading,
      live,
      lastUpdatedAt,
      error,
      pendingThreadId,
      consumePendingThread,
      pairFromQr,
      setManualConnection,
      selectHost,
      forgetHost,
      disconnect,
      refreshConnections,
      refresh,
      selectWorkspace,
      followDesktopWorkspace,
      selectThread,
      startWorkflow,
      sendMessage,
      prepareAttachments,
      searchFiles,
      searchSkills,
      fetchSignalDetail,
      resolve,
      interrupt,
      openOnDesktop,
    }),
    [
      accountHosts,
      connection,
      connections,
      consumePendingThread,
      disconnect,
      error,
      fetchSignalDetail,
      interrupt,
      lastUpdatedAt,
      live,
      loading,
      openOnDesktop,
      overview,
      pendingThreadId,
      selectedWorkspaceId,
      usingCachedOverview,
      hostStatus,
      pairFromQr,
      refresh,
      resolve,
      forgetHost,
      refreshConnections,
      followDesktopWorkspace,
      selectThread,
      selectHost,
      selectWorkspace,
      loadedThread,
      selectedThreadId,
      sendMessage,
      prepareAttachments,
      searchFiles,
      searchSkills,
      setManualConnection,
      startWorkflow,
      threads,
    ],
  );

  return <CompanionContext.Provider value={value}>{children}</CompanionContext.Provider>;
}

function sameConnectionRoute(left: CompanionConnection, right: CompanionConnection): boolean {
  return (
    left.id === right.id &&
    left.baseUrl === right.baseUrl &&
    left.token === right.token &&
    left.deviceName === right.deviceName &&
    left.authMode === right.authMode &&
    left.enrollmentId === right.enrollmentId &&
    left.requiresHostApproval === right.requiresHostApproval
  );
}

export function useCompanion(): CompanionContextValue {
  const value = useContext(CompanionContext);
  if (!value) throw new Error('useCompanion must be used inside CompanionProvider');
  return value;
}

function parseCompanionUrl(url: string | null):
  | { type: 'workflow'; actionId: string; workspaceId?: string }
  | { type: 'thread'; threadId: string }
  | {
      type: 'route';
      route: RelativePathString | '/(tabs)' | '/(tabs)/approvals' | '/(tabs)/settings';
    }
  | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const parts = [parsed.hostname, ...parsed.pathname.split('/').filter(Boolean)].filter(Boolean);
    if (parts[0] === 'workflow' && parts[1]) {
      return {
        type: 'workflow',
        actionId: parts[1],
        workspaceId: parsed.searchParams.get('workspaceId') ?? undefined,
      };
    }
    if (parts[0] === 'approvals') return { type: 'route', route: '/(tabs)/approvals' };
    if (parts[0] === 'chats' && parts[1]) {
      return { type: 'thread', threadId: parts[1] };
    }
    if (parts[0] === 'chats')
      return { type: 'route', route: '/(tabs)/chats' as RelativePathString };
    if (parts[0] === 'health' && parts[1]) {
      return {
        type: 'route',
        route: `/(tabs)/health/${encodeURIComponent(parts[1])}` as RelativePathString,
      };
    }
    if (parts[0] === 'settings') return { type: 'route', route: '/(tabs)/settings' };
    if (parts[0] === 'work')
      return {
        type: 'route',
        route: '/(tabs)',
      };
    return null;
  } catch {
    return null;
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function watchDecision(
  value: unknown,
): 'accept' | 'acceptForSession' | 'decline' | 'cancel' | undefined {
  return value === 'accept' ||
    value === 'acceptForSession' ||
    value === 'decline' ||
    value === 'cancel'
    ? value
    : undefined;
}
