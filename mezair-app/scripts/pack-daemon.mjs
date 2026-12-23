// Pack only the host entry point and its runtime assets. Never pack the
// Desktop checkout, local profiles, source maps, or platform-native binaries.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { daemonBundleOptions } from './daemon-bundle-options.mjs';

const root = join(import.meta.dirname, '..');
const output = join(root, 'dist-daemon');
const stage = await mkdtemp(join(tmpdir(), 'mezair-pack-'));
const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
try {
  const { version, engines, repository, license } = await json(join(root, 'package.json'));
  const dependencies = {};
  for (const name of daemonBundleOptions.external) {
    const installed = await json(join(root, 'node_modules', name, 'package.json'));
    dependencies[name] = installed.version;
  }
  const entry = 'dist-daemon/mezair-daemon.mjs';
  const manifest = {
    name: 'mezair-daemon',
    version,
    private: true,
    description: 'Headless Mezair Sync, Mesh worker and companion host',
    engines,
    repository,
    license,
    bin: { 'mezair-daemon': entry },
    dependencies,
  };
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const path of [
    entry,
    'prompts',
    'scripts/mezair-mcp-shim.mjs',
    'scripts/review-scenario-runner.mjs',
    'daemon',
  ]) {
    await cp(join(root, path), join(stage, path), { recursive: true });
  }
  await chmod(join(stage, entry), 0o755);
  await cp(join(root, '../LICENSE'), join(stage, 'LICENSE'));
  await cp(join(root, 'docs/runbooks/hosted-sync/headless-daemon.md'), join(stage, 'README.md'));
  const [{ filename }] = JSON.parse(
    execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', output], {
      cwd: stage,
      encoding: 'utf8',
    }),
  );
  const archive = join(output, filename);
  const digest = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex');
  await writeFile(archive + '.sha256', digest + '  ' + filename + '\n');
  console.log('Packed ' + filename + ' (' + digest + ')');
} finally {
  await rm(stage, { recursive: true, force: true });
}
