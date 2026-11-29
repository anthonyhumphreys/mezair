import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const repositoryRoot = resolve(root, '../..');
const activity = resolve(repositoryRoot, 'src/renderer/components/layout/SidebarActivityCenter');

export default defineConfig({
  root,
  plugins: [
    {
      name: 'dojo-synthetic-sidebar-activity',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source.includes('?dojo-original')) return;
        const path =
          source.startsWith('.') && importer
            ? resolve(dirname(importer.split('?')[0]), source)
            : source;
        if (path.replace(/\.tsx?$/, '') === activity) return '\0dojo-sidebar-activity';
      },
      load(id) {
        if (id !== '\0dojo-sidebar-activity') return;
        return `export * from ${JSON.stringify(activity + '.tsx?dojo-original')};
          const empty = { items: [], indicators: {}, activeCount: 0 };
          export function useSidebarActivity() { return empty; }`;
      },
    },
    react(),
    tailwindcss(),
  ],
  define: {
    'process.env.MEZAIR_BUILD_BRAND': JSON.stringify('mezair'),
    'process.env.MEZAIR_PREVIEW_BUILD': JSON.stringify(''),
  },
  server: { host: '127.0.0.1', port: 4186, strictPort: true, fs: { allow: [repositoryRoot] } },
});
