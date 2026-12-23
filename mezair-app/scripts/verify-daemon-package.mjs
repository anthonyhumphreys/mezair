// Install what operators will download into a clean prefix outside the monorepo.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const filename = 'mezair-daemon-' + version + '.tgz';
const archive = join(root, 'dist-daemon', filename);
const digest = createHash('sha256')
  .update(await readFile(archive))
  .digest('hex');
assert.equal(await readFile(archive + '.sha256', 'utf8'), digest + '  ' + filename + '\n');
const prefix = await mkdtemp(join(tmpdir(), 'mezair-install-'));
try {
  execFileSync(
    'npm',
    [
      'install',
      '--prefix',
      prefix,
      '--no-audit',
      '--no-fund',
      '--omit=dev',
      '--include=optional',
      archive,
    ],
    {
      cwd: prefix,
      stdio: 'inherit',
      timeout: 240000,
    },
  );
  // These providers are loaded on demand, outside the status command's imports.
  const packageDir = join(prefix, 'node_modules/mezair-daemon');
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { Agent } from '@cursor/sdk';
     import { spawn } from 'node-pty';
     import { WebSocket } from 'ws';
     if (!Agent.create || !spawn || !WebSocket) process.exit(1);`,
    ],
    { cwd: packageDir, stdio: 'inherit' },
  );
  const cli = join(prefix, 'node_modules/.bin/mezair-daemon');
  const installed = execFileSync(cli, ['--version'], {
    cwd: prefix,
    env: { HOME: prefix, PATH: process.env.PATH },
    encoding: 'utf8',
  });
  assert.equal(installed.trim(), version);
  execFileSync(process.execPath, [join(root, 'scripts/verify-daemon-cli.mjs'), cli], {
    cwd: prefix,
    stdio: 'inherit',
  });
  console.log('PASS Installed daemon ' + version + ' outside the checkout');
  if (process.argv.includes('--mesh')) {
    execFileSync(process.execPath, [join(root, 'scripts/verify-mesh-devices.mjs'), cli], {
      cwd: root,
      stdio: 'inherit',
    });
  }
} finally {
  await rm(prefix, { recursive: true, force: true });
}
