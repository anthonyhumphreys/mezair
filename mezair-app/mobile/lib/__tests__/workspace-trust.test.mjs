import assert from 'node:assert/strict';
import test from 'node:test';
import { startWithWorkspaceTrust } from '../workspace-trust.ts';

const input = { provider: 'muse', message: 'hello', repoIds: ['r'] };
const challenge = {
  workspaceTrustRequired: { token: 'once', repoId: 'r', provider: 'muse', checkout: 'repo' },
};

test('retries only the challenged start after confirmation and keeps the original draft clean', async () => {
  const received = [];
  const result = await startWithWorkspaceTrust(
    input,
    async (body) => {
      received.push(body);
      return received.length === 1 ? challenge : { thread: { id: 'started' } };
    },
    async (request) => request.checkout === 'repo',
  );
  assert.equal(result.thread.id, 'started');
  assert.deepEqual(received, [
    { ...input, workspaceTrust: { version: 1 } },
    { ...input, workspaceTrust: { version: 1, token: 'once' } },
  ]);
  assert.equal(input.workspaceTrust, undefined);
});

test('cancellation, a different provider and a transport error never resubmit', async () => {
  let starts = 0;
  const send = async () => {
    starts++;
    return challenge;
  };
  await assert.rejects(
    startWithWorkspaceTrust(input, send, async () => false),
    /Cancelled/,
  );
  await assert.rejects(
    startWithWorkspaceTrust({ ...input, provider: 'codex' }, send, async () => true),
    /verify/,
  );
  await assert.rejects(
    startWithWorkspaceTrust(
      input,
      async () => {
        starts++;
        throw new Error('network');
      },
      async () => true,
    ),
    /network/,
  );
  assert.equal(starts, 3);
  await assert.rejects(
    startWithWorkspaceTrust(input, send, async () => true),
    /changed/,
  );
  assert.equal(starts, 5);
});
