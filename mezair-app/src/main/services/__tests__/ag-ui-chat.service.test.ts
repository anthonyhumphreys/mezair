import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema.js';
import {
  addExternalAgentConnection,
  createExternalAgentThread,
  externalAgentThreadStatus,
  runExternalAgentTurn,
} from '../ag-ui-chat.service.js';
import { loadChatHistory } from '../chat-persistence.service.js';

const db = new Database(':memory:');
db.exec(SCHEMA_SQL);
db.prepare(
  "INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, ?, datetime('now'), datetime('now'))",
).run('workspace', 'Fixture');

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('../auth.service.js', () => ({
  decryptSecretStrict: () => undefined,
  encryptSecret: () => Buffer.from('encrypted'),
}));

afterEach(() => vi.unstubAllGlobals());

describe('external agent chat', () => {
  it('preserves a custom confirmation schema and resumes the persisted thread with JSON', async () => {
    const connection = addExternalAgentConnection({
      name: 'QA agent',
      endpoint: 'https://agent.example.com/run',
    });
    const thread = createExternalAgentThread('workspace', 'coder', connection.id);
    const received: Array<{
      threadId: string;
      runId: string;
      messages: unknown[];
      resume?: unknown[];
    }> = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body)) as (typeof received)[number];
      received.push(input);
      const ids = { threadId: input.threadId, runId: input.runId };
      const interrupt = {
        id: 'decision',
        reason: 'confirmation',
        message: 'Choose a decision.',
        responseSchema: {
          type: 'object',
          properties: { decision: { enum: ['allow', 'deny'] } },
          required: ['decision'],
        },
      };
      const events = [
        { type: 'RUN_STARTED', ...ids, protocolVersion: '1.0' },
        ...(input.resume
          ? []
          : [
              { type: 'TEXT_MESSAGE_START', messageId: 'answer', role: 'assistant' },
              { type: 'TEXT_MESSAGE_CONTENT', messageId: 'answer', delta: 'Please confirm.' },
              { type: 'TEXT_MESSAGE_END', messageId: 'answer' },
            ]),
        {
          type: 'RUN_FINISHED',
          ...ids,
          outcome: input.resume
            ? { type: 'success' }
            : { type: 'interrupt', interrupts: [interrupt] },
        },
      ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const events = vi.fn();
    await runExternalAgentTurn(thread.id, { message: 'Inspect.' }, events);
    expect(externalAgentThreadStatus(thread.id)).toMatchObject({
      busy: false,
      interrupts: [{ id: 'decision', kind: 'input' }],
    });
    expect(loadChatHistory(thread.id).map(({ content }) => content)).toEqual([
      'Inspect.',
      'Please confirm.',
    ]);

    await runExternalAgentTurn(
      thread.id,
      {
        answers: [{ id: 'decision', answer: { decision: 'allow' } }],
      },
      events,
    );
    expect(received[1]).toMatchObject({
      threadId: thread.id,
      messages: received[0]?.messages.concat({
        id: 'answer',
        content: 'Please confirm.',
        role: 'assistant',
      }),
      resume: [{ interruptId: 'decision', status: 'resolved', payload: { decision: 'allow' } }],
    });
    expect(received[1]?.runId).not.toBe(received[0]?.runId);
    expect(externalAgentThreadStatus(thread.id).interrupts).toEqual([]);
    expect(loadChatHistory(thread.id)).toHaveLength(2);
  });
});
