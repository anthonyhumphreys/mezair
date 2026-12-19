# Mezair Drive Mode for CarPlay

Drive Mode is an opt-in, English-language voice experience on iOS 26.4 or later.
The [voice plan](carplay-voice-plan.md) covers interaction and pilot acceptance.

## Set up while parked

1. Connect the iPhone to a Mac running Mezair 0.8.6 or later through your account or QR.
   In Settings, open CarPlay Drive Mode. Status includes all workspaces on the active Mac.
2. For optional note capture, choose a destination and optionally give it a spoken name.
   Anyone in the vehicle can hear responses and confirm a draft.
3. Enable Drive Mode, allow microphone and speech access and try a voice update. Recognition
   requires local English support. The parked sample only reads status.
4. On CarPlay, select **Talk to Mezair** and ask “What needs my attention?” after the cue.
   Follow up with “How many are blocked?” Say “stop” to end or tap End at any time.

To save a thought, say “Take a note” and dictate up to 240 UTF-16 units. Use “replace that
with…” to correct it. Say “save it” or “save note” after the read-back, or “cancel” to discard.
Confirmation expires after 30 seconds. Check Workspace Notes if the host did not acknowledge
a submission. Drive Mode never retries it automatically. It cannot approve work, run commands,
interrupt agents, or start a handover.

## Connection and privacy

The app uses encrypted Mesh for accounts and the authenticated HTTP API for direct pairings.
The native scene exchanges only counts and confirmed drafts with the companion. Speech uses
local recognition. Cached counts last at most one minute within a conversation. Permission
failures clear those counts. The App Group no longer holds a Drive token or snapshot.

Enabling Drive Mode makes the selected pairing or the current account session available in
device-only Keychain storage after the first unlock. Turning it off restores unlocked-only
account storage and deletes the Drive pairing copy. Switching hosts clears setup. Changing
workspaces on your phone leaves Drive Mode and the note destination alone. If your previous
setup covered one workspace, turn Drive Mode off and on again to include all workspaces.
Removing the destination from the live roster disables notes. Account notes require Control
(the steer tier). The host rechecks workspace and confirmation before persisting a note.

## Host API

Voice uses only these operations. The other companion and Siri controls are separate.

- Status uses `GET /api/carplay/voice?workspaceId=…` or `read.carplay-snapshot` with
  `voice: 1` and an explicit workspace ID for each workspace in the last live overview.
  The companion reads up to four at a time. Each needs full repository visibility.
  If any response fails validation, the companion withholds the total.
- Saving uses `POST /api/carplay/notes` or `command.carplay-note` with the pinned workspace,
  exact body, source and a short-lived confirmation ID. The note ID deduplicates callbacks.

## Feature Flags

Native CarPlay files are generated only when:

```bash
MEZAIR_ENABLE_CARPLAY=true
```

Siri Shortcuts/App Intents are generated only when:

```bash
MEZAIR_ENABLE_SIRI_SHORTCUTS=true
```

Both flags are optional. The app should continue to build without either flag.

## Entitlements

Mezair Ltd uses Apple's [Voice Based Conversation entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.carplay-voice-based-conversation)
on the iPhone App ID `dev.mezair.app.mobile.companion` (team `8JKS2SZ3MY`).
Drive Mode runs in the iPhone app. Watch and widgets share its App Group and keep their own
signing settings.

For a CarPlay development build on an iPhone, use an iOS App Development profile named
`Mezair Companion CarPlay Development`. Generate it for the phone App ID after enabling
CarPlay Voice Based Conversation and App Groups. Include the development certificate for
the Mac doing the build and the registered test iPhone. Download the profile into Xcode.
Keep signing files outside the repository.

With `MEZAIR_ENABLE_CARPLAY=true`, prebuild adds
`com.apple.developer.carplay-voice-based-conversation` to the phone's entitlements and selects
that profile for Debug on physical iPhones. Simulator builds do not use the device profile.
For distribution, follow [Apple's manual provisioning instructions](https://developer.apple.com/documentation/carplay/preparing-your-ios-app-for-carplay-development)
and select a matching distribution profile for Release. The development profile cannot sign a release.

## Testing

Recommended checks:

```bash
pnpm test -- src/shared/__tests__/companion-policy.test.ts
pnpm test -- src/main/services/__tests__/mobile-companion-carplay.service.test.ts
node --test mobile/plugins/__tests__/carplay.test.mjs
pnpm --dir mobile typecheck
pnpm --dir mobile lint
```

Run prebuild again when switching modes, even if the iOS project already exists.

```bash
MEZAIR_ENABLE_CARPLAY=true pnpm --dir mobile exec expo prebuild --platform ios
pnpm --dir mobile ios --device
```

On macOS, also run the Swift dialogue tests and the mobile bridge tests from `mezair-app/`.

```bash
swiftc mobile/plugins/drive/DriveConversation.swift mobile/plugins/__tests__/DriveConversationTests.swift -o /tmp/mezair-drive-tests
/tmp/mezair-drive-tests
node --test mobile/lib/__tests__/drive-mode.test.mjs
```

Before general release, verify a locked cold launch, microphone routing, incoming calls,
Siri, reconnects, revoked access and lost acknowledgements on a parked CarPlay system
with both pairing methods. Keep the feature opt-in until those checks pass.
