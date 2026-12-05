import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../database';
import { MIGRATIONS, SCHEMA_SQL, SCHEMA_VERSION } from '../schema';
import { MAIN_V67_SCHEMA_SQL } from './schema-merge-fixtures';

vi.mock('electron', () => ({ app: {} }));

describe('legacy database startup', () => {
  it('removes the retired profile column and preserves the pinned backend on retry', () => {
    const db = new Database(':memory:');
    try {
      db.exec(SCHEMA_SQL);
      db.exec(`
        ALTER TABLE sync_backends ADD COLUMN profiles_json TEXT NOT NULL DEFAULT '[]';
        INSERT INTO sync_backends (
          id, base_url, auth_modes_json, pinned_descriptor_json, state, created_at, updated_at
        ) VALUES ('backend', 'https://backend.example/', '[]', '{}', 'paused', 'then', 'now');
        INSERT INTO schema_meta VALUES ('schema_version', '123');
      `);
      runMigrations(db, 'dark');
      db.exec("UPDATE schema_meta SET value = '123' WHERE key = 'schema_version'");
      runMigrations(db, 'dark');

      expect(db.prepare('SELECT * FROM sync_backends').get()).toMatchObject({
        id: 'backend',
        pinned_descriptor_json: '{}',
        state: 'paused',
      });
      expect(db.prepare('SELECT * FROM sync_backends').get()).not.toHaveProperty('profiles_json');
    } finally {
      db.close();
    }
  });

  it('upgrades v120 checkpoints without losing cleanup metadata on cascaded deletion', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys = ON');
      db.exec(SCHEMA_SQL);
      db.exec(`DROP TRIGGER queue_chat_checkpoint_cleanup;
        DROP TRIGGER retain_legacy_checkpoint_path;
        DROP TABLE chat_checkpoint_ref_manifest;
        ALTER TABLE chat_checkpoints DROP COLUMN repo_path;
        DROP TABLE chat_checkpoint_cleanup;
        INSERT OR REPLACE INTO schema_meta VALUES('schema_version','120');
        INSERT INTO repos(id,name,path) VALUES('r','Repo','/checkout');
        INSERT INTO chat_threads(id,persona_id,title) VALUES('t','coder','Thread');
        INSERT INTO chat_checkpoints(id,thread_id,message_id,repo_id,commit_sha,ref_name,created_at)
          VALUES('c','t','m','r','sha','refs/mezair/checkpoints/t/m','now');`);
      runMigrations(db, 'dark');
      runMigrations(db, 'dark');
      db.exec("DELETE FROM chat_threads WHERE id = 't'");
      expect(db.prepare('SELECT repo_path, ref_name FROM chat_checkpoint_cleanup').get()).toEqual({
        repo_path: '/checkout',
        ref_name: 'refs/mezair/checkpoints/t/m',
      });
    } finally {
      db.close();
    }
  });
  it.each([68, 69, 81])('repairs missing sync tables after migration v%i', (throughVersion) => {
    const version = Math.min(throughVersion, 69);
    const db = new Database(':memory:');
    const fresh = new Database(':memory:');
    try {
      db.exec(MAIN_V67_SCHEMA_SQL);
      db.prepare("INSERT OR REPLACE INTO schema_meta VALUES ('schema_version', ?)").run(
        String(version),
      );
      db.exec("INSERT INTO settings (id, llm_provider) VALUES (1, 'cursor')");

      if (throughVersion === 81) {
        // Reproduce the persisted state after the old repair got as far as v82.
        db.exec(MIGRATIONS[68]);
        for (const table of ['sync_bindings', 'sync_outbox', 'sync_state', 'sync_conflicts']) {
          db.exec(`DROP TABLE ${table}`);
        }
        for (let migration = 69; migration <= 81; migration += 1) {
          for (const statement of MIGRATIONS[migration]
            .replace(/^[ \t]*--[^\r\n]*/gm, '')
            .split(';')
            .map((value) => value.trim())
            .filter(Boolean)) {
            try {
              db.exec(statement);
            } catch (error) {
              if (!(error instanceof Error) || !error.message.includes('duplicate column'))
                throw error;
            }
          }
        }
      }

      runMigrations(db, 'dark');
      // A second startup must leave the upgraded database usable.
      runMigrations(db, 'dark');
      fresh.exec(SCHEMA_SQL);
      const tables = (database: Database.Database) =>
        database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
      expect(tables(db)).toEqual(tables(fresh));
      for (const { name } of tables(fresh) as Array<{ name: string }>) {
        const columns = (database: Database.Database) =>
          (database.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>)
            .map((column) => column.name)
            .sort();
        expect(columns(db), name).toEqual(columns(fresh));
      }
      expect(
        db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get(),
      ).toEqual({
        value: String(SCHEMA_VERSION),
      });
      expect(db.prepare('SELECT llm_provider FROM settings WHERE id = 1').get()).toEqual({
        llm_provider: 'cursor',
      });
    } finally {
      db.close();
      fresh.close();
    }
  });
});
