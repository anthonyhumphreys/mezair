import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import { memo, type ComponentProps, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { companionColors as colors } from '@/components/companion-ui';
import type { DashboardItem } from '@/lib/dashboard';
import { agentProviderLabel } from '../../src/shared/agent-providers';

export type IconName = ComponentProps<typeof MaterialIcons>['name'];

const KIND_ICON = {
  approval: { name: 'pending-actions', color: colors.red },
  failed: { name: 'error-outline', color: colors.red },
  running: { name: 'bolt', color: colors.green },
  thread: { name: 'chat-bubble-outline', color: colors.subtle },
} as const;

const KIND_LABEL = {
  approval: 'Needs approval',
  failed: 'Stopped',
  running: 'Running',
  thread: null,
} as const;

/** One dashboard entry. Pass a stable `onOpen` so unchanged rows skip rendering. */
export const ActivityRow = memo(function ActivityRow({
  item,
  onOpen,
  showWorkspace = true,
}: {
  item: DashboardItem;
  onOpen: (item: DashboardItem) => void;
  showWorkspace?: boolean;
}) {
  const icon = KIND_ICON[item.kind];
  const meta = [
    KIND_LABEL[item.kind],
    showWorkspace ? item.workspaceName : null,
    agentProviderLabel(item.provider),
  ].filter(Boolean);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onOpen(item)}
      style={({ pressed }) => [listStyles.row, pressed && listStyles.pressed]}
    >
      <MaterialIcons name={icon.name} size={22} color={icon.color} />
      <View style={listStyles.rowContent}>
        <Text numberOfLines={2} style={listStyles.rowTitle}>
          {item.title}
        </Text>
        <Text numberOfLines={1} style={listStyles.detail}>
          {item.detail}
        </Text>
        {meta.length > 0 && (
          <Text numberOfLines={1} style={listStyles.meta}>
            {meta.join(' · ')}
          </Text>
        )}
      </View>
      <MaterialIcons name="chevron-right" size={22} color={colors.faint} />
    </Pressable>
  );
});

export function LinkRow({
  icon,
  title,
  detail,
  onPress,
}: {
  icon: IconName;
  title: string;
  detail: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [listStyles.row, pressed && listStyles.pressed]}
    >
      <MaterialIcons name={icon} size={22} color={colors.subtle} />
      <View style={listStyles.rowContent}>
        <Text style={listStyles.rowTitle}>{title}</Text>
        <Text numberOfLines={2} style={listStyles.detail}>
          {detail}
        </Text>
      </View>
      <MaterialIcons name="chevron-right" size={22} color={colors.faint} />
    </Pressable>
  );
}

export function ListSection({
  title,
  action,
  onAction,
  children,
}: {
  title: string;
  action?: string;
  onAction?: () => void;
  children: ReactNode;
}) {
  return (
    <View style={listStyles.section}>
      <View style={listStyles.sectionHeading}>
        <Text accessibilityRole="header" style={listStyles.sectionTitle}>
          {title}
        </Text>
        {action && (
          <Pressable
            accessibilityRole="button"
            onPress={onAction}
            hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
            style={({ pressed }) => pressed && { opacity: 0.6 }}
          >
            <Text style={listStyles.action}>{action}</Text>
          </Pressable>
        )}
      </View>
      <View style={listStyles.list}>{children}</View>
    </View>
  );
}

export function CountPill({ text, tone }: { text: string; tone: 'red' | 'green' }) {
  return (
    <View
      style={[
        listStyles.pill,
        { backgroundColor: tone === 'red' ? colors.redSoft : colors.greenSoft },
      ]}
    >
      <Text
        style={{
          color: tone === 'red' ? colors.red : colors.green,
          fontSize: 12,
          fontWeight: '600',
          fontVariant: ['tabular-nums'],
        }}
      >
        {text}
      </Text>
    </View>
  );
}

export const listStyles = StyleSheet.create({
  section: { gap: 10 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 24 },
  sectionTitle: { flex: 1, color: colors.ink, fontSize: 18, fontWeight: '600' },
  action: { color: colors.accentInk, fontSize: 14, fontWeight: '600' },
  list: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  row: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  pressed: { backgroundColor: colors.surfaceMuted },
  rowContent: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { color: colors.ink, fontSize: 16, fontWeight: '600' },
  detail: { color: colors.muted, fontSize: 14, lineHeight: 19 },
  meta: { color: colors.subtle, fontSize: 12, lineHeight: 16 },
  pill: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4 },
});
