// A populated Electron header cache skips this path during ordinary builds.
// Exercise the same installer as electron-rebuild with no external download.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const rebuild = createRequire(require.resolve('@electron/rebuild'));
const gyp = rebuild.resolve('node-gyp/bin/node-gyp.js');
const tar = createRequire(require.resolve('app-builder-lib'))('tar');
const root = await mkdtemp(join(tmpdir(), 'mezair-headers-'));
const version = process.versions.node;
const file = `node-v${version}-headers.tar.gz`;
const server = createServer();
try {
  const cwd = join(root, 'source');
  await mkdir(cwd);
  await writeFile(join(cwd, 'node.h'), '#define FIXTURE 1\n');
  await writeFile(join(cwd, 'ignored.txt'), 'skip');
  const output = join(root, file);
  await tar.create({ cwd, file: output, prefix: 'node', portable: true, gzip: true }, ['.']);
  const bytes = await readFile(output);
  let checksum = createHash('sha256').update(bytes).digest('hex');
  server.on('request', (req, res) => {
    if (req.url.endsWith('/' + file)) return res.end(bytes);
    if (req.url.endsWith('/SHASUMS256.txt')) return res.end(`${checksum}  ${file}\n`);
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  function install(dir) {
    return promisify(execFile)(
      process.execPath,
      [
        gyp,
        'install',
        `--dist-url=http://127.0.0.1:${server.address().port}`,
        `--target=${version}`,
        `--devdir=${join(root, dir)}`,
      ],
      { cwd: root, env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin' }, timeout: 15_000 },
    );
  }

  await install('valid');
  const files = join(root, 'valid', version);
  assert.equal(await readFile(join(files, 'node.h'), 'utf8'), '#define FIXTURE 1\n');
  assert.ok(!(await readdir(files)).includes('ignored.txt'));
  checksum = '0'.repeat(64);
  await assert.rejects(install('invalid'), /local checksum .* not match remote/);
  console.log('Native header download, filtering and checksum rejection passed.');
} finally {
  server.close();
  server.closeAllConnections();
  await rm(root, { recursive: true, force: true });
}
