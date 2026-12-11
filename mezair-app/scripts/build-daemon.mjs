// Bundles the headless daemon (src/daemon/main.ts) for plain Node.
// The `electron` module is aliased to a stub — the daemon has no Electron
// runtime dependency. Native modules stay external; the host needs
// `better-sqlite3` installed (or a checkout with pnpm install run).
import { daemonBundleOptions } from './daemon-bundle-options.mjs';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

await build({
  entryPoints: [join(root, 'src/daemon/main.ts')],
  ...daemonBundleOptions,
  outfile: join(root, 'dist-daemon/mezair-daemon.mjs'),
  sourcemap: true,
  logLevel: 'info',
});

console.log('daemon bundle: dist-daemon/mezair-daemon.mjs');
