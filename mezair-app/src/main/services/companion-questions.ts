import type { AgentUIIntentRecord } from '../../shared/agent-ui-intents.js';
import type { CodexSession, MobileChatAnswer, MobileChatQuestion } from '../../shared/types.js';
import {
  getAgentUIIntentRecord,
  pendingQuestionRecords,
  validateAgentUIQuestionResolution,
} from './agent-ui-intent.service.js';
import { hasPendingAgentQuestion, resolveMezairOwnedQuestion } from './agent-question.service.js';
import {
  assertCodexSessionScope,
  getCodexSession,
  hasPendingProviderQuestion,
  resolveAgentUIQuestion,
} from './codex-session.service.js';
import { emitCompanionEvent } from './companion-events.service.js';

function questionFor(
  record: AgentUIIntentRecord,
  session?: CodexSession | null,
): MobileChatQuestion | undefined {
  const { intent, binding } = record;
  if (
    !session?.appThreadId ||
    session.origin === 'browser' ||
    session.status === 'error' ||
    binding?.sessionId !== session.id ||
    intent.kind !== 'question' ||
    session.appThreadId !== intent.scope.threadId ||
    (intent.lifecycle !== 'pending' && intent.lifecycle !== 'presented')
  )
    return;
  const owned = binding.provider === 'mezair';
  if (
    owned ? !hasPendingAgentQuestion(session.id, intent.id) : !hasPendingProviderQuestion(binding)
  )
    return;
  const question = {
    sessionId: session.id,
    threadId: session.appThreadId,
    intentId: intent.id,
    revision: intent.revision,
  };
  // Never relay secret entry, tool authorization forms or a truncated choice list.
  if (
    (!owned && binding.responseKind !== 'user_input') ||
    intent.payload.questions.some((q) => q.sensitive || q.kind === 'approval') ||
    Buffer.byteLength(JSON.stringify(intent.payload)) > 16_384
  )
    return question;
  return { ...question, title: intent.payload.title, questions: intent.payload.questions };
}

export function listCompanionQuestions(sessions: CodexSession[]): MobileChatQuestion[] {
  const live = sessions.filter(
    (s) => s.appThreadId && s.origin !== 'browser' && s.status !== 'error',
  );
  const records = pendingQuestionRecords(live.map((s) => s.appThreadId!));
  let remaining = 48 * 1024;
  return records.flatMap((record) => {
    const question = questionFor(
      record,
      live.find((s) => s.id === record.binding?.sessionId),
    );
    if (!question) return [];
    const size = Buffer.byteLength(JSON.stringify(question));
    if (size > remaining) return [];
    remaining -= size;
    return [question];
  });
}

/** Match both the persisted revision and the live request. Desktop may have already answered. */
export function answerCompanionQuestion(input: MobileChatAnswer): { ok: true } {
  if (
    !input ||
    typeof input.sessionId !== 'string' ||
    typeof input.intentId !== 'string' ||
    typeof input.threadId !== 'string' ||
    !Number.isSafeInteger(input.revision) ||
    !input.answers ||
    typeof input.answers !== 'object' ||
    Array.isArray(input.answers) ||
    Buffer.byteLength(JSON.stringify(input.answers)) > 32_000
  )
    throw new Error('Invalid question response.');
  const session = getCodexSession(input.sessionId);
  const record = getAgentUIIntentRecord(input.intentId);
  const question = record && questionFor(record, session);
  if (
    !record ||
    record.intent.kind !== 'question' ||
    !question?.questions ||
    question.threadId !== input.threadId ||
    question.revision !== input.revision
  )
    throw new Error('This question is no longer available on Companion. Refresh the thread.');
  assertCodexSessionScope(input.sessionId);
  const resolution = {
    intentId: input.intentId,
    answers: input.answers,
    action: input.action,
    answeredAt: new Date().toISOString(),
  };
  validateAgentUIQuestionResolution(record.intent, resolution);
  if (Object.keys(input.answers).some((id) => !question.questions?.some((q) => q.id === id)))
    throw new Error('The question changed. Refresh the thread.');
  if (record.binding?.provider === 'mezair') resolveMezairOwnedQuestion(input.intentId, resolution);
  else resolveAgentUIQuestion(input.intentId, resolution);
  emitCompanionEvent('sessions');
  return { ok: true };
}
