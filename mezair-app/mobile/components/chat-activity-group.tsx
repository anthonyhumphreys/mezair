import { MaterialIcons } from '@react-native-vector-icons/material-icons';
import { memo, useState, type ComponentProps } from 'react';
import { Text, TouchableOpacity, View, type TextStyle } from 'react-native';
import { companionColors } from '@/components/companion-ui';
import Animated, { FadeInDown, LinearTransition, ReduceMotion } from 'react-native-reanimated';
import { activityStart, failedAttempt, sameMessages } from '@/lib/chat-timeline';
import { messageTime } from '@/lib/time';
import type { ChatMessage, CodexEvent } from '../../src/shared/types';

type IconName = ComponentProps<typeof MaterialIcons>['name'];

export const ChatActivityGroup = memo(
  function ChatActivityGroup({
    messages,
    live,
    endedAt,
  }: {
    messages: ChatMessage[];
    live?: boolean;
    endedAt?: string;
  }) {
    const [firstId, setFirstId] = useState<ChatMessage['id'] | null>(null);
    const expanded = firstId !== null;
    const hidden = activityStart(messages, firstId);
    const attempts = messages.filter(({ event }) => failedAttempt(event)).length;
    const latest = messages[messages.length - 1];
    const seconds = Math.floor(
      (Date.parse(endedAt ?? latest.timestamp) - Date.parse(messages[0].timestamp)) / 1000,
    );
    const duration =
      seconds >= 60 ? Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's' : seconds + 's';
    const hasError = messages.some(({ event }) => event?.type === 'error');

    const summary = hasError
      ? 'Error in activity'
      : live
        ? describeActivity(latest)
        : seconds > 0
          ? 'Worked for ' + duration
          : 'Worked';
    return (
      <Animated.View
        layout={cardLayout}
        style={[
          activityGroupStyle,
          expanded && expandedCardStyle,
          hasError && activityGroupErrorStyle,
        ]}
      >
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={summary + (attempts ? ' · ' + attempts + ' failed attempts' : '')}
          accessibilityState={{ expanded }}
          activeOpacity={0.72}
          onPress={() => setFirstId(expanded ? null : messages[hidden].id)}
          style={activityGroupHeaderStyle}
        >
          {(live || hasError) && (
            <MaterialIcons
              name={hasError ? 'error-outline' : activityIcon(latest.event)}
              size={18}
              color={hasError ? companionColors.red : companionColors.subtle}
            />
          )}
          <Text numberOfLines={1} style={activitySummaryStyle}>
            {summary}
          </Text>
          <MaterialIcons
            name={expanded ? 'keyboard-arrow-down' : 'chevron-right'}
            size={18}
            color={companionColors.subtle}
          />
        </TouchableOpacity>
        {expanded && (
          <Animated.View entering={reveal} style={activityDetailListStyle}>
            <Text style={activityDetailTitleStyle}>{summarizeActivity(messages)}</Text>
            {hidden > 0 && (
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => setFirstId(messages[Math.max(0, hidden - 20)].id)}
                style={{ minHeight: 44, justifyContent: 'center', alignItems: 'center' }}
              >
                <Text style={{ color: companionColors.blue }}>
                  Show {Math.min(hidden, 20)} earlier {hidden === 1 ? 'step' : 'steps'}
                </Text>
              </TouchableOpacity>
            )}
            {messages.slice(hidden).map((message) => (
              <ActivityDetail key={message.id} message={message} />
            ))}
          </Animated.View>
        )}
      </Animated.View>
    );
  },
  (previous, next) =>
    previous.live === next.live &&
    previous.endedAt === next.endedAt &&
    sameMessages(previous.messages, next.messages),
);

function ActivityDetail({ message }: { message: ChatMessage }) {
  const event = message.event;
  const detail = activityDetail(event, message.content);
  const title = describeActivity(message);
  return (
    <View style={activityDetailStyle}>
      <View style={activityDetailHeaderStyle}>
        <MaterialIcons name={activityIcon(event)} size={15} color={activityColor(event)} />
        <Text selectable style={activityDetailTitleStyle}>
          {title}
        </Text>
        <Text style={timeStyle}>{messageTime(message.timestamp)}</Text>
      </View>
      {detail && detail !== title ? (
        <Text selectable style={activityDetailTextStyle}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

function summarizeActivity(messages: ChatMessage[]): string {
  const counts = new Map<string, number>();
  for (const message of messages) {
    const label = activityCountLabel(message.event);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  if (messages.length === 1) {
    const message = messages[0];
    if (message.event?.type === 'command_exec')
      return (
        'Ran ' +
        (message.event.command || message.content || 'a command').replace(/\s+/g, ' ').trim()
      );
    return describeActivity(message);
  }
  return [...counts.entries()]
    .map(([label, count]) => {
      const verb =
        label === 'command'
          ? 'Ran '
          : label === 'read'
            ? 'Read '
            : label === 'edit'
              ? 'Edited '
              : '';
      const noun = label === 'read' || label === 'edit' ? 'file' : label;
      return verb + count + ' ' + noun + (count === 1 ? '' : 's');
    })
    .join(' · ');
}

function activityCountLabel(event: CodexEvent | undefined): string {
  switch (event?.type) {
    case 'command_exec':
      return 'command';
    case 'file_edit':
      return 'edit';
    case 'file_read':
      return 'read';
    case 'text':
      return 'update';
    case 'thinking':
      return 'reasoning';
    case 'error':
      return 'error';
    default:
      return 'tool';
  }
}

function describeActivity(message: ChatMessage): string {
  const event = message.event;
  switch (event?.type) {
    case 'command_exec':
      if (failedAttempt(event)) {
        return event.exitCode ? `Command exited with code ${event.exitCode}` : 'Command failed';
      }
      return event.command?.trim() || message.content.trim() || 'Ran command';
    case 'file_edit':
      return event.filePath ? `Edited ${event.filePath}` : 'File edited';
    case 'file_read':
      return event.filePath ? `Read ${event.filePath}` : 'File read';
    case 'tool_call':
      if (event.toolStatus === 'failed') return (event.toolName || 'Tool call') + ' failed';
      return event.toolName ? `Used ${event.toolName}` : 'Tool call';
    case 'thinking':
      return 'Reasoning';
    case 'approval_request':
      return 'Approval requested';
    case 'plan_update':
      return 'Plan updated';
    case 'goal_update':
      return 'Goal updated';
    case 'goal_cleared':
      return 'Goal cleared';
    case 'error':
      return event.errorMessage || 'Error';
    case 'status':
      return event.status ? `Status: ${event.status}` : 'Status updated';
    default:
      return message.content.replace(/\s+/g, ' ').trim() || 'Activity';
  }
}

function activityDetail(event: CodexEvent | undefined, fallback: string): string {
  if (!event) return fallback;
  switch (event.type) {
    case 'command_exec':
      return [event.command, event.output].filter(Boolean).join('\n\n') || fallback;
    case 'file_edit':
      return event.diff || event.filePath || fallback;
    case 'file_read':
      return event.lineRange
        ? `${event.filePath ?? fallback}:${event.lineRange[0]}-${event.lineRange[1]}`
        : event.filePath || fallback;
    case 'tool_call':
      return event.toolInput ? JSON.stringify(event.toolInput, null, 2) : fallback;
    case 'thinking':
    case 'text':
      return event.text || fallback;
    case 'error':
      return event.errorMessage || fallback;
    default:
      return fallback;
  }
}

function activityIcon(event: CodexEvent | undefined): IconName {
  switch (event?.type) {
    case 'command_exec':
      return 'terminal';
    case 'file_edit':
      return 'edit';
    case 'file_read':
      return 'description';
    case 'thinking':
      return 'auto-awesome';
    case 'error':
      return 'error-outline';
    case 'approval_request':
      return 'priority-high';
    default:
      return 'build';
  }
}

function activityColor(event: CodexEvent | undefined) {
  if (event?.type === 'error' || failedAttempt(event)) return companionColors.red;
  if (event?.type === 'file_edit' || event?.type === 'file_read') return companionColors.blue;
  if (event?.type === 'thinking') return companionColors.accent;
  return companionColors.subtle;
}

const cardLayout = LinearTransition.duration(180).reduceMotion(ReduceMotion.System);
const reveal = FadeInDown.duration(160).reduceMotion(ReduceMotion.System);
const activityGroupStyle = {
  alignSelf: 'stretch' as const,
  overflow: 'hidden' as const,
  borderRadius: 16,
  borderCurve: 'continuous' as const,
};
const expandedCardStyle = {
  backgroundColor: companionColors.surfaceMuted,
  borderWidth: 1,
  borderColor: companionColors.borderSubtle,
  paddingHorizontal: 10,
};
const activityGroupErrorStyle = { backgroundColor: companionColors.redSoft, paddingHorizontal: 10 };
const activityGroupHeaderStyle = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  minHeight: 44,
  gap: 8,
};
const activitySummaryStyle = {
  flexShrink: 1,
  color: companionColors.subtle,
  fontSize: 15,
  lineHeight: 21,
};
const activityDetailListStyle = {
  borderTopColor: companionColors.borderSubtle,
  borderTopWidth: 1,
  padding: 8,
  gap: 7,
};
const activityDetailStyle = {
  gap: 7,
  padding: 9,
  borderRadius: 8,
  borderCurve: 'continuous' as const,
  backgroundColor: companionColors.surface,
};
const activityDetailHeaderStyle = {
  flexDirection: 'row' as const,
  alignItems: 'center' as const,
  gap: 7,
};
const activityDetailTitleStyle = {
  flex: 1,
  color: companionColors.muted,
  fontSize: 12,
  fontWeight: '600' as const,
};
const activityDetailTextStyle = {
  color: companionColors.subtle,
  fontFamily: 'Menlo',
  fontSize: 12,
  lineHeight: 17,
};
const timeStyle = {
  color: companionColors.faint,
  fontSize: 12,
  fontVariant: ['tabular-nums'],
} satisfies TextStyle;
