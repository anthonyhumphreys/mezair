# Mezair Drive Mode for CarPlay

Mezair Drive Mode is a constrained companion surface for supervising agents while away from the desk.
It is for awareness, interruption, safe delegation, and capture. It is not a mobile version of the
desktop app.

The [CarPlay voice experience plan](carplay-voice-plan.md) covers the proposed conversation,
locked-phone operation and rollout. The sections below describe the current implementation.

## What CarPlay Can Do

- Show grouped status for approvals, sessions, and items needing desktop review.
- Pause an individual session or pause all sessions. In the current implementation this maps to a
  safe interrupt of active Codex turns.
- Decline an approval.
- Approve an approval only when the host policy classifies it as low risk, explicitly allows
  CarPlay, and says no full review is required.
- Mark approvals for later desktop review.
- Capture parking-lot notes into Workspace Notes.
- Ask the paired desktop host to prepare a handover.

## What CarPlay Cannot Do

CarPlay never exposes code diffs, logs, terminal output, arbitrary prompts, shell execution, merge
actions, deployment actions, package publishing, migrations, secret changes, IAM changes, or
destructive file/repo actions.

Anything ambiguous, destructive, production-affecting, medium/high risk, or requiring context is
shown as:

```text
Requires desktop review
```

## Policy Gate

The policy lives in `src/shared/companion-policy.ts` and is enforced on the host API before approval
resolution. Native UI state is not trusted as the safety boundary.

The CarPlay approval rule is:

- `allowedSurfaces` includes `carplay`
- `risk` is `low`
- `requiresFullReview` is `false`

Unknown risk is treated as high risk. File changes require desktop review.

## Host API

The paired companion server exposes narrow CarPlay endpoints under `/api/carplay` using the existing
bearer token pairing model:

- `GET /api/carplay`
- `GET /api/carplay/approvals/:approvalId`
- `POST /api/carplay/sessions/:sessionId/pause`
- `POST /api/carplay/sessions/pause-all`
- `POST /api/carplay/approvals/:approvalId/approve`
- `POST /api/carplay/approvals/:approvalId/decline`
- `POST /api/carplay/approvals/:approvalId/later`
- `POST /api/carplay/notes`
- `POST /api/carplay/handover`

The event stream also emits companion events for sessions, approvals, notes, CarPlay actions, and
handover preparation.

## Workspace Notes

Parking-lot dictation lands in Workspace Notes. The desktop surface is available in the app sidebar
as `Workspace Notes`, where notes can be accepted or dismissed.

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

When CarPlay is enabled the Expo app publishes the paired host connection and latest Drive snapshot
to the App Group. The CarPlay scene reads that state, refreshes `/api/carplay`, and invokes the same
narrow host actions as the mobile wrapper. Use a simulator or local CarPlay-capable development setup
where available. If entitlement support is missing, the JavaScript policy, host API, Workspace Notes,
and Siri/CarPlay source generation remain testable without runtime CarPlay attachment.

## Known Limitations

- Pause currently interrupts active turns rather than persisting a separate paused-session state.
- The native CarPlay scene is intentionally shallow and limited to status, approval detail, pause,
  decline, review-later, and handover actions.
- Apple's [voice-based conversation category](https://developer.apple.com/documentation/carplay/voice-based-conversation)
  calls for a way to start a conversation on the main template. The current list interface lacks that
  entry point. Keep Drive Mode opt-in until the voice experience is built and tested in CarPlay.
