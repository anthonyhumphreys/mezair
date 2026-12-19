import { acquireCheckpointPaths } from '../chat-checkpoint-locks.js';
import { deleteChatThread } from '../chat-persistence.service.js';
import { deleteLocalEntity } from '../sync-entity-domain.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { SCHEMA_SQL } from '../../db/schema.js';

const inMemoryDb = new Database(':memory:');
inMemoryDb.pragma('foreign_keys = ON');
inMemoryDb.exec(SCHEMA_SQL);
inMemoryDb.exec('INSERT OR IGNORE INTO settings (id) VALUES (1)');

vi.mock('../../db/database.js', () => ({
  getDb: () => inMemoryDb,
}));

const settingsState = vi.hoisted(() => ({
  current: {
    workItemConnections: [] as Array<{ id: string; name: string; provider: 'linear' }>,
    defaultWorkItemConnectionId: undefined as string | undefined,
    activeWorkItemConnectionId: undefined as string | undefined,
  },
}));

vi.mock('../settings.service.js', () => ({
  getSettings: () => settingsState.current,
}));

import {
  createWorkspace,
  removeReposFromWorkspace,
  deleteWorkspace,
  getWorkspacePreferences,
  updateWorkspace,
} from '../workspace.service.js';

function seedWorkspace(id: string): void {
  inMemoryDb
    .prepare(
      `INSERT INTO workspaces (id, name, created_at, updated_at)
       VALUES (?, ?, datetime('now'), datetime('now'))`,
    )
    .run(id, id);
}

beforeEach(() => {
  inMemoryDb.exec('DELETE FROM chat_messages');
  inMemoryDb.exec('DELETE FROM chat_sessions');
  inMemoryDb.exec('DELETE FROM chat_threads');
  inMemoryDb.exec('DELETE FROM workspaces');
  inMemoryDb.exec('UPDATE settings SET active_workspace_id = NULL WHERE id = 1');
  settingsState.current = {
    workItemConnections: [],
    defaultWorkItemConnectionId: undefined,
    activeWorkItemConnectionId: undefined,
  };
});

describe('workspace work item connections', () => {
  it('persists the selected connection during workspace creation', () => {
    settingsState.current = {
      workItemConnections: [{ id: 'client-linear', name: 'Client Linear', provider: 'linear' }],
      defaultWorkItemConnectionId: 'client-linear',
      activeWorkItemConnectionId: 'client-linear',
    };

    const workspace = createWorkspace({
      name: 'Client app',
      workItemConnectionId: 'client-linear',
    });

    expect(getWorkspacePreferences(workspace.id)?.workitems.workItemConnectionId).toBe(
      'client-linear',
    );
  });

  it('uses the configured default for new and legacy workspaces even when another is pinned', () => {
    settingsState.current = {
      workItemConnections: [
        { id: 'internal-linear', name: 'Internal', provider: 'linear' },
        { id: 'client-linear', name: 'Client', provider: 'linear' },
      ],
      defaultWorkItemConnectionId: 'internal-linear',
      activeWorkItemConnectionId: 'client-linear',
    };
    const created = createWorkspace({ name: 'New workspace' });
    expect(getWorkspacePreferences(created.id)?.workitems.workItemConnectionId).toBe(
      'internal-linear',
    );
    seedWorkspace('legacy-workspace');
    inMemoryDb
      .prepare(
        `INSERT INTO workspace_preferences
          (workspace_id, workitems_json, docs_json, launch_json, updated_at)
         VALUES (?, '{}', '{}', '{}', datetime('now'))`,
      )
      .run('legacy-workspace');

    expect(getWorkspacePreferences('legacy-workspace')?.workitems.workItemConnectionId).toBe(
      'internal-linear',
    );
  });

  it('rejects an unknown connection during workspace creation', () => {
    expect(() =>
      createWorkspace({ name: 'Haunted workspace', workItemConnectionId: 'missing' }),
    ).toThrow('Work item connection not found: missing');
  });
});

describe('workspace Sync selection', () => {
  it('keeps new workspaces local unless Sync is explicitly selected', () => {
    const local = createWorkspace({ name: 'Local workspace' });
    const synced = createWorkspace({ name: 'Synced workspace', syncSelected: true });

    expect(local.syncSelected).toBe(false);
    expect(synced.syncSelected).toBe(true);
    expect(
      inMemoryDb.prepare('SELECT sync_selected FROM workspaces WHERE id = ?').get(local.id),
    ).toEqual({ sync_selected: 0 });
  });

  it('updates the local Sync choice without deleting workspace rows', () => {
    const workspace = createWorkspace({ name: 'Project', syncSelected: true });

    const local = updateWorkspace(workspace.id, { syncSelected: false });
    expect(local.syncSelected).toBe(false);
    expect(inMemoryDb.prepare('SELECT id FROM workspaces WHERE id = ?').get(workspace.id)).toEqual({
      id: workspace.id,
    });

    expect(updateWorkspace(workspace.id, { syncSelected: true }).syncSelected).toBe(true);
  });
});

describe('workspace deletion', () => {
  it('deletes workspace chat threads with their sessions and messages', () => {
    seedWorkspace('ws-delete');
    seedWorkspace('ws-keep');

    inMemoryDb.prepare('UPDATE settings SET active_workspace_id = ? WHERE id = 1').run('ws-delete');
    inMemoryDb
      .prepare(
        `INSERT INTO chat_threads (id, workspace_id, persona_id, title)
         VALUES (?, ?, ?, ?)`,
      )
      .run('thread-delete', 'ws-delete', 'coder', 'Thread to delete');
    inMemoryDb
      .prepare(
        `INSERT INTO chat_threads (id, workspace_id, persona_id, title)
         VALUES (?, ?, ?, ?)`,
      )
      .run('thread-keep', 'ws-keep', 'coder', 'Thread to keep');
    inMemoryDb
      .prepare(
        `INSERT INTO chat_sessions (id, thread_id, persona_id)
         VALUES (?, ?, ?)`,
      )
      .run('session-delete', 'thread-delete', 'coder');
    inMemoryDb
      .prepare(
        `INSERT INTO chat_messages (id, thread_id, session_id, role, content)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run('message-delete', 'thread-delete', 'session-delete', 'user', 'Delete me');
    inMemoryDb
      .prepare(
        `INSERT INTO chat_messages (id, thread_id, role, content)
         VALUES (?, ?, ?, ?)`,
      )
      .run('message-keep', 'thread-keep', 'user', 'Keep me');

    expect(() => deleteWorkspace('ws-delete')).not.toThrow();

    expect(
      inMemoryDb.prepare('SELECT COUNT(*) AS count FROM workspaces WHERE id = ?').get('ws-delete'),
    ).toEqual({
      count: 0,
    });
    expect(
      inMemoryDb
        .prepare('SELECT COUNT(*) AS count FROM chat_threads WHERE id = ?')
        .get('thread-delete'),
    ).toEqual({ count: 0 });
    expect(
      inMemoryDb
        .prepare('SELECT COUNT(*) AS count FROM chat_sessions WHERE id = ?')
        .get('session-delete'),
    ).toEqual({ count: 0 });
    expect(
      inMemoryDb
        .prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE id = ?')
        .get('message-delete'),
    ).toEqual({ count: 0 });
    expect(
      inMemoryDb.prepare('SELECT active_workspace_id FROM settings WHERE id = 1').get(),
    ).toEqual({
      active_workspace_id: null,
    });
    expect(
      inMemoryDb
        .prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE id = ?')
        .get('message-keep'),
    ).toEqual({
      count: 1,
    });
  });
});

it('keeps undo rows and membership intact through real deletion entry points during a rewind', () => {
  seedWorkspace('protected-workspace');
  inMemoryDb.exec(`INSERT OR REPLACE INTO repos(id,name,path) VALUES('protected-repo','Repo','/protected-checkout');
    INSERT INTO workspace_repos(workspace_id,repo_id,added_at) VALUES('protected-workspace','protected-repo','now');
    INSERT INTO chat_threads(id,workspace_id,persona_id,title,repo_ids_json) VALUES('protected-thread','protected-workspace','coder','Thread','["protected-repo"]');
    INSERT INTO chat_checkpoints(id,thread_id,message_id,repo_id,commit_sha,ref_name,repo_path,kind,created_at) VALUES('protected-undo','protected-thread','undo','protected-repo','sha','refs/mezair/checkpoints/undo','/protected-checkout','restore','now');`);
  const release = acquireCheckpointPaths(['/protected-checkout']);
  try {
    for (const mutate of [
      () => deleteChatThread('protected-thread'),
      () => deleteWorkspace('protected-workspace'),
      () => deleteLocalEntity('workspace-definition', 'protected-workspace'),
      () => removeReposFromWorkspace('protected-workspace', ['protected-repo']),
    ])
      expect(mutate).toThrow('Wait for file rewind');
  } finally {
    release();
  }
  expect(
    inMemoryDb.prepare("SELECT id FROM chat_checkpoints WHERE id='protected-undo'").get(),
  ).toEqual({ id: 'protected-undo' });
  expect(
    inMemoryDb
      .prepare("SELECT repo_id FROM workspace_repos WHERE workspace_id='protected-workspace'")
      .get(),
  ).toEqual({ repo_id: 'protected-repo' });
  removeReposFromWorkspace('protected-workspace', ['protected-repo']);
  deleteChatThread('protected-thread');
  expect(
    inMemoryDb.prepare("SELECT id FROM chat_checkpoints WHERE id='protected-undo'").get(),
  ).toBeUndefined();
});
