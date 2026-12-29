import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema.js';
import type { CodexEvent } from '../../../shared/types.js';

const db = new Database(':memory:');
db.exec(SCHEMA_SQL);
vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('../settings.service.js', () => ({ getSettings: () => ({ llmProvider: 'codex' }) }));
vi.mock('../llm.service.js', () => ({ callLlm: vi.fn() }));

import {
  getDojoAnalytics,
  recordDojoExecutionEvent,
  saveDojoPrice,
} from '../dojo-analytics.service.js';
import { getUsageDataset } from '../usage.service.js';

beforeEach(() => {
  db.exec(`DELETE FROM dojo_execution_events; DELETE FROM dojo_prices; DELETE FROM chat_messages;
    DELETE FROM chat_sessions; DELETE FROM chat_threads; DELETE FROM repos; DELETE FROM workspaces;
    INSERT INTO workspaces (id,name,created_at,updated_at) VALUES ('ws','Workspace','2026-01-01','2026-01-01');
    INSERT INTO repos (id,name,path) VALUES ('repo','storefront','/tmp/storefront');`);
});

function session(id: string, provider: string) {
  db.prepare(
    `INSERT INTO chat_threads(id,workspace_id,title,persona_id,repo_ids_json) VALUES (?,'ws',?,'coder','["repo"]')`,
  ).run(id, `Chat ${id}`);
  db.prepare(
    `INSERT INTO chat_sessions(id,thread_id,provider,started_at) VALUES (?,?,?,'2026-09-04T10:00:00Z')`,
  ).run(id, id, provider);
}

function transcript(sessionId: string, id: string, event: CodexEvent, at: string) {
  db.prepare(
    `INSERT INTO chat_messages(id,thread_id,session_id,kind,role,content,event_json,timestamp) VALUES (?,?,?,'event','system','',?,?)`,
  ).run(id, sessionId, sessionId, JSON.stringify(event), at);
}

const usage = (usageId: string, input = 100, extra: Partial<CodexEvent> = {}): CodexEvent => ({
  type: 'usage',
  usageId,
  model: 'model-x',
  usage: { input, cachedInput: 40, output: 10 },
  ...extra,
});

describe('usage dataset', () => {
  it('merges records from one half hour and resolves names', () => {
    session('a', 'codex');
    recordDojoExecutionEvent('a', usage('1'), '2026-09-04T10:01:00Z');
    recordDojoExecutionEvent('a', usage('2'), '2026-09-04T10:29:00Z');
    recordDojoExecutionEvent('a', usage('3'), '2026-09-04T10:31:00Z');
    const data = getUsageDataset();
    expect(data.rows.map((row) => [row.input, row.measured])).toEqual([
      [200, 2],
      [100, 1],
    ]);
    expect(data.rows[0]).toMatchObject({ workspaceId: 'ws', repoId: 'repo', model: 'model-x' });
    expect(data.threads.a).toBe('Chat a');
    expect(data.repos.repo).toBe('storefront');
  });

  it('counts a record once when both stores have it and keeps transcript-only sessions', () => {
    session('both', 'codex');
    recordDojoExecutionEvent('both', usage('same'), '2026-09-04T10:01:00Z');
    transcript('both', 'm1', usage('same'), '2026-09-04T10:01:00Z');
    const outcome: CodexEvent = { type: 'turn_outcome', turnOutcome: 'completed' };
    recordDojoExecutionEvent('both', outcome, '2026-09-04T10:02:00Z');
    transcript('both', 'm2', outcome, '2026-09-04T10:02:00Z');
    session('worker', 'codex');
    transcript('worker', 'm3', usage('only', 70), '2026-09-04 10:05:00');
    transcript('worker', 'm4', outcome, '2026-09-04 10:06:00');
    const rows = getUsageDataset().rows;
    const total = (thread: string, key: 'input' | 'turns') =>
      rows.filter((row) => row.threadId === thread).reduce((sum, row) => sum + row[key], 0);
    expect([total('both', 'input'), total('both', 'turns')]).toEqual([100, 1]);
    expect([total('worker', 'input'), total('worker', 'turns')]).toEqual([70, 1]);
  });

  it('prefers reported cost, then a saved rate, and otherwise leaves tokens unpriced', () => {
    for (const id of ['reported', 'rated', 'plain'])
      session(id, id === 'plain' ? 'codex' : 'claude');
    saveDojoPrice({ provider: 'claude', model: 'model-x', input: 10, cachedInput: 0, output: 0 });
    recordDojoExecutionEvent(
      'reported',
      usage('r', 100, { observedCostUsd: 0.5 }),
      '2026-09-04T10:00:00Z',
    );
    recordDojoExecutionEvent('rated', usage('e', 1_000_040), '2026-09-04T10:00:00Z');
    recordDojoExecutionEvent('plain', usage('p'), '2026-09-04T10:00:00Z');
    const row = (id: string) => getUsageDataset().rows.find((item) => item.threadId === id);
    expect(row('reported')).toMatchObject({ reportedCost: 0.5, estimatedCost: 0, costed: 1 });
    expect(row('rated')).toMatchObject({ reportedCost: 0, estimatedCost: 10, costed: 1 });
    expect(row('plain')).toMatchObject({ costed: 0, unpricedTokens: 110 });
  });

  it('keeps turns and cost for providers that never report tokens', () => {
    session('acp', 'devin');
    recordDojoExecutionEvent(
      'acp',
      {
        type: 'usage_context',
        model: 'swe',
        contextUsage: { used: 1, size: 2 },
        observedCostUsd: 0.2,
      },
      '2026-09-04T10:01:00Z',
    );
    recordDojoExecutionEvent(
      'acp',
      { type: 'turn_outcome', turnOutcome: 'failed' },
      '2026-09-04T10:02:00Z',
    );
    const rows = getUsageDataset().rows;
    expect(rows.every((row) => row.measured === 0 && row.model === 'swe')).toBe(true);
    expect(rows.reduce((sum, row) => sum + row.failedTurns, 0)).toBe(1);
    expect(rows.reduce((sum, row) => sum + row.reportedCost, 0)).toBe(0.2);
  });

  it('credits turns to the model that answered, not the alias the chat selected', () => {
    session('alias', 'claude');
    recordDojoExecutionEvent('alias', usage('u'), '2026-09-04T10:01:00Z');
    recordDojoExecutionEvent(
      'alias',
      { type: 'turn_outcome', turnOutcome: 'completed', model: 'opus' },
      '2026-09-04T11:01:00Z',
    );
    expect(getUsageDataset().rows.map((row) => row.model)).toEqual(['model-x', 'model-x']);
  });

  it('credits each turn to the model used at the time, even within one half hour', () => {
    session('switch', 'codex');
    const outcome = (model: string, turnOutcome: 'completed' | 'failed'): CodexEvent => ({
      type: 'turn_outcome',
      turnOutcome,
      model,
    });
    const record = (event: CodexEvent, minute: number) =>
      recordDojoExecutionEvent('switch', event, `2026-09-04T10:0${minute}:00Z`);
    record(outcome('early', 'failed'), 0);
    record(usage('a', 100, { model: 'model-a' }), 1);
    record(outcome('model-a', 'completed'), 2);
    record(usage('b', 100, { model: 'model-b' }), 3);
    record(outcome('model-b', 'failed'), 4);
    const rows = getUsageDataset().rows;
    expect(
      Object.fromEntries(rows.map((row) => [row.model, [row.turns, row.failedTurns]])),
    ).toEqual({ early: [1, 1], 'model-a': [1, 0], 'model-b': [1, 1] });
  });

  it('keeps a saved turn whose telemetry was lost', () => {
    session('gap', 'codex');
    const outcome: CodexEvent = { type: 'turn_outcome', turnOutcome: 'completed' };
    recordDojoExecutionEvent('gap', usage('g'), '2026-09-04T10:01:00Z');
    recordDojoExecutionEvent('gap', outcome, '2026-09-04T10:02:00.010Z');
    transcript('gap', 'g1', outcome, '2026-09-04T10:02:00.000Z');
    transcript('gap', 'g2', outcome, '2026-09-04T10:09:00.000Z');
    expect(getUsageDataset().rows.reduce((sum, row) => sum + row.turns, 0)).toBe(2);
  });

  it('includes cost attached to usage events in Dojo totals', () => {
    session('claude', 'claude');
    recordDojoExecutionEvent(
      'claude',
      usage('c', 100, { observedCostUsd: 0.25 }),
      '2026-09-04T10:01:00Z',
    );
    expect(getDojoAnalytics('ws', 30, new Date('2026-09-05T12:00:00Z')).current.cost).toBe(0.25);
  });
});
