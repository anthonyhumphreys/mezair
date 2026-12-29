import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { expo } = require('../../app.json');
const withDriveMode = require('../withMezairDriveModeCarPlay');
const withSurfaces = require('../withMezairCompanionSurfaces');
const entitlement = 'com.apple.developer.carplay-voice-based-conversation';

function driveMods(enabled, shortcuts = false) {
  const previous = process.env;
  try {
    process.env = {
      ...previous,
      MEZAIR_ENABLE_CARPLAY: String(enabled),
      MEZAIR_ENABLE_SIRI_SHORTCUTS: String(shortcuts),
    };
    return withDriveMode(structuredClone(expo)).mods.ios;
  } finally {
    process.env = previous;
  }
}

async function apply(mod, modResults) {
  const modRequest = { projectName: 'Mezair', platform: 'ios' };
  return (await mod({ ...expo, modResults, modRequest })).modResults;
}

test('a standard build includes CarPlay voice without an environment flag', async () => {
  const previous = process.env;
  try {
    process.env = { ...previous };
    delete process.env.MEZAIR_ENABLE_CARPLAY;
    const mods = withDriveMode(structuredClone(expo)).mods.ios;
    assert.equal((await apply(mods.entitlements, {}))[entitlement], true);
  } finally {
    process.env = previous;
  }
});

test('the phone and Android app use the registered companion ID', () => {
  assert.equal(expo.ios.bundleIdentifier, 'dev.mezair.app.mobile.companion');
  assert.equal(expo.android.package, expo.ios.bundleIdentifier);
  assert.equal(expo.ios.appleTeamId, '8JKS2SZ3MY');
});

test('only the phone scene starts account discovery, including on repeated prebuilds', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mezair-scenes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectName = 'Mezair';
  const app = join(root, projectName);
  await mkdir(app);
  await writeFile(join(root, 'Podfile'), "if pod_target.name == 'fmt'");
  const delegate = join(app, 'AppDelegate.swift');
  const patch = () =>
    withSurfaces(structuredClone(expo)).mods.ios.dangerous({
      ...expo,
      modResults: {},
      modRequest: { projectName, platform: 'ios', platformProjectRoot: root },
    });
  // The current Expo template no longer calls bindReactNativeFactory.
  const window = `
#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif
`;
  const template = `    reactNativeFactory = factory
${window}
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  // Linking API
`;
  await writeFile(delegate, template);
  await patch();
  const patched = await readFile(delegate, 'utf8');
  assert.match(patched, /UNUserNotificationCenter.current\(\).delegate = CompanionActions.shared/);
  assert.match(patched, /CompanionActions.shared.pushToken/);
  assert.doesNotMatch(patched, /startReactNative\(/);
  assert.match(patched, /reactNativeFactory = factory/);
  assert.equal(patched.match(/func configureReactNativeFactoryIfNeeded/g)?.length, 1);
  const scene = await readFile(join(app, 'MezairAppSceneDelegate.swift'), 'utf8');
  assert.equal(scene.match(/\.startReactNative\(/g)?.length, 1);
  // The unpaired widget must open Settings on a cold launch. Other actions wait for a host.
  assert.match(
    scene,
    /url\.absoluteString == "mezair-companion:\/\/settings" \{[^}]*appDelegate\.application\(UIApplication\.shared, open: url,/,
  );
  assert.match(scene, /else if [^{]+let route = url\.host \{\s*CompanionActions\.shared\.open/);
  await patch();
  assert.equal(await readFile(delegate, 'utf8'), patched);

  // Repair native projects that already gained the helper but kept the extra window.
  await writeFile(delegate, patched.replace('    return super', window + '    return super'));
  await patch();
  assert.equal(await readFile(delegate, 'utf8'), patched);
  await writeFile(delegate, template.replace('factory.startReactNative', 'other.startReactNative'));
  await assert.rejects(patch, /Unable to patch AppDelegate/);
});

test('enabling and disabling CarPlay keeps the app group and phone scene intact', async () => {
  const groups = {
    'com.apple.security.application-groups': ['group.' + expo.ios.bundleIdentifier],
  };
  const phone = {
    UIWindowSceneSessionRoleApplication: [{ UISceneConfigurationName: 'Mezair Main' }],
  };
  const enabled = driveMods(true);
  const caps = await apply(enabled.entitlements, structuredClone(groups));
  assert.deepEqual(caps, { ...groups, [entitlement]: true });
  const info = await apply(enabled.infoPlist, {
    UIApplicationSceneManifest: { UISceneConfigurations: structuredClone(phone) },
  });
  const scenes = info.UIApplicationSceneManifest.UISceneConfigurations;
  assert.equal(scenes.CPTemplateApplicationSceneSessionRoleApplication.length, 1);
  assert.match(info.NSMicrophoneUsageDescription, /Drive Mode/);
  assert.match(info.NSSpeechRecognitionUsageDescription, /iPhone/);
  const disabled = driveMods(false, true);
  assert.deepEqual(await apply(disabled.entitlements, caps), groups);
  await apply(disabled.infoPlist, info);
  assert.deepEqual(scenes, phone);
  assert.equal(info.NSMicrophoneUsageDescription, undefined);
  assert.equal(info.NSSpeechRecognitionUsageDescription, undefined);
});

test('only phone Debug uses the development profile, and disabling removes it', async () => {
  const debug = { isa: 'XCBuildConfiguration', name: 'Debug', buildSettings: {} };
  const release = { ...debug, name: 'Release', buildSettings: {} };
  const watch = { ...debug, buildSettings: { CODE_SIGN_STYLE: 'Automatic' } };
  const project = {
    pbxNativeTargetSection: () => ({
      watch: { name: 'MezairWatch', buildConfigurationList: 'watchList' },
      phone: { name: 'Mezair', buildConfigurationList: 'phoneList' },
    }),
    pbxXCConfigurationList: () => ({
      phoneList: { buildConfigurations: [{ value: 'debug' }, { value: 'release' }] },
      watchList: { buildConfigurations: [{ value: 'watch' }] },
    }),
    pbxXCBuildConfigurationSection: () => ({ debug, release, watch }),
    pbxGroupByName: () => ({}),
    findPBXGroupKey: () => 'drive',
    hasFile: () => true,
    removeSourceFile: (_file, { target }) => assert.equal(target, 'phone'),
  };
  await apply(driveMods(true).xcodeproj, project);
  const profile = '"PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]"';
  const signing = '"CODE_SIGN_STYLE[sdk=iphoneos*]"';
  assert.equal(debug.buildSettings[profile], '"Mezair Companion CarPlay Development"');
  assert.equal(debug.buildSettings[signing], 'Manual');
  assert.equal(release.buildSettings[profile], undefined);
  assert.equal(release.buildSettings.CODE_SIGN_STYLE, 'Automatic');
  assert.deepEqual(watch.buildSettings, { CODE_SIGN_STYLE: 'Automatic' });
  await apply(driveMods(false).xcodeproj, project);
  assert.equal(debug.buildSettings[profile], undefined);
  assert.equal(debug.buildSettings[signing], undefined);
});

test('APNs registration stays off until provisioned', async () => {
  const old = process.env;
  try {
    for (const enabled of [false, true]) {
      process.env = { ...old, MEZAIR_ENABLE_APNS: String(enabled) };
      const mods = withSurfaces(structuredClone(expo)).mods.ios;
      assert.equal(
        (await apply(mods.entitlements, {}))['aps-environment'],
        enabled ? 'development' : undefined,
      );
      assert.equal((await apply(mods.infoPlist, {})).MezairRegisterForPush, enabled);
    }
  } finally {
    process.env = old;
  }
});
