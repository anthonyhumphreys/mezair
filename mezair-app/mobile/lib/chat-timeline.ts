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
  state: 'sending' | 'queued' | 'failed';
  queuedRequestId?: string;
  error?: string;
  input: OutgoingMessage;
  /** Preserve the attempted settings unless the host confirms it did not dispatch. */
  options?: ChatRequestOptions;
}

function createOutbox() {
  let drafts: OptimisticMessage[] = [];
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => drafts,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    update(change: (messages: OptimisticMessage[]) => OptimisticMessage[]) {
      const next = change(drafts);
      if (drafts === next) return;
      drafts = next;
      listeners.forEach((listener) => listener());
    },
  };
}

// Activation and discovery recreate connection objects. Keep drafts by pairing ID, in memory only.
type ThreadOutboxes = Map<string, ReturnType<typeof createOutbox>>;
const outboxes = new Map<string, ThreadOutboxes>();

export function clearThreadOutboxes(connectionId: string) {
  const threads = outboxes.get(connectionId);
  outboxes.delete(connectionId);
  threads?.forEach((box) => box.update(() => []));
}

export function threadOutbox(connection: { id: string } | null, threadId: string) {
  if (!connection) return createOutbox();
  const threads: ThreadOutboxes = outboxes.get(connection.id) ?? new Map();
  outboxes.set(connection.id, threads);
  const box = threads.get(threadId) ?? createOutbox();
  threads.set(threadId, box);
  return box;
}

/** A receipt can arrive before the send response. Match IDs, never prompt text. */
export function reconcileQueued(drafts: OptimisticMessage[], history: ChatMessage[]) {
  if (!drafts.some((draft) => draft.queuedRequestId)) return drafts;
  const sent = new Set<string>();
  const failed = new Set<string>();
  for (const { id, role, event } of history) {
    if (role === 'user') sent.add(id);
    if (role !== 'system' || event?.type !== 'follow_up_delivery' || !event.followUpRequestId)
      continue;
    if (event.followUpStatus === 'delivered') sent.add(event.followUpRequestId);
    if (event.followUpStatus === 'failed') failed.add(event.followUpRequestId);
  }
  let changed = false;
  const next = drafts.flatMap<OptimisticMessage>((draft) => {
    const id = draft.queuedRequestId;
    if (!id || (!sent.has(id) && !failed.has(id))) return [draft];
    changed = true;
    if (sent.has(id)) return [];
    return [
      {
        ...draft,
        state: 'failed',
        queuedRequestId: undefined,
        options: undefined,
        error: 'Queued message was not sent. Check the model and tap Retry.',
      },
    ];
  });
  return changed ? next : drafts;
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
    if (message.event?.type === 'follow_up_delivery') continue;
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
