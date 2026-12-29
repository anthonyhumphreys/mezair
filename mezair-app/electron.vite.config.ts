import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { loadEnv } from 'vite';
import { meshBuildDefines } from './scripts/mesh-build-config.mjs';
import { updateConfig } from './src/main/services/desktop-update-feed';

const buildBrand = process.env.MEZAIR_BRAND ?? process.env.npm_config_brand ?? '';
const posthogEnv = loadEnv(process.env.NODE_ENV ?? 'production', process.cwd(), 'MEZAIR_POSTHOG_');
const rawDeploymentEnv = process.env.MEZAIR_DEPLOYMENT_ENV;
const deploymentEnv = (rawDeploymentEnv === undefined ? 'staging' : rawDeploymentEnv)
  .trim()
  .toLowerCase();
if (deploymentEnv !== 'staging' && deploymentEnv !== 'production') {
  throw new Error(
    `Invalid MEZAIR_DEPLOYMENT_ENV "${deploymentEnv}". Expected "staging" or "production".`,
  );
}

const selectedHostedBackendUrl =
  deploymentEnv === 'production'
    ? (process.env.MEZAIR_PRODUCTION_HOSTED_BACKEND_URL ?? '').trim()
    : process.env.MEZAIR_STAGING_HOSTED_BACKEND_URL?.trim() ||
      process.env.MEZAIR_HOSTED_BACKEND_URL?.trim() ||
      '';
const define = {
  'process.env.MEZAIR_PREVIEW_BUILD': JSON.stringify(process.env.MEZAIR_PREVIEW_BUILD ?? ''),
  'process.env.MEZAIR_BUILD_BRAND': JSON.stringify(buildBrand),
  'process.env.MEZAIR_DEPLOYMENT_ENV': JSON.stringify(deploymentEnv),
  'process.env.MEZAIR_STAGING_HOSTED_BACKEND_URL': JSON.stringify(
    deploymentEnv === 'staging' ? selectedHostedBackendUrl : '',
  ),
  'process.env.MEZAIR_PRODUCTION_HOSTED_BACKEND_URL': JSON.stringify(
    deploymentEnv === 'production' ? selectedHostedBackendUrl : '',
  ),
};
// Never let a developer's shell opt a staging build or candidate into the release feed.
const updates =
  deploymentEnv === 'production' && !process.env.MEZAIR_PREVIEW_BUILD
    ? updateConfig(process.env.MEZAIR_UPDATE_ORIGIN, process.env.MEZAIR_UPDATE_PUBLIC_KEY)
    : null;
const mainDefine = {
  ...define,
  'process.env.MEZAIR_UPDATE_ORIGIN': JSON.stringify(updates?.origin ?? ''),
  'process.env.MEZAIR_UPDATE_PUBLIC_KEY': JSON.stringify(
    updates?.key.export({ format: 'der', type: 'spki' }).toString('base64') ?? '',
  ),
  'process.env.MEZAIR_POSTHOG_PROJECT_TOKEN': JSON.stringify(
    process.env.MEZAIR_POSTHOG_PROJECT_TOKEN ?? posthogEnv.MEZAIR_POSTHOG_PROJECT_TOKEN ?? '',
  ),
  'process.env.MEZAIR_POSTHOG_HOST': JSON.stringify(
    process.env.MEZAIR_POSTHOG_HOST ?? posthogEnv.MEZAIR_POSTHOG_HOST ?? '',
  ),
  ...meshBuildDefines({
    machineEndpoints: process.env.MEZAIR_MESH_MACHINE_ENDPOINTS,
    managedEndpoints: process.env.MEZAIR_MESH_MANAGED_ENDPOINTS,
  }),
};

export default defineConfig({
  main: {
    define: mainDefine,
    plugins: [
      externalizeDepsPlugin({ exclude: ['@ag-ui/client', '@ag-ui/core', 'fast-json-patch'] }),
    ],
    build: {
      outDir: 'out/main',
      lib: {
        entry: {
          index: 'src/main/index.ts',
          'repository-map.worker': 'src/main/workers/repository-map.worker.ts',
        },
      },
    },
  },
  preload: {
    define,
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'out/preload',
      lib: {
        entry: 'src/preload/index.ts',
        formats: ['cjs'],
      },
      rollupOptions: {
        output: {
          entryFileNames: '[name].js',
        },
      },
    },
  },
  renderer: {
    worker: { format: 'es' },
    define,
    root: 'src/renderer',
    plugins: [react(), tailwindcss()],
    esbuild: {
      minifyIdentifiers: false,
      minifySyntax: false,
      minifyWhitespace: true,
      legalComments: 'inline',
    },
    build: {
      outDir: 'out/renderer',
      manifest: true,
      minify: 'esbuild',
      rollupOptions: {
        input: 'src/renderer/index.html',
      },
    },
  },
});
