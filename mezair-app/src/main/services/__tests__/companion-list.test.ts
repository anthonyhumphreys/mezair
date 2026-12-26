import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema.js';
import { listMeshCompanionChatThreads } from '../mobile-companion.service.js';

vi.mock('electron', () => ({ app: {}, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../codex-session.service.js', () => ({
  listActiveCodexSessions: () => [],
  listPendingApprovalRequests: () => [],
}));
vi.mock('../../db/database.js', () => ({ getDb: () => db }));
const queries: string[] = [];
const db = new Database(':memory:', { verbose: (sql) => queries.push(String(sql)) });

it('reads model defaults once per thread list and sees changes on the next request', () => {
  db.exec(SCHEMA_SQL);
  db.exec("INSERT OR REPLACE INTO settings(id, reasoning_level) VALUES (1, 'high')");
  const insert = db.prepare(
    "INSERT INTO chat_threads(id, persona_id, title, provider_thread_provider) VALUES (?, 'coder', 'Fixture', 'codex')",
  );
  for (let i = 0; i < 40; i++) insert.run(String(i));
  queries.length = 0;
  const threads = listMeshCompanionChatThreads();
  expect(threads).toHaveLength(40);
  expect(threads.every((thread) => thread.reasoningEffort === 'high')).toBe(true);
  const reads = queries.filter((sql) => /SELECT \* FROM settings/i.test(sql)).length;
  expect(reads).toBe(1);
  db.exec("UPDATE settings SET reasoning_level = 'medium' WHERE id = 1");
  expect(listMeshCompanionChatThreads()[0].reasoningEffort).toBe('medium');
  db.close();
});
