#!/usr/bin/env node
// Exercise two devices and the hosted worker entrypoint against a disposable Worker.
// No shared profile, spike auth, paid provider, or real account is involved.
import assert from 'node:assert/strict';
import { execFileSync, fork, spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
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
const key = 'synthetic-' + randomUUID();
const prompts = ['first-' + randomUUID(), 'next-' + randomUUID()];
const answers = prompts.map((prompt, i) =>
  createHmac('sha256', key)
    .update((i ? 'thread/resume:' : 'thread/start:') + prompt)
    .digest('hex'),
);
const clients = [];
await mkdir(join(root, 'dist-daemon'), { recursive: true });
const scratch = await mkdtemp(join(root, 'dist-daemon/mesh-test-'));
const bundle = join(scratch, 'device.mjs');
let worker;

function git(...args) {
  execFileSync('git', args, {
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
  // Git itself negotiates a real clone of the pinned revision. Only the SSH
  // transport is replaced. This program cannot contact a network endpoint.
  await writeFile(join(bin, 'ssh'), '#!/bin/sh\nexec /usr/bin/git upload-pack "$HOME/../seed"\n', {
    mode: 0o700,
  });
  const env = {
    HOME: home,
    TMPDIR: home,
    PATH: bin + ':/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'ssh',
    GIT_SSH_VARIANT: 'ssh',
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
  const id = await call('enroll', { code });
  assert.ok(id);
  return { call, id };
}

let temporary;
async function startTemporaryWorker(home, env, bootstrap) {
  // Run the image entrypoint and standalone daemon. Enrollment must exit
  // cleanly before the second process can use its persisted scoped session.
  const child = spawn(process.execPath, [join(scratch, 'boot.mjs')], {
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
          1,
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
      bindings: { ENROLLMENT_ADMIN_TOKEN: admin, MEZAIR_CLOUD_AGENTS_ENABLED: 'true' },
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
  await b.call('optIn');
  await eventually(async () => (await b.call('worker')).connected, 'Mesh worker lease');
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
        return true;
      },
      'encrypted chat turn ' + (index + 1),
    );
  }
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
  assert.ok(bootstrap.enrollmentCode?.startsWith('mezair-ec-'));
  assert.ok(!JSON.stringify(bootstrap).includes('mezair-pair-'));
  assert.equal(await a.call('slots'), slots - 1);
  const c = await device('temporary-worker', bootstrap);
  async function waitForEnrollment(previous) {
    let enrollmentId;
    await eventually(async () => {
      enrollmentId = (await a.call('environments')).find(
        (row) => row.environmentId === hosted.environmentId,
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
    assert.deepEqual(chat.answers, [answers[0]]);
    return true;
  }, 'managed worker turn');
  c.checkIsolation();
  console.log(
    'PASS Worker image entrypoint, fresh daemon, pinned checkout and encrypted hosted turn',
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
  const restored = await c.resume(resumed[0]);
  const renewed = await waitForEnrollment(current);
  await eventually(async () => {
    await a.call('sync');
    const chat = await a.call('pollChat', { id: hosted.id });
    if (chat.error || ['failed', 'ended', 'cancelled'].includes(chat.state))
      assert.fail('Resumed chat ' + chat.state + ' ' + (chat.error ?? ''));
    if (chat.state !== 'completed') return false;
    assert.equal(chat.target, renewed);
    assert.deepEqual(chat.answers, answers);
    return true;
  }, 'hosted follow-up after checkpoint');
  restored.checkIsolation();
  assert.equal(resumed.length, 1);
  console.log(
    'PASS Idle suspension, fresh worker identity and vault, encrypted follow-up in the same hosted session',
  );
  assert.equal(await a.call('end', { id: hosted.id }), 'ended');
  await eventually(() => terminated.includes(hosted.environmentId), 'managed worker teardown');
  await eventually(async () => (await a.call('slots')) === slots, 'managed slot release');
  assert.equal(staged.length, 1);
  await stopTemporaryWorker();
  console.log(
    'PASS Local managed provisioner, pinned clone, task-only worker, encrypted reply, teardown and slot release',
  );
  const operations = observed.map((body) => JSON.parse(body));
  const published = operations
    .filter((entry) => entry.operation === 'sync.push')
    .flatMap((entry) => entry.params.changes);
  for (const enrollment of [current, renewed]) {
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
    assert.ok(params.sealedResult, 'missing encrypted result');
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
    shared,
    local,
    canary,
    recovery,
    key,
    failure,
    providerError: 'private-provider-error-',
    prompt: prompts[0],
    followUp: prompts[1],
    reply: answers[0],
    continuation: answers[1],
    thread: 'synthetic-th',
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
