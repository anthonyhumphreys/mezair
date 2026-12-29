import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema.js';
import type { AgentUIQuestionIntent } from '../../../shared/agent-ui-intents.js';
import type { CodexSession, MobileChatAnswer } from '../../../shared/types.js';
import {
  getAgentUIIntentRecord,
  recordAgentUIQuestionResolution,
  upsertAgentUIIntent,
} from '../agent-ui-intent.service.js';
import { answerCompanionQuestion, listCompanionQuestions } from '../companion-questions.js';
import { resolveMezairOwnedQuestion } from '../agent-question.service.js';
import {
  resolveAgentUIQuestion,
  assertCodexSessionScope,
  hasPendingProviderQuestion,
} from '../codex-session.service.js';

const db = new Database(':memory:');
db.exec(SCHEMA_SQL);
const session: CodexSession = {
  id: 'session',
  appThreadId: 'thread',
  workspaceId: 'ws',
  provider: 'muse',
  status: 'busy',
  personaId: 'coder',
  startedAt: new Date().toISOString(),
};
vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('../companion-events.service.js', () => ({ emitCompanionEvent: vi.fn() }));
vi.mock('../codex-session.service.js', () => ({
  getCodexSession: (id: string) => (id === session.id ? session : null),
  assertCodexSessionScope: vi.fn(),
  hasPendingProviderQuestion: vi.fn(() => true),
  resolveAgentUIQuestion: vi.fn((id, answer) =>
    recordAgentUIQuestionResolution(
      getAgentUIIntentRecord(id)!.intent as AgentUIQuestionIntent,
      answer,
    ),
  ),
}));
vi.mock('../agent-question.service.js', () => ({
  hasPendingAgentQuestion: () => true,
  resolveMezairOwnedQuestion: vi.fn(),
}));
const now = new Date().toISOString();
const question: AgentUIQuestionIntent = {
  protocolVersion: 1,
  id: 'choose',
  kind: 'question',
  revision: 1,
  scope: { workspaceId: 'ws', threadId: 'thread' },
  lifecycle: 'pending',
  presentation: { collapsed: false, hidden: false },
  createdAt: now,
  updatedAt: now,
  payload: {
    questions: [
      {
        id: 'checks',
        kind: 'multiple_choice',
        required: true,
        allowCancel: false,
        question: 'Which checks?',
        options: [
          { id: 'lint', label: 'Lint', value: 'Lint' },
          { id: 'test', label: 'Tests', value: 'Tests (Recommended)', recommended: true },
        ],
        limits: { minSelections: 2, maxSelections: 2, maxTextLength: 500 },
      },
    ],
  },
};
const answer: MobileChatAnswer = {
  sessionId: 'session',
  threadId: 'thread',
  revision: 1,
  intentId: 'choose',
  action: 'submit',
  answers: { checks: ['Lint', 'Tests (Recommended)'] },
};
const binding = {
  sessionId: 'session',
  provider: 'muse',
  requestId: 'request',
  responseKind: 'user_input' as const,
};
beforeEach(() => {
  vi.clearAllMocks();
  db.exec(
    'DELETE FROM agent_ui_intent_responses; DELETE FROM agent_ui_intent_events; DELETE FROM agent_ui_intents;',
  );
  db.prepare(
    'INSERT OR IGNORE INTO workspaces (id,name,created_at,updated_at) VALUES (?,?,?,?)',
  ).run('ws', 'Workspace', now, now);
  db.prepare(
    'INSERT OR IGNORE INTO chat_threads (id,workspace_id,persona_id,title,repo_ids_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  ).run('thread', 'ws', 'coder', 'Thread', '[]', now, now);
});

describe('Companion questions', () => {
  it('hides an interrupted provider request even while its session and intent survive', () => {
    upsertAgentUIIntent({ intent: question, binding });
    vi.mocked(hasPendingProviderQuestion).mockReturnValueOnce(false).mockReturnValueOnce(false);
    expect(listCompanionQuestions([{ ...session, status: 'ready' }])).toEqual([]);
    expect(hasPendingProviderQuestion).toHaveBeenCalledWith(expect.objectContaining(binding));
    expect(() => answerCompanionQuestion(answer)).toThrow('no longer available');
    expect(resolveAgentUIQuestion).not.toHaveBeenCalled();
  });

  it('delivers the live options and validates provider limits and the exact revision before replying once', () => {
    upsertAgentUIIntent({ intent: question, binding });
    expect(listCompanionQuestions([])).toEqual([]);
    expect(listCompanionQuestions([{ ...session, id: 'different' }])).toEqual([]);
    expect(listCompanionQuestions([session])).toMatchObject([
      { intentId: 'choose', questions: question.payload.questions },
    ]);
    for (const change of [
      { sessionId: 'gone' },
      { threadId: 'other' },
      { revision: 3 },
      { action: 'cancel' as const },
      { answers: { checks: ['Lint'] } },
    ])
      expect(() => answerCompanionQuestion({ ...answer, ...change })).toThrow();
    expect(resolveAgentUIQuestion).not.toHaveBeenCalled();
    answerCompanionQuestion(answer);
    expect(resolveAgentUIQuestion).toHaveBeenCalledWith(
      'choose',
      expect.objectContaining({ answers: answer.answers }),
    );
    expect(listCompanionQuestions([session])).toEqual([]);
    expect(() => answerCompanionQuestion(answer)).toThrow();
  });
  it('sends Mezair tool answers back through the active session only', () => {
    upsertAgentUIIntent({
      intent: question,
      binding: { provider: 'mezair', sessionId: 'session' },
    });
    vi.mocked(assertCodexSessionScope).mockImplementationOnce(() => {
      throw new Error('Changed access');
    });
    expect(() => answerCompanionQuestion(answer)).toThrow('Changed access');
    expect(resolveMezairOwnedQuestion).not.toHaveBeenCalled();
    answerCompanionQuestion(answer);
    expect(resolveMezairOwnedQuestion).toHaveBeenCalledWith(
      'choose',
      expect.objectContaining({ action: 'submit' }),
    );
    expect(resolveAgentUIQuestion).not.toHaveBeenCalled();
  });
  it('keeps sensitive questions and all answers off the device', () => {
    const intent = structuredClone(question);
    intent.payload.questions[0].sensitive = true;
    upsertAgentUIIntent({ intent, binding });
    const [row] = listCompanionQuestions([session]);
    expect(row.questions).toBeUndefined();
    expect(JSON.stringify(row)).not.toContain('Lint');
    expect(() => answerCompanionQuestion(answer)).toThrow();
  });
});
