import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256File } from './publish-r2-immutable.mjs';

const runGh = (args) => execFileSync('gh', args, { encoding: 'utf8' });

// Check the whole batch before writing. Never replace the manual download for
// a version that may already be signed and live on the update feed.
export async function uploadDesktopAssets(tag, files, gh = runGh) {
  if (!tag?.startsWith('app-v') || !files.length) throw new Error('Expected a release tag and assets.');
  const expected = new Map();
  for (const file of files) expected.set(file, `sha256:${await sha256File(file)}`);

  function missingAssets() {
    const { assets } = JSON.parse(gh(['release', 'view', tag, '--json', 'assets']));
    return files.filter((file) => {
      const asset = assets.find(({ name }) => name === basename(file));
      if (!asset) return true;
      if (asset.state !== 'uploaded' || asset.digest !== expected.get(file)) {
        throw new Error(`Refusing to replace ${asset.name} on ${tag}. Retry with the original bytes.`);
      }
      return false;
    });
  }

  const missing = missingAssets();
  if (!missing.length) return;
  gh(['release', 'upload', tag, ...missing]);
  const unconfirmed = missingAssets();
  if (unconfirmed.length) throw new Error('Missing GitHub assets: ' + unconfirmed.join(', '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await uploadDesktopAssets(process.argv[2], process.argv.slice(3));
}
