import { basename, extname } from 'node:path';

/** Resolve a source entry despite Rollup/Vite version differences in manifest keys. */
export function resolveManifestChunk(manifest, sourcePath) {
  const exact = manifest[sourcePath];
  if (exact) return exact;

  const sourceName = basename(sourcePath, extname(sourcePath));
  const matches = Object.values(manifest).filter((chunk) => chunk.name === sourceName);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(
      `Ambiguous manifest entry for ${sourcePath}: ${matches.length} chunks are named ${sourceName}.`,
    );
  }
  throw new Error(`Missing manifest entry: ${sourcePath}`);
}

/** Older builds bundle the workspace in index.html. Count the deferred shell on every workspace visit. */
export function workspaceEntries(manifest) {
  const entries = ['index.html'];
  for (const key of manifest['index.html'].dynamicImports ?? []) {
    if (manifest[key]?.name === 'WorkspaceRoutes' || key === 'WorkspaceRoutes.tsx')
      entries.push(key);
  }
  return entries;
}
