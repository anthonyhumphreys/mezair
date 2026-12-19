import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { expo } = require('../../app.json');
const withDriveMode = require('../withMezairDriveModeCarPlay');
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
  const modRequest = { projectName: 'MezairCompanion', platform: 'ios' };
  return (await mod({ ...expo, modResults, modRequest })).modResults;
}

test('the phone and Android app use the registered companion ID', () => {
  assert.equal(expo.ios.bundleIdentifier, 'dev.mezair.app.mobile.companion');
  assert.equal(expo.android.package, expo.ios.bundleIdentifier);
  assert.equal(expo.ios.appleTeamId, '8JKS2SZ3MY');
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
      phone: { name: 'MezairCompanion', buildConfigurationList: 'phoneList' },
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
  assert.deepEqual(watch.buildSettings, { CODE_SIGN_STYLE: 'Automatic' });
  await apply(driveMods(false).xcodeproj, project);
  assert.equal(debug.buildSettings[profile], undefined);
  assert.equal(debug.buildSettings[signing], undefined);
});
