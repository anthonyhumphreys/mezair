import type { RemoteChatRecord } from '../../../shared/remote-chat';
import type { ComposedChatTurn } from './chat-turns';

export interface CloudExchange {
  question: string;
  answer: string;
}

/** Only the visible question and answer. Never include tool events, setup,
 * hidden messages, pending turns, attachment paths or historical credentials. */
export function lastCloudExchange(
  turns: ComposedChatTurn[],
  remote: boolean,
  record?: RemoteChatRecord,
): CloudExchange | undefined {
  if (remote) {
    const turn = record?.turns.at(-1);
    if (
      turn?.state === 'completed' &&
      turn.prompt.trim() &&
      turn.response?.trim() &&
      !turn.responseTruncated
    )
      return { question: turn.prompt, answer: turn.response };
    return undefined;
  }
  const turn = turns.at(-1);
  if (
    !turn?.user?.content.trim() ||
    (turn.user.delivery && turn.user.delivery !== 'delivered') ||
    !turn.answer?.content.trim() ||
    turn.answer.phase === 'progress' ||
    (turn.runOutcome && turn.runOutcome !== 'completed')
  )
    return undefined;
  return { question: turn.user.content, answer: turn.answer.content };
}

export function quoteExchange(exchange: CloudExchange): string {
  const quote = (text: string) =>
    text
      .trim()
      .split(/\r?\n/)
      .map((line) => '> ' + line)
      .join('\n');
  return [
    'Previous exchange for context only',
    'User',
    quote(exchange.question),
    'Assistant',
    quote(exchange.answer),
    '',
    'New task',
    '',
  ].join('\n');
}
