import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  CHECKPOINT_CLEANUP_TRIGGER_SQL,
  LEGACY_SCHEMA_REPAIR_SQL,
  MIGRATIONS,
  SCHEMA_SQL,
  SCHEMA_VERSION,
} from '../schema';
import {
  MAIN_V67_SCHEMA_SQL,
  MERGE_BASE_V66_SCHEMA_SQL,
  PRE_MERGE_BRANCH_MIGRATIONS,
} from './schema-merge-fixtures';

function applyMigration(db: Database.Database, migration: string): void {
  for (const statement of migration
    .replace(/^[ \t]*--[^\r\n]*/gm, '')
    .split(';')
    .map((value) => value.trim())
    .filter(Boolean)) {
    try {
      db.exec(statement);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('duplicate column')) {
        throw error;
      }
    }
  }
}

it('migrations 132 through 134 retain unconfirmed stops without inventing a boot ID', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE mesh_handoff_journal (handoff_id TEXT PRIMARY KEY, state TEXT);
      INSERT INTO mesh_handoff_journal VALUES ('old', 'source-quiescing');`);
    applyMigration(db, MIGRATIONS[132]);
    applyMigration(db, MIGRATIONS[133]);
    applyMigration(db, MIGRATIONS[134]);
    expect(db.prepare('SELECT * FROM mesh_handoff_journal').get()).toEqual({
      handoff_id: 'old',
      state: 'source-quiescing',
      source_stop_target: null,
      source_stop_boot_id: null,
      activation_replay_blocked: 0,
    });
  } finally {
    db.close();
  }
});

it('migration 115 preserves existing automation permissions without granting publishing', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE automation_definitions (
        id TEXT PRIMARY KEY, allow_repo_write INTEGER NOT NULL, allow_command_run INTEGER NOT NULL
      );
      INSERT INTO automation_definitions VALUES ('writer', 1, 1), ('reader', 0, 0);
    `);
    applyMigration(db, MIGRATIONS[115]!);
    expect(db.prepare('SELECT * FROM automation_definitions ORDER BY id').all()).toEqual([
      { id: 'reader', allow_repo_write: 0, allow_command_run: 0, allow_remote_publishing: 0 },
      { id: 'writer', allow_repo_write: 1, allow_command_run: 1, allow_remote_publishing: 0 },
    ]);
  } finally {
    db.close();
  }
});

it('migrates existing worker nodes to approval mode without enabling them', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE mesh_worker_state (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL, updated_at TEXT);
    INSERT INTO mesh_worker_state VALUES (1, 0, 'before');`);
  db.exec(MIGRATIONS[100]!);
  expect(db.prepare('SELECT enabled, max_permission_mode FROM mesh_worker_state').get()).toEqual({
    enabled: 0,
    max_permission_mode: 'on-request',
  });
  db.close();
});

it('adds local custom theme storage without disturbing the selected built-in theme', () => {
  const db = new Database(':memory:');
  try {
    db.exec(
      "CREATE TABLE settings (id INTEGER PRIMARY KEY, theme TEXT); INSERT INTO settings VALUES (1, 'light');",
    );
    db.exec(MIGRATIONS[119]!);
    expect(db.prepare('SELECT theme, custom_themes FROM settings WHERE id = 1').get()).toEqual({
      theme: 'light',
      custom_themes: '[]',
    });
  } finally {
    db.close();
  }
});

it('adds turn checkpoints and the busy-Enter preference with Guide as the default', () => {
  const db = new Database(':memory:');
  try {
    db.exec(
      "CREATE TABLE settings (id INTEGER PRIMARY KEY, theme TEXT); INSERT INTO settings VALUES (1, 'dark');" +
        'CREATE TABLE chat_threads (id TEXT PRIMARY KEY);',
    );
    for (const statement of MIGRATIONS[120]!
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean))
      db.exec(statement);
    expect(db.prepare('SELECT chat_busy_enter FROM settings WHERE id = 1').get()).toEqual({
      chat_busy_enter: 'guide',
    });
    db.exec("INSERT INTO chat_threads VALUES ('t1')");
    const insert = db.prepare(
      `INSERT INTO chat_checkpoints (id, thread_id, message_id, repo_id, commit_sha, ref_name, created_at)
       VALUES (?, 't1', 'm1', 'r1', 'abc', 'refs/mezair/checkpoints/t1/m1', 'now')`,
    );
    insert.run('c1');
    expect(() => insert.run('c2')).toThrow(/UNIQUE/);
  } finally {
    db.close();
  }
});

it('defaults workspaces to Local and preserves existing workspace Sync bindings', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE sync_bindings (entity_type TEXT NOT NULL, entity_id TEXT NOT NULL);
      INSERT INTO workspaces (id, name) VALUES ('bound', 'Bound'), ('local', 'Local');
      INSERT INTO sync_bindings (entity_type, entity_id)
        VALUES ('workspace-definition', 'bound');
    `);
    applyMigration(db, MIGRATIONS[105]!);

    expect(db.prepare('SELECT id, sync_selected FROM workspaces ORDER BY id').all()).toEqual([
      { id: 'bound', sync_selected: 1 },
      { id: 'local', sync_selected: 0 },
    ]);
    expect(db.prepare('SELECT COUNT(*) AS count FROM sync_paused_changes').get()).toEqual({
      count: 0,
    });
  } finally {
    db.close();
  }
});

describe('migration 114 share records and ticket receipts', () => {
  it('preserves old shares and supports thread audiences, account scope, and ticket receipts', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE shares (
          id TEXT PRIMARY KEY,
          item_type TEXT NOT NULL CHECK (item_type IN ('artifact', 'surface')),
          item_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          share_id TEXT NOT NULL UNIQUE,
          media_type TEXT NOT NULL,
          interactive INTEGER NOT NULL DEFAULT 0,
          title TEXT NOT NULL,
          expires_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          revoked_at TEXT
        );
        CREATE INDEX idx_shares_item ON shares(item_type, item_id, created_at DESC);
        INSERT INTO shares VALUES (
          'old-record', 'artifact', 'artifact-1', 3, 'old-share', 'text/markdown', 0,
          'Existing share', NULL, 'created', 'updated', NULL
        );
      `);

      applyMigration(db, MIGRATIONS[114]!);

      expect(
        db
          .prepare(
            'SELECT id, item_type, item_id, share_id, audience_json, backend_scope FROM shares',
          )
          .all(),
      ).toEqual([
        {
          id: 'old-record',
          item_type: 'artifact',
          item_id: 'artifact-1',
          share_id: 'old-share',
          audience_json: '{"kind":"link"}',
          backend_scope: null,
        },
      ]);
      db.prepare(
        `INSERT INTO shares
          (id, item_type, item_id, version, share_id, media_type, title, created_at, updated_at,
           audience_json, backend_scope)
         VALUES (?, ?, ?, 1, ?, 'application/vnd.mezair.share+json', ?, 'now', 'now', ?, ?)`,
      ).run(
        'thread-record',
        'thread',
        'thread-1',
        'thread-share',
        'Thread share',
        '{"kind":"organization","organizationId":"org-1"}',
        'account-scope-1',
      );
      db.prepare(
        `INSERT INTO shares
          (id, item_type, item_id, version, share_id, media_type, title, created_at, updated_at,
           audience_json, backend_scope)
         VALUES (?, ?, ?, 1, ?, 'application/vnd.mezair.share+json', ?, 'now', 'now', ?, ?)`,
      ).run(
        'remote-record',
        'remote-thread',
        'remote-1',
        'remote-share',
        'Mesh share',
        '{"kind":"link"}',
        'account-scope-2',
      );
      db.prepare(
        `INSERT INTO share_ticket_publications
          (id, share_record_id, connection_id, provider, ticket_id, ticket_title, status,
           created_at, updated_at, published_at)
         VALUES ('receipt-1', 'thread-record', 'connection-1', 'linear', 'ANV-1',
           'Thread ticket', 'published', 'created', 'updated', 'published')`,
      ).run();

      expect(
        db.prepare('SELECT item_type, audience_json, backend_scope FROM shares ORDER BY id').all(),
      ).toEqual([
        {
          item_type: 'artifact',
          audience_json: '{"kind":"link"}',
          backend_scope: null,
        },
        {
          item_type: 'remote-thread',
          audience_json: '{"kind":"link"}',
          backend_scope: 'account-scope-2',
        },
        {
          item_type: 'thread',
          audience_json: '{"kind":"organization","organizationId":"org-1"}',
          backend_scope: 'account-scope-1',
        },
      ]);
      expect(
        db.prepare('SELECT status, provider, ticket_id FROM share_ticket_publications').get(),
      ).toEqual({ status: 'published', provider: 'linear', ticket_id: 'ANV-1' });
    } finally {
      db.close();
    }
  });
});

describe('fresh database schema', () => {
  it('preserves integration receipts while adding a durable combination state', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE mesh_integrations (
          integration_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
          dispatch_ids_json TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('integrated', 'conflicted', 'failed')),
          result_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        INSERT INTO mesh_integrations VALUES ('old', 'run', 'ws', '[]', 'integrated', '{"receipt":true}', 'before', 'before');
      `);
      db.exec(MIGRATIONS[113]!);
      expect(
        db
          .prepare('SELECT state, result_json FROM mesh_integrations WHERE integration_id = ?')
          .get('old'),
      ).toEqual({ state: 'integrated', result_json: '{"receipt":true}' });
      db.prepare('INSERT INTO mesh_integrations VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        'new',
        'run',
        'ws',
        '[]',
        'integrating',
        '{}',
        'now',
        'now',
      );
      expect(db.prepare('SELECT COUNT(*) AS count FROM mesh_integrations').get()).toEqual({
        count: 2,
      });
    } finally {
      db.close();
    }
  });

  it('preserves legacy activation events without inventing journey identities', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE activation_events (
          id INTEGER PRIMARY KEY, event TEXT NOT NULL, payload TEXT, created_at TEXT NOT NULL
        );
        INSERT INTO activation_events VALUES (1, 'onboarding_started', NULL, '2026-10-18T12:00:00Z');
      `);
      db.exec(MIGRATIONS[112]!);
      expect(db.prepare('SELECT * FROM activation_events').get()).toEqual({
        id: 1,
        event: 'onboarding_started',
        payload: null,
        created_at: '2026-10-18T12:00:00Z',
        app_run_id: null,
        journey_id: null,
      });
      const indexes = db.prepare("PRAGMA index_list('activation_events')").all() as Array<{
        name: string;
      }>;
      expect(indexes.map((index) => index.name)).toEqual(
        expect.arrayContaining(['idx_activation_events_app_run', 'idx_activation_events_journey']),
      );
    } finally {
      db.close();
    }
  });

  it('adds model picker preferences to existing settings without changing their model', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE settings (id INTEGER PRIMARY KEY, openai_model TEXT);
        INSERT INTO settings VALUES (1, 'custom-model');
      `);
      db.exec(MIGRATIONS[111]!);
      expect(db.prepare('SELECT openai_model, model_picker FROM settings').get()).toEqual({
        openai_model: 'custom-model',
        model_picker: null,
      });
    } finally {
      db.close();
    }
  });

  it('migrates existing dashboard grants to add remembered browser trust storage', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE mesh_dashboard_grants (
          backend_id TEXT NOT NULL,
          account_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          browser_pub TEXT NOT NULL,
          dsk_wrapped BLOB,
          scopes_json TEXT NOT NULL,
          workspace_id TEXT,
          repo_ids_json TEXT NOT NULL DEFAULT '[]',
          enrollment_id TEXT,
          expires_at TEXT NOT NULL,
          seq INTEGER NOT NULL DEFAULT 0,
          state TEXT NOT NULL DEFAULT 'pending',
          request_json TEXT,
          last_published_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (backend_id, account_id, request_id)
        );
        INSERT INTO mesh_dashboard_grants
          (backend_id, account_id, request_id, browser_pub, scopes_json, expires_at,
           created_at, updated_at)
        VALUES ('backend', 'account', 'request', 'pub', '[]', 'later', 'now', 'now');
      `);

      applyMigration(db, MIGRATIONS[104]!);

      const grantColumns = new Set(
        (
          db.prepare('PRAGMA table_info(mesh_dashboard_grants)').all() as Array<{ name: string }>
        ).map((column) => column.name),
      );
      const trustColumns = new Set(
        (
          db.prepare('PRAGMA table_info(mesh_dashboard_browser_trusts)').all() as Array<{
            name: string;
          }>
        ).map((column) => column.name),
      );
      expect(grantColumns.has('trust_id')).toBe(true);
      expect(trustColumns).toEqual(
        new Set([
          'backend_id',
          'account_id',
          'trust_id',
          'proof_key_wrapped',
          'browser_pub',
          'origin',
          'target_enrollment_id',
          'workspace_bindings_json',
          'scopes_json',
          'enrollment_id',
          'expires_at',
          'state',
          'created_at',
          'updated_at',
        ]),
      );
      expect(db.prepare('SELECT request_id, trust_id FROM mesh_dashboard_grants').get()).toEqual({
        request_id: 'request',
        trust_id: null,
      });
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
          .get('idx_mesh_dashboard_grants_trust'),
      ).toEqual({ name: 'idx_mesh_dashboard_grants_trust' });
    } finally {
      db.close();
    }
  });

  it('migrates existing chat threads without losing read-only side-question purpose', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE chat_threads (
          id TEXT PRIMARY KEY,
          workspace_id TEXT,
          persona_id TEXT NOT NULL,
          title TEXT NOT NULL
        );
        INSERT INTO chat_threads (id, workspace_id, persona_id, title)
        VALUES ('parent', 'workspace-1', 'coder', 'Original thread');
      `);
      applyMigration(db, MIGRATIONS[98]);

      expect(
        db
          .prepare('SELECT purpose, side_question_of_thread_id FROM chat_threads WHERE id = ?')
          .get('parent'),
      ).toEqual({ purpose: 'normal', side_question_of_thread_id: null });

      db.pragma('foreign_keys = ON');
      db.prepare(
        `INSERT INTO chat_threads (
           id, workspace_id, persona_id, title, purpose, side_question_of_thread_id
         ) VALUES ('side', 'workspace-1', 'coder', 'Question', 'side-question', 'parent')`,
      ).run();
      db.prepare('DELETE FROM chat_threads WHERE id = ?').run('parent');

      expect(
        db
          .prepare('SELECT purpose, side_question_of_thread_id FROM chat_threads WHERE id = ?')
          .get('side'),
      ).toEqual({ purpose: 'side-question', side_question_of_thread_id: null });
    } finally {
      db.close();
    }
  });

  it('contains every settings column required by the settings service', () => {
    const db = new Database(':memory:');
    try {
      db.exec(SCHEMA_SQL);
      const columns = new Set(
        (db.prepare('PRAGMA table_info(settings)').all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      for (const requiredColumn of [
        'llm_provider',
        'enabled_llm_providers',
        'docs_provider',
        'notion_oauth_token',
        'notion_oauth_expiry',
        'notion_database_id',
        'github_pat',
        'github_username',
        'telemetry_enabled',
        'usage_statistics_enabled',
        'onboarding_step',
        'show_all_tools',
        'llm_gateway_api_key',
        'llm_gateway_billing_mode',
      ]) {
        expect(columns.has(requiredColumn), `Missing settings.${requiredColumn}`).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it('includes Canvas storage and Watchtower trigger columns', () => {
    const db = new Database(':memory:');
    try {
      db.exec(SCHEMA_SQL);
      const tableColumns = (table: string) =>
        new Set(
          (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
            (column) => column.name,
          ),
        );

      expect(tableColumns('chat_artifacts').has('storage_scope')).toBe(true);
      expect(tableColumns('chat_artifact_revisions').has('storage_scope')).toBe(true);
      expect(tableColumns('automation_definitions').has('trigger_mode')).toBe(true);
      expect(tableColumns('automation_definitions').has('watch_event')).toBe(true);
      expect(tableColumns('automation_definitions').has('watch_target_json')).toBe(true);
      expect(tableColumns('automation_definitions').has('watch_state_json')).toBe(true);
      expect(tableColumns('automation_runs').has('trigger_context_json')).toBe(true);
      expect(tableColumns('watchtower_events').has('source_id')).toBe(true);
      expect(tableColumns('watchtower_events').has('run_id')).toBe(true);
      expect(tableColumns('cloud_execution_connection').has('token')).toBe(true);
      expect(tableColumns('cloud_execution_connection').has('endpoint')).toBe(true);
      expect(tableColumns('chat_threads').has('provider_thread_provider')).toBe(true);
      expect(tableColumns('chat_sessions').has('provider')).toBe(true);
      expect(tableColumns('dojo_configs').has('enabled')).toBe(true);
      expect(tableColumns('dojo_reports').has('metrics_json')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('includes the MOB-01 companion enrollment policy table', () => {
    const db = new Database(':memory:');
    try {
      db.exec(SCHEMA_SQL);
      const columns = new Set(
        (
          db.prepare('PRAGMA table_info(companion_enrollment_policies)').all() as Array<{
            name: string;
          }>
        ).map((column) => column.name),
      );
      for (const requiredColumn of [
        'enrollment_id',
        'account_id',
        'display_name',
        'tier',
        'first_seen_at',
        'decided_at',
        'updated_at',
      ]) {
        expect(columns.has(requiredColumn), `Missing ${requiredColumn}`).toBe(true);
      }
      // Migration 80 is idempotent over a fresh schema.
      applyMigration(db, MIGRATIONS[80]);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'companion_enrollment_policies'",
          )
          .get(),
      ).toEqual({ name: 'companion_enrollment_policies' });
    } finally {
      db.close();
    }
  });

  it.each([
    {
      name: 'cloud execution version 56',
      setup: `
        CREATE TABLE settings (
          id INTEGER PRIMARY KEY,
          apple_foundation_models_mode TEXT DEFAULT 'off'
        );
        CREATE TABLE cloud_execution_connection (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          endpoint TEXT NOT NULL,
          token BLOB NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `,
    },
    {
      name: 'local model version 56',
      setup: `
        CREATE TABLE settings (
          id INTEGER PRIMARY KEY,
          apple_foundation_models_mode TEXT DEFAULT 'off',
          local_llm_mode TEXT DEFAULT 'off',
          local_llm_provider TEXT DEFAULT 'apple',
          local_llm_endpoint TEXT,
          local_llm_model TEXT
        );
      `,
    },
  ])('reconciles a database from $name', ({ setup }) => {
    const db = new Database(':memory:');
    try {
      db.exec(setup);
      applyMigration(db, MIGRATIONS[57]);

      const settingsColumns = new Set(
        (db.prepare('PRAGMA table_info(settings)').all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      const cloudColumns = new Set(
        (
          db.prepare('PRAGMA table_info(cloud_execution_connection)').all() as Array<{
            name: string;
          }>
        ).map((column) => column.name),
      );

      expect(SCHEMA_VERSION).toBe(134);
      for (const column of [
        'local_llm_mode',
        'local_llm_provider',
        'local_llm_endpoint',
        'local_llm_model',
      ]) {
        expect(settingsColumns.has(column), `Missing settings.${column}`).toBe(true);
      }
      expect(cloudColumns.has('endpoint')).toBe(true);
      expect(cloudColumns.has('token')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('preserves the role and active workspace when adding local setup preferences', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE settings (id INTEGER PRIMARY KEY, user_role TEXT, active_workspace_id TEXT);
        INSERT INTO settings VALUES (1, 'developer', 'existing');`);
      applyMigration(db, MIGRATIONS[127]);
      expect(db.prepare('SELECT * FROM settings').get()).toEqual({
        id: 1,
        user_role: 'developer',
        active_workspace_id: 'existing',
        onboarding_step: 'welcome',
        show_all_tools: 0,
      });
    } finally {
      db.close();
    }
  });

  it('preserves previously wrapped task keys without authorizing a new delivery on upgrade', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE mesh_task_keys (
        backend_id TEXT NOT NULL, account_id TEXT NOT NULL, job_id TEXT NOT NULL,
        key_wrapped BLOB NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY (backend_id, account_id, job_id)
      );
      INSERT INTO mesh_task_keys VALUES ('backend', 'account', 'req:old', X'010203', 'yesterday');`);
      applyMigration(db, MIGRATIONS[126]);
      expect(db.prepare('SELECT key_wrapped, delivery_json FROM mesh_task_keys').get()).toEqual({
        key_wrapped: Buffer.from([1, 2, 3]),
        delivery_json: null,
      });
    } finally {
      db.close();
    }
  });

  it('includes the sync mesh persistence tables', () => {
    const db = new Database(':memory:');
    try {
      db.exec(SCHEMA_SQL);
      const tableColumns = (table: string) =>
        new Set(
          (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
            (column) => column.name,
          ),
        );

      expect(tableColumns('device_enrollments').has('enrollment_generation')).toBe(true);
      expect(tableColumns('device_enrollments').has('revoked_at')).toBe(true);
      expect(tableColumns('sync_bindings').has('base_payload_json')).toBe(true);
      expect(tableColumns('sync_bindings').has('local_edit_generation')).toBe(true);
      expect(tableColumns('sync_bindings').has('acknowledged_generation')).toBe(true);
      expect(tableColumns('sync_outbox').has('enrollment_sequence')).toBe(true);
      expect(tableColumns('sync_outbox').has('payload_hash')).toBe(true);
      expect(tableColumns('sync_outbox').has('result_json')).toBe(true);
      expect(tableColumns('sync_state').has('consumed_sequence_high_water')).toBe(true);
      expect(tableColumns('sync_state').has('reset_required')).toBe(true);
      expect(tableColumns('sync_conflicts').has('remote_payload_json')).toBe(true);
      expect(tableColumns('sync_conflicts').has('resolution')).toBe(true);
      expect(tableColumns('sync_backends').has('base_url')).toBe(true);
      expect(tableColumns('sync_backends').has('deployment_id')).toBe(true);
      expect(tableColumns('sync_backends').has('display_name')).toBe(true);
      expect(tableColumns('sync_backends').has('profiles_json')).toBe(false);
      expect(tableColumns('sync_backends').has('auth_modes_json')).toBe(true);
      expect(tableColumns('sync_backends').has('pinned_descriptor_json')).toBe(true);
      expect(tableColumns('sync_backends').has('state')).toBe(true);
      expect(tableColumns('sync_backends').has('created_at')).toBe(true);
      expect(tableColumns('sync_backends').has('updated_at')).toBe(true);
      expect(tableColumns('sync_entitlement').has('backend_id')).toBe(true);
      expect(tableColumns('sync_entitlement').has('account_id')).toBe(true);
      expect(tableColumns('sync_entitlement').has('state')).toBe(true);
      expect(tableColumns('sync_entitlement').has('source')).toBe(true);
      expect(tableColumns('sync_entitlement').has('funded_by')).toBe(true);
      expect(tableColumns('sync_entitlement').has('organization_id')).toBe(true);
      expect(tableColumns('sync_entitlement').has('device_limit')).toBe(true);
      expect(tableColumns('sync_entitlement').has('checked_at')).toBe(true);
      expect(tableColumns('sync_entitlement').has('revision')).toBe(true);
      expect(tableColumns('sync_entitlement').has('reason')).toBe(true);
      expect(tableColumns('sync_entitlement').has('restricted')).toBe(true);

      const indexes = new Set(
        (
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{
            name: string;
          }>
        ).map((row) => row.name),
      );
      expect(indexes.has('uq_sync_bindings_scope_entity')).toBe(true);
      expect(indexes.has('idx_sync_outbox_scope_state')).toBe(true);
      expect(indexes.has('uq_sync_outbox_dispatched_entity')).toBe(true);
      expect(indexes.has('idx_sync_conflicts_scope_entity')).toBe(true);
      expect(indexes.has('uq_sync_backends_one_active')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('includes explicit browser workspace grant and receipt storage', () => {
    const db = new Database(':memory:');
    try {
      db.exec(SCHEMA_SQL);
      const grantColumns = new Set(
        (
          db.prepare('PRAGMA table_info(mesh_dashboard_grants)').all() as Array<{ name: string }>
        ).map((column) => column.name),
      );
      expect(grantColumns.has('workspace_id')).toBe(true);
      expect(grantColumns.has('repo_ids_json')).toBe(true);
      expect(grantColumns.has('enrollment_id')).toBe(true);
      const receiptColumns = new Set(
        (
          db.prepare('PRAGMA table_info(mesh_browser_command_receipts)').all() as Array<{
            name: string;
          }>
        ).map((column) => column.name),
      );
      expect(receiptColumns.has('payload_hash')).toBe(true);
      expect(receiptColumns.has('command_envelope_json')).toBe(true);
      expect(receiptColumns.has('claim_fence')).toBe(true);
      expect(receiptColumns.has('result_wrapped')).toBe(true);
      expect(receiptColumns.has('result_envelope_json')).toBe(true);
      expect(receiptColumns.has('result_published')).toBe(true);
      expect(receiptColumns.has('state')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('migrates a v68 database to the backend association table', () => {
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE settings (id INTEGER PRIMARY KEY)');
      applyMigration(db, MIGRATIONS[69]);
      const tables = new Set(
        (
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
            name: string;
          }>
        ).map((row) => row.name),
      );
      expect(tables.has('sync_backends'), 'Missing table sync_backends').toBe(true);
      const columns = new Set(
        (db.prepare('PRAGMA table_info(sync_backends)').all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      for (const column of [
        'id',
        'base_url',
        'deployment_id',
        'display_name',
        'profiles_json',
        'auth_modes_json',
        'pinned_descriptor_json',
        'state',
        'created_at',
        'updated_at',
      ]) {
        expect(columns.has(column), `Missing sync_backends.${column}`).toBe(true);
      }
      const indexes = new Set(
        (
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{
            name: string;
          }>
        ).map((row) => row.name),
      );
      expect(indexes.has('uq_sync_backends_one_active')).toBe(true);

      db.exec(`
        INSERT INTO sync_backends (
          id, base_url, deployment_id, display_name, profiles_json, auth_modes_json,
          pinned_descriptor_json, state, created_at, updated_at
        ) VALUES (
          'one', 'https://one.example/', 'one', 'One', '[]', '[]', '{}', 'active',
          '2026-09-11T00:00:00.000Z', '2026-09-11T00:00:00.000Z'
        )
      `);
      expect(() =>
        db.exec(`
          INSERT INTO sync_backends (
            id, base_url, deployment_id, display_name, profiles_json, auth_modes_json,
            pinned_descriptor_json, state, created_at, updated_at
          ) VALUES (
            'two', 'https://two.example/', 'two', 'Two', '[]', '[]', '{}', 'active',
            '2026-09-11T00:00:00.000Z', '2026-09-11T00:00:00.000Z'
          )
        `),
      ).toThrow(/unique/i);
    } finally {
      db.close();
    }
  });

  it('repairs a v68 database missing device enrollments before v70 alters it', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT);
        INSERT INTO schema_meta (key, value) VALUES ('schema_version', '68');
      `);

      // This is the historical collision: v68 is stamped, but the table from
      // the pre-merge v67 migration was never created.
      db.exec(LEGACY_SCHEMA_REPAIR_SQL);
      applyMigration(db, MIGRATIONS[69]);
      applyMigration(db, MIGRATIONS[70]);

      const columns = new Set(
        (db.prepare('PRAGMA table_info(device_enrollments)').all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      expect(columns.has('next_sequence')).toBe(true);
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sync_backends'")
          .get(),
      ).toEqual({ name: 'sync_backends' });
    } finally {
      db.close();
    }
  });

  it('migrates a v67 database to the sync mesh tables', () => {
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE settings (id INTEGER PRIMARY KEY)');
      applyMigration(db, MIGRATIONS[68]);
      const tables = new Set(
        (
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
            name: string;
          }>
        ).map((row) => row.name),
      );
      for (const table of [
        'device_enrollments',
        'sync_bindings',
        'sync_outbox',
        'sync_state',
        'sync_conflicts',
      ]) {
        expect(tables.has(table), `Missing table ${table}`).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it('migrates a v78 database to the hosted entitlement table', () => {
    const db = new Database(':memory:');
    try {
      applyMigration(db, MIGRATIONS[79]);
      const columns = new Set(
        (db.prepare('PRAGMA table_info(sync_entitlement)').all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      for (const column of [
        'backend_id',
        'account_id',
        'state',
        'source',
        'plan_key',
        'preview_ends_at',
        'access_until',
        'grace_until',
        'checked_at',
        'revision',
        'reason',
        'restricted',
        'updated_at',
      ]) {
        expect(columns.has(column), `Missing column ${column}`).toBe(true);
      }
      // Re-running must be a no-op for databases that already have the table.
      applyMigration(db, MIGRATIONS[79]);
    } finally {
      db.close();
    }
  });

  it('migrates hosted entitlement funding and device-limit fields', () => {
    const db = new Database(':memory:');
    try {
      applyMigration(db, MIGRATIONS[79]);
      db.prepare(
        `INSERT INTO sync_entitlement
           (backend_id, account_id, state, source, plan_key, checked_at, reason, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('backend', 'account', 'active', 'subscription', 'sync_personal', 'now', 'paid', 'now');
      applyMigration(db, MIGRATIONS[99]);
      const columns = new Set(
        (db.prepare('PRAGMA table_info(sync_entitlement)').all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      expect(columns.has('funded_by')).toBe(true);
      expect(columns.has('organization_id')).toBe(true);
      expect(columns.has('device_limit')).toBe(true);
      expect(
        db
          .prepare(
            `SELECT state, source, plan_key, funded_by, organization_id, device_limit
             FROM sync_entitlement WHERE backend_id = ? AND account_id = ?`,
          )
          .get('backend', 'account'),
      ).toEqual({
        state: 'active',
        source: 'subscription',
        plan_key: 'sync_personal',
        funded_by: 'none',
        organization_id: null,
        device_limit: 5,
      });
      applyMigration(db, MIGRATIONS[99]);
    } finally {
      db.close();
    }
  });

  it.each(['main', 'review development', 'workflow development'])(
    'reconciles version 62 from %s without losing review records',
    (variant) => {
      const db = new Database(':memory:');
      try {
        db.exec(SCHEMA_SQL);
        db.exec('ALTER TABLE automation_definitions DROP COLUMN workflow_template_id');
        if (variant !== 'main') {
          db.exec(`
            DROP TABLE change_reviews;
            DROP TABLE scoped_work_items_cache;
            ALTER TABLE code_reviews DROP COLUMN source_tree;
            ALTER TABLE security_audits DROP COLUMN source_tree;
          `);
        }
        if (variant === 'workflow development') {
          db.exec('ALTER TABLE automation_definitions ADD COLUMN workflow_template_id TEXT');
        }
        db.exec(`
          INSERT INTO repos (id, name, path) VALUES ('repo', 'Repo', '/repo');
          INSERT INTO code_reviews (id, repo_id, mode, scope_type)
            VALUES ('review', 'repo', 'quick_glance', 'latest_commit');
        `);
        applyMigration(db, MIGRATIONS[63]);
        applyMigration(db, MIGRATIONS[64]);
        expect(db.prepare('SELECT id, source_tree FROM code_reviews').get()).toEqual({
          id: 'review',
          source_tree: null,
        });
        expect(db.prepare('SELECT workflow_template_id FROM automation_definitions').all()).toEqual(
          [],
        );
        expect(db.prepare('SELECT * FROM change_reviews').all()).toEqual([]);
        expect(db.prepare('SELECT * FROM scoped_work_items_cache').all()).toEqual([]);
        expect(db.prepare('SELECT source_tree FROM security_audits').all()).toEqual([]);
      } finally {
        db.close();
      }
    },
  );

  it('reconciles a v65 database missing the v20 docs columns', () => {
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE settings (id INTEGER PRIMARY KEY, confluence_base_url TEXT)');
      applyMigration(db, MIGRATIONS[66]);
      // Re-running must be a no-op for databases that already have the columns.
      applyMigration(db, MIGRATIONS[66]);

      const columns = new Set(
        (db.prepare('PRAGMA table_info(settings)').all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      for (const column of [
        'docs_provider',
        'notion_oauth_token',
        'notion_oauth_expiry',
        'notion_database_id',
      ]) {
        expect(columns.has(column), `Missing settings.${column}`).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it('adds LLMGateway credentials when upgrading a current main database', () => {
    const db = new Database(':memory:');
    try {
      db.exec(SCHEMA_SQL);
      db.exec(`
        INSERT INTO settings (id, llm_provider, docs_provider)
        VALUES (1, 'cursor', 'notion');
        ALTER TABLE settings DROP COLUMN llm_gateway_api_key;
        ALTER TABLE settings DROP COLUMN llm_gateway_billing_mode;
        ALTER TABLE sync_backends ADD COLUMN profiles_json TEXT NOT NULL DEFAULT '[]';
        INSERT INTO schema_meta (key, value) VALUES ('schema_version', '66');
      `);

      for (let version = 67; version <= SCHEMA_VERSION; version += 1) {
        const migration = MIGRATIONS[version];
        if (migration) applyMigration(db, migration);
      }

      const row = db
        .prepare(
          'SELECT llm_provider, docs_provider, llm_gateway_api_key, llm_gateway_billing_mode FROM settings WHERE id = 1',
        )
        .get() as {
        llm_provider: string;
        docs_provider: string;
        llm_gateway_api_key: Buffer | null;
        llm_gateway_billing_mode: string;
      };
      expect(row.llm_provider).toBe('cursor');
      expect(row.docs_provider).toBe('notion');
      expect(row.llm_gateway_api_key).toBeNull();
      expect(row.llm_gateway_billing_mode).toBe('devpass');
    } finally {
      db.close();
    }
  });

  it('ignores semicolons inside standalone SQL comment lines', () => {
    const db = new Database(':memory:');
    try {
      applyMigration(
        db,
        'CREATE TABLE retained (id INTEGER);\n-- a comment; not SQL\nINSERT INTO retained VALUES (1);',
      );
      expect(db.prepare('SELECT id FROM retained').all()).toEqual([{ id: 1 }]);
    } finally {
      db.close();
    }
  });

  it('adds opt-in telemetry disabled by default', () => {
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE settings (id INTEGER PRIMARY KEY)');
      applyMigration(db, MIGRATIONS[58]);
      db.exec('INSERT INTO settings (id) VALUES (1)');

      const row = db.prepare('SELECT telemetry_enabled FROM settings WHERE id = 1').get() as {
        telemetry_enabled: number;
      };
      expect(row.telemetry_enabled).toBe(0);
    } finally {
      db.close();
    }
  });

  it('does not infer usage-statistics consent from existing crash-report consent', () => {
    const db = new Database(':memory:');
    try {
      db.exec(
        'CREATE TABLE settings (id INTEGER PRIMARY KEY, telemetry_enabled INTEGER NOT NULL DEFAULT 0)',
      );
      db.exec('INSERT INTO settings (id, telemetry_enabled) VALUES (1, 1)');
      applyMigration(db, MIGRATIONS[118]);
      expect(
        db.prepare('SELECT telemetry_enabled, usage_statistics_enabled FROM settings').get(),
      ).toEqual({
        telemetry_enabled: 1,
        usage_statistics_enabled: 0,
      });
    } finally {
      db.close();
    }
  });

  it('records Codex as the owner of existing provider thread ids', () => {
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE chat_threads (id TEXT PRIMARY KEY, provider_thread_id TEXT)');
      db.exec("INSERT INTO chat_threads (id, provider_thread_id) VALUES ('thread-1', 'remote-1')");
      applyMigration(db, MIGRATIONS[59]);

      const row = db
        .prepare('SELECT provider_thread_provider FROM chat_threads WHERE id = ?')
        .get('thread-1') as { provider_thread_provider: string };
      expect(row.provider_thread_provider).toBe('codex');
    } finally {
      db.close();
    }
  });

  it('adds Dojo storage and backfills session providers', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE workspaces (id TEXT PRIMARY KEY);
        CREATE TABLE chat_threads (
          id TEXT PRIMARY KEY,
          provider_thread_provider TEXT
        );
        CREATE TABLE chat_sessions (
          id TEXT PRIMARY KEY,
          thread_id TEXT
        );
        INSERT INTO chat_threads (id, provider_thread_provider) VALUES ('thread-1', 'cursor');
        INSERT INTO chat_sessions (id, thread_id) VALUES ('session-1', 'thread-1');
      `);
      applyMigration(db, MIGRATIONS[60]);

      const session = db
        .prepare('SELECT provider FROM chat_sessions WHERE id = ?')
        .get('session-1') as { provider: string };
      expect(session.provider).toBe('cursor');
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'dojo_reports'")
          .get(),
      ).toBeTruthy();
    } finally {
      db.close();
    }
  });

  describe('post-merge migration convergence', () => {
    const schemaShape = (db: Database.Database) => {
      const objects = (
        db
          .prepare(
            "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
          )
          .all() as Array<{ type: string; name: string }>
      ).map((row) => `${row.type}:${row.name}`);
      const columns: Record<string, string[]> = {};
      for (const row of db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>) {
        columns[row.name] = (
          db.prepare(`PRAGMA table_info(${row.name})`).all() as Array<{ name: string }>
        )
          .map((column) => column.name)
          .sort();
      }
      return { objects, columns };
    };

    const freshShape = () => {
      const db = new Database(':memory:');
      try {
        db.exec(SCHEMA_SQL);
        return schemaShape(db);
      } finally {
        db.close();
      }
    };

    const seedRows = (db: Database.Database, includeOutbox: boolean) => {
      db.exec(`
        INSERT INTO settings (id, llm_provider) VALUES (1, 'cursor');
        INSERT INTO workspaces (id, name, created_at, updated_at)
          VALUES ('ws-1', 'Seeded', '2026-09-11T00:00:00.000Z', '2026-09-11T00:00:00.000Z');
      `);
      if (includeOutbox) {
        db.exec(`
          INSERT INTO sync_outbox (
            change_id, backend_id, account_id, dataset_epoch, enrollment_id,
            entity_type, entity_id, schema_version, operation, payload_hash,
            local_edit_generation, created_at
          ) VALUES (
            'change-1', 'backend', 'account', 'epoch', 'enrollment',
            'workspace', 'ws-1', 76, 'update', 'hash', 1,
            '2026-09-11T00:00:00.000Z'
          );
        `);
      }
    };

    const buildBranchSnapshot = (throughVersion: number) => {
      const db = new Database(':memory:');
      db.exec(MERGE_BASE_V66_SCHEMA_SQL);
      for (let version = 67; version <= throughVersion; version += 1) {
        applyMigration(db, PRE_MERGE_BRANCH_MIGRATIONS[version]);
      }
      return db;
    };

    it.each([
      {
        name: 'main v67 (released gateway migration)',
        fromVersion: 67,
        includeOutbox: false,
        build: () => {
          const db = new Database(':memory:');
          db.exec(MAIN_V67_SCHEMA_SQL);
          return db;
        },
      },
      {
        name: 'pre-merge branch v67',
        fromVersion: 67,
        includeOutbox: false,
        build: () => buildBranchSnapshot(67),
      },
      {
        name: 'pre-merge branch v69',
        fromVersion: 69,
        includeOutbox: false,
        build: () => buildBranchSnapshot(69),
      },
      {
        name: 'pre-merge branch v76',
        fromVersion: 76,
        includeOutbox: true,
        build: () => buildBranchSnapshot(76),
      },
      {
        name: 'fresh merged schema',
        fromVersion: SCHEMA_VERSION,
        includeOutbox: true,
        build: () => {
          const db = new Database(':memory:');
          db.exec(SCHEMA_SQL);
          return db;
        },
      },
    ])('converges $name to the merged schema', ({ fromVersion, includeOutbox, build }) => {
      const db = build();
      try {
        seedRows(db, includeOutbox);
        for (let version = fromVersion + 1; version <= SCHEMA_VERSION; version += 1) {
          const migration = MIGRATIONS[version];
          if (migration) applyMigration(db, migration);
        }
        // Startup installs compound triggers after the column migrations.
        db.exec(CHECKPOINT_CLEANUP_TRIGGER_SQL);

        expect(schemaShape(db)).toEqual(freshShape());
        expect(db.prepare('SELECT id, llm_provider FROM settings WHERE id = 1').get()).toEqual({
          id: 1,
          llm_provider: 'cursor',
        });
        expect(db.prepare('SELECT id, name FROM workspaces WHERE id = ?').get('ws-1')).toEqual({
          id: 'ws-1',
          name: 'Seeded',
        });
        if (includeOutbox) {
          expect(
            db
              .prepare('SELECT change_id, entity_id, state FROM sync_outbox WHERE change_id = ?')
              .get('change-1'),
          ).toEqual({ change_id: 'change-1', entity_id: 'ws-1', state: 'pending' });
        }
      } finally {
        db.close();
      }
    });
  });
});

describe('inline surfaces and shares migrations (v109, v110)', () => {
  it('backfills artifact revisions and existing shares', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE chat_threads (id TEXT PRIMARY KEY);
        CREATE TABLE chat_artifacts (
          id TEXT PRIMARY KEY, thread_id TEXT, repo_id TEXT, source_message_id TEXT, title TEXT NOT NULL,
          kind TEXT NOT NULL, storage_scope TEXT NOT NULL DEFAULT 'repository', relative_path TEXT NOT NULL,
          file_path TEXT, content TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'draft', visibility TEXT NOT NULL DEFAULT 'local',
          source TEXT NOT NULL DEFAULT 'assistant', model TEXT, reasoning_effort TEXT,
          share_id TEXT, shared_url TEXT, shared_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE chat_artifact_revisions (
          id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, version INTEGER NOT NULL, source_message_id TEXT,
          title TEXT NOT NULL, kind TEXT NOT NULL, storage_scope TEXT NOT NULL DEFAULT 'repository',
          relative_path TEXT NOT NULL, file_path TEXT, content TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft', visibility TEXT NOT NULL DEFAULT 'local',
          source TEXT NOT NULL DEFAULT 'assistant', model TEXT, reasoning_effort TEXT,
          created_at TEXT NOT NULL, UNIQUE(artifact_id, version)
        );
        INSERT INTO chat_threads VALUES ('t1');
        INSERT INTO chat_artifacts (id, thread_id, title, kind, relative_path, content, version, share_id, shared_at, created_at, updated_at)
          VALUES ('a1', 't1', 'Plan', 'markdown', 'plan.md', '# v3', 3, 'shr_1', '2026-10-01', '2026-09-01', '2026-10-01'),
                 ('a2', 't1', 'Notes', 'markdown', 'notes.md', 'hi', 1, NULL, NULL, '2026-09-01', '2026-09-01');
      `);
      applyMigration(db, MIGRATIONS[109]!);
      applyMigration(db, MIGRATIONS[110]!);

      expect(
        db
          .prepare(
            'SELECT artifact_id, version, content FROM chat_artifact_revisions ORDER BY artifact_id',
          )
          .all(),
      ).toEqual([
        { artifact_id: 'a1', version: 3, content: '# v3' },
        { artifact_id: 'a2', version: 1, content: 'hi' },
      ]);
      expect(db.prepare('SELECT item_type, item_id, version, share_id FROM shares').all()).toEqual([
        { item_type: 'artifact', item_id: 'a1', version: 3, share_id: 'shr_1' },
      ]);
      for (const table of ['chat_sketches', 'surface_comments']) {
        expect(
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
        ).toEqual({ name: table });
      }
    } finally {
      db.close();
    }
  });
});

it('migration 117 preserves publication receipts and permits GitHub without losing uniqueness', () => {
  const db = new Database(':memory:');
  db.exec(SCHEMA_SQL.replace("'linear','jira','ado','github'", "'linear','jira','ado'"));
  db.exec(
    "INSERT INTO share_ticket_publications VALUES ('old','share','conn','linear','ANV-1','Old','uncertain','now','now',NULL)",
  );
  db.exec(MIGRATIONS[117]);
  expect(
    db.prepare('SELECT status FROM share_ticket_publications WHERE id = ?').get('old'),
  ).toEqual({ status: 'uncertain' });
  const insert = db.prepare('INSERT INTO share_ticket_publications VALUES (?,?,?,?,?,?,?,?,?,?)');
  insert.run(
    'new',
    'share',
    'github',
    'github',
    'https://github.com/acme/repo/issues/1',
    'New',
    'pending',
    'now',
    'now',
    null,
  );
  expect(() =>
    insert.run(
      'duplicate',
      'share',
      'github',
      'github',
      'https://github.com/acme/repo/issues/1',
      'New',
      'pending',
      'now',
      'now',
      null,
    ),
  ).toThrow();
  expect(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_share_ticket_publications_share'",
      )
      .get(),
  ).toBeDefined();
  db.close();
});

it('migrates v121 cleanup and retains independent submodule ref metadata across cascades', () => {
  const db = new Database(':memory:');
  try {
    db.exec(SCHEMA_SQL);
    db.exec('DROP TRIGGER queue_chat_checkpoint_cleanup; DROP TABLE chat_checkpoint_ref_manifest');
    applyMigration(db, MIGRATIONS[122]!);
    db.exec(CHECKPOINT_CLEANUP_TRIGGER_SQL);
    db.exec(`INSERT INTO repos(id,name,path) VALUES('r','Repo','/legacy');
      INSERT INTO chat_threads(id,persona_id,title) VALUES('t','coder','Thread');
      INSERT INTO chat_checkpoints(id,thread_id,message_id,repo_id,commit_sha,ref_name,created_at)
        VALUES('parent','t','m','r','sha','refs/mezair/checkpoints/p','now');
      INSERT INTO chat_checkpoint_ref_manifest VALUES('child','parent','/legacy/child','child-sha','refs/mezair/checkpoints/c');
      DELETE FROM repos WHERE id='r'; DELETE FROM chat_threads WHERE id='t';`);
    expect(
      db.prepare('SELECT id, repo_path FROM chat_checkpoint_cleanup ORDER BY id').all(),
    ).toEqual([
      { id: 'child', repo_path: '/legacy/child' },
      { id: 'parent', repo_path: '/legacy' },
    ]);
    expect(db.prepare('SELECT * FROM chat_checkpoint_ref_manifest').all()).toEqual([]);
  } finally {
    db.close();
  }
});
