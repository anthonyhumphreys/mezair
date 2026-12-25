import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { CountPill, listStyles } from '@/components/activity-list';
import {
  EmptyState,
  companionColors as colors,
  inputStyle,
  screenStyle,
  scrollContentStyle,
} from '@/components/companion-ui';
import { useCompanion } from '@/contexts/companion-context';
import { useMinute } from '@/hooks/use-minute';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import { threadPreview } from '@/lib/dashboard';
import { useOpenThread } from '@/lib/routes';
import { relativeTime } from '@/lib/time';
import { agentProviderLabel } from '../../../../src/shared/agent-providers';
import type { MobileChatThreadSummary } from '../../../../src/shared/types';

export default function ThreadsScreen() {
  const { overview, threads, refresh } = useCompanion();
  const pull = usePullRefresh(refresh);
  const openThread = useOpenThread();
  const [query, setQuery] = useState('');
  const [chosenWorkspaceId, setWorkspaceId] = useState<string | null>(null);
  const needle = useDeferredValue(query.trim().toLowerCase());
  const workspaces = overview?.workspaces;
  // A workspace can be removed on Desktop while its filter is on.
  const workspaceId = workspaces?.some((workspace) => workspace.id === chosenWorkspaceId)
    ? chosenWorkspaceId
    : null;
  const names = useMemo(
    () => new Map(workspaces?.map((workspace) => [workspace.id, workspace.name])),
    [workspaces],
  );
  const visible = useMemo(
    () =>
      threads
        .filter((thread) => !workspaceId || thread.workspaceId === workspaceId)
        .filter(
          (thread) =>
            !needle ||
            `${thread.title} ${threadPreview(thread, '')} ${names.get(thread.workspaceId ?? '') ?? ''}`
              .toLowerCase()
              .includes(needle),
        )
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    [names, needle, threads, workspaceId],
  );
  const renderItem = useCallback(
    ({ item }: { item: MobileChatThreadSummary }) => (
      <ThreadRow
        thread={item}
        workspaceName={workspaceId ? undefined : names.get(item.workspaceId ?? '')}
        onOpen={openThread}
      />
    ),
    [names, openThread, workspaceId],
  );

  return (
    <FlatList
      style={screenStyle}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={<RefreshControl {...pull} />}
      contentContainerStyle={[
        scrollContentStyle,
        { gap: 0, width: '100%', maxWidth: 760, alignSelf: 'center' },
      ]}
      data={visible}
      keyExtractor={threadKey}
      renderItem={renderItem}
      initialNumToRender={12}
      ItemSeparatorComponent={Separator}
      ListHeaderComponent={
        <View style={{ gap: 12, paddingBottom: 14 }}>
          <TextInput
            accessibilityLabel="Search threads"
            value={query}
            onChangeText={setQuery}
            placeholder="Search threads"
            placeholderTextColor={colors.faint}
            returnKeyType="search"
            clearButtonMode="while-editing"
            autoCorrect={false}
            style={[inputStyle, { minHeight: 48, borderRadius: 14 }]}
          />
          {(workspaces?.length ?? 0) > 1 && (
            <ScrollView
              horizontal
              accessibilityRole="radiogroup"
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: 8 }}
            >
              <Filter
                label="All"
                selected={workspaceId === null}
                onPress={() => setWorkspaceId(null)}
              />
              {workspaces?.map((workspace) => (
                <Filter
                  key={workspace.id}
                  label={workspace.name}
                  selected={workspaceId === workspace.id}
                  onPress={() => setWorkspaceId(workspace.id)}
                />
              ))}
            </ScrollView>
          )}
        </View>
      }
      ListEmptyComponent={
        <EmptyState
          title="No threads found"
          body={
            query
              ? 'Try a different search.'
              : workspaceId
                ? 'No recent threads in this workspace.'
                : 'Start a task from Home.'
          }
        />
      }
    />
  );
}

const ThreadRow = memo(function ThreadRow({
  thread,
  workspaceName,
  onOpen,
}: {
  thread: MobileChatThreadSummary;
  workspaceName?: string;
  onOpen: (threadId: string) => void;
}) {
  const now = useMinute();
  const failed = thread.activeSessionStatus === 'error';
  const running =
    thread.activeSessionStatus === 'busy' || thread.activeSessionStatus === 'starting';
  const meta = [
    workspaceName,
    agentProviderLabel(thread.provider),
    relativeTime(thread.updatedAt, now),
  ].filter(Boolean);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onOpen(thread.id)}
      style={({ pressed }) => [
        listStyles.row,
        {
          borderBottomWidth: 0,
          borderRadius: 14,
          borderCurve: 'continuous',
          backgroundColor: pressed ? colors.surfaceMuted : colors.surface,
        },
      ]}
    >
      <View style={listStyles.rowContent}>
        <Text numberOfLines={2} style={listStyles.rowTitle}>
          {thread.title}
        </Text>
        <Text numberOfLines={2} style={listStyles.detail}>
          {threadPreview(thread)}
        </Text>
        <Text numberOfLines={1} style={listStyles.meta}>
          {meta.join(' · ')}
        </Text>
      </View>
      {thread.pendingApprovalCount > 0 ? (
        <CountPill tone="red" text={`${thread.pendingApprovalCount} waiting`} />
      ) : failed ? (
        <CountPill tone="red" text="Stopped" />
      ) : running ? (
        <CountPill tone="green" text="Running" />
      ) : null}
      <MaterialIcons name="chevron-right" size={22} color={colors.faint} />
    </Pressable>
  );
});

function Filter({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={{
        minHeight: 44,
        paddingHorizontal: 14,
        justifyContent: 'center',
        borderRadius: 12,
        borderCurve: 'continuous',
        backgroundColor: selected ? colors.accentSoft : colors.surface,
      }}
    >
      <Text style={{ color: selected ? colors.accentInk : colors.muted, fontWeight: '600' }}>
        {label}
      </Text>
    </Pressable>
  );
}

function Separator() {
  return <View style={{ height: 8 }} />;
}

function threadKey(thread: MobileChatThreadSummary): string {
  return thread.id;
}
