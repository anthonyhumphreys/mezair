#!/usr/bin/env node
// Local app-server double. A correct answer proves that the selected worker
// received this turn's prompt and the explicit key, never a device default.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

if (process.argv[2] === '--version') {
  console.log('codex-cli 0.177.1');
  process.exit(0);
}
assert.equal(process.argv[2], 'app-server');
const task = process.cwd().split(/[\\/]/).includes('mesh-worktrees');
const device = !task && !process.argv.includes('model_provider="mezair_api"');
const cache = device ? join(process.env.CODEX_HOME, 'auth.json') : null;
if (device) {
  assert.ok(!process.env.OPENAI_API_KEY);
  assert.ok(process.env.CODEX_HOME.includes('/mesh-codex-auth/'));
} else assert.ok(process.env.OPENAI_API_KEY);
for (const key of ['AZURE_OPENAI_API_KEY', 'SSH_AUTH_SOCK', 'DEVIN_API_KEY', 'GIT_SSH_COMMAND']) {
  assert.ok(!process.env[key], 'Inherited unrelated credential ' + key);
}
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
const threadId = 'synthetic-thread-58';
let action;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (device && method === 'account/read') {
    send({
      id,
      result: {
        account: existsSync(cache) ? { type: 'chatgpt', accountId: 'synthetic-account' } : null,
      },
    });
  } else if (device && method === 'account/login/start') {
    assert.equal(realpathSync(process.cwd()), realpathSync(process.env.CODEX_HOME));
    assert.equal(params.type, 'chatgptDeviceCode');
    assert.ok(!existsSync(cache));
    const loginId = 'simulated-device-id';
    send({
      id,
      result: {
        loginId,
        type: params.type,
        verificationUrl: 'https://auth.openai.com/codex/device',
        userCode: 'TEST-9JQ7',
      },
    });
    const identity = Buffer.from(JSON.stringify({ sub: 'synthetic-user' })).toString('base64url');
    writeFileSync(
      cache,
      JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: {
          id_token: 'x.' + identity + '.x',
          account_id: 'synthetic-account',
          access_token: 'synthetic-device-access',
          refresh_token: 'synthetic-device-refresh',
        },
      }),
      { mode: 0o600, flag: 'wx' },
    );
    setTimeout(
      () => send({ method: 'account/login/completed', params: { loginId, success: true } }),
      50,
    );
  } else if (method === 'thread/start' || method === 'thread/resume') {
    if (device) assert.ok(existsSync(cache));
    action = method;
    assert.equal(params.sandbox, device ? 'workspace-write' : 'read-only');
    if (method === 'thread/resume') assert.equal(params.threadId, threadId);
    send({ id, result: { thread: { id: threadId } } });
  } else if (method === 'turn/start') {
    assert.ok(action);
    assert.equal(params.threadId, threadId);
    assert.equal(params.sandboxPolicy.type, device ? 'workspaceWrite' : 'readOnly');
    if (device) {
      assert.equal(params.approvalPolicy, 'on-request');
      assert.deepEqual(
        params.sandboxPolicy.writableRoots.map((dir) => realpathSync(dir)),
        [realpathSync(process.cwd())],
      );
      assert.ok(existsSync('.git'));
      writeFileSync('private-fixture.txt', 'synthetic-patch-' + action + '\n', {
        flag: action === 'thread/start' ? 'wx' : 'a',
      });
    }
    assert.equal(params.sandboxPolicy.networkAccess, false);
    let report;
    if (task) {
      assert.ok(existsSync('source-canary.txt'));
      assert.ok(!existsSync('local-note.txt'));
      assert.equal(process.env.OPENAI_API_KEY, 'synthetic-ambient-openai');
      execFileSync(process.execPath, ['--test', 'mesh-fixture.test.mjs'], { timeout: 5000 });
      if (params.input[0].text.includes('simulator-probe-')) {
        const installed = JSON.parse(
          execFileSync('/usr/bin/xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
            timeout: 5000,
            encoding: 'utf8',
          }),
        );
        assert.ok(
          Object.entries(installed.devices).some(
            ([runtime, devices]) =>
              runtime.includes('SimRuntime.iOS-') && devices.some((entry) => entry.isAvailable),
          ),
        );
        report = 'Simulator fixture confirmed iOS availability';
      } else report = 'Headless fixture checked a clean worktree';
    }
    const delta = task
      ? report
      : createHmac('sha256', device ? 'synthetic-device-access' : process.env.OPENAI_API_KEY)
          .update(action + ':' + params.input[0].text)
          .digest('hex');
    const turn = { id: 'synthetic-turn', status: 'inProgress' };
    send({ id, result: { turn } });
    send({ method: 'turn/started', params: { turn } });
    if (params.input[0].text.startsWith('fail-')) {
      send({
        method: 'error',
        params: { message: 'private-provider-error-' + params.input[0].text },
      });
      send({ method: 'turn/completed', params: { turn: { ...turn, status: 'failed' } } });
      continue;
    }
    send({ method: 'item/agentMessage/delta', params: { delta, itemId: 'answer' } });
    send({ method: 'turn/completed', params: { turn: { ...turn, status: 'completed' } } });
  } else if (id != null) {
    send({ id, result: {} });
  }
}
