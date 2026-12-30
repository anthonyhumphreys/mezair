#!/usr/bin/env node
// Exercise two devices and the hosted worker entrypoint against a disposable Worker.
// No shared profile, spike auth, paid provider, or real account is involved.
import assert from 'node:assert/strict';
import { execFile, execFileSync, fork, spawn } from 'node:child_process';
import { createHmac, randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { daemonBundleOptions } from './daemon-bundle-options.mjs';
import { build } from 'esbuild';
import Database from 'better-sqlite3';
import { pruneSourceCredentials } from '../cloud/images/mezair-worker/snapshot-lifecycle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = createRequire(join(root, 'cloud/backend/node_modules/wrangler/package.json'));
const { Miniflare, convertV4MiniflareOptions } = wrangler('miniflare');
const admin = randomUUID();
const accountId = randomUUID();
const shared = 'shared-' + randomUUID();
const local = 'private-' + randomUUID();
const canary = 'task-' + randomUUID();
const privateSource = 'source-' + randomUUID();
const key = 'synthetic-' + randomUUID();
const prompts = ['first-' + randomUUID(), 'next-' + randomUUID()];
const answers = prompts.map((prompt, i) =>
  createHmac('sha256', key)
    .update((i ? 'thread/resume:' : 'thread/start:') + prompt)
    .digest('hex'),
);
const deviceAnswers = prompts.map((prompt, i) =>
  createHmac('sha256', 'synthetic-device-access')
    .update((i ? 'thread/resume:' : 'thread/start:') + prompt)
    .digest('hex'),
);
const clients = [];
await mkdir(join(root, 'dist-daemon'), { recursive: true });
const scratch = await mkdtemp(join(root, 'dist-daemon/mesh-test-'));
const bundle = join(scratch, 'device.mjs');
let worker;

function git(...args) {
  return execFileSync('git', args, {
    cwd: scratch,
    stdio: 'pipe',
    env: {
      HOME: scratch,
      PATH: '/usr/bin:/bin',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
  });
}

async function issueCode() {
  const { origin } = await worker.ready;
  const response = await fetch(origin + '/v1/enrollment-codes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + admin },
    body: JSON.stringify({ accountId }),
  });
  assert.equal(response.status, 200, 'issue enrollment code');
  return (await response.json()).code;
}

async function device(name, bootstrap) {
  const { origin } = await worker.ready;
  const code = bootstrap ? null : await issueCode();
  const home = join(scratch, name);
  await mkdir(home, { mode: 0o700 });
  if (!bootstrap) {
    git('clone', '--local', '--no-hardlinks', 'seed', join(home, 'checkout'));
    git('-C', join(home, 'checkout'), 'remote', 'remove', 'origin');
  }
  const bin = join(home, 'bin');
  await mkdir(bin);
  await symlink(process.execPath, join(bin, 'node'));
  await copyFile(join(root, 'scripts/fixtures/mesh-test-provider.mjs'), join(bin, 'codex.mjs'));
  await chmod(join(bin, 'codex.mjs'), 0o700);
  await symlink('codex.mjs', join(bin, 'codex'));
  // Both peers have a checkout. A managed worker has no Git transport at all.
  const env = {
    HOME: home,
    TMPDIR: home,
    PATH: bin + ':/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: '',
    MEZAIR_CLOUD_AGENTS_ENABLED: 'true',
    AZURE_OPENAI_API_KEY: 'synthetic-ambient-azure',
    OPENAI_API_KEY: 'synthetic-ambient-openai',
    SSH_AUTH_SOCK: join(home, 'unrelated-socket'),
    MEZAIR_DATA_DIR: home,
    MEZAIR_FIXTURE_ORIGIN: origin,
  };
  if (bootstrap) return startTemporaryWorker(home, env, bootstrap);
  const child = fork(bundle, [], {
    cwd: home,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env,
  });
  clients.push(child);
  function call(command, args = {}) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => fail('timed out'), 20000);
      function cleanup() {
        clearTimeout(timeout);
        child.off('exit', exited);
        child.off('message', receive);
        child.off('error', fail);
      }
      function fail(reason) {
        cleanup();
        reject(new Error(name + ' ' + command + ' failed: ' + reason));
      }
      function exited() {
        fail('process exited');
      }
      function receive({ error, value }) {
        if (error) return fail(error);
        cleanup();
        resolve(value);
      }
      child.once('exit', exited);
      child.once('error', fail);
      child.once('message', receive);
      child.send({ command, args });
    });
  }
  const id = await call('enroll', {
    code,
    name: name === 'receiver' ? 'Build-Box' : 'Fixture MacBook Air',
  });
  assert.ok(id);
  return { call, id };
}

// Exercise a durable host, including the actual CLI process boundaries. Neither
// enrollment nor inspection may take a lease or open the companion listener.
async function checkStandaloneHost(desktop, observed) {
  const { origin } = await worker.ready;
  const home = join(scratch, 'daemon-host');
  const data = join(home, 'profile');
  await mkdir(home, { mode: 0o700 });
  // The package check supplies the installed binary. Source-only runs build their own.
  const cli = process.argv[2] ?? join(scratch, 'mezair-daemon.mjs');
  const options = {
    cwd: home,
    env: { HOME: home, MEZAIR_DATA_DIR: data, PATH: '/usr/bin:/bin' },
  };
  async function command(...args) {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args], {
        ...options,
        timeout: 20000,
        killSignal: 'SIGKILL',
      });
      return stdout;
    } catch (error) {
      // execFile errors include argv, which may contain a single-use code.
      throw new Error(args[0] + ' failed: ' + (error.stderr || error.code));
    }
  }
  const status = async () => JSON.parse(await command('status', '--json'));
  await command('vault', 'setup', '--key-file', join(home, 'vault.key'));
  await command('enroll', '--api-url', origin, '--code', await issueCode());
  const initial = await status();
  assert.equal(initial.auth.state, 'signed-in');
  assert.equal(initial.meshWorker.enabled, false);
  const peer = initial.auth.enrollmentId;
  await desktop.call('sync');
  const verification = await desktop.call('verify', { peer });
  const instructions = await command('security', 'verify', desktop.id);
  assert.ok(
    instructions.match(/\d{3}-\d{3}-\d{3}/)?.[0].replaceAll('-', '') === verification,
    'Device verification codes must match',
  );
  await desktop.call('approve', { peer, code: verification });
  await command('security', 'approve', desktop.id, '--verification-code', verification);
  // Simulate an idle host. Reading local status must leave rotation to the online command.
  const sessionPath = join(data, 'sync-mesh-session.json');
  const session = JSON.parse(await readFile(sessionPath, 'utf8'));
  session.accessExpiresAt = new Date(0).toISOString();
  await writeFile(sessionPath, JSON.stringify(session));
  assert.equal((await status()).auth.expiresAt, session.accessExpiresAt);
  assert.equal(JSON.parse(await command('security', 'status', '--json')).hasAccountKey, true);
  assert.ok(Date.parse((await status()).auth.expiresAt) > Date.now());
  const baseline = observed.length;
  await command('worker', 'on');
  await command('worker', 'mode', 'read-only');
  assert.equal((await status()).meshWorker.connected, false);
  assert.ok(
    !observed.slice(baseline).some((body) => JSON.parse(body).operation === 'worker.connect'),
  );
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  try {
    await command('companion', 'on', '--port', String(port));
    // Keep the fixture private. Operators select the port using the CLI above.
    const db = new Database(join(data, 'mezair.db'), { fileMustExist: true });
    db.exec("UPDATE mobile_companion_settings SET host = '127.0.0.1'");
    db.close();
    await assert.rejects(command('run'), /Listener port in use/);
    assert.equal((await status()).meshWorker.connected, false);
  } finally {
    listener.close();
    await once(listener, 'close');
  }

  const host = spawn(process.execPath, [cli, 'run'], {
    ...options,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  clients.push(host);
  let output = '';
  host.stdout.on('data', (chunk) => {
    output += chunk;
  });
  await eventually(() => {
    assert.equal(host.exitCode, null, 'Standalone host exited during startup');
    return output.includes('[mezair-daemon] running');
  }, 'standalone host startup');
  const health = await fetch('http://127.0.0.1:' + port + '/health');
  assert.equal((await health.json()).status.running, true);
  await eventually(async () => (await status()).meshWorker.connected, 'standalone worker lease');
  const live = (await status()).meshWorker;
  assert.equal(live.connected, true);
  assert.equal(live.maxPermissionMode, 'read-only');
  await assert.rejects(command('run'), /Profile in use/);
  await assert.rejects(command('worker', 'off'), /Profile in use/);
  await assert.rejects(command('companion', 'off'), /Profile in use/);
  await assert.rejects(command('sign-out'), /Profile in use/);
  await assert.rejects(command('security', 'devices'), /Profile in use/);
  await assert.rejects(command('security', 'setup'), /Profile in use/);
  assert.equal(JSON.parse(await command('security', 'status', '--json')).hasAccountKey, true);
  await command('worker', 'mode');
  assert.equal((await status()).meshWorker.workerIncarnation, live.workerIncarnation);
  const id = await desktop.call('submit', { peer, canary });
  await eventually(
    async () => (await desktop.call('job', { id })).state === 'completed',
    'standalone sealed diagnostic',
  );
  const exited = once(host, 'exit');
  host.kill('SIGTERM');
  assert.deepEqual(await exited, [0, null]);
  assert.equal((await status()).meshWorker.connected, false);
  await command('worker', 'off');
  assert.equal((await status()).meshWorker.enabled, false);
  await command('sign-out');
  assert.equal((await status()).auth.state, 'signed-out');
  console.log(
    'PASS Desktop services and standalone CLI host verify trust, serve companion, preserve a live lease, run a sealed job and stop',
  );
}

let temporary;
async function startTemporaryWorker(home, env, bootstrap) {
  // Run the image entrypoint and standalone daemon. Enrollment must exit
  // cleanly before the second process can use its persisted scoped session.
  const child = spawn(process.execPath, [join(scratch, 'fixture-boot.mjs')], {
    cwd: home,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...env,
      MEZAIR_VAULT_KEY_FILE: join(scratch, 'worker-vault', 'worker.key'),
      MEZAIR_BOOTSTRAP_JSON: JSON.stringify({
        ...bootstrap,
        backendUrl: env.MEZAIR_FIXTURE_ORIGIN,
      }),
    },
  });
  // A signal may stop the entrypoint before the daemon releases the
  // inherited output pipes. Wait for both before touching its snapshot.
  temporary = { child, closed: new Promise((resolve) => child.once('close', resolve)) };
  let startupError;
  child.once('error', (error) => {
    startupError = error;
  });
  let started = false;
  let output = '';
  function collect(chunk) {
    output = (output + chunk.toString()).slice(-8192);
    if (output.includes('[mezair-daemon] running')) started = true;
  }
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  try {
    await eventually(() => {
      if (startupError) throw startupError;
      if (child.exitCode !== null || child.signalCode !== null)
        assert.fail('Worker exited before startup');
      return started;
    }, 'worker image startup');
  } catch (error) {
    console.error(output.replaceAll(bootstrap.enrollmentCode, '[redacted]'));
    throw error;
  }
  return {
    async checkpoint() {
      await stopTemporaryWorker();
      pruneSourceCredentials(home);
      await rm(join(scratch, 'worker-vault'), { recursive: true, force: true });
    },
    async resume(next) {
      return startTemporaryWorker(home, env, next);
    },
    checkIsolation() {
      const db = new Database(join(home, 'mezair.db'), { readonly: true, fileMustExist: true });
      try {
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_keyring').get().n, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM repo_index_jobs').get().n, 0);
        assert.equal(
          db
            .prepare(
              'SELECT COUNT(*) AS n FROM workspace_repo_definitions WHERE mapped_repo_id IS NOT NULL',
            )
            .get().n,
          0,
          'An isolated checkout must not be mapped into a desktop workspace',
        );
      } finally {
        db.close();
      }
    },
  };
}

async function stopTemporaryWorker() {
  if (!temporary) return;
  const { child, closed } = temporary;
  temporary = undefined;
  if (!child.pid) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
  await closed;
}

async function eventually(check, description) {
  const deadline = Date.now() + 20000;
  do {
    if (await check()) return;
    await delay(150);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for ' + description);
}

try {
  await build({
    ...daemonBundleOptions,
    absWorkingDir: root,
    entryPoints: ['scripts/fixtures/mesh-device.ts'],
    outfile: bundle,
    logLevel: 'silent',
  });
  for (const file of ['boot.mjs', 'snapshot-lifecycle.mjs']) {
    await copyFile(join(root, 'cloud/images/mezair-worker', file), join(scratch, file));
  }
  // Only the container entrypoint owns /root. Run the same lifecycle here
  // with the temporary worker's private directory as its image home.
  await writeFile(
    join(scratch, 'fixture-boot.mjs'),
    "import { runWorker } from './boot.mjs';\nawait runWorker(process.cwd());\n",
  );
  await build({
    ...daemonBundleOptions,
    absWorkingDir: root,
    entryPoints: ['src/daemon/main.ts'],
    outfile: join(scratch, 'mezair-daemon.mjs'),
    logLevel: 'silent',
  });
  const backend = await build({
    absWorkingDir: root,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    external: ['cloudflare:workers'],
    logLevel: 'silent',
    stdin: {
      resolveDir: root,
      contents: `
        import handler from './cloud/backend/src/index.ts';
        export * from './cloud/backend/src/index.ts';
        export default {
          ...handler,
          async fetch(request, env, ctx) {
            if (request.method === 'POST' || request.method === 'PUT') await env.OBSERVE.fetch(request.clone());
            return handler.fetch(request, env, ctx);
          }
        };`,
    },
  });
  const observed = [];
  let delayChatKey = false;
  const earlyPulls = new Map();
  const staged = [];
  const suspended = [];
  const resumed = [];
  const terminated = [];
  const uploads = [];
  worker = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      modules: true,
      script: backend.outputFiles[0].text,
      compatibilityDate: '2026-09-01',
      durableObjects: {
        ACCOUNT: { className: 'AccountCoordinator', useSQLite: true },
        SESSIONS: { className: 'SessionCoordinator', useSQLite: true },
        MACHINE_ENDPOINTS: { className: 'MachineEndpointCoordinator', useSQLite: true },
      },
      r2Buckets: ['ARTIFACTS'],
      bindings: {
        ENROLLMENT_ADMIN_TOKEN: admin,
        MEZAIR_CLOUD_AGENTS_ENABLED: 'true',
        MEZAIR_DEV_SPIKE: 'true',
        HOSTED_BILLING_ENVIRONMENT: 'staging',
        HOSTED_BILLING_ENFORCEMENT: 'false',
        CLOUD_AGENTS_ROUTES: 'codex-account',
      },
      outboundService() {
        throw new Error('Unexpected Worker egress');
      },
      serviceBindings: {
        async MANAGED_PROVISIONER(request) {
          const path = new URL(request.url).pathname;
          if (request.method === 'POST' && path === '/v1/environments') {
            const { bootstrap } = await request.json();
            staged.push(bootstrap);
            return Response.json({ providerRef: bootstrap.environmentId });
          }
          if (request.method === 'POST' && path.endsWith('/suspend')) {
            suspended.push(path.split('/').at(-2));
            return Response.json({ ok: true });
          }
          if (request.method === 'POST' && path.endsWith('/boot')) {
            const { bootstrap } = await request.json();
            resumed.push(bootstrap);
            return Response.json({ ok: true });
          }
          if (request.method === 'DELETE' && path.startsWith('/v1/environments/')) {
            terminated.push(path.split('/').at(-1));
            return Response.json({ ok: true });
          }
          throw new Error('Unexpected provisioner operation');
        },
        async OBSERVE(request) {
          if (request.method === 'PUT') uploads.push(await request.text());
          else {
            const body = await request.text();
            observed.push(body);
            if (delayChatKey) {
              const { operation, params } = JSON.parse(body);
              if (operation === 'taskkey.pull')
                earlyPulls.set(params.jobId, (earlyPulls.get(params.jobId) ?? 0) + 1);
              // A target can claim the job before the source has received
              // job.create and uploaded its key. Hold back every copy.
              if (operation === 'taskkey.deliver') {
                // The second pull proves the first one returned empty.
                await eventually(
                  () => earlyPulls.get(params.jobId) >= 2,
                  'the same claim to retry after an empty key response',
                );
              }
            }
          }
          return new Response(null, { status: 204 });
        },
      },
    }),
  );
  git('init', '-b', 'main', 'seed');
  git(
    '-C',
    'seed',
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@invalid.test',
    'commit',
    '--allow-empty',
    '-m',
    'Initial revision',
  );
  const previous = git('-C', 'seed', 'rev-parse', 'HEAD').toString().trim();
  await writeFile(join(scratch, 'seed', 'source-canary.txt'), privateSource);
  await writeFile(join(scratch, 'seed', 'mesh-fixture.expected.txt'), privateSource);
  await writeFile(
    join(scratch, 'seed', 'mesh-fixture.test.mjs'),
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { readFileSync } from 'node:fs';",
      "test('received the approved source', () => {",
      "  const expected = readFileSync('mesh-fixture.expected.txt', 'utf8');",
      "  assert.equal(readFileSync('source-canary.txt', 'utf8'), expected);",
      '});',
    ].join('\n'),
  );
  await writeFile(join(scratch, 'seed', 'multi-window.bin'), randomBytes(480 * 1024));
  git('-C', 'seed', 'add', '.');
  const commit = (cwd) =>
    git(
      '-C',
      cwd,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@invalid.test',
      'commit',
      '-m',
      'Task revision',
    );
  commit('seed');
  const reviewed = git('-C', 'seed', 'rev-parse', 'HEAD').toString().trim();
  const a = await device('sender');
  const recovery = await a.call('setup');
  assert.ok(recovery);
  await a.call('enable');
  assert.equal((await a.call('security')).hasAccountKey, true);
  await a.call('create', { shared, local });
  const b = await device('receiver');
  assert.notEqual(a.id, b.id);
  await b.call('enable');
  // Rebuild from a compacted journal while this device still lacks account keys.
  await b.call('rescan');
  await a.call('sync');
  const locked = await b.call('security');
  assert.equal(locked.hasAccountKey, false);
  assert.equal(locked.trustState, 'pending');
  assert.ok(!(await b.call('workspaces')).includes(shared));
  const verification = await a.call('verify', { peer: b.id });
  assert.ok(
    verification && verification === (await b.call('verify', { peer: a.id })),
    'verification codes differ',
  );
  await assert.rejects(a.call('approve', { peer: b.id, code: 'incorrect' }), /verification|match/i);
  assert.equal((await b.call('security')).hasAccountKey, false);
  await a.call('approve', { peer: b.id, code: verification });
  await b.call('sync');
  // Server approval alone cannot mark a key sender trusted on another device.
  assert.equal((await b.call('security')).hasAccountKey, false);
  await b.call('approve', { peer: a.id, code: verification });
  await eventually(async () => {
    await a.call('sync');
    await b.call('sync');
    const security = await b.call('security');
    return security.trustState === 'trusted' && security.hasAccountKey;
  }, 'trusted key delivery');
  console.log('PASS Independent device enrollment, wrong-code denial and verified key delivery');
  await eventually(async () => {
    await b.call('sync');
    return (await b.call('workspaces')).includes(shared);
  }, 'encrypted workspace replication');
  assert.ok(!(await b.call('workspaces')).includes(local), 'local-only workspace crossed devices');
  console.log('PASS Selected workspace decrypted, local workspace withheld');
  assert.equal((await b.call('worker')).enabled, false);
  assert.equal((await a.call('peerWorker', { peer: b.id })).state, 'disabled');
  await b.call('optIn');
  await eventually(async () => (await b.call('worker')).connected, 'Mesh worker lease');
  await eventually(async () => {
    const peer = await a.call('peerWorker', { peer: b.id });
    return (
      peer.state === 'ready' &&
      peer.capabilities.includes('start-session') &&
      peer.capabilities.includes('workflow-node')
    );
  }, 'source can see the opted-in worker and its execution capabilities');
  const id = await a.call('submit', { peer: b.id, canary });
  await eventually(async () => {
    const job = await a.call('job', { id });
    if (['failed', 'cancelled', 'unknown-outcome'].includes(job.state)) {
      assert.fail('Mesh job ' + job.state + ': ' + job.reason);
    }
    return job.state === 'completed';
  }, 'sealed Mesh diagnostic');
  const job = await a.call('job', { id });
  assert.equal(job.target, b.id);
  assert.equal(job.attempts, 1);
  assert.equal(job.sealed, true);
  await b.call('map', { shared });
  assert.deepEqual(await a.call('lock'), { issue: 'locked', state: 'signed-in', expired: false });
  await assert.rejects(a.call('peerWorker', { peer: b.id }), /Unlock the device vault/);
  assert.equal(await a.call('unlock'), a.id);
  assert.equal((await a.call('peerWorker', { peer: b.id })).state, 'ready');
  console.log(
    'PASS Local vault lock and unlock, same enrollment and remote worker ready before sending',
  );
  async function checkTask(source, peer, destination, prompt, workload, report) {
    const taskId = await source.call('namedTask', { shared, peer, destination, prompt, workload });
    await eventually(async () => {
      const task = await source.call('pollTask', { id: taskId });
      if (task.error || ['failed', 'cancelled', 'interrupted'].includes(task.state)) {
        assert.fail('Named task ' + JSON.stringify(task));
      }
      if (task.state !== 'completed') return false;
      assert.ok(task.output.includes(reviewed));
      assert.ok(task.output.includes(report));
      assert.ok(!task.output.includes('synthetic-thread-58'));
      return true;
    }, 'named task in separate worktree');
  }
  // Reverse direction. Probe the host's real runtime when available, never boot a simulator.
  const simulatorPrompt = 'simulator-probe-' + randomUUID();
  const reversePrompt = 'reverse-' + randomUUID();
  const headlessReport = 'Headless fixture checked a clean worktree';
  const simulatorReport = 'Simulator fixture confirmed iOS availability';
  await a.call('optIn');
  await eventually(
    async () => (await b.call('peerWorker', { peer: a.id })).state === 'ready',
    'reverse worker lease',
  );
  const mac = await b.call('peerWorker', { peer: a.id });
  if (mac.capabilities.includes('ios-simulator')) {
    assert.equal(mac.os, 'darwin');
    await checkTask(b, a.id, 'macbook air', simulatorPrompt, 'ios-simulator', simulatorReport);
    console.log('PASS Reverse named job with iOS Simulator capability and runtime check');
  } else {
    await assert.rejects(
      b.call('namedTask', {
        shared,
        peer: a.id,
        destination: 'macbook air',
        prompt: simulatorPrompt,
        workload: 'ios-simulator',
      }),
      /no confirmed iOS Simulator/,
    );
    await checkTask(b, a.id, 'macbook air', reversePrompt, 'headless-tests', headlessReport);
    console.log(
      'PASS Unsupported iOS destination refused, separate reverse headless task completed',
    );
  }
  await a.call('optOut');
  const original = join(scratch, 'receiver', 'checkout');
  const localNote = join(original, 'local-note.txt');
  await writeFile(localNote, 'private local edits');
  const originalBranch = git('-C', original, 'branch', '--show-current').toString().trim();
  let worktreeBranch;
  delayChatKey = true;
  const chatId = await a.call('chat', { shared, peer: b.id, key, prompt: prompts[0] });
  delayChatKey = false;
  assert.ok(earlyPulls.size > 0, 'did not exercise claim before key delivery');
  for (const [index, prompt] of prompts.entries()) {
    if (index) assert.equal(await a.call('followUp', { id: chatId, prompt }), chatId);
    await eventually(
      async () => {
        const chat = await a.call('pollChat', { id: chatId });
        if (
          chat.error ||
          ['failed', 'cancelled', 'ended', 'awaiting-approval'].includes(chat.state)
        )
          assert.fail('Chat ' + chat.state + ' ' + (chat.error ?? ''));
        if (chat.state !== 'completed') return false;
        assert.equal(chat.target, b.id);
        assert.deepEqual(chat.answers, answers.slice(0, index + 1));
        worktreeBranch ??= chat.branches[0];
        assert.match(worktreeBranch, /^mesh\/chat\/[a-f0-9]{32}$/);
        assert.equal(chat.branches[index], worktreeBranch);
        return true;
      },
      'encrypted chat turn ' + (index + 1),
    );
  }
  assert.equal(await readFile(localNote, 'utf8'), 'private local edits');
  assert.equal(git('-C', original, 'branch', '--show-current').toString().trim(), originalBranch);
  assert.equal(git('-C', original, 'rev-parse', worktreeBranch).toString().trim(), reviewed);
  assert.ok(
    !observed.some((body) => body.includes(worktreeBranch)),
    'private branch escaped the encrypted result',
  );
  console.log(
    'PASS Worker discovery and isolated chat resume preserved receiving-device edits and branch',
  );
  const claims = observed
    .map((body) => JSON.parse(body))
    .filter((entry) => entry.operation === 'job.claim');
  for (const jobId of earlyPulls.keys()) {
    assert.equal(claims.filter((entry) => entry.params.jobId === jobId).length, 1);
  }
  console.log('PASS Claim before task-key delivery, retry without a second claim');
  console.log(
    'PASS Mapped checkout, sealed worker credential, read-only chat and same-thread resume with local provider double',
  );
  const failure = 'fail-' + randomUUID();
  await a.call('followUp', { id: chatId, prompt: failure });
  await eventually(async () => {
    const chat = await a.call('pollChat', { id: chatId });
    if (chat.state !== 'failed') return false;
    assert.match(chat.error, /provider stopped before returning an answer/i);
    assert.ok(!chat.error.includes(failure), 'unsafe failure notice');
    return true;
  }, 'failed provider turn');
  console.log('PASS Provider failure reported without sharing the raw error');
  const taskPrompt = 'headless-' + randomUUID();
  await checkTask(a, b.id, 'build box', taskPrompt, 'headless-tests', headlessReport);
  assert.equal(await readFile(localNote, 'utf8'), 'private local edits');
  console.log(
    'PASS Named chat task, isolated workflow execution, pinned source and encrypted report',
  );
  await b.call('optOut');
  assert.equal((await b.call('worker')).connected, false);
  assert.equal((await b.call('worker')).enabled, false);
  console.log('PASS Explicit worker opt-in, sealed diagnostic on the right device, opt-out');
  const slots = await a.call('slots');
  assert.ok(slots > 0, 'no test-only managed capacity');
  const hosted = await a.call('hosted', { shared, key, prompt: prompts[0] });
  await eventually(() => staged.length === 1, 'managed environment request');
  const [bootstrap] = staged;
  assert.equal(bootstrap.environmentId, hosted.environmentId);
  assert.equal(bootstrap.cloudAgentRoute, 'codex-account');
  assert.ok(bootstrap.enrollmentCode?.startsWith('mezair-ec-'));
  assert.ok(!JSON.stringify(bootstrap).includes('mezair-pair-'));
  assert.equal(await a.call('slots'), slots - 1);
  // The pin has been reviewed. Later commits and a dirty checkout stay local.
  await writeFile(join(scratch, 'sender', 'checkout', 'source-canary.txt'), 'later commit');
  git('-C', 'sender/checkout', 'add', 'source-canary.txt');
  commit('sender/checkout');
  await writeFile(join(scratch, 'sender', 'checkout', 'untracked.txt'), 'uncommitted');
  const c = await device('temporary-worker', bootstrap);
  async function waitForEnrollment(previous, environmentId = hosted.environmentId) {
    let enrollmentId;
    await eventually(async () => {
      enrollmentId = (await a.call('environments')).find(
        (row) => row.environmentId === environmentId,
      )?.enrollmentId;
      return enrollmentId && enrollmentId !== previous;
    }, 'fresh worker enrollment linked to the environment');
    return enrollmentId;
  }
  const current = await waitForEnrollment();
  await eventually(async () => {
    await a.call('sync');
    const chat = await a.call('pollChat', { id: hosted.id });
    if (chat.error || ['failed', 'ended', 'cancelled'].includes(chat.state))
      assert.fail('Hosted chat ' + chat.state + ' ' + (chat.error ?? ''));
    if (chat.state !== 'completed') return false;
    assert.equal(chat.target, current);
    assert.ok(Array.isArray(chat.reviews[0]?.patches), 'missing sealed workspace review');
    assert.equal(chat.confirmed, 1);
    assert.deepEqual(chat.answers, [deviceAnswers[0]]);
    return true;
  }, 'managed worker turn');
  const patch = await a.call('readPatch', { id: hosted.id, index: '0' });
  assert.match(patch, /^diff --git a\/private-fixture.txt b\/private-fixture.txt$/m);
  assert.match(patch, /^\+synthetic-patch-thread\/start$/m);
  const { globSync, readFileSync, existsSync } = await import('node:fs');
  const [source] = globSync('temporary-worker/mesh-checkouts/*/chat-*/*/source-canary.txt', {
    cwd: scratch,
  });
  assert.ok(source);
  const repo = dirname(source);
  assert.equal(readFileSync(join(scratch, source), 'utf8'), privateSource);
  assert.equal(existsSync(join(scratch, repo, 'untracked.txt')), false);
  assert.equal(git('-C', repo, 'remote').length, 0);
  assert.equal(git('-C', repo, 'rev-parse', 'HEAD').toString().trim(), reviewed);
  assert.throws(() => git('-C', repo, 'cat-file', '-e', previous));
  console.log(
    'PASS Sealed pinned checkout without Git transport, parent history, new commits or dirty files',
  );
  c.checkIsolation();
  console.log(
    'PASS Worker image entrypoint, private device sign-in, pinned checkout and encrypted hosted turn',
  );
  await a.call('idle', { id: hosted.id });
  await eventually(
    async () => (await a.call('pollChat', { id: hosted.id })).state === 'paused',
    'hosted idle checkpoint',
  );
  assert.deepEqual(suspended, [hosted.environmentId]);
  await c.checkpoint();
  assert.equal(await a.call('slots'), slots);
  await a.call('followUp', { id: hosted.id, prompt: prompts[1] });
  await eventually(() => resumed.length === 1, 'managed resume request');
  assert.equal(resumed[0].environmentId, hosted.environmentId);
  assert.equal(resumed[0].resumeFromSnapshot, true);
  assert.ok(
    resumed[0].enrollmentCode !== bootstrap.enrollmentCode,
    'must mint a new temporary code',
  );
  // A stale image login must not survive restore into the new enrollment.
  const imageAuth = join(scratch, 'temporary-worker', '.codex', 'auth.json');
  await mkdir(dirname(imageAuth), { recursive: true, mode: 0o700 });
  await writeFile(imageAuth, 'synthetic-stale-login', { flag: 'wx', mode: 0o600 });
  const restored = await c.resume(resumed[0]);
  assert.equal(existsSync(imageAuth), false, 'worker did not prune the image login on restore');
  const renewed = await waitForEnrollment(current);
  await eventually(async () => {
    await a.call('sync');
    const chat = await a.call('pollChat', { id: hosted.id });
    if (chat.error || ['failed', 'ended', 'cancelled'].includes(chat.state))
      assert.fail('Resumed chat ' + chat.state + ' ' + (chat.error ?? ''));
    if (chat.state !== 'completed') return false;
    assert.equal(chat.target, renewed);
    assert.equal(chat.confirmed, 2);
    assert.deepEqual(chat.answers, deviceAnswers);
    return true;
  }, 'hosted follow-up after checkpoint');
  const resumedPatch = await a.call('readPatch', { id: hosted.id, index: '1' });
  assert.match(resumedPatch, /^\+synthetic-patch-thread\/start$/m);
  assert.match(resumedPatch, /^\+synthetic-patch-thread\/resume$/m);
  assert.equal(await a.call('readPatch', { id: hosted.id, index: '0' }), patch);
  restored.checkIsolation();
  assert.equal(resumed.length, 1);
  console.log(
    'PASS Idle suspension, fresh worker identity, vault, new private login and encrypted follow-up with verified patches',
  );
  assert.equal(await a.call('end', { id: hosted.id }), 'ending');
  await eventually(() => terminated.includes(hosted.environmentId), 'managed worker teardown');
  await eventually(
    async () => (await a.call('pollChat', { id: hosted.id })).state === 'ended',
    'confirmed worker deletion',
  );
  await eventually(async () => (await a.call('slots')) === slots, 'managed slot release');
  assert.equal(staged.length, 1);
  await stopTemporaryWorker();
  console.log(
    'PASS Local managed provisioner, pinned checkout, task-only worker, encrypted reply, teardown and slot release',
  );
  // A customer sandbox is available only to the issuer that holds the
  // provider receipt. It has no Git login, trusted device key or paid slot.
  const customer = await a.call('customerProvision');
  let provisionAttempt;
  await eventually(async () => {
    const job = await a.call('job', { id: customer.id });
    if (job.state === 'failed') assert.fail('Customer provisioning failed ' + job.reason);
    provisionAttempt = job.attemptId;
    return job.state === 'completed';
  }, 'customer sandbox provisioning');
  assert.ok(provisionAttempt);
  const customerBootstrap = await a.call('customerBootstrap');
  assert.equal(customerBootstrap.provider, 'vercel-sandbox');
  assert.equal(customerBootstrap.environmentId, customer.environmentId);
  await rm(join(scratch, 'worker-vault'), { recursive: true, force: true });
  const customerWorker = await device('customer-worker', customerBootstrap);
  const peer = await waitForEnrollment(undefined, customer.environmentId);
  await a.call('sync');
  await assert.rejects(
    b.call('hosted', { peer, shared, key, prompt: prompts[0] }),
    /worker provisioned on this desktop/,
  );
  const customerChat = await a.call('hosted', { peer, shared, key, prompt: prompts[0] });
  await eventually(async () => {
    await a.call('sync');
    const chat = await a.call('pollChat', { id: customerChat.id });
    if (chat.error || ['failed', 'ended', 'cancelled'].includes(chat.state))
      assert.fail('Customer chat ' + chat.state + ' ' + (chat.error ?? ''));
    if (chat.state !== 'completed') return false;
    assert.equal(chat.target, peer);
    assert.deepEqual(chat.answers, [deviceAnswers[0]]);
    return true;
  }, 'customer sandbox turn');
  customerWorker.checkIsolation();
  assert.equal(await a.call('readPatch', { id: customerChat.id, index: '0' }), patch);
  assert.equal(await a.call('slots'), slots);
  await a.call('customerReap', { id: customer.environmentId });
  assert.ok(await a.call('customerTerminated'), 'issuer did not stop its sandbox');
  assert.equal(
    (await a.call('environments')).find((row) => row.environmentId === customer.environmentId)
      ?.state,
    'terminated',
  );
  await stopTemporaryWorker();
  await assert.rejects(
    a.call('followUp', { id: customerChat.id, prompt: prompts[1] }),
    /no longer authorized/,
  );
  await a.call('optOut');
  console.log(
    'PASS Customer provisioner, private sign-in, encrypted checkout and patch, revocation after teardown',
  );
  await checkStandaloneHost(a, observed);
  const operations = observed.map((body) => JSON.parse(body));
  const published = operations
    .filter((entry) => entry.operation === 'sync.push')
    .flatMap((entry) => entry.params.changes);
  for (const enrollment of [current, renewed, peer]) {
    assert.ok(
      published.some((change) => change.entityId === enrollment && change.operation === 'create'),
      'missing temporary task recipient identity',
    );
  }
  const reports = operations.filter((entry) => entry.operation === 'attempt.report');
  assert.ok(reports.length >= 5, 'did not observe all diagnostic, preparation and chat reports');
  assert.ok(
    reports.some(({ params }) => params.outcome === 'failed'),
    'no failure report observed',
  );
  for (const { params } of reports) {
    if (params.attemptId === provisionAttempt) {
      // The provisioner has no user task or task key. Its only result is a
      // status with its lease identifiers. The provider handle stays local.
      assert.deepEqual(Object.keys(params).sort(), [
        'attemptId',
        'fence',
        'incarnation',
        'outcome',
      ]);
      assert.equal(params.outcome, 'completed');
    } else assert.ok(params.sealedResult, 'missing encrypted result');
    assert.ok(!('result' in params) && !('error' in params), 'plaintext report field');
  }
  assert.ok(
    operations.filter((entry) => entry.operation === 'credential.deliver').length >= 2,
    'missing claim-bound credential delivery',
  );
  assert.ok(uploads.length > 0, 'did not observe diagnostic artifact upload');
  for (const entry of operations.filter((entry) => entry.operation === 'artifact.reserve')) {
    assert.equal(entry.params.sealed, true);
  }
  const frames = [...(await a.call('frames')), ...(await b.call('frames'))];
  assert.ok(
    frames.some((frame) => frame.includes('session: provider reported an error')),
    'missing live error status',
  );
  const sent = [...observed, ...uploads, ...frames];
  for (const [field, secret] of Object.entries({
    taskPrompt,
    simulatorPrompt,
    reversePrompt,
    simulatorReport,
    headlessReport,
    worktreeBranch,
    shared,
    local,
    canary,
    privateSource,
    sourceFile: 'source-canary.txt',
    provisionerSecret: 'mezair-vp1-',
    provisionerHandle: 'mezair-' + 'b'.repeat(32),
    provisionerHost: 'provisioner.example.test',
    recovery,
    key,
    failure,
    providerError: 'private-provider-error-',
    prompt: prompts[0],
    followUp: prompts[1],
    reply: answers[0],
    continuation: answers[1],
    thread: 'synthetic-th',
    patch: 'synthetic-patch-',
    filename: 'private-fixture.txt',
    deviceReply: deviceAnswers[0],
    deviceContinuation: deviceAnswers[1],
    deviceCode: 'TEST-9JQ7',
    deviceAccess: 'synthetic-device-access',
    deviceRefresh: 'synthetic-device-refresh',
    loginId: 'simulated-device-id',
    path: scratch,
  })) {
    assert.ok(
      secret && !sent.some((body) => body.includes(secret)),
      'private field in a Worker request: ' + field,
    );
  }
  console.log(
    'PASS No plaintext workspace names, paths, recovery code, credentials, prompts, replies or provider handles in HTTP bodies or live frames',
  );
  await a.call('revoke', { peer: b.id });
  await assert.rejects(b.call('job', { id }), /revoked|session|enroll|sign in|unauth|forbidden/i);
  console.log('PASS Revocation blocks further job reads');
} finally {
  await stopTemporaryWorker();
  await Promise.all(
    clients.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }),
  );
  await worker?.dispose();
  await rm(scratch, { recursive: true, force: true });
}
