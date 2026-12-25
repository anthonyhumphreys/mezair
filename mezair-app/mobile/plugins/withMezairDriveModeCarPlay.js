const {
  IOSConfig,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require('@expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');

const CARPLAY_ENTITLEMENT = 'com.apple.developer.carplay-voice-based-conversation';
const CARPLAY_PROFILE = '"Mezair Companion CarPlay Development"';
const DEVICE_PROFILE = '"PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]"';
const DEVICE_SIGNING = '"CODE_SIGN_STYLE[sdk=iphoneos*]"';
const GROUP_NAME = 'MezairDriveMode';
const DRIVE_FILES = [
  'MezairDriveSceneDelegate.swift',
  'MezairDriveModeBridge.swift',
  'MezairDriveModeBridge.m',
  'DriveConversation.swift',
  'DriveVoiceCoordinator.swift',
];
const permissions = {
  NSMicrophoneUsageDescription: 'Use the microphone when you start a conversation in Drive Mode.',
  NSSpeechRecognitionUsageDescription:
    'Recognise your Drive Mode questions and notes on this iPhone.',
};
const SHORTCUTS_FILE = `${GROUP_NAME}/MezairDriveShortcuts.swift`;

function withMezairDriveModeCarPlay(config) {
  const carPlayEnabled = process.env.MEZAIR_ENABLE_CARPLAY !== 'false';
  const shortcutsEnabled = process.env.MEZAIR_ENABLE_SIRI_SHORTCUTS !== 'false';

  // Expo can reuse an existing native project when a flag changes.
  config = withEntitlementsPlist(config, (config) => {
    if (carPlayEnabled) config.modResults[CARPLAY_ENTITLEMENT] = true;
    else delete config.modResults[CARPLAY_ENTITLEMENT];
    return config;
  });

  config = withInfoPlist(config, (config) => {
    for (const [key, value] of Object.entries(permissions)) {
      if (carPlayEnabled) config.modResults[key] ??= value;
      else if (config.modResults[key] === value) delete config.modResults[key];
    }
    if (carPlayEnabled) {
      config.modResults.UIApplicationSceneManifest = {
        ...(config.modResults.UIApplicationSceneManifest ?? {}),
        UIApplicationSupportsMultipleScenes: true,
        UISceneConfigurations: {
          ...((config.modResults.UIApplicationSceneManifest ?? {}).UISceneConfigurations ?? {}),
          CPTemplateApplicationSceneSessionRoleApplication: [
            {
              UISceneConfigurationName: 'Mezair Drive',
              UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).MezairDriveSceneDelegate',
            },
          ],
        },
      };
    } else {
      const manifest = config.modResults.UIApplicationSceneManifest;
      const scenes = manifest?.UISceneConfigurations;
      if (
        scenes?.CPTemplateApplicationSceneSessionRoleApplication?.some(
          (scene) => scene.UISceneConfigurationName === 'Mezair Drive',
        )
      ) {
        delete scenes.CPTemplateApplicationSceneSessionRoleApplication;
        manifest.UIApplicationSupportsMultipleScenes = false;
      }
    }
    return config;
  });

  config = withDangerousMod(config, [
    'ios',
    async (config) => {
      const bundleId = config.ios?.bundleIdentifier;
      if (!bundleId || (!carPlayEnabled && !shortcutsEnabled)) return config;
      await writeDriveModeSources(
        config.modRequest.platformProjectRoot,
        carPlayEnabled,
        shortcutsEnabled,
        getAppGroupIdentifier(bundleId),
      );
      return config;
    },
  ]);

  return withXcodeProject(config, (config) => {
    const project = config.modResults;
    if (!carPlayEnabled && !shortcutsEnabled && !project.pbxGroupByName(GROUP_NAME)) return config;

    // The embedded Watch app is also an application target. Only sign the phone manually.
    const [uuid, target] = IOSConfig.Target.findNativeTargetByName(
      project,
      config.modRequest.projectName,
    );
    const group = ensureGroup(project, GROUP_NAME);
    for (const name of DRIVE_FILES) {
      const file = GROUP_NAME + '/' + name;
      if (carPlayEnabled) addSourceFileIfMissing(project, file, uuid, group.uuid);
      else if (project.hasFile(file)) project.removeSourceFile(file, { target: uuid }, group.uuid);
    }
    if (shortcutsEnabled) addSourceFileIfMissing(project, SHORTCUTS_FILE, uuid, group.uuid);
    else if (project.hasFile(SHORTCUTS_FILE))
      project.removeSourceFile(SHORTCUTS_FILE, { target: uuid }, group.uuid);

    for (const [, build] of IOSConfig.XcodeUtils.getBuildConfigurationsForListId(
      project,
      target.buildConfigurationList,
    )) {
      const settings = build.buildSettings;
      if (carPlayEnabled || shortcutsEnabled) settings.SWIFT_VERSION ??= '5.0';
      // Preserve explicit distribution signing, but let Xcode pick the team
      // profile when a fresh Expo project has no Release signing style.
      if (
        carPlayEnabled &&
        build.name === 'Release' &&
        !settings.PROVISIONING_PROFILE_SPECIFIER &&
        !settings[DEVICE_PROFILE]
      )
        settings.CODE_SIGN_STYLE ??= 'Automatic';
      if (build.name !== 'Debug') continue;
      if (carPlayEnabled) {
        settings[DEVICE_SIGNING] = 'Manual';
        settings[DEVICE_PROFILE] = CARPLAY_PROFILE;
      } else if (settings[DEVICE_PROFILE] === CARPLAY_PROFILE) {
        delete settings[DEVICE_PROFILE];
        delete settings[DEVICE_SIGNING];
      }
    }
    return config;
  });
}

function ensureGroup(project, groupName) {
  const existing = project.pbxGroupByName(groupName);
  if (existing) {
    const uuid = project.findPBXGroupKey({ name: groupName });
    return { uuid, pbxGroup: existing };
  }
  return project.addPbxGroup([], groupName, groupName, '"<group>"');
}

function addSourceFileIfMissing(project, filePath, targetUuid, groupUuid) {
  if (project.hasFile(filePath)) return;
  project.addSourceFile(filePath, { target: targetUuid }, groupUuid);
}

function getAppGroupIdentifier(iosBundleId) {
  return `group.${iosBundleId}`;
}

async function writeDriveModeSources(
  iosRoot,
  carPlayEnabled,
  shortcutsEnabled,
  appGroupIdentifier,
) {
  const root = path.join(iosRoot, GROUP_NAME);
  await fs.mkdir(root, { recursive: true });
  if (carPlayEnabled) {
    for (const name of DRIVE_FILES) {
      const source = await fs.readFile(path.join(__dirname, 'drive', name), 'utf8');
      await fs.writeFile(
        path.join(root, name),
        source.replaceAll('__MEZAIR_APP_GROUP__', appGroupIdentifier),
      );
    }
  }
  if (shortcutsEnabled) {
    await fs.writeFile(path.join(root, 'MezairDriveShortcuts.swift'), shortcutsSwift(), 'utf8');
  }
}

function shortcutsSwift() {
  return `import AppIntents
import Foundation

@available(iOS 16.0, *)
struct MezairResumeIntent: AppIntent {
  static var title: LocalizedStringResource = "Resume conversation"
  static var openAppWhenRun: Bool = true
  @MainActor func perform() async throws -> some IntentResult {
    CompanionActions.shared.open(["route": "resume"])
    return .result()
  }
}

@available(iOS 16.0, *)
struct MezairInboxIntent: AppIntent {
  static var title: LocalizedStringResource = "Review approvals"
  static var openAppWhenRun: Bool = true
  @MainActor func perform() async throws -> some IntentResult {
    CompanionActions.shared.open(["route": "approvals"])
    return .result()
  }
}

@available(iOS 16.0, *)
struct MezairNewIntent: AppIntent {
  static var title: LocalizedStringResource = "New task"
  static var openAppWhenRun: Bool = true
  @MainActor func perform() async throws -> some IntentResult {
    CompanionActions.shared.open(["route": "new-task"])
    return .result()
  }
}

@available(iOS 16.0, *)
struct MezairThreadsIntent: AppIntent {
  static var title: LocalizedStringResource = "Open threads"
  static var openAppWhenRun: Bool = true
  @MainActor func perform() async throws -> some IntentResult {
    CompanionActions.shared.open(["route": "chats"])
    return .result()
  }
}

@available(iOS 16.0, *)
struct MezairPreviewIntent: AppIntent {
  static var title: LocalizedStringResource = "Live preview"
  static var openAppWhenRun: Bool = true
  @MainActor func perform() async throws -> some IntentResult {
    CompanionActions.shared.open(["route": "preview"])
    return .result()
  }
}

@available(iOS 16.0, *)
struct MezairDriveShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(intent: MezairPreviewIntent(), phrases: ["Open live preview in \\(.applicationName)"], shortTitle: "Live preview", systemImageName: "display")
    AppShortcut(intent: MezairResumeIntent(), phrases: ["Resume my conversation in \\(.applicationName)"], shortTitle: "Resume conversation", systemImageName: "bubble.left")
    AppShortcut(intent: MezairInboxIntent(), phrases: ["Review approvals in \\(.applicationName)"], shortTitle: "Review approvals", systemImageName: "checkmark.circle")
    AppShortcut(intent: MezairNewIntent(), phrases: ["Start a task in \\(.applicationName)"], shortTitle: "New task", systemImageName: "plus.bubble")
    AppShortcut(intent: MezairThreadsIntent(), phrases: ["Show threads in \\(.applicationName)"], shortTitle: "Open threads", systemImageName: "bubble.left.and.bubble.right")
  }
}
`;
}

module.exports = withMezairDriveModeCarPlay;
