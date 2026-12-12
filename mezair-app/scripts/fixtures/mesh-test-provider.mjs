#!/usr/bin/env node
// Local app-server double. A correct answer proves that the selected worker
// received this turn's prompt and the explicit key, never a device default.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createInterface } from 'node:readline';

if (process.argv[2] === '--version') {
  console.log('codex-cli 0.177.1');
  process.exit(0);
}
assert.equal(process.argv[2], 'app-server');
assert.ok(process.argv.includes('model_provider="mezair_api"'));
assert.ok(process.env.OPENAI_API_KEY);
for (const key of ['AZURE_OPENAI_API_KEY', 'SSH_AUTH_SOCK', 'DEVIN_API_KEY', 'GIT_SSH_COMMAND']) {
  assert.ok(!process.env[key], 'Inherited unrelated credential ' + key);
}
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
const threadId = 'synthetic-thread-58';
let action;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'thread/start' || method === 'thread/resume') {
    action = method;
    assert.equal(params.sandbox, 'read-only');
    if (method === 'thread/resume') assert.equal(params.threadId, threadId);
    send({ id, result: { thread: { id: threadId } } });
  } else if (method === 'turn/start') {
    assert.ok(action);
    assert.equal(params.threadId, threadId);
    assert.equal(params.sandboxPolicy.type, 'readOnly');
    assert.equal(params.sandboxPolicy.networkAccess, false);
    const delta = createHmac('sha256', process.env.OPENAI_API_KEY)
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
