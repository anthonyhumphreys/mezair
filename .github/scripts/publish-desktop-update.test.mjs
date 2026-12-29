import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyDesktopFeed } from '../../mezair-app/src/main/services/desktop-update-feed.ts';
import { publishDesktopUpdate } from './publish-desktop-update.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const origin = 'https://updates.example.com';
const bytes = Buffer.from('release fixture');
const target = 'macos/arm64';
const feedKey = `${target}/feed.json`;

function fixture(t) {
  const dist = mkdtempSync(join(tmpdir(), 'desktop-update-'));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const env = {
    MEZAIR_UPDATE_ORIGIN: origin,
    MEZAIR_UPDATE_PUBLIC_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    MEZAIR_UPDATE_PRIVATE_KEY: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
    AWS_ACCESS_KEY_ID: 'test',
    AWS_SECRET_ACCESS_KEY: 'test',
  };
  const objects = new Map();
  const calls = [];
  const runAws = async (args) => {
    const get = (name) => args[args.indexOf(name) + 1];
    const key = get('--key');
    calls.push([args[1], key]);
    if (args[1] === 'get-object') {
      if (!objects.has(key)) return { code: 1, stderr: 'Error (NoSuchKey)' };
      writeFileSync(args.at(-1), objects.get(key));
      return { code: 0, stdout: JSON.stringify({ ETag: '"etag"' }) };
    }
    assert.equal(args[1], 'put-object');
    if (objects.has(key)) {
      assert.equal(get('--if-match'), '"etag"');
      if (f.conflict) return { code: 1, stderr: 'PreconditionFailed' };
    } else {
      assert.equal(get('--if-none-match'), '*');
    }
    objects.set(key, readFileSync(get('--body')));
    return { code: 0 };
  };
  const get = async (url) => {
    const key = url.slice((origin + '/v1/').length);
    calls.push(['verify', key]);
    const content = objects.get(key);
    assert.ok(content);
    return new Response(f.corrupt ? Buffer.alloc(content.length) : content, {
      headers: { 'content-length': String(content.length) },
    });
  };
  const f = {
    env, objects, calls,
    publish(version, name = `Mezair-${version}-arm64-mac.zip`, platform = target, tag = 'app-v' + version) {
      writeFileSync(join(dist, name), bytes);
      return publishDesktopUpdate({ target: platform, tag, version, dist, env }, { runAws, get });
    },
  };
  return f;
}

for (const [platform, name] of [
  [target, 'Mezair-1.2.3-arm64-mac.zip'],
  ['windows/x64', 'Mezair.Setup.1.2.3.exe'],
  ['linux/x64', 'Mezair-1.2.3.AppImage'],
]) {
  test(`verifies the immutable ${platform} asset before publishing a client-readable feed`, async (t) => {
    const f = fixture(t);
    await f.publish('1.2.3', name, platform);
    const feed = platform + '/feed.json';
    const asset = platform + '/releases/1.2.3/' + name;
    assert.deepEqual(f.calls, [
      ['get-object', feed], ['put-object', asset], ['verify', asset], ['put-object', feed],
    ]);
    const release = verifyDesktopFeed(f.objects.get(feed).toString(), platform, publicKey);
    assert.equal(release.version, '1.2.3');
    assert.equal(release.sha512, createHash('sha512').update(bytes).digest('base64'));
    assert.equal(release.size, bytes.length);
  });
}

test('a retry checks the published bytes without changing the signed release date', async (t) => {
  const f = fixture(t);
  await f.publish('1.0.0');
  const previous = f.objects.get(feedKey);
  f.calls.length = 0;
  await f.publish('1.0.0');
  assert.deepEqual(f.calls.map(([op]) => op), ['get-object', 'verify']);
  assert.equal(f.objects.get(feedKey), previous);
  f.corrupt = true;
  await assert.rejects(f.publish('1.0.0'), /public update asset/);
});

test('a changed public download or a racing publisher leaves the previous feed intact', async (t) => {
  const f = fixture(t);
  await f.publish('0.8.9');
  const previous = f.objects.get(feedKey);
  f.corrupt = true;
  await assert.rejects(f.publish('0.8.10'), /public update asset/);
  f.corrupt = false;
  f.conflict = true;
  await assert.rejects(f.publish('0.8.11'), /PreconditionFailed/);
  assert.equal(f.objects.get(feedKey), previous);
});

test('advances versions numerically and refuses rollbacks and corrupt existing metadata', async (t) => {
  const f = fixture(t);
  await f.publish('0.8.9');
  await f.publish('0.8.10');
  await assert.rejects(f.publish('0.8.8'), /newer Desktop feed/);
  f.objects.set(feedKey, f.objects.get(feedKey).toString().replace('0.8.10', '0.8.1'));
  await assert.rejects(f.publish('0.8.11'), /signature/);
});

test('rejects wrong tags, preview versions and mismatched keys before contacting R2', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.publish('0.8.9', undefined, target, 'app-v0.8.8'), /matching release tag/);
  await assert.rejects(f.publish('0.8.9-beta'), /stable/);
  f.env.MEZAIR_UPDATE_PUBLIC_KEY = generateKeyPairSync('ed25519').publicKey
    .export({ format: 'der', type: 'spki' }).toString('base64');
  await assert.rejects(f.publish('0.8.9'), /signature/);
  assert.deepEqual(f.calls, []);
});

test('publication requires main ancestry and a retained batch from an enabled release', () => {
  for (const [name, platform, guard] of [
    ['app-release-macos-arm64', target, "steps.release.outputs.tag != ''"],
    ['app-windows-x64', 'windows/x64', "github.ref_type == 'tag'"],
    ['app-linux-x64', 'linux/x64', "github.ref_type == 'tag'"],
  ]) {
    const workflow = readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), 'utf8');
    const [before, publish] = workflow.split('\n  publish-update:');
    const condition = `if: ${guard} && env.MEZAIR_UPDATE_ORIGIN != ''`;
    const [checkout, build] = before.split('- name: Verify Desktop update source is on main');
    assert.match(checkout, /fetch-depth: (?:0|.*'0')/);
    assert.ok(build.includes(condition));
    assert.match(build, /git merge-base --is-ancestor "\$GITHUB_SHA" refs\/remotes\/origin\/main/);
    const [, uploads] = build.split('if [[ -z "$MEZAIR_UPDATE_ORIGIN" ]]; then');
    assert.match(uploads, /^\s+gh release upload .* --clobber\s+fi/);
    assert.doesNotMatch(before, /MEZAIR_UPDATE_PRIVATE_KEY/);
    assert.match(before, /update_tag: .*MEZAIR_UPDATE_ORIGIN != ''/);
    assert.match(before, /id: packages\s+uses: actions\/upload-artifact/);
    assert.match(before, /update_artifacts: .*steps\.packages\.outputs\.artifact-id/);
    if (platform === 'linux/x64') assert.match(before, /update_artifacts: .*steps\.daemon\.outputs\.artifact-id/);
    assert.match(publish, /if: needs\..*\.outputs\.update_tag != ''/);
    assert.match(publish, /uses: \.\/\.github\/workflows\/app-publish-desktop-update\.yml/);
    assert.match(publish, /artifact-ids: .*outputs\.update_artifacts/);
    assert.ok(publish.includes('target: ' + platform));
  }
});

test('rerunning the publish job restores original artifacts and verifies GitHub before signing', () => {
  const workflow = readFileSync(new URL('../workflows/app-publish-desktop-update.yml', import.meta.url), 'utf8');
  const [before, publish] = workflow.split('- name: Publish verified Desktop update');
  assert.match(before, /actions\/download-artifact@[\s\S]*artifact-ids: .*inputs\.artifact-ids/);
  assert.match(before, /sha256sum --check SHA256SUMS-linux-x64 .*\.tgz\.sha256/);
  assert.match(before, /git merge-base --is-ancestor/);
  assert.match(before, /git rev-parse "refs\/tags\/\$APP_RELEASE_TAG\^\{commit\}"/);
  assert.match(before, /publish-desktop-update-assets\.mjs "\$APP_RELEASE_TAG" dist\/\*/);
  assert.doesNotMatch(before, /MEZAIR_UPDATE_PRIVATE_KEY|--clobber|pnpm|electron-builder/);
  assert.match(publish, /publish-desktop-update\.mjs "\$UPDATE_TARGET"/);
});

test('a GitHub retry reuses identical assets, checks the full batch and verifies new uploads', async (t) => {
  const { uploadDesktopAssets } = await import('./publish-desktop-update-assets.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'desktop-assets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = ['installer', 'checksums'].map((name) => join(dir, name));
  for (const file of files) writeFileSync(file, bytes);
  const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const assets = [{ name: 'checksums', digest, state: 'uploaded' }];
  const uploads = [];
  const tag = 'app-v1.2.3';
  const publish = () => uploadDesktopAssets(tag, files, (args) => {
    if (args[1] === 'upload') {
      uploads.push(args);
      return;
    }
    assert.deepEqual(args, ['release', 'view', tag, '--json', 'assets']);
    return JSON.stringify({ assets });
  });

  writeFileSync(files[1], 'changed');
  await assert.rejects(publish(), /checksums/);
  assert.deepEqual(uploads, []);
  writeFileSync(files[1], bytes);
  await assert.rejects(publish(), /installer/); // GitHub hasn't confirmed the new upload.
  assert.deepEqual(uploads, [['release', 'upload', tag, files[0]]]);
  assets.push({ name: 'installer', digest, state: 'uploaded' });
  await publish();
  assert.equal(uploads.length, 1);
  assets[0].state = 'starter';
  await assert.rejects(publish(), /checksums/);
});
