import { createRequire } from 'node:module';
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);

function directory(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('unexpected worker credential directory');
  return Boolean(stat);
}

function erase(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('unsafe credential file');
  rmSync(file);
  if (lstatSync(file, { throwIfNoEntry: false })) throw new Error('credential cleanup failed');
}

function pruneCodex(home) {
  if (!directory(home)) return;
  for (const leaf of readdirSync(home)) {
    if (/^(?:\.?auth\.json(?:[.-].*)?|\.auth-.*\.tmp|credentials\.json)$/.test(leaf))
      erase(join(home, leaf));
  }
}

// Only the isolated worker supplies its image home. Refuse symlinks and
// hard links so a failed verification cannot become a saved snapshot.
export function pruneSourceCredentials(dataDir, imageHome) {
  if (!directory(dataDir)) throw new Error('worker data directory missing');
  erase(join(dataDir, 'sync-mesh-session.json'));
  const root = join(dataDir, 'mesh-codex-auth');
  if (directory(root)) {
    for (const name of readdirSync(root)) pruneCodex(join(root, name));
  }
  if (imageHome && directory(imageHome)) pruneCodex(join(imageHome, '.codex'));
  const terminal = join(dataDir, 'mesh-claude-terminal');
  if (directory(terminal)) {
    rmSync(terminal, { recursive: true });
    if (lstatSync(terminal, { throwIfNoEntry: false })) throw new Error('terminal cleanup failed');
  }
}

// Run only inside an isolated Linux worker, never on a customer's machine.
// Stop the boot process and all remaining descendants before the final pass.
// Fail closed if writers remain or the worker cannot be positively inspected.
export async function stopWorkerWriters() {
  if (process.platform !== 'linux' || !process.argv[1]?.startsWith('/opt/mezair/'))
    throw new Error('cannot verify isolated worker');
  const writers = () => {
    const rows = [];
    for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
      if (Number(pid) === process.pid || pid === '1') continue;
      try {
        const cmd = readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0');
        if (!cmd[0]) continue;
        const status = readFileSync('/proc/' + pid + '/status', 'utf8');
        const parent = Number(/^PPid:\s*(\d+)/m.exec(status)?.[1]);
        const env = readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0');
        const worker =
          cmd.some((v) => ['/opt/mezair/boot.mjs', '/opt/mezair/mezair-daemon.mjs'].includes(v)) ||
          env.some(
            (v) =>
              v.startsWith('MEZAIR_ENVIRONMENT_ID=') ||
              v.startsWith('CODEX_HOME=/var/lib/mezair/') ||
              v.startsWith('HOME=/var/lib/mezair/mesh-claude-terminal/'),
          );
        rows.push({ pid: Number(pid), parent, worker });
      } catch (error) {
        if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
      }
    }
    const pids = new Set(rows.filter((r) => r.worker).map((r) => r.pid));
    let before;
    do {
      before = pids.size;
      for (const row of rows) if (pids.has(row.parent)) pids.add(row.pid);
    } while (pids.size !== before);
    return pids;
  };
  const initial = writers();
  for (const pid of initial) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  for (let i = 0; i < 60; i++) {
    if (
      !writers().size &&
      ![...initial].some((pid) => {
        try {
          return readFileSync('/proc/' + pid + '/cmdline').length > 0;
        } catch (error) {
          if (error.code === 'ENOENT' || error.code === 'ESRCH') return false;
          throw error;
        }
      })
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('worker still running, refusing to snapshot');
}

/** A fresh /run vault key cannot unlock credential ciphertext from the old boot. */
export function resetVolatileWorkerCredentials(dataDir, databasePath = join(dataDir, 'mezair.db')) {
  pruneSourceCredentials(dataDir);
  erase(join(dataDir, 'secret-storage.json'));
  if (!existsSync(databasePath)) return;

  const Database = require('better-sqlite3');
  const db = new Database(databasePath);
  try {
    db.pragma('busy_timeout = 5000');
    db.pragma('secure_delete = ON');
    db.transaction(() => {
      const clearColumns = (table, columns) => {
        const present = db
          .prepare(`PRAGMA table_info("${table}")`)
          .all()
          .map((column) => column.name);
        for (const column of columns) {
          if (present.includes(column)) db.exec(`UPDATE "${table}" SET "${column}" = NULL`);
        }
      };
      clearColumns('settings', [
        'foundry_api_key', 'openai_api_key', 'ado_pat', 'work_item_connections', 'linear_api_key', 'jira_api_token',
        'confluence_pat', 'notion_oauth_token', 'github_pat', 'llm_gateway_api_key',
      ]);
      clearColumns('cloud_agent_provider_settings', ['credential_blob']);
      clearColumns('cloud_provider_connections', ['secret_blob']);
      if (
        db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='cloud_execution_connection'",
          )
          .get()
      )
        db.exec('DELETE FROM cloud_execution_connection');
    })();
    if (db.pragma('wal_checkpoint(TRUNCATE)')[0]?.busy)
      throw new Error('worker database still busy');
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  if (process.argv[2] !== 'prune') throw new Error('unknown snapshot lifecycle operation');
  await stopWorkerWriters();
  const dataDir = process.env.MEZAIR_DATA_DIR ?? '/var/lib/mezair';
  resetVolatileWorkerCredentials(dataDir);
  pruneSourceCredentials(dataDir, '/root');
  erase('/run/mezair/vault/worker.key');
  erase('/run/mezair/bootstrap.json');
}
