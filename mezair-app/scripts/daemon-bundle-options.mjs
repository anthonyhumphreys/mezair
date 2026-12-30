import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import hostedTargets from '../cloud/backend/hosted-targets.ci.json' with { type: 'json' };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Standalone installs have no Desktop environment. Embed only the selected public URL.
const deployment = (process.env.MEZAIR_DEPLOYMENT_ENV ?? 'production').trim().toLowerCase();
if (deployment !== 'production' && deployment !== 'staging') {
  throw new Error('MEZAIR_DEPLOYMENT_ENV must be production or staging.');
}

export const daemonBundleOptions = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22.13',
  define: {
    DAEMON_HOSTED_API_URL: JSON.stringify(hostedTargets.environments[deployment].baseUrl),
  },
  alias: {
    electron: join(root, 'src/daemon/electron-stub.ts'),
    // Its UMD build shadows require, leaving relative imports outside the bundle.
    'jsonc-parser': 'jsonc-parser/lib/esm/main.js',
  },
  // ws is also required at runtime via createRequire in the live Mesh transports.
  external: ['better-sqlite3', 'node-pty', '@cursor/sdk', 'ws'],
  banner: {
    // Bundled CommonJS code (including TypeScript during indexing) also reads
    // its module path when started from the standalone ESM daemon.
    js: `import { createRequire as __daemonCreateRequire } from 'node:module';
import { fileURLToPath as __daemonFileURLToPath } from 'node:url';
import { dirname as __daemonDirname } from 'node:path';
const require = __daemonCreateRequire(import.meta.url);
const __filename = __daemonFileURLToPath(import.meta.url);
const __dirname = __daemonDirname(__filename);`,
  },
};
