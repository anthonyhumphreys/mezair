import type { ChatRequestOptions } from './chat-options';
import type {
  ChatAttachmentInput,
  ChatMessage,
  MobileCompanionFileMentionReference,
} from '../../src/shared/types';

export function outcomeLabel(event: ChatMessage['event']) {
  if (event?.turnOutcome !== 'failed') return 'Run interrupted';
  return event.turnFailure === 'muse-quota'
    ? 'Muse Code reached its usage limit. Choose another agent or run muse usage on your computer to check when it resets.'
    : 'Run failed';
}

export function failedAttempt(event: ChatMessage['event']) {
  return (
    (event?.type === 'command_exec' || event?.type === 'tool_call') &&
    (event.toolStatus === 'failed' ||
      (event.type === 'command_exec' && (event.exitCode ?? 0) !== 0))
  );
}

export function activityStart(messages: ChatMessage[], firstId: ChatMessage['id'] | null) {
  const index = firstId === null ? -1 : messages.findIndex((message) => message.id === firstId);
  return index < 0 ? Math.max(0, messages.length - 10) : index;
}

export interface OutgoingMessage {
  message: string;
  attachments: ChatAttachmentInput[];
  fileMentions?: MobileCompanionFileMentionReference[];
}

export interface OptimisticMessage {
  id: string;
  content: string;
  state: 'sending' | 'failed';
  error?: string;
  input: OutgoingMessage;
  /** Agent, model and mode at the first attempt, so a retry sends the same request. */
  options?: ChatRequestOptions;
}

export type TimelineMessage =
  | { kind: 'outcome'; message: ChatMessage }
  | { kind: 'persisted'; message: ChatMessage }
  | { kind: 'activity'; id: string; messages: ChatMessage[] }
  | { kind: 'optimistic'; message: OptimisticMessage };

/** Oldest first. Consecutive tool activity becomes one entry. */
export function buildTimelineMessages(
  history: ChatMessage[],
  optimisticMessages: OptimisticMessage[],
): TimelineMessage[] {
  const timeline: TimelineMessage[] = [];

  for (const message of history) {
    if (
      message.role !== 'system' ||
      message.event?.type === 'text' ||
      message.event?.type === 'subagent_update'
    ) {
      timeline.push({ kind: 'persisted', message });
      continue;
    }

    if (message.event?.type === 'turn_outcome') {
      if (message.event.turnOutcome === 'failed' || message.event.turnOutcome === 'interrupted') {
        timeline.push({ kind: 'outcome', message });
      }
      continue;
    }
    if (!message.event && message.content.trim() === 'turn_outcome') continue;
    const previous = timeline[timeline.length - 1];
    if (previous?.kind === 'activity') {
      previous.messages.push(message);
    } else {
      timeline.push({ kind: 'activity', id: `activity:${message.id}`, messages: [message] });
    }
  }

  timeline.push(
    ...optimisticMessages.map((message): TimelineMessage => ({ kind: 'optimistic', message })),
  );
  return timeline;
}

/** Activity groups are rebuilt on every read, so compare what they hold. */
export function sameMessages(a: ChatMessage[], b: ChatMessage[]): boolean {
  return a === b || (a.length === b.length && a.every((message, index) => message === b[index]));
}
