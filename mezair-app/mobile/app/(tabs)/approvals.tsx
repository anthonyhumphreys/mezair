import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import {
  ActionButton,
  EmptyState,
  SectionHeader,
  companionColors,
  monoStyle,
  screenStyle,
  scrollContentStyle,
} from '@/components/companion-ui';
import { QuestionCard } from '@/components/question-card';
import { useCompanion } from '@/contexts/companion-context';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import { useOpenThread } from '@/lib/routes';
import { agentProviderLabel } from '../../../src/shared/agent-providers';
import type { MobileApprovalRequest, MobileChatThreadSummary } from '../../../src/shared/types';

type Decision = 'accept' | 'acceptForSession' | 'decline';

export default function InboxScreen() {
  const { overview, refresh, resolve, openOnDesktop } = useCompanion();
  const pull = usePullRefresh(refresh);
  const openThread = useOpenThread();
  const openMac = () =>
    openOnDesktop().catch((err: unknown) =>
      Alert.alert('Could not open Mezair on your Mac', err instanceof Error ? err.message : ''),
    );
  const threadFor = (sessionId: string) => {
    const session = overview?.activeSessions.find((candidate) => candidate.id === sessionId);
    return overview?.threads.find(
      (thread) => thread.id === session?.appThreadId || thread.activeSessionId === sessionId,
    );
  };
  const approvals = overview?.pendingApprovals ?? [];
  const failed = overview?.activeSessions.filter((session) => session.status === 'error') ?? [];
  const questions = overview?.pendingQuestions ?? [];
  const count = approvals.length + questions.length + failed.length;

  return (
    <ScrollView
      style={screenStyle}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      refreshControl={<RefreshControl {...pull} />}
      contentContainerStyle={scrollContentStyle}
    >
      <SectionHeader title="Needs attention" count={count} detail="Across all workspaces" />
      {count === 0 ? (
        <EmptyState
          title="Inbox clear"
          body="Questions, approvals, blocked sessions, and failures will appear here."
        />
      ) : (
        <View style={{ gap: 10 }}>
          {questions.map((question) => (
            <View
              key={`${question.sessionId}:${question.intentId}:${question.revision}`}
              style={itemStyle}
            >
              <QuestionCard request={question} onDesktop={() => void openMac()} />
            </View>
          ))}
          {approvals.map((approval) => (
            <ApprovalRow
              key={`${approval.sessionId}:${approval.requestKey}:${approval.oneTime?.reviewId ?? ''}`}
              approval={approval}
              thread={threadFor(approval.sessionId)}
              workspace={
                overview?.workspaces.find(
                  (item) => item.id === threadFor(approval.sessionId)?.workspaceId,
                )?.name ?? approval.workspaceName
              }
              onOpenThread={openThread}
              onDecision={(decision) => resolve(approval, decision)}
              onDesktop={() => void openMac()}
            />
          ))}
          {failed.map((session) => (
            <View key={session.id} style={itemStyle}>
              <MaterialIcons name="error-outline" size={22} color={companionColors.red} />
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={itemTitleStyle}>
                  {threadFor(session.id)?.title ?? 'Agent stopped'}
                </Text>
                <Text style={itemDetailStyle}>
                  The agent stopped with an error. Open the thread to continue it.
                </Text>
                <Tag
                  text={
                    session.workspaceId
                      ? workspaceName(overview?.workspaces ?? [], session.workspaceId)
                      : 'Unknown workspace'
                  }
                />
              </View>
              <ActionButton
                label={threadFor(session.id) ? 'Open' : 'Open Mac'}
                variant="secondary"
                onPress={() => {
                  const thread = threadFor(session.id);
                  if (thread) openThread(thread.id);
                  else void openMac();
                }}
                style={{ minHeight: 44, paddingVertical: 8 }}
              />
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function ApprovalRow({
  approval,
  thread,
  workspace,
  onOpenThread,
  onDecision,
  onDesktop,
}: {
  approval: MobileApprovalRequest;
  thread?: MobileChatThreadSummary;
  workspace?: string;
  onOpenThread: (threadId: string) => void;
  onDecision: (decision: Decision) => Promise<void>;
  onDesktop: () => void;
}) {
  const [pending, setPending] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = async (decision: Decision) => {
    setPending(decision);
    setError(null);
    try {
      await onDecision(decision);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(err instanceof Error ? err.message : 'Not sent. Try again.');
    } finally {
      setPending(null);
    }
  };
  const desktopOnly = approval.policy?.requiresFullReview ?? Boolean(approval.oneTime);
  const ask = approval.oneTime?.purpose === 'question';
  return (
    <View style={itemStyle}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <MaterialIcons
          name={ask ? 'help-outline' : approval.kind === 'command' ? 'terminal' : 'folder-open'}
          size={21}
          color={desktopOnly ? companionColors.red : companionColors.accentInk}
        />
        <View style={{ flex: 1 }}>
          <Text style={itemTitleStyle}>
            {approval.oneTime
              ? `${agentProviderLabel(approval.oneTime.provider)} · ${ask ? 'Ask a question' : (approval.oneTime.tool ?? 'Tool request')}`
              : approval.kind === 'command'
                ? 'Command approval'
                : 'File access'}
          </Text>
          <Text style={itemDetailStyle}>
            {approval.policy?.summary || approval.reason || 'Review requested'}
          </Text>
        </View>
      </View>
      {thread && (
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Opens the thread"
          hitSlop={8}
          onPress={() => onOpenThread(thread.id)}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Text
            numberOfLines={1}
            style={{ flexShrink: 1, color: companionColors.blue, fontSize: 14, fontWeight: '600' }}
          >
            {thread.title}
          </Text>
          <MaterialIcons name="chevron-right" size={18} color={companionColors.blue} />
        </Pressable>
      )}
      {approval.oneTime && approval.reason && approval.reason !== approval.oneTime.tool && (
        <Text selectable style={itemDetailStyle}>
          {approval.reason}
        </Text>
      )}
      <Text selectable style={monoStyle}>
        {approval.command || approval.grantRoot || approval.oneTime?.tool || 'Requested access'}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {workspace && <Tag text={workspace} />}
        {approval.repoName && <Tag text={approval.repoName} />}
        {approval.policy?.risk && (
          <Tag
            text={approval.policy.risk}
            danger={approval.policy.risk === 'high' || approval.policy.risk === 'destructive'}
          />
        )}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {desktopOnly ? (
          <ActionButton
            label="Review on computer"
            variant="secondary"
            onPress={onDesktop}
            style={{ minHeight: 46 }}
          />
        ) : (
          <>
            <ActionButton
              label={pending === 'accept' ? 'Approving…' : 'Approve once'}
              variant="success"
              disabled={pending !== null}
              onPress={() => void decide('accept')}
              style={{ minHeight: 46, flexGrow: 1 }}
            />
            {!approval.oneTime && (
              <ActionButton
                label="For session"
                variant="secondary"
                disabled={pending !== null}
                onPress={() => void decide('acceptForSession')}
                style={{ minHeight: 46, flexGrow: 1 }}
              />
            )}
          </>
        )}
        <ActionButton
          label={pending === 'decline' ? 'Declining…' : 'Decline'}
          variant="danger"
          disabled={pending !== null}
          onPress={() => void decide('decline')}
          style={{ minHeight: 46 }}
        />
      </View>
      {error && (
        <Text
          selectable
          accessibilityLiveRegion="polite"
          style={{ color: companionColors.red, fontSize: 13, lineHeight: 18 }}
        >
          {error}
        </Text>
      )}
    </View>
  );
}

function Tag({ text, danger = false }: { text: string; danger?: boolean }) {
  return (
    <View
      style={{
        alignSelf: 'flex-start',
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
        backgroundColor: danger ? companionColors.redSoft : companionColors.surfaceMuted,
      }}
    >
      <Text
        style={{
          color: danger ? companionColors.red : companionColors.subtle,
          fontSize: 11,
          fontWeight: '600',
        }}
      >
        {text}
      </Text>
    </View>
  );
}

function workspaceName(workspaces: { id: string; name: string }[], id: string): string {
  return workspaces.find((workspace) => workspace.id === id)?.name ?? 'Unknown workspace';
}

const itemStyle = {
  padding: 14,
  gap: 12,
  borderRadius: 15,
  borderCurve: 'continuous' as const,
  borderWidth: 1,
  borderColor: companionColors.borderSubtle,
  backgroundColor: companionColors.surface,
};
const itemTitleStyle = { color: companionColors.ink, fontSize: 15, fontWeight: '700' as const };
const itemDetailStyle = { color: companionColors.muted, fontSize: 13, lineHeight: 18 };
