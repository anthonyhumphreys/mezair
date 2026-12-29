import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { build } = require('../../eas.json');
const configure = require('../../app.config.js');
const projectId = 'c0139497-ed46-4776-9bd7-e11692637e53';

function nativeConfig(profile) {
  const env = { ...process.env, EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1' };
  delete env.MEZAIR_EAS_PROJECT_ID;
  delete env.EAS_BUILD_PROFILE;
  delete env.EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV;
  if (profile) {
    Object.assign(env, build[profile].env, { EAS_BUILD_PROFILE: profile });
  }
  const config = JSON.parse(
    execFileSync(
      process.execPath,
      [require.resolve('expo/bin/cli'), 'config', '--type', 'introspect', '--json'],
      { cwd: new URL('../../', import.meta.url), env },
    ),
  );
  const { ios, android } = config._internal.modResults;
  const metadata = android.manifest.manifest.application[0]['meta-data'];
  const value = (name) =>
    metadata.find(({ $ }) => $['android:name'] === 'expo.modules.updates.' + name)?.$[
      'android:value'
    ];
  return { config, ios: ios.expoPlist, value };
}

test('Mezair uses its organisation project and keeps the installed app and link identities', () => {
  const { config } = nativeConfig();
  const { ios, android } = config._internal.modResults;
  assert.equal(config.name, 'Mezair');
  assert.equal(ios.infoPlist.CFBundleDisplayName, 'Mezair');
  assert.match(ios.infoPlist.NSCameraUsageDescription, /Allow Mezair to scan/);
  assert.equal(android.strings.resources.string.find((s) => s.$.name === 'app_name')._, 'Mezair');
  assert.equal(config.scheme, 'mezair-companion');
  assert.equal(config.owner, 'mezair');
  assert.equal(config.slug, 'mezair');
  assert.equal(config.extra.eas.projectId, projectId);
});

test('local builds without a deployment environment use only the embedded bundle', () => {
  const { ios, value } = nativeConfig();
  assert.equal(ios.EXUpdatesEnabled, false);
  assert.equal(ios.EXUpdatesURL, undefined);
  assert.equal(value('ENABLED'), 'false');
  assert.equal(value('EXPO_UPDATE_URL'), undefined);
});

test('Metro isolates the inlined sign-in environment between preview and production', () => {
  const cacheVersion = (profile) =>
    execFileSync(process.execPath, ['-p', "require('./metro.config.js').cacheVersion"], {
      cwd: new URL('../../', import.meta.url),
      env: { ...process.env, ...build[profile].env, EAS_BUILD_PROFILE: profile },
      encoding: 'utf8',
    }).trim();
  assert.notEqual(cacheVersion('preview'), cacheVersion('production'));
});

for (const [profile, environment] of [
  ['preview', 'staging'],
  ['production', 'production'],
]) {
  test(`${profile} embeds the matching channel on both platforms without waiting on launch`, () => {
    assert.equal(build[profile].env.EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV, environment);
    assert.equal(build[profile].channel, profile);
    assert.equal(build[profile].environment, profile);
    const { config, ios, value } = nativeConfig(profile);
    const url = 'https://u.expo.dev/' + projectId;
    const headers = { 'expo-channel-name': profile };
    assert.equal(config.extra.eas.projectId, projectId);
    const bundle = config.ios.bundleIdentifier;
    const entitlements = { 'com.apple.security.application-groups': ['group.' + bundle] };
    assert.deepEqual(config.extra.eas.build?.experimental?.ios?.appExtensions, [
      { targetName: 'MezairWatch', bundleIdentifier: bundle + '.watchkitapp', entitlements },
      { targetName: 'MezairWidgets', bundleIdentifier: bundle + '.widgets', entitlements },
    ]);
    assert.deepEqual(config.runtimeVersion, { policy: 'fingerprint' });
    assert.equal(ios.EXUpdatesEnabled, true);
    assert.equal(ios.EXUpdatesURL, url);
    assert.equal(ios.EXUpdatesRuntimeVersion, 'file:fingerprint');
    assert.equal(ios.EXUpdatesCheckOnLaunch, 'ALWAYS');
    assert.equal(ios.EXUpdatesLaunchWaitMs, 0);
    assert.deepEqual(ios.EXUpdatesRequestHeaders, headers);
    assert.equal(value('ENABLED'), 'true');
    assert.equal(value('EXPO_UPDATE_URL'), url);
    assert.equal(value('EXPO_UPDATES_CHECK_ON_LAUNCH'), 'ALWAYS');
    assert.equal(value('EXPO_UPDATES_LAUNCH_WAIT_MS'), '0');
    assert.deepEqual(JSON.parse(value('UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY')), headers);
  });
}

test('a clean publisher and Gradle agree on the runtime without ignoring native changes', async (t) => {
  const { createProjectHashAsync } = require('expo/fingerprint');
  const root = mkdtempSync(join(tmpdir(), 'companion-fingerprint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plugin = 'node_modules/expo-updates/expo-updates-gradle-plugin';
  const maskedView = 'node_modules/@react-native-masked-view/masked-view';
  const manifest = join(root, maskedView, 'android/src/main/AndroidManifest.xml');
  const session = join(root, plugin, '.kotlin/sessions/live.salive');
  for (const file of [manifest, session]) mkdirSync(dirname(file), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, plugin, 'build.gradle'), 'config');
  const fingerprint = () =>
    createProjectHashAsync(root, {
      ...require('../../fingerprint.config.js'),
      silent: true,
      platforms: ['android'],
      extraSources: [plugin, maskedView].map((filePath) => ({
        type: 'dir',
        filePath,
        reasons: ['test'],
      })),
    });
  writeFileSync(manifest, '<manifest package="org.reactnative.maskedview" />');
  const clean = await fingerprint();
  writeFileSync(manifest, '<manifest  />');
  writeFileSync(session, 'compiler session');
  assert.equal(await fingerprint(), clean);
  writeFileSync(manifest, '<manifest android:versionCode="2" />');
  assert.notEqual(await fingerprint(), clean);
});

test('rejects missing project IDs, stale overrides and mixed environments', (t) => {
  const original = process.env;
  t.after(() => {
    process.env = original;
  });
  const config = { extra: { eas: { projectId } } };
  process.env = { ...original };
  process.env.EAS_BUILD_PROFILE = 'production';
  process.env.EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV = 'production';
  delete process.env.MEZAIR_EAS_PROJECT_ID;
  assert.throws(() => configure({ config: {} }), /projectId/);
  for (const id of ['00000000-0000-4000-8000-000000000001', projectId + '/other']) {
    process.env.MEZAIR_EAS_PROJECT_ID = id;
    assert.throws(() => configure({ config }), /MEZAIR_EAS_PROJECT_ID/);
  }
  process.env.MEZAIR_EAS_PROJECT_ID = projectId;
  process.env.EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV = 'staging';
  assert.throws(() => configure({ config }), /does not match/);
  delete process.env.EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV;
  assert.throws(() => configure({ config }), /EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV/);
});
