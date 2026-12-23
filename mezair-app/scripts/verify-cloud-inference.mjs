import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { build } from 'esbuild';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Exercise the installed, unmodified app-server against the real loopback
// bridge and backend policy. Both network hops use local test doubles.
// Run from mezair-app with a worker CLI on PATH, or pass its path as argv[2].
const bundle = await build({
  stdin: {
    contents: `
    export { startIncludedConnection, includedCodexOptions } from './src/main/services/cloud-inference.service.ts';
    export { dispatchIncluded, includedBody } from './cloud/backend/src/hosted/cloud-inference.ts';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const { startIncludedConnection, includedCodexOptions, dispatchIncluded, includedBody } =
  await import(
    'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
  );
const home = realpathSync(mkdtempSync(join(tmpdir(), 'mezair-model-')));
const ctx = { apiUrl: 'https://fake.invalid/v1/', accessToken: 'synthetic', enrollmentId: 'x' };
const model = 'gpt-5.4-mini';
const text = 'Synthetic response received';
let count = 0,
  gotTool = false,
  gotText = false;
const receipts = [],
  ids = new Set();
const server = await startIncludedConnection(
  () => ctx,
  { id: 'id', fence: 3 },
  () => false,
  async (url, opts) => {
    count++;
    assert.equal(url, 'https://fake.invalid/v1/cloud-agents/responses');
    const { body, requestId } = JSON.parse(opts.body);
    ids.add(requestId);
    const upstream = includedBody(body, model);
    const parsed = JSON.parse(upstream);
    assert.equal(parsed.service_tier, 'default');
    assert.equal(parsed.max_output_tokens, 4096);
    assert.equal(parsed.store, false);
    assert.ok(!upstream.includes(server.token));
    const result = body.input.find((v) => v.type === 'function_call_output');
    if (result) {
      gotTool = JSON.stringify(result.output).includes('bridge-ok');
    }
    return dispatchIncluded(
      upstream,
      'mock-provider-key',
      (r) => receipts.push(r),
      async (url, opt) => {
        assert.equal(opt.headers.authorization, 'Bearer mock-provider-key');
        const tool = count === 1;
        const item = tool
          ? {
              id: 'fc_1',
              type: 'function_call',
              name: 'exec_command',
              status: 'completed',
              call_id: 'call_1',
              arguments: JSON.stringify({
                cmd: 'if test -z "$MEZAIR_INCLUDED_TOKEN"; then printf bridge-ok; else printf token-visible; fi',
              }),
            }
          : {
              id: 'msg_2',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text, annotations: [] }],
            };
        const response = {
          id: 'resp_mock' + count,
          object: 'response',
          model,
          status: 'completed',
          usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
          output: [item],
        };
        return new Response(
          [
            {
              type: 'response.created',
              response: { ...response, status: 'in_progress', output: [] },
            },
            {
              type: 'response.output_item.added',
              item: tool
                ? { ...item, status: 'in_progress', arguments: '' }
                : { ...item, status: 'in_progress', content: [] },
              output_index: 0,
            },
            tool
              ? {
                  type: 'response.function_call_arguments.delta',
                  delta: item.arguments,
                  output_index: 0,
                  item_id: 'fc_1',
                }
              : {
                  type: 'response.output_text.delta',
                  delta: text,
                  output_index: 0,
                  content_index: 0,
                },
            { type: 'response.output_item.done', item, output_index: 0 },
            { type: 'response.completed', response },
          ]
            .map(
              (v, sequence_number) =>
                'event: ' +
                v.type +
                '\ndata: ' +
                JSON.stringify({ ...v, sequence_number }) +
                '\n\n',
            )
            .join(''),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    );
  },
);
let child;
try {
  child = spawn(process.argv[2] || 'codex', ['app-server', ...includedCodexOptions(server)], {
    cwd: home,
    timeout: 18000,
    env: {
      HOME: home,
      CODEX_HOME: home,
      PATH: process.env.PATH,
      MEZAIR_INCLUDED_TOKEN: server.token,
      HTTPS_PROXY: 'http://127.0.0.1:1',
      HTTP_PROXY: 'http://127.0.0.1:1',
      NO_PROXY: 'localhost,127.0.0.1',
    },
  });
  const failed = once(child, 'error').then(() => {
    throw new Error('Could not start Codex. Install the worker CLI or pass its path.');
  });
  child.stderr.resume();
  child.stdin.on('error', () => {});
  const send = (id, method, params) =>
    child.stdin.write(JSON.stringify({ id, method, params, jsonrpc: '2.0' }) + '\n');
  send(1, 'initialize', {
    clientInfo: { name: 'mezair-mesh-worker', version: '0' },
    capabilities: { experimentalApi: true },
  });
  const read = async () => {
    for await (const line of createInterface({ input: child.stdout })) {
      const { id, result, error, method, params } = JSON.parse(line);
      if (error) {
        throw new Error('Codex rejected app-server request ' + id + ' (' + error.code + ')');
      }
      if (id === 1) {
        send(undefined, 'initialized', {});
        send(2, 'thread/start', {
          model,
          modelProvider: 'mezair_included',
          cwd: home,
          approvalPolicy: 'never',
          sandbox: 'read-only',
        });
      }
      if (id === 2)
        send(3, 'turn/start', {
          threadId: result.thread.id,
          model,
          input: [{ type: 'text', text: 'Test local bridge', text_elements: [] }],
          approvalPolicy: 'never',
          sandboxPolicy: { type: 'readOnly', networkAccess: false },
        });
      if (method === 'item/agentMessage/delta' && params.delta === text) gotText = true;
      if (method === 'turn/completed') {
        assert.equal(params.turn?.status, 'completed');
        break;
      }
    }
  };
  await Promise.race([read(), failed]);
  assert.equal(count, 2);
  assert.equal(ids.size, 2);
  assert.equal(receipts.length, 2);
  assert.equal(gotTool, true, 'Expected a shell result without an inherited bridge token');
  assert.equal(gotText, true);
  assert.deepEqual(receipts, [
    { state: 'completed', input: 12, output: 3 },
    { state: 'completed', input: 12, output: 3 },
  ]);
  console.log('PASS Codex tool loop, isolated shell and two metered local API responses');
} finally {
  server.close();
  if (child?.pid && child.exitCode === null && !child.signalCode) {
    const closed = once(child, 'close');
    child.stdin.end();
    child.kill();
    await closed;
  }
  rmSync(home, { recursive: true, force: true });
}
