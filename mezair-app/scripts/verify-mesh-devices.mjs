#!/usr/bin/env node
// Exercise the packaged services in two processes against a disposable Worker.
// No shared profile, spike auth, paid provider, or real account is involved.
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, copyFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { daemonBundleOptions } from './daemon-bundle-options.mjs';
import { build } from 'esbuild';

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

async function device(name) {
  const { origin } = await worker.ready;
  const response = await fetch(origin + '/v1/enrollment-codes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + admin },
    body: JSON.stringify({ accountId }),
  });
  assert.equal(response.status, 200, 'issue enrollment code');
  const { code } = await response.json();
  const home = join(scratch, name);
  await mkdir(home, { mode: 0o700 });
  git('clone', '--local', '--no-hardlinks', 'seed', join(home, 'checkout'));
  git('-C', join(home, 'checkout'), 'remote', 'remove', 'origin');
  const bin = join(home, 'bin');
  await mkdir(bin);
  await symlink(process.execPath, join(bin, 'node'));
  await copyFile(join(root, 'scripts/fixtures/mesh-test-provider.mjs'), join(bin, 'codex.mjs'));
  await chmod(join(bin, 'codex.mjs'), 0o700);
  await symlink('codex.mjs', join(bin, 'codex'));
  const child = fork(bundle, [], {
    cwd: home,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: {
      HOME: home,
      TMPDIR: home,
      PATH: bin + ':/usr/bin:/bin',
      GIT_CONFIG_NOSYSTEM: '1',
      AZURE_OPENAI_API_KEY: 'synthetic-ambient-azure',
      OPENAI_API_KEY: 'synthetic-ambient-openai',
      SSH_AUTH_SOCK: join(home, 'unrelated-socket'),
      MEZAIR_DATA_DIR: home,
      MEZAIR_FIXTURE_ORIGIN: origin,
    },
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
      bindings: { ENROLLMENT_ADMIN_TOKEN: admin },
      outboundService() {
        throw new Error('Unexpected Worker egress');
      },
      serviceBindings: {
        async OBSERVE(request) {
          if (request.method === 'PUT') uploads.push(await request.text());
          else observed.push(await request.text());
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
  const chatId = await a.call('chat', { shared, peer: b.id, key, prompt: prompts[0] });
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
  const operations = observed.map((body) => JSON.parse(body));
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
