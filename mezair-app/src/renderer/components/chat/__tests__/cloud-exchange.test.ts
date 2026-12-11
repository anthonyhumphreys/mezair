import { describe, it, expect } from 'vitest';
import { lastCloudExchange, quoteExchange } from '../cloud-exchange';
import { composeChatTurns } from '../chat-turns';
import type { RemoteChatRecord } from '../../../../shared/remote-chat';

const turns = composeChatTurns([
  { kind: 'user', content: 'old history' },
  { kind: 'assistant', content: 'old answer' },
  { kind: 'user', content: 'Question\nline two' },
  { kind: 'assistant', phase: 'progress', content: 'private notes' },
  { kind: 'assistant', phase: 'final', content: 'Answer' },
]);
describe('explicit cloud handoff', () => {
  it('quotes only the latest visible exchange as editable context', () => {
    const exchange = lastCloudExchange(turns, false);
    expect(exchange).toEqual({ question: 'Question\nline two', answer: 'Answer' });
    expect(quoteExchange(exchange!)).toBe(
      'Previous exchange for context only\nUser\n> Question\n> line two\nAssistant\n> Answer\n\nNew task\n',
    );
  });
  it('never substitutes local history for a missing or incomplete remote turn', () => {
    expect(lastCloudExchange(turns, true)).toBeUndefined();
    const record = {
      turns: [{ state: 'completed', prompt: 'q', response: 'a' }],
    } as RemoteChatRecord;
    expect(lastCloudExchange(turns, true, record)).toEqual({ question: 'q', answer: 'a' });
    record.turns[0].responseTruncated = true;
    expect(lastCloudExchange(turns, true, record)).toBeUndefined();
    record.turns[0].responseTruncated = false;
    record.turns[0].state = 'failed';
    expect(lastCloudExchange(turns, true, record)).toBeUndefined();
  });
  it('omits interrupted or unconfirmed answers', () => {
    const turn = turns.at(-1)!;
    expect(lastCloudExchange([{ ...turn, runOutcome: 'interrupted' }], false)).toBeUndefined();
    expect(
      lastCloudExchange([{ ...turn, user: { ...turn.user!, delivery: 'uncertain' } }], false),
    ).toBeUndefined();
  });
});
