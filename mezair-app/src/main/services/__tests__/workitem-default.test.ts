import Database from 'better-sqlite3';
import { afterAll, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema.js';
import { getSettings, updateSettings } from '../settings.service.js';

const db = new Database(':memory:');
vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('../auth.service.js', () => ({
  decryptSecret: (value: Buffer | null) => value?.toString(),
  readStoredSecret: () => ({ state: 'not-configured' }),
  encryptSecret: (value: string) => Buffer.from(value),
}));
afterAll(() => db.close());

it('keeps the saved default through switching and restoring a workspace with its own connection', async () => {
  db.exec(SCHEMA_SQL);
  db.exec(`INSERT INTO settings (id) VALUES (1);
    INSERT INTO workspaces (id, name, created_at, updated_at)
      VALUES ('pinned', 'Pinned', 'now', 'now'), ('other', 'Other', 'now', 'now');
    INSERT INTO workspace_preferences (workspace_id, workitems_json, updated_at)
      VALUES ('pinned', '{"workItemConnectionId":"B"}', 'now');`);
  updateSettings({
    workItemConnections: [
      { id: 'B', name: 'B', provider: 'linear' },
      { id: 'A', name: 'A', provider: 'linear' },
    ],
    activeWorkItemConnectionId: 'A',
  });
  for (const id of ['pinned', 'other', 'pinned']) {
    updateSettings({ activeWorkspaceId: id });
    expect(getSettings()).toMatchObject({
      activeWorkItemConnectionId: id === 'pinned' ? 'B' : 'A',
      defaultWorkItemConnectionId: 'A',
    });
  }
  vi.resetModules();
  const restored = await import('../settings.service.js');
  expect(restored.getSettings()).toMatchObject({
    activeWorkItemConnectionId: 'B',
    defaultWorkItemConnectionId: 'A',
  });
  restored.updateSettings({ activeWorkItemConnectionId: 'B' });
  expect(restored.getSettings().defaultWorkItemConnectionId).toBe('B');
});
