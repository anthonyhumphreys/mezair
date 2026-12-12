import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const daemonBundleOptions = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  alias: {
    electron: join(root, 'src/daemon/electron-stub.ts'),
    // Its UMD build shadows require, leaving relative imports outside the bundle.
    'jsonc-parser': 'jsonc-parser/lib/esm/main.js',
  },
  external: ['better-sqlite3', 'node-pty', '@cursor/sdk'],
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
