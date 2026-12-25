import { randomUUID } from 'node:crypto';
import type { ChatMessage, CodexEvent } from '../../shared/types.js';

interface Segment {
  id: string;
  timestamp: string;
  text: string;
  phase?: CodexEvent['assistantPhase'];
  savedAt?: number;
  dirty: boolean;
}

/** Main owns text only. Tool activity and terminal events keep their existing writers. */
export class CompanionReply {
  private readonly segments = new Map<string, Segment>();
  private legacyKey?: string;

  constructor(
    private readonly personaId: string,
    private readonly save: (entry: ChatMessage) => void,
  ) {}

  receive(event: CodexEvent): CodexEvent {
    if (event.type === 'text' && event.text) {
      const key = event.itemId ?? (this.legacyKey ??= randomUUID());
      let segment = this.segments.get(key);
      if (!segment) {
        segment = { id: randomUUID(), timestamp: new Date().toISOString(), text: '', dirty: true };
        this.segments.set(key, segment);
      }
      const textOffset = segment.text.length;
      segment.text += event.text;
      segment.phase = event.assistantPhase ?? segment.phase;
      segment.dirty = true;
      // Bound SQLite writes during streaming. Always flush before reporting completion.
      if (!segment.savedAt || Date.now() - segment.savedAt >= 250) this.write(segment);
      return { ...event, textOffset, itemId: segment.id, persistedBy: 'main' };
    }

    this.legacyKey = undefined;
    if (
      event.type === 'turn_outcome' ||
      (event.type === 'status' && (event.status === 'complete' || event.status === 'error'))
    ) {
      this.finish(
        event.turnOutcome === 'completed' || event.status === 'complete',
        event.type === 'status',
      );
    }
    return event;
  }

  finish(completed: boolean, terminal = true): void {
    const segments = [...this.segments.values()];
    const fallback =
      completed && !segments.some((s) => s.phase === 'final')
        ? segments.findLast((s) => !s.phase && s.text.trim())
        : undefined;
    for (const segment of segments) {
      if (!segment.phase) {
        segment.phase = segment === fallback ? 'final' : 'progress';
        segment.dirty = true;
      }
      if (segment.dirty) this.write(segment, terminal ? 3 : 0);
    }
  }

  private write(segment: Segment, retries = 0): void {
    const content = segment.text.trim();
    if (!content) return;
    const phase = segment.phase ?? 'progress';
    try {
      this.save({
        id: segment.id,
        timestamp: segment.timestamp,
        personaId: this.personaId,
        role: phase === 'final' ? 'assistant' : 'system',
        content,
        event: {
          type: 'text',
          text: content,
          itemId: segment.id,
          assistantPhase: phase,
          persistedBy: 'main',
        },
      });
      segment.savedAt = Date.now();
      segment.dirty = false;
    } catch (error) {
      // A brief SQLite lock can outlast both back-to-back terminal notifications.
      if (
        retries &&
        error instanceof Error &&
        /^SQLITE_(BUSY|LOCKED)/.test(String('code' in error && error.code))
      ) {
        setTimeout(() => this.write(segment, retries - 1), 500).unref();
        return;
      }
      console.error('[Companion] Failed to persist reply:', error);
    }
  }
}
