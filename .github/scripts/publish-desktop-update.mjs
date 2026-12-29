import { createHash, createPrivateKey, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isUpdateTarget, updateAssetKey } from '../../mezair-app/src/shared/desktop-update.ts';
import { updateConfig, verifyDesktopFeed } from '../../mezair-app/src/main/services/desktop-update-feed.ts';
import { publishR2ImmutableObject, runAwsCli } from './publish-r2-immutable.mjs';

const bucket = 'mezair-desktop-releases';

async function sha512(stream) {
  const hash = createHash('sha512');
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('base64');
}

export async function publishDesktopUpdate(
  { target, tag, version, dist, env },
  { runAws = runAwsCli, get = fetch } = {},
) {
  const config = updateConfig(env.MEZAIR_UPDATE_ORIGIN, env.MEZAIR_UPDATE_PUBLIC_KEY);
  if (!config || !isUpdateTarget(target) || tag !== `app-v${version}`) {
    throw new Error('Expected an enabled Desktop feed, supported target and matching release tag.');
  }
  const key = updateAssetKey(target, version);
  if (!key) throw new Error('Only stable versions can be published.');
  if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? '') ||
      !env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY || !env.MEZAIR_UPDATE_PRIVATE_KEY) {
    throw new Error('Missing Desktop update signing or R2 credentials.');
  }
  const endpoint = `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const file = join(dist, basename(key));
  const size = (await stat(file)).size;
  const digest = await sha512(createReadStream(file));
  const payload = JSON.stringify({
    kind: 'mezair.desktop.update.v1', target, version, size, sha512: digest,
    releaseDate: new Date().toISOString(),
  });
  const privateKey = createPrivateKey({
    key: Buffer.from(env.MEZAIR_UPDATE_PRIVATE_KEY, 'base64'), format: 'der', type: 'pkcs8',
  });
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64');
  const feed = JSON.stringify({ payload, signature });
  verifyDesktopFeed(feed, target, config.key);

  const directory = await mkdtemp(join(tmpdir(), 'mezair-update-'));
  try {
    const feedKey = `${target}/feed.json`;
    const args = [
      '--endpoint-url', endpoint, '--region', 'auto', '--no-cli-pager',
      '--bucket', bucket, '--key', feedKey, '--output', 'json',
    ];
    const path = join(directory, 'feed.json');
    const existing = await runAws(['s3api', 'get-object', ...args, path]);
    let alreadyPublished = false;
    let condition = ['--if-none-match', '*'];
    if (existing.code === 0) {
      const current = verifyDesktopFeed(await readFile(path, 'utf8'), target, config.key);
      const etag = JSON.parse(existing.stdout).ETag;
      if (!etag || !updateAssetKey(target, current.version) ||
          current.version.localeCompare(version, 'en', { numeric: true }) > 0) {
        throw new Error('Refusing to replace an invalid or newer Desktop feed.');
      }
      alreadyPublished = current.version === version;
      if (alreadyPublished && (current.sha512 !== digest || current.size !== size)) {
        throw new Error('The published version has different bytes. Use a new version.');
      }
      condition = ['--if-match', etag];
    } else if (!existing.stderr.includes('(NoSuchKey)')) {
      throw new Error(`Failed to read the current feed: ${existing.stderr}`);
    }

    if (!alreadyPublished) {
      await publishR2ImmutableObject({
        bucket, key, endpoint, file,
        contentType: target === 'macos/arm64' ? 'application/zip' : 'application/octet-stream',
        contentDisposition: `attachment; filename="${basename(key)}"`,
        cacheControl: 'public, max-age=31536000, immutable',
      }, { runAws });
    }

    // Verify the actual public path and bytes, even on a retry with matching R2 metadata.
    const response = await get(`${config.origin}/v1/${key}`, {
      redirect: 'error', signal: AbortSignal.timeout(600_000),
    });
    if (response.status !== 200 || Number(response.headers.get('content-length')) !== size ||
        !response.body || await sha512(response.body) !== digest) {
      throw new Error('The public update asset does not match the release. Feed left unchanged.');
    }
    if (alreadyPublished) return;

    // Compare and swap the snapshot read above. A competing tag cannot be overwritten.
    await writeFile(path, feed);
    const result = await runAws([
      's3api', 'put-object', ...args, '--body', path, '--content-type', 'application/json',
      '--cache-control', 'public, max-age=60, s-maxage=300, must-revalidate', ...condition,
    ]);
    if (result.code !== 0) throw new Error(`Failed to promote the Desktop feed: ${result.stderr}`);
    console.log(`Published ${tag} to ${config.origin}/v1/${feedKey}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  const env = { ...process.env };
  delete process.env.MEZAIR_UPDATE_PRIVATE_KEY;
  await publishDesktopUpdate({
    target: process.argv[2], tag: env.APP_RELEASE_TAG, version, dist: 'dist', env,
  });
}
