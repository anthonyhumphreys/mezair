import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import * as Haptics from 'expo-haptics';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  useWindowDimensions,
  type ListRenderItem,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ChatActivityGroup } from '@/components/chat-activity-group';
import { ChatComposer } from '@/components/chat-composer';
import { MessageBubble, OptimisticBubble } from '@/components/chat-messages';
import { ChatSettingsPicker } from '@/components/chat-settings';
import {
  ActionButton,
  EmptyState,
  companionColors as colors,
  screenStyle,
  subtleStyle,
} from '@/components/companion-ui';
import { ModelRejectedError } from '@/lib/mezair-api';
import { WorkspaceTrustCancelled } from '@/lib/workspace-trust';
import { useCompanion, useThreadHistory } from '@/contexts/companion-context';
import {
  changedChoices,
  canSendToThread,
  chatRequestOptions,
  settingsForStart,
  effectiveProvider,
  followThread,
  sendRoute,
  threadModel,
  threadSettings,
  type ChatSettings,
  type ThreadChoices,
} from '@/lib/chat-options';
import {
  buildTimelineMessages,
  outcomeLabel,
  reconcileQueued,
  threadOutbox,
  type OptimisticMessage,
  type OutgoingMessage,
  type TimelineMessage,
} from '@/lib/chat-timeline';
import { threadHref, useRootPush } from '@/lib/routes';
import { agentProviderLabel } from '../../src/shared/agent-providers';
import { isReasoningEffort } from '../../src/shared/codex-models';

const AWAY_FROM_LATEST = 320;
const NO_REPOS: string[] = [];

export default function ChatThreadScreen() {
  const params = useLocalSearchParams<{ threadId: string }>();
  // A continued thread on an older host opens another thread in this screen; start it fresh.
  return <ChatThread key={params.threadId} />;
}

function ChatThread() {
  const push = useRootPush();
  const { width } = useWindowDimensions();
  const { threadId, model, mode, effort } = useLocalSearchParams<{
    threadId: string;
    model?: string;
    mode?: string;
    effort?: string;
  }>();
  const {
    threads,
    overview,
    threadError: error,
    selectThread,
    sendMessage,
    startWorkflow,
    interrupt,
    openOnDesktop,
    searchFiles,
    searchSkills,
    connection,
  } = useCompanion();
  const history = useThreadHistory(threadId);
  const listRef = useRef<FlatList<TimelineMessage> | null>(null);
  const [away, setAway] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [choices, setChoices] = useState<ThreadChoices>(() => ({
    model: model || undefined,
    collaborationMode: mode === 'plan' ? 'plan' : 'default',
    reasoningEffort: isReasoningEffort(effort) ? effort : undefined,
  }));
  const box = useMemo(() => threadOutbox(connection ?? {}, threadId), [connection, threadId]);
  const optimistic = useSyncExternalStore(box.subscribe, box.getSnapshot);
  const setOptimistic = box.update;
  useEffect(() => {
    if (history) setOptimistic((current) => reconcileQueued(current, history));
  }, [history, optimistic, setOptimistic]);

  const thread = threads.find((candidate) => candidate.id === threadId);
  const savedSettings = thread && [thread.provider, thread.model, thread.reasoningEffort].join('|');
  const [followed, setFollowed] = useState(savedSettings);
  if (thread && savedSettings !== followed) {
    setFollowed(savedSettings);
    setChoices((current) => followThread(current, thread));
  }
  const settings = useMemo(() => threadSettings(choices, thread), [choices, thread]);
  const currentModel = threadModel(choices, thread);
  const changeSettings = useCallback(
    (next: ChatSettings) => setChoices((current) => changedChoices(current, settings, next)),
    [settings],
  );
  const workspace = overview?.workspaces.find((w) => w.id === thread?.workspaceId);
  const providers = overview?.providers;
  const provider = effectiveProvider(
    settings,
    providers,
    thread?.provider ?? overview?.defaultProvider,
  );
  const busy = thread?.activeSessionStatus === 'busy' || thread?.activeSessionStatus === 'starting';
  const handoff = Boolean(provider && thread?.provider && provider.id !== thread.provider);
  const from = agentProviderLabel(thread?.provider);

  // Newest first: an inverted list opens at the latest message without rendering the rest.
  const timeline = useMemo(
    () => buildTimelineMessages(history ?? [], optimistic).reverse(),
    [history, optimistic],
  );
  const latestReceived = timeline.find((item) => item.kind !== 'optimistic');

  useFocusEffect(
    useCallback(() => {
      if (!threadId) return;
      void selectThread(threadId);
      return () => void selectThread(null);
    }, [selectThread, threadId]),
  );

  const deliver = async (message: OptimisticMessage, restoreCancelled?: () => boolean) => {
    if (!thread) return;
    let attempted = message.options;
    setSending(true);
    try {
      const options =
        attempted ?? chatRequestOptions(settings, provider, handoff ? 'start' : 'thread');
      attempted = options;
      if (
        !provider &&
        !options.provider &&
        (thread.provider === 'muse' || thread.provider === 'agy')
      )
        throw new Error(
          'This agent is missing from the computer. Refresh or choose another agent.',
        );
      const input = { ...message.input, ...options };
      const target = providers?.find((candidate) => candidate.id === options.provider);
      const route = sendRoute({
        activeSessionId: thread.activeSessionId,
        restartForAccess: thread.restartForAccess,
        threadProvider: thread.provider,
        provider: target,
      });
      setOptimistic((current) => [
        ...current.filter((item) => item.id !== message.id),
        { ...message, options, state: 'sending', error: undefined },
      ]);
      if ((providers || options.provider) && !canSendToThread(target, thread.provider)) {
        throw new Error('Choose an available agent before sending.');
      }
      if (options.model && !target?.models.some(({ id }) => id === options.model)) {
        if (options.provider === 'agy') throw new ModelRejectedError();
        throw new Error('That model is no longer available. Choose another model and send again.');
      }
      if (options.provider === 'muse' && thread.repoIds.length !== 1)
        throw new Error('Muse Code requires a thread with one repository.');
      let queuedRequestId: string | undefined;
      if (route === 'message') {
        queuedRequestId = await sendMessage(thread.id, thread.activeSessionId, input);
      } else if (route === 'continue') {
        const result = await startWorkflow({ ...input, threadId: thread.id });
        queuedRequestId = result.queuedRequestId;
        // The thread now belongs to this provider, so follow it from here on.
        const usedProvider = options.provider;
        setChoices((current) =>
          current.provider === usedProvider ? { ...current, provider: undefined } : current,
        );
      } else {
        const result = await startWorkflow({
          ...input,
          title: thread.title,
          personaId: thread.personaId,
          workspaceId: thread.workspaceId,
          repoIds: thread.repoIds,
        });
        if (result.thread.id !== thread.id) router.replace(threadHref(result.thread.id, settings));
      }
      setOptimistic((current) =>
        queuedRequestId
          ? current.map((item) =>
              item.id === message.id ? { ...item, state: 'queued', queuedRequestId } : item,
            )
          : current.filter((item) => item.id !== message.id),
      );
    } catch (err) {
      if (err instanceof WorkspaceTrustCancelled && restoreCancelled?.()) {
        setOptimistic((current) => current.filter((item) => item.id !== message.id));
        return;
      }
      if (!(err instanceof WorkspaceTrustCancelled))
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const reason = err instanceof Error ? err.message : 'Not sent. Check the connection.';
      setOptimistic((current) => [
        ...current.filter((item) => item.id !== message.id),
        {
          ...message,
          options: err instanceof ModelRejectedError ? undefined : attempted,
          state: 'failed',
          error: reason,
        },
      ]);
    } finally {
      setSending(false);
    }
  };
  // Rows and the composer are memoised, so give them callbacks that never change.
  const deliverRef = useRef(deliver);
  useEffect(() => {
    deliverRef.current = deliver;
  });
  const retry = useCallback((message: OptimisticMessage) => void deliverRef.current(message), []);
  const send = useCallback((input: OutgoingMessage, restoreCancelled: () => boolean) => {
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    void deliverRef.current(
      {
        id: `optimistic:${Date.now()}`,
        content: input.message,
        state: 'sending',
        input,
      },
      restoreCancelled,
    );
  }, []);

  const activeSessionId = thread?.activeSessionId;
  const stop = useCallback(() => {
    if (!activeSessionId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setStopping(true);
    interrupt(activeSessionId)
      .catch((err: unknown) =>
        Alert.alert('Could not stop this run', err instanceof Error ? err.message : undefined),
      )
      .finally(() => setStopping(false));
  }, [activeSessionId, interrupt]);

  const renderItem = useCallback<ListRenderItem<TimelineMessage>>(
    ({ item, index }) => {
      if (item.kind === 'outcome') {
        const failed = item.message.event?.turnOutcome === 'failed';
        return (
          <Text
            accessibilityLiveRegion="polite"
            style={failed ? [subtleStyle, { color: colors.red }] : subtleStyle}
          >
            {outcomeLabel(item.message.event)}
          </Text>
        );
      }
      if (item.kind === 'activity') {
        const next = timeline[index - 1];
        return (
          <ChatActivityGroup
            messages={item.messages}
            live={busy && item === latestReceived}
            endedAt={
              next?.kind === 'persisted' && next.message.role === 'assistant'
                ? next.message.timestamp
                : undefined
            }
          />
        );
      }
      return item.kind === 'persisted' ? (
        <MessageBubble message={item.message} connection={connection} />
      ) : (
        <OptimisticBubble message={item.message} onRetry={retry} />
      );
    },
    [connection, retry, busy, timeline, latestReceived],
  );
  const trackScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    setAway(event.nativeEvent.contentOffset.y > AWAY_FROM_LATEST);
  }, []);
  const openMac = useCallback(() => {
    openOnDesktop().catch((err: unknown) =>
      Alert.alert('Could not open Mezair on your Mac', err instanceof Error ? err.message : ''),
    );
  }, [openOnDesktop]);

  const picker = useMemo(
    () => (
      <ChatSettingsPicker
        compact
        value={handoff ? settingsForStart(settings, provider) : settings}
        onChange={changeSettings}
        currentModel={currentModel}
        providers={providers}
        defaultProvider={thread?.provider ?? overview?.defaultProvider}
        providerLock={
          busy ? 'Stop the current run to hand this thread to another agent.' : undefined
        }
      />
    ),
    [
      busy,
      changeSettings,
      currentModel,
      handoff,
      provider,
      overview?.defaultProvider,
      providers,
      settings,
      thread?.provider,
    ],
  );
  const approvals = thread?.pendingApprovalCount ?? 0;
  const questions =
    overview?.pendingQuestions?.filter((question) => question.threadId === threadId).length ?? 0;
  const retryHistory = useCallback(() => void selectThread(threadId), [selectThread, threadId]);
  const notice = useMemo(
    () => (
      <>
        {approvals + questions > 0 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => push('thread-inbox')}
            style={[styles.notice, { backgroundColor: colors.redSoft }]}
          >
            <MaterialIcons name="pending-actions" size={18} color={colors.red} />
            <Text style={[styles.noticeText, { color: colors.red }]}>
              {[
                approvals ? `${approvals} ${approvals === 1 ? 'approval' : 'approvals'}` : null,
                questions ? `${questions} ${questions === 1 ? 'question' : 'questions'}` : null,
              ]
                .filter(Boolean)
                .join(' and ')}{' '}
              waiting
            </Text>
            <MaterialIcons name="chevron-right" size={20} color={colors.red} />
          </Pressable>
        )}
        {handoff && provider && (
          <View style={[styles.notice, { backgroundColor: colors.blueSoft }]}>
            <MaterialIcons name="swap-horiz" size={18} color={colors.blue} />
            <Text style={[styles.noticeText, { color: colors.blue }]}>
              {provider.available
                ? `Sending will share this conversation with ${provider.label} and switch from ${from}.`
                : `${provider.label} is not ready. ${provider.unavailableReason ?? ''}`}
            </Text>
          </View>
        )}
      </>
    ),
    [approvals, questions, from, handoff, provider, push],
  );

  return (
    <>
      <Stack.Screen
        options={{
          title: thread?.title ?? 'Thread',
          headerShadowVisible: false,
          headerStyle: { backgroundColor: colors.screen },
          headerTitle: () => (
            <View style={{ maxWidth: Math.max(120, width - 156), alignItems: 'flex-start' }}>
              <Text
                numberOfLines={1}
                style={{ color: colors.ink, fontSize: 16, fontWeight: '600' }}
              >
                {thread?.title ?? 'Thread'}
              </Text>
              <Text numberOfLines={1} style={{ color: colors.subtle, fontSize: 12 }}>
                {[
                  workspace?.name,
                  handoff ? from : (provider?.label ?? from),
                  settings.collaborationMode === 'plan' ? 'Plan' : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </View>
          ),
          headerRight: () => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open Mezair on Mac"
              hitSlop={10}
              onPress={openMac}
              style={{ paddingHorizontal: 6 }}
            >
              <MaterialIcons name="desktop-mac" size={21} color={colors.ink} />
            </Pressable>
          ),
        }}
      />
      <KeyboardAvoidingView
        style={[screenStyle, { flex: 1 }]}
        behavior={process.env.EXPO_OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={92}
      >
        {timeline.length === 0 ? (
          <View style={styles.empty}>
            {!thread ? (
              <EmptyState
                title="Thread unavailable"
                body="Go back and choose a current thread, or open it on your Mac."
              />
            ) : error ? (
              <>
                <EmptyState title="Messages unavailable" body={error} />
                <ActionButton label="Retry" variant="secondary" onPress={retryHistory} />
              </>
            ) : history ? (
              <EmptyState title="No messages yet" body="Send a message to start." />
            ) : (
              <ActivityIndicator color={colors.subtle} />
            )}
          </View>
        ) : (
          <FlatList
            ref={listRef}
            inverted
            data={timeline}
            keyExtractor={timelineKey}
            renderItem={renderItem}
            ItemSeparatorComponent={Separator}
            initialNumToRender={12}
            maxToRenderPerBatch={8}
            windowSize={9}
            // Keep the reader's place when messages arrive while they are scrolled up.
            maintainVisibleContentPosition={MAINTAIN_POSITION}
            style={{ flex: 1 }}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            onScroll={trackScroll}
            scrollEventThrottle={100}
            contentContainerStyle={styles.timeline}
            ListHeaderComponent={
              busy && (stopping || (approvals === 0 && latestReceived?.kind !== 'activity')) ? (
                <View accessibilityLiveRegion="polite" style={styles.working}>
                  <Text style={subtleStyle}>{stopping ? 'Stopping…' : 'Thinking'}</Text>
                </View>
              ) : null
            }
          />
        )}
        {away && (
          <View pointerEvents="box-none" style={styles.jumpAnchor}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Jump to latest message"
              onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })}
              style={styles.jump}
            >
              <MaterialIcons name="arrow-downward" size={20} color={colors.ink} />
            </Pressable>
          </View>
        )}
        {error && timeline.length > 0 && (
          <View style={styles.external}>
            <Text selectable accessibilityLiveRegion="polite" style={styles.error}>
              {error}
            </Text>
            <ActionButton label="Retry" variant="secondary" onPress={retryHistory} />
          </View>
        )}
        {thread?.external ? (
          <View style={styles.external}>
            <Text style={subtleStyle}>
              An external agent runs this conversation. Continue it on your Mac.
            </Text>
            <ActionButton label="Open Mac" variant="secondary" onPress={openMac} />
          </View>
        ) : (
          thread && (
            <ChatComposer
              key={connection?.id}
              draftKey={JSON.stringify([connection?.id, thread.id])}
              repoIds={thread.repoIds ?? NO_REPOS}
              accountMode={connection?.authMode === 'account'}
              placeholder={
                busy
                  ? 'Add a follow-up…'
                  : handoff && provider
                    ? `Tell ${provider.label} what to do next…`
                    : 'Send a message…'
              }
              sending={sending}
              stopping={stopping}
              onSend={send}
              onStop={busy ? stop : undefined}
              searchFiles={searchFiles}
              searchSkills={searchSkills}
              settings={picker}
              notice={notice}
            />
          )
        )}
      </KeyboardAvoidingView>
    </>
  );
}

const MAINTAIN_POSITION = { minIndexForVisible: 0, autoscrollToTopThreshold: 120 };

function timelineKey(item: TimelineMessage): string {
  return item.kind === 'activity' ? item.id : item.message.id;
}

function Separator() {
  return <View style={{ height: 9 }} />;
}

const styles = StyleSheet.create({
  timeline: { paddingHorizontal: 20, paddingVertical: 16, flexGrow: 1, justifyContent: 'flex-end' },
  empty: { flex: 1, padding: 16, justifyContent: 'center' },
  working: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 14 },
  notice: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    borderCurve: 'continuous',
  },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 19, fontWeight: '600' },
  error: { color: colors.red, fontSize: 13, lineHeight: 18 },
  jumpAnchor: { height: 0, alignItems: 'center' },
  jump: {
    position: 'absolute',
    bottom: 12,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    boxShadow: '0 2px 8px rgba(15, 23, 42, 0.16)',
  },
  external: { padding: 16, gap: 12, backgroundColor: colors.surface },
});
