import { dialog } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { SCHEMA_SQL } from '../../db/schema.js';
import {
  backgroundWorkNeeded,
  configureBackgroundWork,
  reconcileAutomationDaemon,
  reconcileAfterSave,
} from '../background-work.service.js';
import {
  installAutomationDaemon,
  uninstallAutomationDaemon,
} from '../automation-daemon.service.js';

vi.mock('electron', () => ({ dialog: { showErrorBox: vi.fn() } }));
const state = vi.hoisted(() => ({ enabled: false, loaded: false, schedules: 0, dojo: 0 }));
const db = new Database(':memory:');
db.exec(SCHEMA_SQL);
db.pragma('foreign_keys = OFF');
vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('../automation-persistence.service.js', () => ({
  countEnabledAutomations: () => state.schedules,
}));
vi.mock('../dojo.service.js', () => ({ countEnabledDojoConfigs: () => state.dojo }));
vi.mock('../automation-daemon.service.js', () => {
  const status = () => ({
    enabled: state.enabled,
    loaded: state.loaded,
    installed: state.loaded,
    supported: true,
  });
  return {
    isAutomationDaemonMode: () => false,
    getAutomationDaemonStatus: status,
    setBackgroundWorkEnabled: (enabled: boolean) => {
      state.enabled = enabled;
    },
    installAutomationDaemon: vi.fn(() => {
      state.loaded = true;
      return status();
    }),
    uninstallAutomationDaemon: vi.fn(() => {
      state.loaded = false;
      return status();
    }),
  };
});
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { enabled: false, loaded: false, schedules: 0, dojo: 0 });
  db.exec(
    'DELETE FROM factory_commands; DELETE FROM factory_runs; DELETE FROM factory_definitions',
  );
});

describe('device background work', () => {
  it('keeps a pending publication alive without granting permanent demand after a crash', () => {
    db.prepare("INSERT INTO factory_definitions VALUES ('a','w',?,'now')").run(
      JSON.stringify({ status: 'draft' }),
    );
    db.exec(
      "INSERT INTO factory_commands VALUES ('local:test','a','local-activation',NULL,datetime('now','-2 minutes'))",
    );
    expect(backgroundWorkNeeded()).toBe(true);
    db.exec("UPDATE factory_commands SET updated_at=datetime('now','-1 day')");
    expect(backgroundWorkNeeded()).toBe(false);
  });
  it('reports a service error separately after saving a schedule', () => {
    state.enabled = true;
    state.dojo = 1;
    vi.mocked(installAutomationDaemon).mockImplementationOnce(() => {
      throw new Error('start failed');
    });
    expect(reconcileAfterSave).not.toThrow();
    expect(dialog.showErrorBox).toHaveBeenCalledWith(
      expect.stringContaining('Changes saved'),
      expect.stringContaining('start failed'),
    );
  });
  it.each(['schedules', 'dojo'] as const)(
    'requires consent despite enabled %s and removes legacy jobs',
    async (kind) => {
      state[kind] = 1;
      state.loaded = true;
      expect(reconcileAutomationDaemon().loaded).toBe(false);
      expect(uninstallAutomationDaemon).toHaveBeenCalledOnce();
      expect(installAutomationDaemon).not.toHaveBeenCalled();
      expect((await configureBackgroundWork(true)).loaded).toBe(true);
      expect((await configureBackgroundWork(false)).loaded).toBe(false);
      expect(reconcileAutomationDaemon().loaded).toBe(false);
    },
  );
  it.each(['inactive', 'paused', 'draft', 'active'])(
    'counts only current local demand for %s factories',
    async (status) => {
      db.prepare("INSERT INTO factory_definitions VALUES ('a','w',?,'now')").run(
        JSON.stringify({ status, activatedAt: 'yesterday' }),
      );
      expect((await configureBackgroundWork(true)).loaded).toBe(status === 'active');
      db.prepare('UPDATE factory_definitions SET record_json=?').run(
        JSON.stringify({ status, executionOwner: false }),
      );
      expect(reconcileAutomationDaemon().loaded).toBe(false);
    },
  );
  it('waits for launchd to finish stopping before confirming a full quit', async () => {
    state.loaded = true;
    vi.mocked(uninstallAutomationDaemon).mockReturnValueOnce({
      mode: 'app',
      enabled: false,
      supported: true,
      installed: false,
      loaded: true,
    });
    const stopped = configureBackgroundWork(false);
    state.loaded = false;
    expect((await stopped).loaded).toBe(false);
  });
  it('receives remote resume commands only for paused organisation executors', () => {
    const record = {
      status: 'paused',
      activatedAt: 'yesterday',
      definition: { access: { kind: 'organization' } },
    };
    db.prepare("INSERT INTO factory_definitions VALUES ('a','w',?,'now')").run(
      JSON.stringify(record),
    );
    expect(backgroundWorkNeeded()).toBe(true);
    db.prepare('UPDATE factory_definitions SET record_json=?').run(
      JSON.stringify({ ...record, status: 'inactive' }),
    );
    expect(backgroundWorkNeeded()).toBe(false);
  });
  it.each(['paused', 'blocked'])(
    'keeps remote controls available for %s organisation runs after deactivation',
    (stage) => {
      const record = { status: 'inactive', definition: { access: { kind: 'organization' } } };
      db.prepare("INSERT INTO factory_definitions VALUES ('a','w',?,'now')").run(
        JSON.stringify(record),
      );
      db.prepare(
        "INSERT INTO factory_runs (id,factory_id,issue_key,stage,record_json,updated_at) VALUES ('r','a','i',?,'{}','now')",
      ).run(stage);
      expect(backgroundWorkNeeded()).toBe(true);
      db.exec("UPDATE factory_runs SET stage='cancelled'");
      expect(backgroundWorkNeeded()).toBe(false);
    },
  );
  it('retains the service while a paused run has a pending control', () => {
    db.prepare("INSERT INTO factory_definitions VALUES ('a','w',?,'now')").run(
      JSON.stringify({ status: 'inactive' }),
    );
    db.prepare(
      "INSERT INTO factory_runs (id,factory_id,issue_key,stage,record_json,updated_at) VALUES ('r','a','i','paused',?,'now')",
    ).run(JSON.stringify({ pendingControl: 'pause' }));
    expect(backgroundWorkNeeded()).toBe(true);
    db.exec("UPDATE factory_runs SET record_json='{}'");
    expect(backgroundWorkNeeded()).toBe(false);
  });
});
