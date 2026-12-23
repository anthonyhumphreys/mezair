import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const url = 'wss://host.example/api/machine/v2/sessions/socket';

// Resolve the same platform files Metro selects, replacing only platform APIs.
async function adapter(extensions) {
  const bundle = await build({
    stdin: {
      contents: "export { openMeshSocket } from './mesh-socket';",
      resolveDir: new URL('../', import.meta.url).pathname,
    },
    bundle: true,
    resolveExtensions: extensions,
    platform: 'node',
    external: ['expo'],
    format: 'cjs',
    write: false,
  });
  const load = Function('module', 'require', 'WebSocket', bundle.outputFiles[0].text);
  return ({ Socket, WebSocket } = {}) => {
    const module = { exports: {} };
    load(
      module,
      (name) => {
        assert.equal(name, 'expo');
        return {
          requireOptionalNativeModule(id) {
            assert.equal(id, 'MezairMeshSocket');
            return Socket ? { Socket } : null;
          },
        };
      },
      WebSocket,
    );
    return module.exports.openMeshSocket(url);
  };
}

const openIOS = await adapter(['.ios.ts', '.ts']);
const openDefault = await adapter(['.ts']);

test('iOS never silently falls back to a browser-style upgrade on an old binary', () => {
  assert.throws(() => openIOS(), /companion-update-required/);
});

test('iOS uses native text frames in order and ignores a receive completed after close', async () => {
  let closes = 0;
  const reads = [];
  const frames = [];
  const socket = openIOS({
    Socket: {
      open(...args) {
        assert.deepEqual(args, [url, 'mezair.machine.v2', 512 * 1024]);
        return {
          receive: () => new Promise((resolve) => reads.push(resolve)),
          send: async (text) => frames.push(text),
          close: () => closes++,
        };
      },
    },
  });
  socket.listen((frame) => frames.push(frame), assert.fail);
  assert.equal(reads.length, 1);
  reads[0]('challenge');
  await Promise.resolve();
  await socket.send('auth');
  assert.equal(reads.length, 2);
  socket.close();
  socket.close();
  reads[1]('late');
  await Promise.resolve();
  assert.deepEqual(frames, ['challenge', 'auth']);
  assert.equal(closes, 1);
  assert.equal(reads.length, 2);
});

test('iOS reports a failed native receive without exposing transport details', async () => {
  const socket = openIOS({
    Socket: {
      open: () => ({
        receive: () => Promise.reject(new Error('private route details')),
        close() {},
      }),
    },
  });
  const reason = await new Promise((resolve) => socket.listen(assert.fail, resolve));
  assert.equal(reason, 'machine-socket-error');
  socket.close();
});

test('other platforms keep the standard WebSocket protocol and events', () => {
  const events = [];
  const listeners = {};
  const socket = openDefault({
    WebSocket: class {
      constructor(...args) {
        assert.deepEqual(args, [url, 'mezair.machine.v2']);
      }
      addEventListener(type, listener) {
        listeners[type] = listener;
      }
      send(text) {
        events.push(text);
      }
      close(code, reason) {
        assert.deepEqual([code, reason], [1000, 'client-close']);
        listeners.close();
      }
    },
  });
  socket.listen(
    (frame) => events.push(frame),
    (cause) => events.push(cause),
  );
  listeners.message({ data: 'challenge' });
  socket.send('auth');
  socket.close();
  assert.deepEqual(events, ['challenge', 'auth', 'machine-session-closed']);
});
