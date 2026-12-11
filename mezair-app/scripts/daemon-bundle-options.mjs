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
    js: "import { createRequire as __daemonCreateRequire } from 'node:module'; const require = __daemonCreateRequire(import.meta.url);",
  },
};
