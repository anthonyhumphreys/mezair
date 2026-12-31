// Exercise the real CLI in separate processes. Run from outside the package so
// missing assets or imports cannot be hidden by the operator's working directory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import hostedTargets from '../cloud/backend/hosted-targets.ci.json' with { type: 'json' };
import descriptor from '../cloud/contract/fixtures/valid-descriptor.json' with { type: 'json' };

const cli = resolve(process.argv[2] ?? 'dist-daemon/mezair-daemon.mjs');
const home = mkdtempSync(join(tmpdir(), 'mezair-daemon-cli-'));
const data = join(home, 'profile');
const portOwner = createServer();
let db;
function invoke(args, expected = 0, nodeArgs = [], input) {
  const result = spawnSync(process.execPath, [...nodeArgs, cli, ...args], {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH, MEZAIR_DATA_DIR: data },
    encoding: 'utf8',
    input,
    timeout: 8000,
    killSignal: 'SIGKILL',
  });
  assert.ifError(result.error);
  assert.equal(result.status, expected, args.join(' ') + '\n' + result.stderr);
  return result;
}
try {
  const deployment = (process.env.MEZAIR_DEPLOYMENT_ENV ?? 'production').trim().toLowerCase();
  const hosted = hostedTargets.environments[deployment].baseUrl;
  const signInHelp = invoke(['sign-in', '--help']).stdout;
  assert.ok(signInHelp.includes('mezair-daemon sign-in [--api-url <url>] [--worker]'));
  assert.ok(signInHelp.includes(hosted));
  assert.match(invoke(['sign-in', '--api-url'], 1).stderr, /--api-url requires a URL/);
  console.log('PASS Sign-in advertises the hosted default and rejects a missing override value');

  const status = () => JSON.parse(invoke(['status', '--json']).stdout);
  assert.equal(status().auth.state, 'signed-out');
  db = new Database(join(data, 'mezair.db'), { fileMustExist: true });
  // A rejected refresh can leave a signed-out profile with a different active backend.
  // Capture discovery and the public WorkOS client ID, stopping before any real network I/O.
  const custom = 'https://custom.example.test/prefix';
  writeFileSync(
    join(home, 'sign-in.mjs'),
    `
    globalThis.fetch = async (url, init) => {
      if (init.method === 'GET') {
        console.log(url);
        const id = url.startsWith('${custom}/') ? 'custom' : 'hosted';
        return Response.json({
          ...${JSON.stringify(descriptor)}, deploymentId: id, authModes: ['workos-device'],
          auth: { issuer: 'https://api.workos.com/user_management', publicClientId: 'client_' + id, scopes: ['openid'] },
        });
      }
      console.log(new URLSearchParams(init.body).get('client_id'));
      return new Response(null, { status: 400 });
    };
  `,
  );
  const mock = ['--import', './sign-in.mjs'];
  const fresh = invoke(['sign-in', '--worker'], 1, mock);
  assert.equal(fresh.stdout, '', 'An unconfigured profile must not start discovery or WorkOS');
  assert.match(fresh.stderr, /vault setup --passphrase-stdin/);
  assert.match(invoke(['status']).stdout, /vault setup/);
  const passphrase = randomUUID();
  invoke(['vault', 'setup', '--passphrase-stdin'], 0, [], passphrase);
  const locked = invoke(['sign-in', '--api-url', custom, '--worker'], 1, mock);
  assert.equal(locked.stdout, '', 'A locked profile must not start discovery or WorkOS');
  assert.equal(
    locked.stderr.trim(),
    '[mezair-daemon] Vault locked. Keep your original `mezair-daemon sign-in` flags, add `--vault-passphrase-stdin` and pipe the passphrase to that command.',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_backends').get().n, 0);
  assert.equal(status().meshWorker.enabled, false);
  console.log('PASS Missing or locked storage stops sign-in before network or backend changes');

  function checkSignIn(url, id) {
    const args = url === hosted ? ['sign-in'] : ['sign-in', '--api-url', url];
    const result = invoke([...args, '--vault-passphrase-stdin'], 1, mock, passphrase);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
      url + '/.well-known/mezair-backend',
      'client_' + id,
    ]);
  }
  checkSignIn(custom, 'custom');
  db.exec("UPDATE sync_backends SET state = 'active' WHERE id = 'custom'");
  checkSignIn(hosted, 'hosted');
  db.exec("UPDATE sync_backends SET state = 'active' WHERE id = 'hosted'");
  checkSignIn(custom, 'custom');
  assert.equal(status().syncEnabled, false);
  console.log('PASS Hosted and overridden sign-in use the discovered backend after session expiry');

  // Browser approval can succeed even when the account has no free device slot.
  writeFileSync(
    join(home, 'approved.mjs'),
    `
    import { existsSync } from 'node:fs';
    import './sign-in.mjs';
    const discovery = globalThis.fetch;
    const full = existsSync('at-limit');
    globalThis.fetch = async (url, init) => {
      if (init.method === 'GET') return discovery(url, init);
      if (url === '${hosted}/v1/session/revoke' &&
          new Headers(init.headers).get('authorization') === 'Bearer private-access-token' &&
          JSON.parse(init.body).refreshToken === 'private-refresh-token') {
        console.log('authenticated sign-out');
        return Response.json({ revoked: true });
      }
      if (url === 'https://api.workos.com/user_management/authorize/device') {
        return Response.json({
          device_code: 'private-device-code', user_code: full ? 'FIRST-CODE' : 'NEW-CODE',
          verification_uri: 'https://example.authkit.app/device', expires_in: 60, interval: 1,
        });
      }
      if (url === '${hosted}/v1/enroll' && JSON.parse(init.body).proof.deviceCode === 'private-device-code') {
        if (full) {
          return Response.json({
            error: { code: 'device-limit', message: 'private-detail', details: { used: 5, limit: 5 } },
          }, { status: 403 });
        }
        return Response.json({
          accountId: 'test-account', enrollmentId: 'test-enrollment', datasetEpoch: 'one',
          credentialGeneration: 1, accessExpiresAt: new Date(Date.now() + 3600000).toISOString(),
          accessToken: 'private-access-token', refreshToken: 'private-refresh-token',
        });
      }
      return Response.json({ error: { code: 'forbidden' } }, { status: 403 });
    };
    `,
  );
  const approval = ['--import', './approved.mjs'];
  const signIn = ['sign-in', '--vault-passphrase-stdin'];
  const sessionPath = join(data, 'sync-mesh-session.json');
  writeFileSync(join(home, 'at-limit'), '');
  const limited = invoke([...signIn, '--worker'], 1, approval, passphrase);
  assert.match(limited.stdout, /FIRST-CODE/);
  assert.match(
    limited.stderr,
    /device limit.*selected backend.*revoke an unused device.*same flags.*new code/is,
  );
  assert.match(limited.stderr, /production.*Account → Devices/i);
  assert.match(limited.stderr, /staging.*custom.*Enrolled devices.*connected to that service/i);
  assert.doesNotMatch(limited.stdout + limited.stderr, /private-/);
  assert.equal(existsSync(sessionPath), false);
  assert.equal(status().meshWorker.enabled, false);
  console.log('PASS Device limit explains how to retry without saving a session or enabling Mesh');

  rmSync(join(home, 'at-limit'));
  const approved = invoke(signIn, 0, approval, passphrase);
  assert.match(approved.stdout, /NEW-CODE/);
  assert.match(approved.stdout, /\[mezair-daemon\] signed in\./);
  const saved = readFileSync(sessionPath, 'utf8');
  assert.doesNotMatch(approved.stdout + approved.stderr + saved, /private-(device|access|refresh)/);
  assert.ok(!saved.includes(passphrase));
  const reopened = JSON.parse(
    invoke(['status', '--json', '--vault-passphrase-stdin'], 0, [], passphrase).stdout,
  );
  assert.equal(reopened.auth.state, 'signed-in');
  assert.equal(reopened.auth.enrollmentId, 'test-enrollment');
  assert.equal(reopened.credentialIssue, undefined);
  assert.equal(reopened.syncEnabled, false);
  assert.equal(reopened.meshWorker.enabled, false);
  const logout = invoke(['sign-out', '--vault-passphrase-stdin'], 0, approval, passphrase);
  assert.match(logout.stdout, /authenticated sign-out/);
  assert.doesNotMatch(logout.stdout + logout.stderr, /private-/);
  console.log(
    'PASS Approved sign-in persists usable encrypted credentials without enabling Sync or Mesh',
  );

  db.exec(`
    INSERT INTO mesh_attempts
      (id, job_id, enrollment_id, incarnation, fence, kind, state, manifest_json, created_at, updated_at)
    VALUES ('a', 'j', 'e', 'i', 1, 'diagnostic', 'running', '{}', datetime('now'), datetime('now'));
    INSERT OR REPLACE INTO mesh_worker_state (id, enabled, incarnation, lease_expires_at, updated_at)
    VALUES (1, 1, 'i', datetime('now', '+1 hour'), datetime('now'));
    INSERT OR REPLACE INTO mobile_companion_settings (id, enabled, host, port, instance_id, updated_at)
    VALUES (1, 1, '127.0.0.1', 0, 'test', datetime('now'));
  `);
  assert.equal(status().meshWorker.activeAttempts, 1);
  assert.equal(invoke(['worker', 'mode']).stdout.trim(), 'on-request');
  assert.deepEqual(JSON.parse(invoke(['policy', 'list']).stdout), []);
  assert.deepEqual(db.prepare('SELECT state, journal_json FROM mesh_attempts').get(), {
    state: 'running',
    journal_json: '[]',
  });
  assert.equal(db.prepare('SELECT incarnation FROM mesh_worker_state').get().incarnation, 'i');
  console.log('PASS Status and inspection commands preserve active attempts and leases and exit');

  portOwner.listen(0, '127.0.0.1');
  await once(portOwner, 'listening');
  const { port } = portOwner.address();
  invoke(['companion', 'on', '--port', String(port)]);
  for (const action of ['off', 'on']) {
    invoke(['companion', action]);
    const config = JSON.parse(readFileSync(join(data, 'daemon.json'), 'utf8'));
    assert.equal(config.companion, action === 'on');
    assert.equal(
      db.prepare('SELECT enabled FROM mobile_companion_settings').get().enabled,
      Number(config.companion),
    );
  }
  invoke(['companion', 'typo'], 1);
  for (const invalid of ['0', '65536', '1.5', '-1', 'abc']) {
    invoke(['companion', 'off', '--port', invalid], 1);
  }
  assert.equal(db.prepare('SELECT port FROM mobile_companion_settings').get().port, port);
  invoke(['worker', 'on', 'typo'], 1);
  assert.equal(db.prepare('SELECT enabled FROM mobile_companion_settings').get().enabled, 1);
  console.log('PASS Companion settings persist without binding a port or accepting invalid input');

  for (const invalid of [
    '{',
    '{"worker":"false"}',
    '{"companion":0}',
    '{"defaultPolicyTier":"typo"}',
  ]) {
    writeFileSync(join(data, 'daemon.json'), invalid);
    assert.match(invoke(['run'], 1).stderr, /Invalid .*daemon.json/);
  }
  console.log('PASS Invalid preferences are rejected before host startup');
} finally {
  portOwner.close();
  db?.close();
  rmSync(home, { recursive: true, force: true });
}
