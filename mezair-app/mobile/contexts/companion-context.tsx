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
import { threadHref } from '@/lib/routes';
import { createAlertFeed } from '@/lib/companion-alerts';
import {
  Alert,
  AppState,
  Linking,
  NativeEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import { router, type RelativePathString } from 'expo-router';
import type {
  ChatMessage,
  ChatFileMentionSearchResult,
  CodexRegisteredSkill,
  MobileApprovalRequest,
  MobileChatAnswer,
  MobileChatThreadSummary,
  MobileOverview,
  MobileStartChatInput,
  MobileStartChatResult,
  MobileWorkspaceSignalDetail,
} from '../../src/shared/types';
import {
  activateConnection,
  answerQuestion,
  canPollCompanion,
  clearConnection,
  computerLabel,
  fetchOverview,
  fetchChatSkills,
  fetchThreadHistory,
  fetchWorkspaceSignalDetail,
  interruptSession,
  loadConnectionState,
  openDesktop,
  pairWithDesktop,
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
  connectDrive,
} from '@/lib/drive-mode-bridge';
import { createRefreshQueue, sessionEnded } from '@/lib/mesh-refresh';
import { shareStructure } from '@/lib/structural-share';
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
  loading: boolean;
  error: string | null;
  threadError: string | null;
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
  refreshProviders: () => Promise<void>;
  selectWorkspace: (workspaceId: string) => Promise<void>;
  followDesktopWorkspace: () => Promise<void>;
  selectThread: (threadId: string | null) => Promise<void>;
  /** Start or continue a thread. Rejects with the host's reason, for the caller to show. */
  startWorkflow: (input: MobileStartChatInput) => Promise<MobileStartChatResult>;
  sendMessage: (
    threadId: string,
    sessionId: string | undefined,
    input: string | Parameters<typeof sendThreadMessage>[3],
  ) => ReturnType<typeof sendThreadMessage>;
  searchFiles: (input: {
    repoIds: string[];
    query?: string;
    limit?: number;
  }) => Promise<ChatFileMentionSearchResult[]>;
  searchSkills: (query?: string) => Promise<CodexRegisteredSkill[]>;
  fetchSignalDetail: (signalId: string) => Promise<MobileWorkspaceSignalDetail | null>;
  answer: (input: MobileChatAnswer) => Promise<void>;
  resolve: (
    approval: MobileApprovalRequest,
    decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
  ) => Promise<void>;
  interrupt: (sessionId: string) => Promise<void>;
  openOnDesktop: () => Promise<void>;
}

const CompanionContext = createContext<CompanionContextValue | null>(null);

type ThreadHistory = { threadId: string; messages: ChatMessage[] } | null;
/** Separate because messages stream every couple of seconds and only the thread shows them. */
const ThreadHistoryContext = createContext<ThreadHistory>(null);

/** Widgets read the snapshot's age, so an unchanged one is still republished occasionally. */
const PUBLISH_UNCHANGED_AFTER_MS = 60_000;
const SAVE_CACHE_AFTER_MS = 5_000;

export function CompanionProvider({ children }: { children: ReactNode }) {
  useEffect(subscribeDrive, []);
  const [connection, setConnection] = useState<CompanionConnection | null>(null);
  const [connections, setConnections] = useState<CompanionConnection[]>([]);
  const [overview, setOverview] = useState<MobileOverview | null>(null);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [hostStatus, setHostStatus] = useState<CompanionContextValue['hostStatus']>('connecting');
  const [usingCachedOverview, setUsingCachedOverview] = useState(false);
  const threads = overview?.threads ?? NO_THREADS;
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [history, setHistory] = useState<{
    connection: CompanionConnection;
    threadId: string;
    messages: ChatMessage[];
  } | null>(null);
  const loadedThread = history?.connection === connection ? history : null;
  const [loading, setLoading] = useState(true);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [actionError, setError] = useState<string | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const error = overviewError ?? actionError;
  const [pendingThreadId, setPendingThreadId] = useState<string | null>(null);
  const overviewRef = useRef<MobileOverview | null>(null);
  const focusedThread = useRef<string | null>(null);
  const threadRequestIdRef = useRef(0);
  const publishedAt = useRef(0);
  const launchUrlHandled = useRef(false);
  const cacheWrite = useRef<{
    timer: ReturnType<typeof setTimeout>;
    connectionId: string;
  } | null>(null);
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

  const flushCache = useCallback(() => {
    const pending = cacheWrite.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    cacheWrite.current = null;
    if (overviewRef.current) void saveCachedOverview(pending.connectionId, overviewRef.current);
  }, []);

  const [alerts] = useState(createAlertFeed);
  const applyOverview = useCallback((incoming: MobileOverview, cached = false) => {
    const previous = overviewRef.current;
    // The timestamp changes on every read, so compare without it.
    const shared = shareStructure(previous, {
      ...incoming,
      generatedAt: previous?.generatedAt ?? incoming.generatedAt,
    });
    const changed = shared !== previous;
    const nextOverview = changed ? { ...shared, generatedAt: incoming.generatedAt } : shared;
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
    setUsingCachedOverview(cached);
    if (!cached) {
      setHostStatus('connected');
      setOverviewError(null);
    }
    if (changed || Date.now() - publishedAt.current > PUBLISH_UNCHANGED_AFTER_MS) {
      publishedAt.current = Date.now();
      const snapshot = { ...nextOverview, generatedAt: incoming.generatedAt };
      void publishWidgetSnapshot(snapshot);
      void publishLiveActivitySnapshot(snapshot);
    }
    return changed;
  }, []);

  const lastDriveRoster = useRef<string | null>(null);
  const refresh = useCallback(
    async (workspaceIdOverride?: string | null, refreshProviders = false) => {
      const workspaceId =
        workspaceIdOverride === undefined ? selectedWorkspaceIdRef.current : workspaceIdOverride;
      const requestId = ++overviewRequestIdRef.current;
      if (!connection) {
        overviewRef.current = null;
        setOverview(null);
        setLoading(false);
        publishPairedHostSnapshot(null, connections.length);
        void clearLiveActivitySnapshot();
        return;
      }

      try {
        const nextOverview = await fetchOverview(connection, workspaceId, refreshProviders);
        if (requestId !== overviewRequestIdRef.current) return;
        const roster = JSON.stringify([
          connection.id,
          nextOverview.workspaces.map(({ id, name }) => [id, name]),
        ]);
        if (lastDriveRoster.current !== roster) {
          lastDriveRoster.current = roster;
          void connectDrive(connection, nextOverview.workspaces).catch(() => {
            if (lastDriveRoster.current === roster) lastDriveRoster.current = null;
          });
        }
        if (Platform.OS === 'ios') {
          const visible = AppState.currentState === 'active' ? focusedThread.current : null;
          for (const alert of alerts(connection.id, nextOverview, visible))
            NativeModules.MezairWidgetBridge?.alert?.(alert);
        }
        if (applyOverview(nextOverview) && !cacheWrite.current) {
          cacheWrite.current = {
            connectionId: connection.id,
            timer: setTimeout(flushCache, SAVE_CACHE_AFTER_MS),
          };
        }
      } catch (err) {
        if (requestId !== overviewRequestIdRef.current) return;
        setHostStatus('unreachable');
        setOverviewError(
          err instanceof Error ? err.message : 'Unable to reach Mezair on your Mac.',
        );
        if (!overviewRef.current) {
          const cached = await loadCachedOverview(connection.id);
          if (requestId !== overviewRequestIdRef.current) return;
          if (cached) applyOverview(cached, true);
        }
        // That replaced the full widget, so publish the next good overview even if unchanged.
        publishedAt.current = 0;
        publishPairedHostSnapshot(connection, connections.length);
      } finally {
        if (requestId === overviewRequestIdRef.current) setLoading(false);
      }
    },
    [alerts, applyOverview, connection, connections.length, flushCache, publishPairedHostSnapshot],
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
          if (selectedWorkspaceIdRef.current === workspaceId)
            setError(
              err instanceof Error ? err.message : 'Failed to remember workspace selection.',
            );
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
        if (selectedWorkspaceIdRef.current === null)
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
      else flushCache();
    });
    return () => subscription.remove();
  }, [flushCache, refresh]);

  useEffect(() => {
    if (connection?.authMode !== 'account') return;
    return startMobileMeshNetworkMonitor();
  }, [connection?.authMode]);

  const resetHostState = useCallback(
    async (nextConnection: CompanionConnection | null, nextConnectionCount: number) => {
      overviewRequestIdRef.current++;
      // Save the old host's snapshot before its overview is cleared.
      flushCache();
      overviewRef.current = null;
      publishedAt.current = 0;
      lastDriveRoster.current = null;
      setError(null);
      setOverviewError(null);
      setHostStatus('connecting');
      setUsingCachedOverview(false);
      setOverview(null);
      focusedThread.current = null;
      threadRequestIdRef.current++;
      setSelectedThreadId(null);
      setThreadError(null);
      setHistory(null);
      if (nextConnection || nextConnectionCount > 0) {
        await publishConnectionWidgetSnapshot(nextConnection, nextConnectionCount);
      } else {
        await clearWidgetSnapshot();
      }
      await clearLiveActivitySnapshot();
    },
    [flushCache],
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

  const refreshConnections = useCallback(
    async (signal?: AbortSignal) => {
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
    },
    [connection?.id, resetHostState],
  );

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
      if (focusedThread.current !== threadId) setThreadError(null);
      focusedThread.current = threadId;
      setSelectedThreadId(threadId);
      // Blur releases demand and fences in-flight reads without erasing the transcript.
      if (!connection || !threadId) return;
      try {
        const messages = await fetchThreadHistory(connection, threadId);
        if (requestId === threadRequestIdRef.current) {
          setThreadError(null);
          setHistory((previous) => {
            if (previous?.connection !== connection || previous.threadId !== threadId)
              return { connection, threadId, messages };
            const shared = shareStructure(previous.messages, messages);
            return shared === previous.messages ? previous : { ...previous, messages: shared };
          });
        }
      } catch (err) {
        if (requestId !== threadRequestIdRef.current) return;
        setThreadError(
          err instanceof Error && err.message.includes('machine-history-too-large')
            ? 'This conversation is too large to load here. Open it on your Mac.'
            : 'Couldn’t load messages from your Mac.',
        );
      }
    },
    [connection],
  );

  const hasOverview = !!overview;
  useEffect(() => {
    const bridge = NativeModules.MezairWidgetBridge;
    if (
      Platform.OS !== 'ios' ||
      !connection ||
      !bridge?.takeAction ||
      !hasOverview ||
      usingCachedOverview
    )
      return;
    const consume = async () => {
      const action = await bridge.takeAction();
      if (
        !action ||
        connectionIdRef.current !== connection.id ||
        (action.host && action.host !== connection.id)
      )
        return;
      const { route, thread } = action;
      const threads = overviewRef.current?.threads ?? [];
      const id = route === 'resume' ? threads.find((t) => !t.external)?.id : thread;
      if (id && threads.some((t) => t.id === id)) {
        router.navigate(threadHref(id));
        return;
      }
      if (route === 'new-task') router.navigate('/new-task');
      else if (route === 'preview') router.navigate('/preview' as RelativePathString);
      else if (route === 'approvals') router.navigate('/(tabs)/approvals');
      else if (route === 'chats' || route === 'resume') router.navigate('/(tabs)/chats');
      else if (route === 'settings') router.navigate('/(tabs)/settings');
      else if (route === 'work') router.navigate('/(tabs)');
    };
    const sub = new NativeEventEmitter(bridge).addListener('MezairOpen', consume);
    void consume();
    return () => sub.remove();
  }, [connection, hasOverview, usingCachedOverview]);

  const connectionIdRef = useRef<string | null>(null);
  useEffect(() => {
    connectionIdRef.current = connection?.id ?? null;
  }, [connection?.id]);

  const startWorkflow = useCallback(
    async (input: MobileStartChatInput): Promise<MobileStartChatResult> => {
      if (!connection) throw new Error('Connect to your computer first.');
      setError(null);
      const result = await startCompanionWorkflow(connection, input, async (challenge) => {
        if (connectionIdRef.current !== connection.id || AppState.currentState !== 'active')
          return false;
        const current = overviewRef.current;
        const provider = current?.providers?.find((item) => item.id === challenge.provider)?.label;
        const repo = current?.activeWorkspace?.repos.find(
          (item) => item.id === challenge.repoId,
        )?.name;
        const folder =
          repo && repo !== challenge.checkout
            ? `${repo} (${challenge.checkout})`
            : challenge.checkout;
        const details =
          challenge.provider === 'muse'
            ? 'Muse Code can load rules, skills, hooks and MCP servers for this checkout. Hooks can run code. This grants access for this chat using your Muse subscription.'
            : `Codex can save trust for ${challenge.project ? 'the parent project “' + challenge.project + '”' : 'this project'}. Project configuration, hooks and tool servers can run code.`;
        const title = `Trust this folder for ${provider ?? (challenge.provider === 'muse' ? 'Muse Code' : 'Codex')}?`;
        const message = `${folder} on ${computerLabel(connection)}\n\n${details}\n\nContinue only if you trust this source.`;
        const accepted =
          Platform.OS === 'web'
            ? globalThis.confirm?.(`${title}\n\n${message}`) === true
            : await new Promise<boolean>((resolve) =>
                Alert.alert(
                  title,
                  message,
                  [
                    { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
                    { text: 'Trust and continue', onPress: () => resolve(true) },
                  ],
                  { cancelable: true, onDismiss: () => resolve(false) },
                ),
              );
        return (
          accepted &&
          connectionIdRef.current === connection.id &&
          AppState.currentState === 'active'
        );
      });
      // The user may have switched to another computer while this one was answering.
      if (connectionIdRef.current !== connection.id) return result;
      // Show the thread at once instead of holding navigation for another round trip.
      const current = overviewRef.current;
      if (current) {
        const next = {
          ...current,
          threads: [
            result.thread,
            ...current.threads.filter((thread) => thread.id !== result.thread.id),
          ],
        };
        overviewRef.current = next;
        setOverview(next);
      }
      void refresh();
      if (focusedThread.current === result.thread.id) await selectThread(result.thread.id);
      return result;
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
        })
          .then((result) => setPendingThreadId(result.thread.id))
          .catch((err: unknown) =>
            setError(err instanceof Error ? err.message : 'Failed to start the task.'),
          );
        return;
      }
      if (action.type === 'thread') {
        setPendingThreadId(action.threadId);
        return;
      }
      router.navigate(action.route);
    };

    // This effect reruns when the workspace changes; the launch link must only act once.
    if (!launchUrlHandled.current) {
      launchUrlHandled.current = true;
      void Linking.getInitialURL().then(handleUrl);
    }
    const subscription = Linking.addEventListener('url', (event) => handleUrl(event.url));
    return () => subscription.remove();
  }, [connection, selectedWorkspaceId, startWorkflow]);

  const health = overview?.workflow?.health;
  const intervalMs = health === 'busy' || health === 'needs-approval' ? 2_500 : 12_000;
  const activeThreadSession = threads.find(
    (thread) => thread.id === selectedThreadId,
  )?.activeSessionId;

  useEffect(() => {
    if (!connection) return;
    const overview = createRefreshQueue(() => refresh());
    const history = createRefreshQueue(async () => {
      if (focusedThread.current) await selectThread(focusedThread.current);
    });
    queues.current = { overview, history };
    const unsubscribe = subscribeToCompanionEvents(
      connection,
      (event) => {
        if (event.event?.eventKind === 'activity') {
          overview.activity();
          history.activity();
        } else if (event.type !== 'ready' && event.type !== 'heartbeat') {
          void overview.refresh();
          void history.refresh();
        }
      },
      () => {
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

  /** Rejects with the host's reason; the thread shows it beside the message. */
  const sendMessage = useCallback(
    async (
      threadId: string,
      sessionId: string | undefined,
      input: string | Parameters<typeof sendThreadMessage>[3],
    ) => {
      if (!connection) throw new Error('Connect to your computer first.');
      setError(null);
      let queuedRequestId;
      try {
        queuedRequestId = await sendThreadMessage(connection, threadId, sessionId, input);
      } finally {
        // A stale steer can require a fresh continuation on the next deliberate retry.
        if (connectionIdRef.current === connection.id) void refresh();
      }
      if (connectionIdRef.current === connection.id && focusedThread.current === threadId)
        await selectThread(threadId);
      return queuedRequestId;
    },
    [connection, refresh, selectThread],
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

  const answer = useCallback(
    async (input: MobileChatAnswer) => {
      if (!connection || connectionIdRef.current !== connection.id)
        throw new Error('Connect to your computer first.');
      await answerQuestion(connection, input);
      if (connectionIdRef.current === connection.id) await refresh();
    },
    [connection, refresh],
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
      loading,
      error,
      threadError,
      pendingThreadId,
      consumePendingThread,
      pairFromQr,
      setManualConnection,
      selectHost,
      forgetHost,
      disconnect,
      refreshConnections,
      refresh,
      refreshProviders: () => refresh(undefined, true),
      selectWorkspace,
      followDesktopWorkspace,
      selectThread,
      startWorkflow,
      sendMessage,
      searchFiles,
      searchSkills,
      fetchSignalDetail,
      resolve,
      answer,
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
      threadError,
      fetchSignalDetail,
      interrupt,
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
      answer,
      forgetHost,
      refreshConnections,
      followDesktopWorkspace,
      selectThread,
      selectHost,
      selectWorkspace,
      sendMessage,
      searchFiles,
      searchSkills,
      setManualConnection,
      startWorkflow,
      threads,
    ],
  );

  return (
    <CompanionContext.Provider value={value}>
      <ThreadHistoryContext.Provider value={loadedThread}>{children}</ThreadHistoryContext.Provider>
    </CompanionContext.Provider>
  );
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

/** The open thread's transcript, or null until it loads. Updates independently. */
export function useThreadHistory(threadId: string): ChatMessage[] | null {
  const history = useContext(ThreadHistoryContext);
  return history?.threadId === threadId ? history.messages : null;
}

const NO_THREADS: MobileChatThreadSummary[] = [];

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
