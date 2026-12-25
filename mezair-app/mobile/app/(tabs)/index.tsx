import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import { router } from 'expo-router';
import { memo, useCallback, useMemo } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ActivityRow, CountPill, ListSection, listStyles } from '@/components/activity-list';
import {
  ActionButton,
  companionColors as colors,
  screenStyle,
  scrollContentStyle,
} from '@/components/companion-ui';
import { useCompanion } from '@/contexts/companion-context';
import { useMinute } from '@/hooks/use-minute';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import { buildDashboard, type DashboardItem, type WorkspaceCard } from '@/lib/dashboard';
import { useOpenThread, useRootPush } from '@/lib/routes';
import { relativeTime } from '@/lib/time';

const ATTENTION_LIMIT = 4;

export default function HomeScreen() {
  const {
    accountHosts,
    connection,
    hostStatus,
    overview,
    refresh,
    error,
    usingCachedOverview,
    openOnDesktop,
  } = useCompanion();
  const openThread = useOpenThread();
  const push = useRootPush();
  const openWorkspace = useCallback(
    (workspaceId: string) => push('workspace', { workspaceId }),
    [push],
  );
  const dashboard = useMemo(() => (overview ? buildDashboard(overview) : null), [overview]);
  const stale = Boolean(error || usingCachedOverview || hostStatus === 'unreachable');

  const retry = useCallback(async () => {
    await Promise.all([
      refresh(),
      accountHosts.signedIn && !accountHosts.checking ? accountHosts.refresh() : null,
    ]);
  }, [accountHosts, refresh]);
  const pull = usePullRefresh(stale ? retry : refresh);

  const open = useCallback(
    (item: DashboardItem) => {
      if (item.kind === 'approval') router.navigate('/(tabs)/approvals');
      else if (item.threadId) openThread(item.threadId);
      else void openOnDesktop().catch(() => undefined);
    },
    [openOnDesktop, openThread],
  );

  return (
    <ScrollView
      style={screenStyle}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={connection ? <RefreshControl {...pull} /> : undefined}
      contentContainerStyle={[scrollContentStyle, styles.content]}
    >
      <View style={styles.heading}>
        <View style={styles.headingText}>
          <Text accessibilityRole="header" style={styles.title}>
            Home
          </Text>
          {connection && (
            <Pressable
              accessibilityRole="button"
              accessibilityHint="Opens connection settings"
              onPress={() => router.navigate('/(tabs)/settings')}
              hitSlop={10}
              style={styles.host}
            >
              <View
                style={[
                  styles.dot,
                  {
                    backgroundColor: stale
                      ? colors.red
                      : hostStatus === 'connected'
                        ? colors.green
                        : colors.faint,
                  },
                ]}
              />
              <Text numberOfLines={1} style={styles.hostText}>
                {connection.deviceName} ·{' '}
                {stale ? 'Offline' : hostStatus === 'connected' ? 'Connected' : 'Connecting…'}
              </Text>
            </Pressable>
          )}
        </View>
        {connection && overview && (
          <ActionButton
            label="New task"
            onPress={() => push('new-task')}
            disabled={overview.workspaces.length === 0 || stale}
            style={styles.newTask}
            textStyle={styles.newTaskText}
          />
        )}
      </View>

      {!connection ? (
        <View style={styles.welcome}>
          <MaterialIcons name="devices" size={36} color={colors.subtle} />
          <Text accessibilityRole="header" style={styles.welcomeTitle}>
            {accountHosts.signedIn ? 'Connect to your Mac' : 'Take your workspace with you'}
          </Text>
          <Text style={styles.body}>
            {accountHosts.signedIn
              ? accountHosts.message
              : 'Sign in with the same account as your Mac, or pair directly by QR code.'}
          </Text>
          {accountHosts.signedIn && (
            <ActionButton
              label={accountHosts.checking ? 'Checking devices…' : 'Refresh devices'}
              disabled={accountHosts.checking}
              onPress={() => void accountHosts.refresh()}
            />
          )}
          <ActionButton
            label={accountHosts.signedIn ? 'Connection settings' : 'Sign in or pair'}
            variant={accountHosts.signedIn ? 'secondary' : 'primary'}
            onPress={() => router.push('/(tabs)/settings')}
          />
        </View>
      ) : (
        <>
          {!stale && overview?.activeWorkspace && (
            <Pressable
              accessibilityRole="button"
              onPress={() => push('preview')}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                padding: 16,
                borderRadius: 18,
                backgroundColor: pressed ? colors.surfaceMuted : colors.surface,
              })}
            >
              <MaterialIcons name="devices" size={24} color={colors.accent} />
              <View style={{ flex: 1 }}>
                <Text style={listStyles.rowTitle}>Live preview</Text>
                <Text style={{ color: colors.muted }} numberOfLines={1}>
                  Web or Simulator · {overview.activeWorkspace.name}
                </Text>
              </View>
              <MaterialIcons name="chevron-right" size={22} color={colors.faint} />
            </Pressable>
          )}
          {stale && (
            <View accessibilityRole="alert" style={styles.notice}>
              <Text style={listStyles.rowTitle}>
                {overview ? 'Showing last saved activity' : 'Unable to load your workspaces'}
              </Text>
              <Text selectable style={styles.body}>
                {error || 'Reconnect to your Mac to get the latest activity.'}
              </Text>
              <ActionButton
                label={pull.refreshing ? 'Connecting…' : 'Retry connection'}
                disabled={pull.refreshing}
                variant="secondary"
                onPress={pull.onRefresh}
              />
            </View>
          )}
          {!dashboard ? (
            !stale && (
              <View style={styles.loading}>
                <ActivityIndicator color={colors.subtle} />
                <Text style={styles.body}>Loading your workspaces…</Text>
              </View>
            )
          ) : (
            <>
              {dashboard.workspaces.length > 0 ? (
                <View style={listStyles.section}>
                  <Text accessibilityRole="header" style={listStyles.sectionTitle}>
                    Workspaces
                  </Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.strip}
                    contentContainerStyle={styles.stripContent}
                  >
                    {dashboard.workspaces.map((workspace) => (
                      <WorkspaceTile
                        key={workspace.id}
                        workspace={workspace}
                        onOpen={openWorkspace}
                      />
                    ))}
                  </ScrollView>
                </View>
              ) : (
                <Text style={styles.body}>Create a workspace on your Mac to start a task.</Text>
              )}
              {dashboard.attention.length > 0 && (
                <ListSection
                  title="Needs attention"
                  action={
                    dashboard.attention.length > ATTENTION_LIMIT
                      ? `All ${dashboard.attention.length}`
                      : 'Open inbox'
                  }
                  onAction={() => router.navigate('/(tabs)/approvals')}
                >
                  {dashboard.attention.slice(0, ATTENTION_LIMIT).map((item) => (
                    <ActivityRow key={item.id} item={item} onOpen={open} />
                  ))}
                </ListSection>
              )}
              {dashboard.running.length > 0 && (
                <ListSection title="Running now">
                  {dashboard.running.map((item) => (
                    <ActivityRow key={item.id} item={item} onOpen={open} />
                  ))}
                </ListSection>
              )}
              {dashboard.attention.length + dashboard.running.length === 0 && (
                <Text style={styles.body}>
                  {stale
                    ? 'No activity in this snapshot. Reconnect to your Mac to resume work.'
                    : 'Nothing is running and nothing needs you.'}
                </Text>
              )}
              {dashboard.recent.length > 0 && (
                <ListSection
                  title="Recent threads"
                  action="All threads"
                  onAction={() => router.navigate('/(tabs)/chats')}
                >
                  {dashboard.recent.map((item) => (
                    <ActivityRow key={item.id} item={item} onOpen={open} />
                  ))}
                </ListSection>
              )}
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}

const WorkspaceTile = memo(
  function WorkspaceTile({
    workspace,
    onOpen,
  }: {
    workspace: WorkspaceCard;
    onOpen: (workspaceId: string) => void;
  }) {
    const waiting = workspace.approvals + workspace.failed;
    const activity = relativeTime(workspace.lastActivityAt, useMinute());
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Opens threads, work items and reviews for this workspace"
        onPress={() => onOpen(workspace.id)}
        style={({ pressed }) => [styles.tile, pressed && listStyles.pressed]}
      >
        <View style={{ gap: 3 }}>
          <Text numberOfLines={1} style={listStyles.rowTitle}>
            {workspace.name}
          </Text>
          <Text numberOfLines={1} style={listStyles.meta}>
            {workspace.repoCount} {workspace.repoCount === 1 ? 'repo' : 'repos'}
            {activity ? ` · ${activity === 'now' ? 'active now' : `${activity} ago`}` : ''}
          </Text>
        </View>
        <View style={styles.tileCounts}>
          {waiting > 0 && <CountPill tone="red" text={`${waiting} waiting`} />}
          {workspace.running > 0 && (
            <CountPill tone="green" text={`${workspace.running} running`} />
          )}
          {waiting + workspace.running === 0 && <Text style={listStyles.meta}>Quiet</Text>}
        </View>
      </Pressable>
    );
  },
  (a, b) => a.onOpen === b.onOpen && JSON.stringify(a.workspace) === JSON.stringify(b.workspace),
);

const styles = StyleSheet.create({
  content: { gap: 26, width: '100%', maxWidth: 760, alignSelf: 'center' },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headingText: { flex: 1, minWidth: 0, gap: 4 },
  title: { color: colors.ink, fontSize: 32, fontWeight: '700' },
  host: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  hostText: { flexShrink: 1, color: colors.subtle, fontSize: 13 },
  newTask: {
    minHeight: 46,
    backgroundColor: colors.accent,
    borderColor: colors.accent,
    borderRadius: 14,
  },
  newTaskText: { color: '#33200a', fontWeight: '700' },
  welcome: { paddingVertical: 32, gap: 20, alignItems: 'flex-start' },
  welcomeTitle: { color: colors.ink, fontSize: 26, fontWeight: '700' },
  body: { color: colors.muted, fontSize: 16, lineHeight: 24 },
  // Cards scroll edge to edge, past the screen padding.
  strip: { marginHorizontal: -16 },
  stripContent: { paddingHorizontal: 16, gap: 10 },
  tile: {
    minWidth: 176,
    maxWidth: 260,
    minHeight: 96,
    padding: 14,
    gap: 12,
    justifyContent: 'space-between',
    borderRadius: 14,
    borderCurve: 'continuous',
    backgroundColor: colors.surface,
  },
  tileCounts: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24 },
  loading: { paddingVertical: 48, gap: 14, alignItems: 'center' },
  notice: {
    padding: 16,
    gap: 12,
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderCurve: 'continuous',
  },
});
