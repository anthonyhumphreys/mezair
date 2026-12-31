# Mezair for iOS and Android

Expo companion app for steering local Mezair desktop workflows from iPhone, iPad, Android,
WidgetKit live snapshots, and the generated watchOS target.

## What It Does

- Pair with the desktop Mobile Companion server by QR code or manual token.
- Answer agent questions and review eligible commands in Inbox.
- Select Muse Code or Antigravity for interactive Build chats on a connected Desktop.
  Enable the CLI under Additional providers on the computer. Muse needs an active
  subscription and one repository. Choose an Antigravity model and thinking level from the
  variants listed by `agy models`, or use Auto for the session default. If the list changes,
  refresh or pick another available model before sending. Desktop checks the selected
  variant with Antigravity before it sends the prompt.
- Confirm new Muse checkouts and writable Codex projects on the requesting phone.
  Desktop rechecks checkout identity before launch. Tool approvals remain separate.
- Refresh from the desktop companion event stream when available, with foreground polling fallback.
- Launch one-tap workspace workflows: status sweep, code review, missing-test hunt, and ship handoff.
- Send custom prompts into the active workspace from the phone.
- Continue, summarise, or interrupt active Desktop chat sessions.
- Open the desktop app from the companion when a full-screen review is needed.
- Publish WidgetKit command-deck snapshots with workflow health, approval/session counts, and
  launch links for status sweep, review, test hunt, and handoff.
- Relay watch approvals, chat controls, interrupts, and workflow launches through WatchConnectivity
  and `mezair-companion://workflow/<action-id>` deep links.
- Include CarPlay voice conversations by default. Choose **Continue conversation** or say “Resume my last conversation in Studio” to a connected Conductor, substituting your workspace name.
- Use Siri or Shortcuts to open Live Preview, resume, open threads, review approvals or open a new task. These actions open Mezair for review and never submit a command.
- Choose **Settings → Task notifications → Manage notifications** to allow local iPhone alerts. A live update can trigger an alert for a request, result or picked-up thread. The first snapshot establishes a silent baseline. iOS may suspend the app in the background.
- Remote push is pending MEZAIR-62. The build flag `MEZAIR_ENABLE_APNS=true` only prepares registration. No provider key or token upload is included. See
  [docs/mezair-drive-mode-carplay.md](docs/mezair-drive-mode-carplay.md).

## Commands

Run these from `mezair-app/`.

```bash
pnpm --dir mobile start
pnpm --dir mobile ios
pnpm --dir mobile android
pnpm --dir mobile typecheck
pnpm --dir mobile lint
pnpm --dir mobile test:mesh-session
```

For direct QR pairing, open **Settings → Devices & local setup → Mobile Companion**
on the Mac. Turn on **Allow direct connections** and choose **Create QR code**.
On a signed-in phone, expand **Pair directly by QR code** to reach the scanner.

## Mobile updates

Mezair uses [EAS Update](https://docs.expo.dev/eas-update/getting-started/)
on iOS and Android. Local builds without a deployment environment run the embedded
bundle. Existing installations need one native upgrade to show the new name and
receive updates. Keep `dev.mezair.app.mobile.companion` on both platforms and the
`mezair-companion://` scheme so existing installs, widgets and links keep working.

### Build

1. Run `eas project:info` from `mezair-app/mobile/` and check for
   [@mezair/mezair](https://expo.dev/accounts/mezair/projects/mezair).
   [app.json](app.json) contains the public project ID. Remove any old
   `MEZAIR_EAS_PROJECT_ID` override. Never put a token in app config.
2. The profiles in [eas.json](eas.json) and the update workflow set
   `EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV` to `staging` for preview and
   `production` for production. Use the same native feature flags for build and update,
   including CarPlay, Siri Shortcuts and APNs.
3. From `mezair-app/mobile/`, build and install the preview first. Use a
   provisioned device and the signing credentials for the app and extensions.
   The Expo plugin declares `MezairWatch` and `MezairWidgets` with their
   shared App Group so EAS can prepare credentials before iOS prebuild.
   For a local release build, set the same variables before running Expo
   prebuild and use the existing native signing process. The generated iOS
   workspace is `ios/Mezair.xcworkspace` and its scheme is `Mezair`. Regenerate
   native projects when switching channels or upgrading from the old app name.
   After a config plugin change, an incremental Android build can reuse a stale
   fingerprint. From `android/`, run
   `./gradlew :app:createReleaseUpdatesResources --rerun :app:assembleRelease`
   to regenerate it when building a local release APK.

```sh
eas build --profile preview --platform all
eas build --profile production --platform all
```

### Publish a JavaScript or asset change

Set the GitHub secret `EXPO_TOKEN` in `mezair-staging` and
`mezair-production`. Run **Mezair EAS Update**
from `main` with a change summary. Select **preview** first. The workflow
checks the configuration, runs mobile tests, typecheck and lint, then publishes
to the selected channel with its corresponding EAS environment. Confirm the
channel points to the intended EAS branch before publishing. A merge alone
does not publish an update.

Expo uses a [native runtime fingerprint](https://docs.expo.dev/eas-update/runtime-versions/)
per platform. Compare the published runtime with the installed build before
testing. From the mobile directory with the matching environment loaded, run
`pnpm exec expo-updates runtimeversion:resolve --platform ios` or replace
`ios` with `android`. A different runtime requires a compatible native build.
Native modules, permissions, entitlements, Swift sources and watch, CarPlay or
widget changes need a new binary. Never force the previous runtime ID.

Open **Settings → Mezair account**. Expect **Preview** on a preview build.
Mezair checks on launch without waiting for the network. Use **Check for
updates** for a manual check. Finish any active work, fully close and reopen
the app, and compare the update ID with the EAS dashboard. Check offline
startup on both platforms. Repeat with the production channel only after the
preview succeeds. The app keeps a cached or embedded bundle for offline launch.

### Roll back a mobile update

EAS publishes separate groups when iOS and Android have different runtime
fingerprints. Find **each affected group ID** in the EAS dashboard. From this
project with the matching environment, run `eas update:rollback <bad-group-id>`
once per affected group. Each bad group must still be the latest on its branch
for that runtime. EAS republishes the previous group or falls back to the
embedded bundle if there is none. To choose a recovery target interactively,
run `eas update:rollback` without an ID.

After the rollback downloads, fully close and reopen Mezair on each affected
platform. Verify the expected update ID or **Built-in version** in Settings.
Native code and stored data stay unchanged.

## Account Mesh networking

For hosted Sync & Mesh, open **Settings → Mezair account → Sign in with WorkOS**.
Complete the browser sign-in and return to the companion. Use the same WorkOS
account as Desktop. The companion finds Macs through Mesh without a QR code.

1. On your phone, open **Settings** and note the **Device ID** under **Mezair account**.
2. On the Mac, open **Settings → Devices & local setup → Account device access**.
   Match the ID on the request. Choose **View** to read activity, **Approve** to also
   answer approvals or **Control** to start, message and interrupt work.
3. Stay signed in. The phone retries for a minute in the foreground. Tap **Refresh devices**
   to check again, then **Connect** if offered. Existing QR pairings stay selected until
   you choose another connection.

Signing back in can create a new device ID that needs its own approval, even if the
device name is identical.

For iPhone and iPad with Desktop 0.8.9, use Mezair 2.0.1 build 11 or later.
The installed build appears under **Settings → Mezair account**. If a Mac already
has access configured, update the mobile app in place and tap **Refresh devices**.

A staging build can set
`EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV=staging`. For a compatible self-hosted
backend, choose **Use a self-hosted backend** and use a code from its administrator.

Account connections share one host-session manager across screens. It prefers advertised direct
routes, prepares authenticated replay before changing an established route, and retains an old
connection while its pending requests settle. Commands are never automatically replayed after a
transport failure. Hosts must advertise `machine.stream-handoff/1` for proactive upgrades.
`EXPO_PUBLIC_MEZAIR_MESH_ROUTE_UPGRADES=false` disables upgrades at build time while preserving
ordinary route selection and reconnects.

Native network hints come from `expo-network`, with a 15-second local-address sample while the
app is foregrounded and a host stream has consumers. Backgrounding cancels upgrade preparation
and sampling. The web build does not call the public-IP lookup API. A host's LAN address hint
does not prove the phone and host share a physical LAN; settings label it accordingly.

Local networking requires a new native build after these configuration changes:

- iOS declares its local-network purpose and allows local networking through ATS. Permission
  denial must leave managed HTTPS routes usable.
- The local iOS module `MezairMeshSocket` uses `URLSessionWebSocketTask` so a native
  enrollment keeps the same Origin behavior through bootstrap and socket upgrade.
  Run `pnpm --dir mobile exec expo prebuild --platform ios` and rebuild the app when
  adding the module. A JavaScript update alone cannot install native code.
- Android's `withMezairMeshNetworking` plugin enables cleartext HTTP/WS in the release manifest
  because dynamically discovered private IPs cannot be listed in static domain rules. The Mesh
  client independently restricts private HTTP origins, authenticates hosts, and encrypts session
  traffic. Account broker credentials still require HTTPS with normal certificate verification.

Config introspection verifies the generated settings; it does not verify device permissions or
release traffic. Before release, test iOS and Android builds without Metro: permission grant and
denial, LAN-to-cellular transitions, same-Wi-Fi address changes, background/foreground recovery,
and a pending command during a route upgrade. Offline broker admission remains out of scope.
