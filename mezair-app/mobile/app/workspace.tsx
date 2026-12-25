import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from 'react-native';
import { ActivityRow, LinkRow, ListSection } from '@/components/activity-list';
import {
  ActionButton,
  EmptyState,
  bodyStyle,
  companionColors as colors,
  screenStyle,
  scrollContentStyle,
} from '@/components/companion-ui';
import { useCompanion } from '@/contexts/companion-context';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import { buildDashboard, type DashboardItem } from '@/lib/dashboard';
import { useOpenThread, useRootPush } from '@/lib/routes';
import { needsWorkspaceSelection } from '@/lib/workspace-selection';

export default function WorkspaceScreen() {
  const { workspaceId } = useLocalSearchParams<{ workspaceId: string }>();
  const { overview, refresh, selectWorkspace, selectedWorkspaceId, openOnDesktop, error } =
    useCompanion();
  const openThread = useOpenThread();
  const push = useRootPush();
  const pull = usePullRefresh(refresh);
  // The host details one workspace at a time: repositories, work items and findings.
  const detail = overview?.activeWorkspace?.id === workspaceId ? overview : null;
  const known = overview?.workspaces.find((workspace) => workspace.id === workspaceId);

  // Screens above this one can select another workspace, so claim it back on return.
  const claim = useRef(() => {});
  useEffect(() => {
    claim.current = () => {
      if (
        known &&
        needsWorkspaceSelection(workspaceId, overview?.activeWorkspace?.id, selectedWorkspaceId)
      )
        void selectWorkspace(workspaceId);
    };
  });
  useFocusEffect(useCallback(() => claim.current(), []));

  const dashboard = useMemo(
    () => (overview ? buildDashboard(overview, { workspaceId, recent: 12 }) : null),
    [overview, workspaceId],
  );
  const open = useCallback(
    (item: DashboardItem) => {
      if (item.kind === 'approval') push('thread-inbox');
      else if (item.threadId) openThread(item.threadId);
      else void openOnDesktop().catch(() => undefined);
    },
    [openOnDesktop, openThread, push],
  );

  const health = detail?.workspaceHealth;
  const findings = (health?.reviewFindingCount ?? 0) + (health?.securityFindingCount ?? 0);
  const active = [...(dashboard?.attention ?? []), ...(dashboard?.running ?? [])];

  return (
    <ScrollView
      style={screenStyle}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={<RefreshControl {...pull} />}
      contentContainerStyle={[
        scrollContentStyle,
        { gap: 26, width: '100%', maxWidth: 760, alignSelf: 'center' },
      ]}
    >
      <Stack.Screen options={{ title: known?.name ?? 'Workspace' }} />
      {!known ? (
        <EmptyState
          title="Workspace unavailable"
          body="It may have been removed on your Mac. Go back and refresh."
        />
      ) : (
        <>
          <ActionButton
            label="New task here"
            onPress={() => push('new-task', { workspaceId })}
            style={{
              minHeight: 50,
              borderRadius: 14,
              backgroundColor: colors.accent,
              borderColor: colors.accent,
            }}
            textStyle={{ color: '#33200a' }}
          />
          {active.length > 0 && (
            <ListSection title="Active">
              {active.map((item) => (
                <ActivityRow key={item.id} item={item} onOpen={open} showWorkspace={false} />
              ))}
            </ListSection>
          )}
          <ListSection title="Work">
            {detail ? (
              <>
                <LinkRow
                  icon="assignment"
                  title="Work items"
                  detail={
                    detail.workItems.length === 0
                      ? 'No open items'
                      : `${detail.workItems.length} open${detail.currentIterationPath ? ' · current sprint first' : ''}`
                  }
                  onPress={() => push('work-items')}
                />
                <LinkRow
                  icon="fact-check"
                  title="Reviews & security"
                  detail={
                    findings === 0
                      ? 'No open findings'
                      : [
                          `${findings} open`,
                          health?.criticalCount ? `${health.criticalCount} critical` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                  }
                  onPress={() => push('reviews')}
                />
              </>
            ) : error ? (
              <Text selectable style={[bodyStyle, { padding: 16, color: colors.red }]}>
                {error}
              </Text>
            ) : (
              <View style={{ padding: 24 }}>
                <ActivityIndicator color={colors.subtle} />
              </View>
            )}
          </ListSection>
          {dashboard && dashboard.recent.length > 0 ? (
            <ListSection title="Recent threads">
              {dashboard.recent.map((item) => (
                <ActivityRow key={item.id} item={item} onOpen={open} showWorkspace={false} />
              ))}
            </ListSection>
          ) : active.length === 0 ? (
            <Text style={bodyStyle}>No recent threads in this workspace.</Text>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}
